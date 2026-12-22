import {existsSync, writeFileSync, openSync, fstatSync, readSync, closeSync, constants, readdirSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {reviewedText} from '../integrations/existing-item.mjs';
import {assessRun} from '../execution-core/index.mjs';
import {effectiveEnvironment} from '../execution-core/inputs.mjs';
import {buildRequest} from '../api/definition.mjs';
import {fingerprint, digest, requireThat} from '../execution-core/data.mjs';
import {timestampedReportDirectory} from '../reporting/directories.mjs';
import {renderExecutionHtml, executionCaseExplanation} from './report-html.mjs';
import {outcome} from '../reporting/case-view.mjs';
import {bugHistoryKey, bugTargetKey, EXECUTION_DOCUMENT, readExecution, validateCapture, loadFreeze, readBounded, ownedFile, listRunRecords, readOptional, writeJson} from './storage.mjs';
import {verifyBug, verificationText} from './bug-verification.mjs';
import {scopedReadiness} from './refinement.mjs';
import {caseNotes} from '../reporting/case-notes.mjs';
import {restoreRun, deleteLogin} from './host.mjs';
import {aggregateSourceConditions, ASSERTION_BYTES, compareRead, matchingRead, coverageAllows} from './verdicts.mjs';
import {readApiDiscoverySummary} from '../browser/api-capture.mjs';
import {readDbDiscoverySummary} from '../database/discovery.mjs';
import {dbDiscoveryLines} from '../reporting/text.mjs';

export const markdownText = value => String(value).replace(/\r?\n/g, ' ').replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, '\\$&');
export function diagnosticSignature(text, {bindings = {}, values = []} = {}) {
  const replacements = new Map();
  const add = (value, placeholder) => {if (typeof value === 'string' && value.trim()) for (const form of [value, encodeURIComponent(value)]) if (!replacements.has(form)) replacements.set(form, placeholder);};
  for (const value of Object.values(bindings)) add(value, '<parameter>');
  for (const value of values) add(value, '<value>');
  let signature = String(text).replace(/https?:\/\/[^/\s<>"']+/g, '<origin>');
  if (replacements.size) {
    const alternatives = [...replacements.keys()].sort((a, b) => b.length - a.length).map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    signature = signature.replace(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}_])`, 'gu'), value => replacements.get(value));
  }
  return signature.replace(/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}/gi, '<id>').replace(/\b\d+\b/g, '#');
}
export function readVerifiedEvidence(roots, record) {
  const handle = openSync(join(roots.runRoot, record.path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(handle); requireThat(stat.isFile() && stat.size === record.bytes, 'Registered evidence changed during reading.');
    const bytes = Buffer.alloc(record.bytes + 1); let length = 0, count;
    while (length < bytes.length && (count = readSync(handle, bytes, length, bytes.length - length, length)) > 0) length += count;
    requireThat(length === record.bytes && fstatSync(handle).size === record.bytes && digest(bytes.subarray(0, length)) === record.sha256, 'Registered evidence changed during reading.'); return bytes.subarray(0, length);
  } finally {closeSync(handle);}
}

/** Bring only bounded, sanitized scalar check results into an automatic bug draft. */
export function executionBugObservation(view, defect) {
  const values = new Set();
  const family = defect.occurrences.find(occurrence => occurrence.runId === defect.runId && occurrence.scenarioId === defect.scenarioId)?.family;
  if (!['api', 'database'].includes(family)) return '';
  const scenario = view.source.scenarios.find(item => item.id === defect.scenarioId);
  const expected = scenario.expectations.find(item => item.step === defect.sourceStep && item.expected === defect.expectedIndex);
  for (const occurrence of defect.occurrences) {
    if (occurrence.status !== 'FAIL' || occurrence.scenarioId !== defect.scenarioId || occurrence.family !== family) continue;
    const run = view.runs.find(item => item.runId === occurrence.runId && item.state === 'ASSESSED');
    const condition = run.conditions.find(item => item.key === expected?.key && item.index === defect.conditionIndex);
    if (!condition) continue;
    for (const record of run.result.evidence) {
      if (record.kind !== 'assertion' || !record.sanitized || record.bytes > ASSERTION_BYTES || !occurrence.evidenceIds.includes(record.id)) continue;
      const {check, actual, passed} = JSON.parse(readVerifiedEvidence(run.roots, record).toString('utf8'));
      if (check === condition.id && passed === false && (Number.isFinite(actual) || typeof actual === 'boolean')) values.add(String(actual));
      if (values.size > 3) return '';
    }
  }
  if (values.size === 1) return `The failing check returned ${[...values][0]}.`;
  return values.size ? `Recorded values for the failing check were ${[...values].join(', ')}.` : '';
}

export function defectFingerprint(source, item) {
  const canonical = {v: 1, org: source.organizationUrl, project: source.project, caseId: item.caseId, kind: item.kind, sourceStep: item.sourceStep,
    ...(source.provider ? {provider: source.provider, sourceIdentity: Object.fromEntries(['kind', 'siteUrl', 'project', 'projectId', 'testManagement', 'path', 'sourceId'].filter(key => source.scope?.[key] !== undefined).map(key => [key, source.scope[key]]))} : {}),
    ...(item.kind === 'expectation' ? {expectedIndex: item.expectedIndex, conditionIndex: item.conditionIndex, conditionTemplate: item.conditionTemplate} : {signature: item.signature})};
  return `harness-defect-${fingerprint(canonical).slice(0, 12)}`;
}
function conditionRecords(result, roots, scenario, verification) {
  const conditions = [], diagnostics = [], parsed = new Map();
  // A single verified byte buffer supplies both comparisons and diagnostics.
  const read = record => {if (!parsed.has(record.id)) parsed.set(record.id, JSON.parse(readVerifiedEvidence(roots, record).toString('utf8'))); return parsed.get(record.id);};
  for (const step of scenario.steps) for (const contract of step.contracts) {
    const attempts = result.scenarios[0].attempts.filter(attempt => attempt.identity.invocationId === step.id);
    const pairs = attempts.map(attempt => ({attempt, assertion: attempt.assertions.find(item => item.id === contract.id)})).filter(pair => pair.assertion);
    const pair = pairs.find(pair => pair.assertion.status === 'FAIL' && pair.assertion.reliable) ?? pairs.at(-1);
    let provenance = null, method = 'unresolved', scalar;
    if (pair) {
      if (step.family !== 'browser' && ['PASS', 'FAIL'].includes(pair.assertion.status)) {
        method = 'checked';
        if (verification) {
          const proof = result.evidence.find(e => e.kind === 'assertion' && e.bytes <= ASSERTION_BYTES && pair.assertion.evidenceIds.includes(e.id));
          if (proof) {
            const {check, actual} = read(proof);
            requireThat(check === contract.id, 'Assertion belongs to another check.');
            if (Number.isFinite(actual) || typeof actual === 'boolean') scalar = actual;
          }
        }
      }
      for (const evidenceId of step.family === 'browser' ? pair.assertion.evidenceIds : []) {
        const record = result.evidence.find(item => item.id === evidenceId && item.kind === 'assertion'); if (!record) continue;
        requireThat(record.bytes <= ASSERTION_BYTES, 'Assertion evidence exceeds its bound.');
        const value = read(record);
        if (['execute-assertion/1', 'execute-assertion/2'].includes(value.schema)) {
          requireThat(fingerprint(value.contract) === fingerprint(contract), 'Assertion contract differs from frozen source.'); provenance = value; method = value.method;
          if (value.schema === 'execute-assertion/2') for (const comparison of value.results) {
            if (comparison.method === 'checked') requireThat(comparison.read?.artifactId && comparison.read.digest, 'Checked browser evidence has no verified read provenance.');
            if (!comparison.read?.artifactId) continue;
            const artifact = result.evidence.find(item => item.id === comparison.read.artifactId);
            requireThat(artifact?.kind === 'observation' && pair.attempt.evidenceIds.includes(artifact.id), 'Read artifact is not associated with its assertion attempt.');
            const observed = read(artifact);
            requireThat(fingerprint(observed) === comparison.read.digest && observed.readKind === comparison.read.kind && fingerprint(observed.subject) === fingerprint(comparison.read.subject), 'Read provenance changed.');
            const observedRead = {...comparison.read, value: observed.actual, coverage: observed.coverage};
            const passed = compareRead(contract.condition, observedRead, comparison.supplied, comparison.exact);
            requireThat(comparison.matching === matchingRead(contract.condition, observedRead, comparison.expected, comparison.supplied, comparison.exact), 'Comparison binding changed.');
            requireThat(comparison.status === (coverageAllows(contract.condition, observedRead, passed) ? passed ? 'PASS' : 'FAIL' : 'INDETERMINATE'), 'Comparison differs from verified read.');
          }
        }
      }
    }
    conditions.push({stepId: step.id, family: step.family, legacy: provenance?.schema === 'execute-assertion/1', ...contract, status: pair?.assertion.status ?? 'NOT_EVALUATED', method, provenance,
      ...(verification && step.family === 'api' && step.operation.definition.checks.some(c => c.id === contract.id && c.select.from === 'status') ? {httpStatus: true} : {}),
      ...(scalar === undefined ? {} : {scalar}), evidenceIds: pair?.assertion.evidenceIds ?? []});
  }
  for (const record of result.evidence.filter(item => item.kind === 'observation' && item.bytes <= 256 * 1024)) {
    let value; try {value = read(record);} catch (error) {if (error instanceof SyntaxError) continue; throw error;}
    if (Array.isArray(value.diagnostics)) {
      const step = scenario.steps.find(item => item.id === record.identity.invocationId), assertions = result.evidence.filter(item => item.kind === 'assertion' && item.identity.attemptId === record.identity.attemptId).map(read);
      const legacy = step?.family === 'browser' && (!assertions.length || assertions.some(item => item.schema !== 'execute-assertion/2'));
      diagnostics.push({stepId: record.identity.invocationId, evidenceId: record.id, entries: value.diagnostics, family: step?.family ?? null, legacy});
    }
  }
  return {conditions, diagnostics};
}
// Only concrete business inputs distinguish writes. Header values, unused
// bindings, variant labels and deployment attribution cannot establish isolation.
function mutationKey({freeze, source}, index, step) {
  const {family, target, operation} = step, {request, sql, intent} = operation.definition;
  const destinations = freeze.environment.targets, inputs = new Map();
  for (const binding of step.inputs ?? []) {
    const [kind, name] = binding.source.split(':');
    if (kind === 'parameter') inputs.set(binding.name, source.scenarios[index].bindings[name]);
    if (kind === 'reference') inputs.set(binding.name, freeze.referenceValues[name].value);
  }
  if (family === 'api') {
    try {
      const {method, url, body} = buildRequest(destinations.api[target], {...request, headers: {}}, inputs);
      url.searchParams.sort();
      const payload = !body ? null : request.form ? Object.fromEntries(new URLSearchParams(body.toString())) : JSON.parse(body);
      return fingerprint({method, url: url.href, payload});
    } catch {return null;} // A protected or runtime-only value cannot prove separation.
  }
  if (family === 'database') return fingerprint({family, destination: destinations.databases[target], sql, inputs: Object.fromEntries(inputs)});
  return fingerprint({family, destination: destinations.browser[target].origins, intent, inputs: Object.fromEntries(inputs)});
}

// Apply the same rule to this execution (including sibling variants) and older
// captures. Missing assessments cannot establish that a write was never sent.
function recordWrites(view, writes) {
  view.freeze?.scenarios.forEach((scenario, index) => {
    const runs = view.runs.filter(run => run.scenarioId === scenario.id);
    const missing = view.execution.runs.some(r => r.scenarioId === scenario.id && !runs.some(run => run.runId === r.runId));
    for (const step of scenario.steps) {
      if (step.capability === 'reads') continue;
      const possible = runs.some(run => run.state !== 'START_FAILED' && (!run.result ||
        run.result.scenarios[0].attempts.some(a => a.identity.invocationId === step.id &&
          (a.effect.certainty === 'confirmed' || a.effect.certainty === 'uncertain' && a.reconciliation?.kind !== 'confirmed-no-effect'))));
      if (missing || possible) writes.add(mutationKey(view, index, step));
    }
  });
}

function withFreeze(capture) {
  if (capture.execution.freezeFingerprint) {
    const loaded = loadFreeze(capture);
    if (capture.source.scope.kind === 'bug') requireThat(loaded.freeze.environmentFingerprint === capture.source.scope.environmentFingerprint,
      'Frozen environment differs from the captured defect.');
    return loaded;
  }
  requireThat(!capture.execution.runs.length, 'Unfrozen execution cannot contain run history.');
  return {...capture, freeze: null};
}

// Passes and exposure limits follow the original behavior. Confirmed recurrences
// affect closure across all variants of the same defect and verified deployment.
function priorBugEvidence(roots, loaded) {
  const {execution, source: {scope}} = loaded;
  const behavior = ({actions, expected, symptom, conditions}) => fingerprint({actions, expected, symptom, conditions});
  const target = bugTargetKey(scope), candidate = bugHistoryKey(scope), keys = scope.variants.map(behavior);
  const checkEffects = loaded.freeze?.scenarios.some(s => s.steps.some(step => step.capability !== 'reads'));
  const writes = new Set();
  if (checkEffects) recordWrites(loaded, writes);
  const prior = {integrity: false, otherRecurrences: [], variants: keys.map(() => ({attempts: []}))};
  const records = new Map();
  for (const entry of readdirSync(dirname(loaded.directory), {withFileTypes: true})) {
    if (!entry.isDirectory() || !/^execute-[a-f0-9-]{36}$/.test(entry.name) || entry.name === execution.id) continue;
    const record = readOptional(ownedFile(roots, entry.name, 'execution.json'));
    // Explicit null marks a non-defect capture. Older records omit the key
    // and still need source inspection, as do damaged or conflicting records.
    if (record?.version === 1 && record.id === entry.name) {
      if (record.bugTargetKey === null && !Object.hasOwn(record, 'bugHistoryKey')) continue;
      if (/^[a-f0-9]{64}$/.test(record.bugTargetKey) && record.bugTargetKey !== target && record.bugHistoryKey !== candidate) continue;
    }
    records.set(entry.name, record);
  }
  const ancestors = new Set([execution.id]);
  let parent = execution.parentExecutionId;
  while (parent) {
    requireThat(ancestors.size <= 100 && !ancestors.has(parent), 'Invalid defect execution ancestry.');
    ancestors.add(parent);
    const saved = records.get(parent);
    requireThat(saved?.sourceFingerprint === execution.sourceFingerprint, 'Prior verification has a different scope.');
    parent = saved.parentExecutionId;
  }
  const ordered = [...records].sort(([a, left], [b, right]) => left?.createdAt - right?.createdAt || a.localeCompare(b));
  let currentEnvironment;
  for (const [id, record] of ordered) {
    const path = ownedFile(roots, id, 'source.json'), source = readOptional(path, EXECUTION_DOCUMENT.maximum);
    if (source?.scope?.kind !== 'bug' || bugTargetKey(source.scope) !== target) {
      if (record?.bugTargetKey === target || record?.bugHistoryKey === candidate || ancestors.has(id)) prior.integrity = true;
      continue;
    }
    let capture, comparable;
    try {
      const validated = validateCapture(dirname(path), id, record, source);
      const sameDeployment = source.scope.deploymentProof === scope.deploymentProof && source.scope.environment === scope.environment;
      if (!sameDeployment && !checkEffects) continue;
      capture = withFreeze(validated);
      comparable = sameDeployment && source.scope.environmentFingerprint === scope.environmentFingerprint;
      // Exact capture hashes protect the freeze. For history, compare the settings
      // the runtime actually used, including defaults in older frozen executions.
      if (sameDeployment && !comparable && loaded.freeze && capture.freeze) {
        currentEnvironment ??= fingerprint(effectiveEnvironment(loaded.freeze.environment));
        comparable = currentEnvironment === fingerprint(effectiveEnvironment(capture.freeze.environment));
      }
    } catch {prior.integrity = true; continue;}
    const indices = source.scope.variants.map(v => comparable ? keys.indexOf(behavior(v)) : -1);
    const candidateHistory = Boolean(comparable && scope.candidate && capture.freeze);
    const review = candidateHistory || indices.some(i => i >= 0);
    if (!review && !(checkEffects && capture.freeze)) continue;
    const other = assessCapture(roots, capture);
    if (checkEffects) recordWrites(other, writes);
    if (!review) continue;
    const result = verifyBug(roots, other);
    prior.integrity ||= result.integrity;
    indices.forEach((index, i) => {
      const variant = result.variants[i];
      if (index >= 0) {
        if (result.sample) prior.variants[index].sampleRequired = true;
        prior.variants[index].attempts.push(...variant.history);
      } else if (candidateHistory && !result.integrity) {
        for (const attempt of variant.attempts) {
          if (attempt.finding !== 'present') continue;
          const [check] = attempt.reviewedChecks;
          prior.otherRecurrences.push({executionId: id, source: result.source, variantId: variant.id,
            conditions: variant.conditions, symptom: variant.symptom, runId: attempt.runId, proof: attempt.proof,
            check, evidence: attempt.checks.find(c => c.id === check).evidence});
        }
      }
    });
  }
  if (writes.size) loaded.freeze.scenarios.forEach((scenario, index) => {
    prior.variants[index].priorMutation = scenario.steps.some(step => {
      if (step.capability === 'reads') return false;
      const key = mutationKey(loaded, index, step);
      return key === null || writes.has(null) || writes.has(key);
    });
  });
  return prior;
}

/** Always re-create and reassess. result.json is deliberately never consulted. */
export function collectExecution(roots, executionId, {notes} = {}) {
  const view = assessCapture(roots, withFreeze(readExecution(roots, executionId)), notes);
  if (view.source.scope.kind === 'bug') view.prior = priorBugEvidence(roots, view);
  return view;
}

function assessCapture(roots, loaded, notes) {
  const executionId = loaded.execution.id, runs = [];
  for (const snapshot of loaded.freeze ? listRunRecords(roots, executionId) : []) {
    const runRoots = {...roots, runRoot: ownedFile(roots, executionId, snapshot.runId)}, observationsFile = join(runRoots.runRoot, 'observations.json');
    let row = {runId: snapshot.runId, scenarioId: snapshot.scenarioId, startedAt: snapshot.input.startedAt, explicitRerun: snapshot.explicitRerun, state: existsSync(runRoots.runRoot) ? 'INTERRUPTED' : 'NOT_RUN'};
    try {
      const run = restoreRun(snapshot, loaded);
      const recorded = loaded.execution.runs.find(r => r.runId === snapshot.runId);
      if (loaded.source.scope.kind === 'bug' && recorded?.state === 'START_FAILED') {
        requireThat(recorded.startupRecovered === snapshot.inputFingerprint && !existsSync(observationsFile),
          'Failed host startup lacks proof of recovery.');
        row.state = 'START_FAILED';
      } else if (existsSync(observationsFile)) {
        const result = assessRun(run, runRoots, readBounded(observationsFile, 8 * 1024 * 1024)), scenario = loaded.freeze.scenarios.find(item => item.id === snapshot.scenarioId);
        row = {...row, state: 'ASSESSED', result, roots: runRoots, ...conditionRecords(result, runRoots, scenario, loaded.source.scope.kind === 'bug')};
      }
    } catch {row = {...row, state: 'INTEGRITY_FAILURE', reason: 'INTEGRITY FAILURE (no verdict)'};}
    runs.push(row);
  }
  const runOrder = new Map(loaded.execution.runs.map((run, index) => [run.runId, index]));
  runs.sort((left, right) => (runOrder.get(left.runId) ?? -1) - (runOrder.get(right.runId) ?? -1));
  const covered = runs.filter(run => run.state === 'ASSESSED').map(run => run.scenarioId);
  const bug = loaded.source.scope.kind === 'bug';
  if (bug && notes === undefined) {
    const saved = readOptional(ownedFile(roots, executionId, 'verification/blockers.json'));
    if (saved) notes = {...saved, cases: saved.cases.filter(row => !covered.includes(row.scenarioId))};
  }
  const blockers = caseNotes(loaded.source, notes, covered);
  if (bug) for (const note of blockers.values()) {
    reviewedText(note.reason);
    if (note.nextAction !== undefined) reviewedText(note.nextAction);
  }
  const scenarios = loaded.source.scenarios.map(source => {
    const history = runs.filter(run => run.scenarioId === source.id), valid = history.filter(run => run.state === 'ASSESSED'), latest = history.at(-1), chosen = valid.at(-1);
    const replacement = [...valid].reverse().find(run => run.explicitRerun), unresolvedIntegrity = history.filter(run => run.state === 'INTEGRITY_FAILURE' && (!replacement || history.indexOf(run) >= history.indexOf(replacement)));
    const readiness = loaded.freeze && !history.length ? scopedReadiness(roots, loaded.freeze, source.id) : null;
    const note = blockers.get(source.id);
    const reason = note?.reason ?? (readiness && !readiness.ready ? `Required environment references are unavailable: ${readiness.missing.join(', ')}.` : latest?.state === 'INTERRUPTED' ? 'Execution was interrupted before a final assessment was recorded.' : !loaded.freeze ? 'Source refinement has not been frozen; execution has not started.' : undefined);
    const status = unresolvedIntegrity.length ? null : valid.some(run => run.result.status === 'FAIL') ? 'FAIL' : latest?.state === 'ASSESSED' ? latest.result.status : latest?.state === 'INTERRUPTED' || note || readiness && !readiness.ready ? 'BLOCKED' : null;
    return {id: source.id, caseId: source.caseId, iteration: source.iteration, title: source.title, status, state: unresolvedIntegrity.length ? 'INTEGRITY_FAILURE' : latest?.state ?? 'NOT_RUN', selectedRunId: chosen?.runId ?? null,
      ...(reason ? {reason, stage: note?.stage ?? (!loaded.freeze ? 'REFINE' : readiness && !readiness.ready ? 'PREPARE' : 'EXECUTE'), nextAction: note?.nextAction ?? (!loaded.freeze ? 'Complete source refinement and freeze before execution.' : readiness && !readiness.ready ? 'Configure the named environment references, then start the case.' : 'Resume or reassess the interrupted case.'), ...(note ? {declaredBlocker: true} : {})} : {}),
      history: history.map(run => ({runId: run.runId, state: run.state, verdict: run.result?.status ?? null, supersededIntegrity: run.state === 'INTEGRITY_FAILURE' && !unresolvedIntegrity.includes(run)})),
      methods: chosen ? Object.fromEntries(['checked', 'observed', 'mixed', 'unresolved'].map(method => [method, aggregateSourceConditions(chosen.conditions).filter(expectation => expectation.method === method).length])) : {checked: 0, observed: 0, mixed: 0, unresolved: 0}};
  });
  const revisionFile = ownedFile(roots, executionId, 'delivery/revisions.json'), revisionCheck = existsSync(revisionFile) ? readBounded(revisionFile) : null;
  if (revisionCheck) requireThat(revisionCheck.version === 1 && revisionCheck.sourceFingerprint === loaded.execution.sourceFingerprint && typeof revisionCheck.checkedAt === 'string' && Number.isFinite(Date.parse(revisionCheck.checkedAt)) && Array.isArray(revisionCheck.revisions), 'Revision receipt differs from captured execution.');
  return {...loaded, runs, scenarios, revisionCheck, integrityFailures: scenarios.filter(scenario => scenario.state === 'INTEGRITY_FAILURE').map(scenario => scenario.id)};
}
export function executionDefects(view) {
  const groups = new Map();
  for (const row of view.runs.filter(run => run.state === 'ASSESSED')) {
    const source = view.source.scenarios.find(scenario => scenario.id === row.scenarioId), scenario = view.freeze.scenarios.find(item => item.id === source.id);
    for (const condition of row.conditions.filter(item => ['FAIL', 'INDETERMINATE'].includes(item.status))) {
      const expected = source.expectations.find(item => item.key === condition.key), item = {kind: 'expectation', caseId: source.caseId, sourceStep: expected.step, expectedIndex: expected.expected,
        conditionIndex: condition.index, conditionTemplate: expected.template, title: `${source.title}: ${condition.condition.text}`, status: condition.status,
        evidenceIds: condition.evidenceIds, runId: row.runId, scenarioId: source.id, stepId: condition.stepId, method: condition.method};
      const fp = defectFingerprint(view.source, item), group = groups.get(fp) ?? {fingerprint: fp, ...item, occurrences: []}; group.occurrences.push({runId: row.runId, scenarioId: source.id, status: item.status, evidenceIds: item.evidenceIds, legacy: condition.legacy, family: condition.family, method: condition.method}); groups.set(fp, group);
    }
    for (const diagnostic of row.diagnostics) for (const entry of diagnostic.entries.filter(entry => !entry.notice && (entry.detail || entry.path))) {
      const step = scenario.steps.find(step => step.id === diagnostic.stepId), values = row.result.scenarios[0].attempts.flatMap(attempt => [...attempt.inputs, ...attempt.outputs].filter(value => value.sensitivity === 'public').map(value => value.value));
      const signature = diagnosticSignature(entry.path ?? entry.detail, {bindings: source.bindings, values});
      const item = {kind: 'diagnostic', caseId: source.caseId, sourceStep: step?.sourceSteps[0] ?? 0, signature, title: `${source.title}: ${entry.kind} diagnostic`, status: 'DIAGNOSTIC', method: 'diagnostic', runId: row.runId, scenarioId: source.id, stepId: diagnostic.stepId, evidenceIds: [diagnostic.evidenceId]};
      const fp = defectFingerprint(view.source, item), group = groups.get(fp) ?? {fingerprint: fp, ...item, occurrences: []}; group.occurrences.push({runId: row.runId, scenarioId: source.id, status: item.status, evidenceIds: item.evidenceIds, legacy: diagnostic.legacy, family: diagnostic.family}); groups.set(fp, group);
    }
  }
  return [...groups.values()];
}
export function legacyCase(view, caseId) {
  return view.scenarios.filter(item => item.caseId === caseId).some(scenario => view.runs.some(run => run.scenarioId === scenario.id && run.state === 'ASSESSED'
    && (run.runId === scenario.selectedRunId || run.result.status === 'FAIL') && run.conditions.some(item => item.family === 'browser' && item.legacy)));
}
export function deliverableDefects(view, include = '') {
  const selected = new Set(include ? include.split(',') : []), skipped = [], defects = [];
  requireThat([...selected].every(item => ['needs-review', 'diagnostics'].includes(item)), 'Include supports needs-review,diagnostics.');
  for (const defect of executionDefects(view)) {
    const occurrences = defect.occurrences.filter(item => !item.legacy && (item.status === 'FAIL' && ['checked', 'observed', 'mixed'].includes(item.method ?? defect.method)
      || item.status === 'INDETERMINATE' && selected.has('needs-review') || item.status === 'DIAGNOSTIC' && selected.has('diagnostics')));
    if (occurrences.length) defects.push({...defect, status: occurrences.some(item => item.status === 'FAIL') ? 'FAIL' : defect.status, occurrences});
    else skipped.push({fingerprint: defect.fingerprint, reason: defect.occurrences.some(item => item.legacy) ? 'legacy-evidence' : 'not-selected'});
  }
  return {defects, skipped};
}
function reportDeliveries(roots, executionId, decision) {
  const saved = readOptional(ownedFile(roots, executionId, 'verification/deliveries.json'));
  const legacy = readOptional(ownedFile(roots, executionId, 'verification/delivery-' + decision + '.json'));
  if (!saved) return legacy;
  const batches = legacy && !saved.batches.some(row => row.approved === legacy.approved) ? [legacy, ...saved.batches] : saved.batches;
  const latest = batches.at(-1), receipts = new Set(), effects = [];
  for (const batch of batches) for (const effect of batch.effects) {
    if (batch !== latest && effect.status !== 'verified') continue;
    if (effect.receipt && receipts.has(effect.receipt)) continue;
    receipts.add(effect.receipt);
    effects.push(effect);
  }
  return {...latest, batches, effects};
}

export function writeExecutionReport(roots, executionId, {keepLogin = false, notes} = {}) {
  const view = collectExecution(roots, executionId, {notes}), defects = executionDefects(view), {directory: path, path: output} = timestampedReportDirectory(roots, {parent: 'reports/harness', prefix: 'execution-'}), artifacts = [];
  const verification = view.source.scope.kind === 'bug' ? verifyBug(roots, view) : null;
  if (verification && notes) writeJson(ownedFile(roots, executionId, 'verification/blockers.json'), notes);
  const delivery = verification && reportDeliveries(roots, executionId, verification.decision);
  const details = verification ? {verification, delivery, verificationSummary: verificationText(verification) + '\nDelivery — ' + (delivery ? delivery.effects.map(e => e.operation + ' ' + e.status).join(', ') : 'local only')} : {};
  const apiDiscoveries = view.runs.filter(row => row.roots).map(row => readApiDiscoverySummary(roots, row.roots.runRoot, row.runId)).filter(row => row.candidates.length || row.gaps.length);
  const dbDiscoveries = readDbDiscoverySummary(roots, {runIds: view.runs.map(row => row.runId).filter(Boolean), scenarioIds: view.scenarios.map(row => row.id)});
  const write = (name, body) => {writeFileSync(join(output, name), body, {flag: 'wx', mode: 0o600, flush: true}); artifacts.push({path: name, sha256: digest(body), bytes: Buffer.byteLength(body)});};
  write('defects.json', JSON.stringify(defects, null, 2) + '\n');
  write('defects.md', `# Defect list\n\n${defects.map(item => `- ${markdownText(item.title)} (${item.occurrences.length} occurrence(s))`).join('\n') || 'No findings recorded.'}\n`);
  let imageBytes = 0;
  const screenshots = new Map(), imageData = new Map(), assertionEvidence = new Map();
  for (const row of view.runs.filter(run => run.state === 'ASSESSED')) {
    const records = new Map(row.result.evidence.map(record => [record.id, record]));
    // API/DB proofs are already redacted by their runtime. Read registered bytes,
    // not claimed result values, and keep this presentation separate from verdicts.
    for (const condition of row.conditions.filter(item => !item.provenance)) for (const id of condition.evidenceIds) {
      const record = records.get(id), key = `${row.runId}:${id}`;
      if (record?.kind === 'assertion' && !assertionEvidence.has(key)) assertionEvidence.set(key, JSON.parse(readVerifiedEvidence(row.roots, record).toString('utf8')));
    }
    if (!['FAIL', 'NEEDS_REVIEW'].includes(row.result.status)) continue;
    const images = [];
    for (const record of row.result.evidence.filter(record => record.kind === 'screenshot')) {
      if (record.bytes > 2 * 1024 * 1024 || !imageData.has(record.sha256) && imageBytes + record.bytes > 20 * 1024 * 1024) continue;
      const bytes = readVerifiedEvidence(row.roots, record), png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
      if (!png && !jpeg) continue;
      if (!imageData.has(record.sha256)) {imageData.set(record.sha256, `data:image/${png ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`); imageBytes += bytes.length;}
      images.push({id: record.id, src: imageData.get(record.sha256)});
    }
    screenshots.set(row.runId, images);
  }
  const summary = `# ${markdownText(view.source.title)}\n\n${view.scenarios.map(row => {const explanation = executionCaseExplanation(row, view.runs.filter(run => run.scenarioId === row.id), assertionEvidence); return `## Case ${markdownText(row.caseId ?? row.id)}: ${markdownText(row.title)}\n\nStatus: ${markdownText(outcome(row.status ?? row.state).label)}\n\n${explanation.reason ? `Reason: ${markdownText(explanation.reason)}\n\n` : ''}${explanation.nextAction ? `Next action: ${markdownText(explanation.nextAction)}\n\n` : ''}`;}).join('')}`;
  const discoveryLines = dbDiscoveryLines(dbDiscoveries);
  write('summary.md', (verification ? '# Defect verification\n\n' + markdownText(details.verificationSummary) + '\n\n' : '') + summary + (discoveryLines.length ? `\n## Database query knowledge\n\n${discoveryLines.map(markdownText).join('\n\n')}\n` : ''));
  if (apiDiscoveries.length) write('api-discovery.json', JSON.stringify(apiDiscoveries, null, 2) + '\n');
  if (discoveryLines.length) write('db-discovery.json', JSON.stringify(dbDiscoveries, null, 2) + '\n');
  write('index.html', renderExecutionHtml({...view, ...details, dbDiscoveries}, {defectCount: defects.length, screenshots, assertionEvidence}));
  const manifest = {...details, version: 1, status: 'WRITTEN', executionId, sourceFingerprint: view.execution.sourceFingerprint, freezeFingerprint: view.execution.freezeFingerprint, revisionCheck: view.revisionCheck, scenarios: view.scenarios, defects: defects.length, artifacts};
  writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx', mode: 0o600, flush: true});
  if (!keepLogin) deleteLogin(roots, executionId); return {...details, status: 'WRITTEN', executionId, directory: path, html: `${path}/index.html`, scenarios: view.scenarios, defects: defects.length, ...(apiDiscoveries.length ? {apiDiscoveries} : {}), ...(discoveryLines.length ? {dbDiscoveries} : {})};
}
