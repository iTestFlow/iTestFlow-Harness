import {lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, resolve, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {assessRun, verifyEvidence} from '../execution-core/index.mjs';
import {data, digest, fingerprint, keys, requireThat, unique} from '../execution-core/data.mjs';
import {withTransition} from '../execute/lock.mjs';
import {commitFile} from '../execute/storage.mjs';
import {publishExclusive} from '../atomic-file.mjs';
import {pageMapSection, pageMapRowCells} from '../page-map-markdown.mjs';
import {processCall, processInventory} from '../browser/processes.mjs';
import {readObservedExecutions} from './reporting-context.mjs';
import {relativeFile} from './storage.mjs';

const maps = '.harness/knowledge/ui';
const candidates = '.harness/knowledge-candidates/ui';
const slug = /^[a-z0-9][a-z0-9-]{0,79}$/;
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;
const strategies = ['id', 'name', 'test attribute', 'relative XPath', 'relative CSS'];
const factKinds = ['entry', 'search', 'landmark', 'text', 'note'];
const invalid = 'UI knowledge needs bounded, sanitized browser evidence and explicit review.';
const conflict = 'UI page map changed or contains conflicting reviewed facts.';
const maxPageBytes = 64 * 1024;

async function lockInventory() {
  if (process.platform !== 'win32') return processInventory();
  // The page-map lock only needs a liveness check. PID reuse is conservatively
  // treated as still owned, and this check works without WMI privileges.
  const listing = await processCall('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Process | Select-Object -ExpandProperty Id']);
  requireThat(listing.exitCode === 0 && !listing.kind, 'UI page map write ownership could not be checked.');
  return listing.stdout.trim().split(/\s+/).map(pid => ({pid: Number(pid), identity: pid}));
}

const lockOptions = {key: 'ui-page-maps', inventory: lockInventory};

function localFile(roots, path) {
  const actual = relativeFile(roots, path);
  requireThat(actual === resolve(roots.projectRoot, path), 'UI page maps cannot use redirected storage.');
  return actual;
}

function readOptional(roots, path) {
  const absolute = localFile(roots, path);
  try {
    const stat = lstatSync(absolute);
    requireThat(stat.isFile() && stat.size <= maxPageBytes, invalid);
    const bytes = readFileSync(absolute);
    requireThat(bytes.length <= maxPageBytes && Buffer.from(bytes.toString('utf8')).equals(bytes), invalid);
    return bytes.toString('utf8');
  } catch (error) {if (error.code !== 'ENOENT') throw error; return null;}
}

const sha = text => text === null ? null : digest(text);
const publicText = value => requireThat(typeof value === 'string' && value.length <= 600 && value.trim() === value && value.length > 0 &&
  !/[\x00-\x1f\x7f\u2028\u2029]/.test(value) && !/https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b\d{8,}\b/i.test(value), invalid);

function validateFact(input) {
  const fact = data(input, 4096);
  const locator = fact.kind === 'locator';
  keys(fact, ['page', 'kind', 'name', ...(locator ? ['selector', 'strategy'] : ['value'])], 'UI observation');
  requireThat(typeof fact.page === 'string' && slug.test(fact.page) && !reserved.test(fact.page) && fact.page !== 'readme', invalid);
  publicText(fact.name);
  if (locator) {
    publicText(fact.selector);
    requireThat(strategies.includes(fact.strategy), invalid);
  } else {
    requireThat(factKinds.includes(fact.kind), invalid);
    publicText(fact.value);
  }
  return fact;
}

function observations(executions, assessed, select = () => true, forRepair = false) {
  const records = [];
  let rejected = 0;
  for (const execution of executions) {
    const {run, roots: runRoots} = execution;
    const result = assessed?.find(row => row.runId === run.id) ?? assessRun(run, runRoots, execution.observations);
    if (assessed) requireThat(result.inputFingerprint === run.inputFingerprint && result.runRoot === runRoots.runRoot, invalid);
    const operations = new Map(result.operations.map(operation => [operation.id, operation]));
    for (const scenario of result.scenarios) {
      if (!['PASS', 'FAIL'].includes(scenario.status) || scenario.stability === 'unstable') continue;
      const browserEvidence = new Map();
      for (const attempt of scenario.attempts) {
        const operation = operations.get(attempt.identity.operationId);
        if (operation?.family !== 'browser' || attempt.outcome !== 'SUCCESS' || !['EXERCISE', 'VERIFY'].includes(attempt.identity.phase)) continue;
        for (const id of attempt.evidenceIds) browserEvidence.set(id, {operation, attempt});
      }
      for (const evidence of result.evidence) {
        const owner = browserEvidence.get(evidence.id);
        if (!owner || evidence.kind !== 'observation' || !select(run.id, scenario.id, evidence.id)) continue;
        const {actual} = verifyEvidence(run, runRoots, evidence);
        const bytes = readFileSync(actual);
        requireThat(digest(bytes) === evidence.sha256, invalid);
        let parsed;
        try {parsed = JSON.parse(bytes.toString('utf8'));} catch {continue;}
        if (!parsed?.pageMap || Boolean(parsed.pageMapRepair) !== forRepair) continue;
        let fact;
        try {fact = validateFact(parsed.pageMap);} catch (error) {
          if (forRepair) throw error;
          rejected++;
          continue;
        }
        const content = {fact, target: owner.operation.target, environment: run.inputs.environment.name, runId: run.id, scenarioId: scenario.id,
          evidenceId: evidence.id, sha256: evidence.sha256, date: new Date(run.startedAt).toISOString().slice(0, 10)};
        if (forRepair) {
          const repair = data(parsed.pageMapRepair, 4096);
          keys(repair, ['oldSelector', 'cause'], 'observed UI locator repair');
          publicText(repair.oldSelector);
          publicText(repair.cause);
          content.repair = repair;
        }
        records.push({id: fingerprint(content), ...content});
      }
    }
  }
  return {records, rejected};
}

const candidatePath = id => `${candidates}/${id}.json`;
const mapPath = page => `${maps}/${page}.md`;

export function stagePageMaps(roots, executions) {
  const {records, rejected} = observations(executions);
  const staged = records.map(record => {
    const path = candidatePath(record.id), body = JSON.stringify(record, null, 2) + '\n', absolute = localFile(roots, path);
    mkdirSync(dirname(absolute), {recursive: true});
    try {publishExclusive(absolute, body);} catch (error) {
      if (error.code !== 'EEXIST') throw error;
      requireThat(readOptional(roots, path) === body, invalid);
    }
    return {...record, path};
  });
  return {candidates: staged, rejected};
}

// Encode cells so selectors containing pipes stay readable by the existing drift counter.
const escapeCell = value => value.replace(/[&<>|`*_\\[\]]/g, match => `&#${match.charCodeAt(0)};`);
const tableLine = cells => '| ' + cells.map(escapeCell).join(' | ') + ' |';

function table(lines, section, headers) {
  let bounds = pageMapSection(lines, section);
  if (!bounds) {
    const start = lines.length + 1;
    lines.push('', '## ' + section, '', tableLine(headers), tableLine(headers.map(() => '---')));
    bounds = {start, limit: lines.length};
  }
  const {start, limit} = bounds;
  const heading = lines.findIndex((line, index) => index > start && index < limit && pageMapRowCells(line)[0] === headers[0]);
  const separator = pageMapRowCells(lines[heading + 1] ?? '');
  requireThat(heading > start && pageMapRowCells(lines[heading]).length === headers.length &&
    separator.length === headers.length && separator.every(cell => /^:?-{3,}:?$/.test(cell)), conflict);
  let end = heading + 2;
  while (end < limit && lines[end].trim().startsWith('|')) {
    requireThat(pageMapRowCells(lines[end]).length === headers.length, conflict);
    end++;
  }
  return {end, rows: lines.slice(heading + 2, end).map(pageMapRowCells), first: heading + 2};
}

function mergePage(current, record, repair, template) {
  const {fact, date, target, runId, scenarioId, evidenceId} = record;
  const targetMarker = `<!-- harness-ui-target: ${target} -->`;
  const raw = current ?? template.replace('<slug>', fact.page).replace(/<!--[\s\S]*?-->/g, '').split(/(?=^## )/m)
    .filter(section => /^(?:# Page:|## Elements|## Drift ledger)/.test(section)).join('')
    .replace(/^\|(?:[^\S\r\n]*\|)+\r?\n/gm, '');
  const newline = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/(?:\r?\n)+$/, '').split(/\r?\n/).map((line, index) => current === null && index === 0 ? line.trimEnd() : line);
  requireThat(lines.every(line => !line.startsWith('<!-- harness-ui-target:') || line === targetMarker), conflict);
  if (fact.kind === 'locator') {
    // Accept the older short "Element" header and preserve it as written.
    const headers = ['Element (business name)', 'Selector', 'Strategy', 'Verified'];
    if (lines.some(line => pageMapRowCells(line).join('|') === 'Element|Selector|Strategy|Verified')) headers[0] = 'Element';
    const elements = table(lines, 'Elements', headers);
    const matches = elements.rows.map((row, index) => ({row, index})).filter(({row}) => row[0] === fact.name);
    requireThat(matches.length <= 1, conflict);
    const match = matches[0];
    if (!repair && match?.row[1] === fact.selector) return current;
    if (match) requireThat(repair && match.row[1] === repair.oldSelector, conflict);
    const row = tableLine([fact.name, fact.selector, fact.strategy, date]);
    if (match) lines[elements.first + match.index] = row;
    else lines.splice(elements.end, 0, row);
    if (repair) {
      const drift = table(lines, 'Drift ledger', ['Date', 'Element', 'Old selector', 'New selector', 'Cause']);
      lines.splice(drift.end, 0, tableLine([date, fact.name, repair.oldSelector, fact.selector, repair.cause]));
    }
  } else {
    const facts = table(lines, 'Reviewed observations', ['Kind', 'Name', 'Observation', 'Verified']);
    const prior = facts.rows.filter(row => row[0] === fact.kind && row[1] === fact.name);
    if (prior.length === 1 && prior[0][2] === fact.value) return current;
    requireThat(prior.length === 0, conflict);
    lines.splice(facts.end, 0, tableLine([fact.kind, fact.name, fact.value, date]));
  }
  if (!lines.includes(targetMarker)) lines.splice(1, 0, '', targetMarker);
  const provenance = table(lines, 'Observation evidence', ['Fact', 'Environment', 'Run', 'Scenario', 'Evidence']);
  lines.splice(provenance.end, 0, tableLine([fact.name, record.environment, runId, scenarioId, evidenceId]));
  return lines.join(newline) + newline;
}

function planPages(roots, rows) {
  const template = readFileSync(join(roots.packageRoot, '.agents/skills/automate-test/assets/page-map-template.md'), 'utf8');
  const plans = new Map();
  for (const {record, repair} of rows) {
    const path = mapPath(record.fact.page);
    const plan = plans.get(path) ?? {path, before: readOptional(roots, path)};
    plan.text = mergePage(plan.text ?? plan.before, record, repair, template);
    requireThat(Buffer.byteLength(plan.text) <= maxPageBytes, invalid);
    plans.set(path, plan);
  }
  return [...plans.values()].map(({path, before, text}) => ({path, before: sha(before), after: sha(text), text}));
}

export function selectExplorationMaps(roots, executions, handoff, input) {
  const review = data(input, 64 * 1024);
  keys(review, ['accepted'], 'UI observation review');
  requireThat(Array.isArray(review.accepted), invalid);
  unique(review.accepted, 'reviewed UI observations');
  if (review.accepted.length === 0) return [];
  const {records: available} = observations(executions, handoff.observations,
    (runId, scenarioId) => handoff.bindings.some(binding => binding.runId === runId && binding.scenarioId === scenarioId));
  return review.accepted.map(id => {
    const record = available.find(row => row.id === id);
    requireThat(record && readOptional(roots, candidatePath(id)) === JSON.stringify(record, null, 2) + '\n', invalid);
    return {record};
  });
}

export function promoteExplorationMaps(roots, directory, rows) {
  if (rows.length === 0) return [];
  return deliverPageMaps(roots, directory, planPages(roots, rows));
}

function repairObservations(roots, references) {
  const groups = new Map(), selected = new Map();
  for (const reference of references) {
    const key = fingerprint(reference.execution);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(reference);
  }
  for (const group of groups.values()) {
    const evidenceIds = new Set(group.map(reference => reference.evidenceId));
    const {records} = observations(readObservedExecutions(roots, [group[0].execution]), undefined,
      (_runId, _scenarioId, evidenceId) => evidenceIds.has(evidenceId), true);
    const byEvidenceId = new Map(records.map(record => [record.evidenceId, record]));
    for (const reference of group) selected.set(reference, byEvidenceId.get(reference.evidenceId));
  }
  return selected;
}

export function planLocatorRepairs(roots, handoff, input) {
  requireThat(Array.isArray(input) && input.length > 0 && input.length <= 20, invalid);
  for (const repair of input) {
    keys(repair, ['sourceScenarioId', 'execution', 'evidenceId', 'oldSelector', 'cause'], 'UI locator repair');
    requireThat(repair.execution && typeof repair.evidenceId === 'string', invalid);
  }
  const observed = repairObservations(roots, input);
  const rows = input.map(repair => {
    const keysForCase = new Set(handoff.expectations.filter(e => e.scenarioId === repair.sourceScenarioId).map(e => e.key));
    const bindings = handoff.bindings.filter(binding => keysForCase.has(binding.key));
    const record = observed.get(repair);
    requireThat(record?.fact.kind === 'locator' && record.repair.oldSelector !== record.fact.selector &&
      (repair.oldSelector === undefined || repair.oldSelector === record.repair.oldSelector) &&
      (repair.cause === undefined || repair.cause === record.repair.cause), invalid);
    const sameSurface = bindings.some(binding => {
      const run = handoff.observations.find(item => item.runId === binding.runId);
      const scenario = run.scenarios.find(item => item.id === binding.scenarioId);
      return scenario.id === record.scenarioId && run.environment === record.environment &&
        scenario.attempts.some(attempt => ['EXERCISE', 'VERIFY'].includes(attempt.identity.phase) &&
          run.operations.some(operation => operation.id === attempt.identity.operationId && operation.family === 'browser' && operation.target === record.target));
    });
    requireThat(sameSurface, invalid);
    return {record, repair: record.repair, reference: repair};
  });
  unique(rows.map(({record}) => fingerprint([record.fact.page, record.fact.name])), 'locator repairs');
  const plans = planPages(roots, rows).map(plan => ({...plan, evidence: rows
    .filter(({record}) => mapPath(record.fact.page) === plan.path)
    .map(({record, reference}) => ({sourceScenarioId: reference.sourceScenarioId, execution: reference.execution,
      evidenceId: record.evidenceId, observationId: record.id, sha256: record.sha256}))}));
  requireThat(plans.reduce((bytes, plan) => bytes + Buffer.byteLength(plan.text), 0) <= maxPageBytes, invalid);
  return plans;
}

export function deliverPageMaps(roots, directory, plans) {
  const changes = plans.filter(plan => {
    const actual = sha(readOptional(roots, plan.path));
    requireThat(actual === plan.before || actual === plan.after, conflict);
    return actual !== plan.after;
  });
  for (const plan of changes) {
    const absolute = localFile(roots, plan.path);
    const temporary = join(directory, `ui-${randomUUID()}.tmp`);
    mkdirSync(dirname(absolute), {recursive: true});
    writeFileSync(temporary, plan.text, {flag: 'wx', flush: true});
    try {
      requireThat(sha(readOptional(roots, plan.path)) === plan.before, conflict);
      commitFile(temporary, absolute);
    } finally {try {unlinkSync(temporary);} catch (error) {if (error.code !== 'ENOENT') throw error;}}
  }
  return plans.map(plan => plan.path);
}

export function withPageMapLock(roots, action) {
  return withTransition(roots, action, lockOptions);
}

export function pageMapsDelivered(roots, plans) {
  return plans.every(plan => sha(readOptional(roots, plan.path)) === plan.after);
}

export function verifyPageMapRepairEvidence(roots, plans) {
  const proofs = plans.flatMap(plan => plan.evidence);
  const observed = repairObservations(roots, proofs);
  for (const proof of proofs) {
    const record = observed.get(proof);
    requireThat(record?.id === proof.observationId && record.sha256 === proof.sha256, invalid);
  }
}

/** Compare against the original frozen inputs after undoing only exact approved postimages. */
export function matchesPageMapPromotion(current, original, plans) {
  const normalized = new Map(current.files.map(file => [file.path, file.sha256]));
  for (const {path, before, after} of plans) {
    if (normalized.get(path) !== after) continue;
    if (before === null) normalized.delete(path);
    else normalized.set(path, before);
  }
  return normalized.size === original.files.length && original.files.every(file => normalized.get(file.path) === file.sha256) &&
    fingerprint({files: original.files, runtimeFingerprint: current.runtimeFingerprint, node: process.version}) === original.fingerprint;
}
