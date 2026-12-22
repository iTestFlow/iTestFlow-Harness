import {consumerPath} from '../consumer-paths.mjs';
import {loadEnvironment} from '../project-config.mjs';
import {createTrackerClient} from '../integrations/selection.mjs';
import {checkItemKey, itemProvider, readExistingItem, reviewedText, supportingDetails} from '../integrations/existing-item.mjs';
import {data, fingerprint, id, keys, requireThat, unique} from '../execution-core/data.mjs';
import {ownedFile, readBounded, readExecution, readFrozen, writeJson} from './storage.mjs';
import {prepareCapturedExecution} from './prepare.mjs';
import {prepareNeutralSource} from './source.mjs';

function tracker(roots, key, options, dependencies) {
  const client = createTrackerClient(roots, {...dependencies, provider: options.provider});
  requireThat(!options.provider || options.provider === itemProvider(client), 'Requested provider differs from selected client.');
  checkItemKey(client, key);
  return client;
}
const capturePath = (roots, capture) => ownedFile(roots, 'bug-' + capture, 'intake.json');
export async function inspectBug(roots, key, options, details, dependencies) {
  keys(details, ['comments', 'attachments', 'links'], 'supporting detail selection');
  const environment = loadEnvironment(roots, options.environment);
  const client = tracker(roots, key, options, dependencies);
  const current = await readExistingItem(client, key, {links: Boolean(details.links || details.attachments?.length)});
  const support = await supportingDetails(client, current, details);
  const intake = {item: current.item, support, environment: environment.name, environmentFingerprint: fingerprint(environment)};
  const capture = fingerprint(intake);
  writeJson(capturePath(roots, capture), intake);
  return {capture, ...intake};
}

const dimensions = ['role', 'data', 'configuration', 'prerequisites'];
function checksAt(variant, position) {
  const checks = variant.checks.filter(check => check.position === position).map(check => check.expected);
  if (position === variant.actions.length) checks.push(variant.expected ?? 'Accepted expectation unknown');
  return checks;
}
function compareCase(roots, variant, {environment, environmentFingerprint}) {
  const ref = variant.reuse;
  keys(ref, ['executionId', 'scenarioId', 'steps', 'revision', 'conditions'], 'case selection');
  const {source, execution} = readExecution(roots, ref.executionId);
  const scenario = source.scenarios.find(row => row.id === ref.scenarioId);
  requireThat(scenario && source.scope.kind !== 'bug', 'Select a captured case scenario.');
  const selected = source.cases.find(row => row.id === scenario.caseId);
  requireThat(Array.isArray(ref.steps) && ref.steps.length && ref.steps.length <= variant.actions.length, 'Select exact case positions.');
  const seen = new Set(), matched = [], excluded = [];
  const saved = execution.freezeFingerprint ? readFrozen(roots, ref.executionId).freeze : null;
  const frozen = saved?.scenarios.find(row => row.id === scenario.id);
  const versionMatches = saved?.environmentFingerprint === environmentFingerprint && frozen && Object.entries(scenario.bindings).every(([name, value]) =>
    Object.hasOwn(variant.conditions, name) && variant.conditions[name] === value) &&
    ref.revision === (selected.rev ?? selected.revision ?? selected.contentSha256) &&
    fingerprint(ref.conditions ?? null) === fingerprint({...variant.conditions, environment});
  for (const {step, position} of ref.steps) {
    requireThat(Number.isInteger(step) && Number.isInteger(position) && position > 0 && position <= variant.actions.length && !seen.has(position), 'Invalid original step selection.');
    seen.add(position);
    const original = scenario.steps.find(row => row.position === step);
    const checks = checksAt(variant, position);
    const executable = frozen?.steps.filter(s => s.sourceSteps.includes(step)) ?? [];
    const contracts = executable.flatMap(s => s.contracts);
    const covered = scenario.expectations.filter(e => e.step === step).every(e =>
      !e.synthetic && contracts.some(c => c.key === e.key) &&
      contracts.filter(c => c.key === e.key).every(c => !c.synthetic && !c.condition.ambiguous && !c.condition.precondition));
    const bindingsMatch = executable.every(s => (!s.login || s.login.user === variant.conditions.role) &&
      (s.inputs ?? []).every(input => input.source.startsWith('parameter:') && Object.hasOwn(scenario.bindings, input.source.slice(10))));
    const matches = versionMatches && executable.length && bindingsMatch && covered && original?.action === variant.actions[position - 1] &&
      !scenario.needsBinding.length && fingerprint(original.expected) === fingerprint(checks);
    const stepId = selected.stepIds?.[step - 1 - (selected.setupSteps ?? 0)] ?? step;
    (matches ? matched : excluded).push({step, stepId, position});
    if (matches) {
      variant.actions[position - 1] = original.action;
      if (position === variant.actions.length && variant.expected) variant.expected = original.expected.at(-1);
    }
  }
  return {executionId: execution.id, sourceFingerprint: execution.sourceFingerprint, provider: source.provider ?? 'ado', caseId: scenario.caseId,
    revision: selected.rev ?? selected.revision ?? selected.contentSha256, scenarioId: scenario.id, matched, excluded};
}
function samplePlan(input) {
  if (!input) return null;
  keys(input, ['samples', 'budget', 'controls', 'reset', 'stop', 'justification'], 'intermittent sampling');
  requireThat(Number.isSafeInteger(input.samples) && input.samples >= 2 && Number.isSafeInteger(input.budget) && input.budget >= input.samples && input.budget <= 100, 'Supply a bounded intermittent exposure plan.');
  for (const key of ['controls', 'reset', 'stop', 'justification']) reviewedText(input[key]);
  return input;
}
/** Bind the candidate to a selected release record or to a captured deployment note. */
export function deploymentProof(roots, {item, environment, support}, candidate) {
  if (!candidate) return null;
  const {build, deployment, fix, evidence} = candidate;
  const expected = fingerprint({key: item.target.key, environment, build, deployment, fix, deployed: true});
  if (evidence) {
    requireThat(typeof evidence === 'string' && /^[a-z0-9_.\/-]+\.json$/i.test(evidence) && !evidence.startsWith('/') &&
      !evidence.split('/').some(p => !p || p === '..' || p === 'node_modules' || p === '.git'), 'Select a consumer release record.');
    const record = readBounded(consumerPath(roots, evidence), 16000);
    requireThat(fingerprint(record) === expected, 'Release record does not confirm this correction, build and target.');
    return expected;
  }
  for (const text of [item.values.fix, ...support.notes.map(row => row.text)]) {
    if (!text) continue;
    try {if (fingerprint(data(JSON.parse(text))) === expected) return expected;} catch { /* Prose cannot confirm a deployment. */ }
  }
  throw new Error('Select traceable deployment evidence for this candidate or omit the candidate.');
}
const claims = value => value?.split(/\r?\n/).filter(line => line.trim()) ?? [];

export function coverageGaps(values, variants) {
  const gaps = [];
  for (const [field, name] of [['expected', 'expected'], ['actual', 'symptom']]) {
    for (const [index, claim] of claims(values[field]).entries()) {
      if (!variants.some(v => v[name] === claim || field === 'expected' && v.checks.some(c => c.expected === claim))) {
        gaps.push(`Uncovered ${field} claim ${index + 1} from the original item. Map each claim to its own check.`);
      }
    }
  }
  return gaps;
}

export function bugSource(roots, intake, input = {}) {
  data(input, 256 * 1024);
  keys(input, ['mode', 'candidate', 'variants', 'gaps', 'sample', 'deviations'], 'verification scope');
  const {item, environment} = intake, {values, target} = item;
  const mode = input.mode ?? (input.candidate || values.fix ? 'post-fix' : 'initial');
  requireThat(['initial', 'post-fix'].includes(mode), 'Select initial or post-fix verification.');
  if (input.candidate) {
    keys(input.candidate, ['build', 'deployment', 'fix', 'evidence'], 'fix attribution');
    requireThat(mode === 'post-fix', 'Only post-fix verification can attribute a correction.');
    for (const name of ['build', 'deployment', 'fix']) reviewedText(input.candidate[name]);
  }
  requireThat(input.gaps === undefined || Array.isArray(input.gaps), 'List the remaining gaps.');
  const gaps = [...(input.gaps ?? []), ...item.omitted, ...intake.support.omitted], deviations = input.deviations ?? [];
  for (const list of [gaps, deviations]) {
    requireThat(Array.isArray(list) && list.length <= 100, 'List bounded coverage gaps or deviations.');
    list.forEach(text => reviewedText(text));
  }
  const originals = input.variants ?? [{id: 'original', actions: values.reproSteps?.split(/\n+/).filter(Boolean) ?? [],
    expected: claims(values.expected)[0], symptom: values.actual, source: 'Mapped defect fields'}];
  requireThat(Array.isArray(originals) && originals.length && originals.length <= 50, 'Map the original variants.');
  unique(originals.map(row => row.id), 'variant');
  const variants = originals.map(row => {
    keys(row, ['id', 'actions', 'checks', 'expected', 'symptom', 'source', 'conditions', 'reuse'], 'original condition');
    id(row.id);
    requireThat(Array.isArray(row.actions) && row.actions.length > 0 && row.actions.length <= 100, 'Identify the ordered trigger steps before preparation.');
    row.actions.forEach(action => reviewedText(action));
    keys(row.conditions ?? {}, dimensions, 'condition dimensions');
    const conditions = Object.fromEntries(dimensions.map(name => [name, row.conditions?.[name] ?? values[name] ?? null]));
    for (const value of Object.values(conditions)) if (value !== null) reviewedText(value);
    const checks = row.checks ?? [];
    requireThat(Array.isArray(checks) && checks.length <= 100, 'Supply bounded additional checks.');
    for (const check of checks) {
      keys(check, ['position', 'expected', 'source'], 'additional check');
      requireThat(Number.isInteger(check.position) && check.position > 0 && check.position <= row.actions.length, 'Check must identify an original step.');
      reviewedText(check.expected); reviewedText(check.source);
    }
    const variant = {id: row.id, actions: row.actions, checks, source: reviewedText(row.source), expected: row.expected ? reviewedText(row.expected) : null,
      symptom: row.symptom ? reviewedText(row.symptom) : null, conditions};
    // Keep the original claims independent of the proposed execution. A replacement
    // check must never become proof of coverage just because its own assertion passed.
    const context = [values.description, ...intake.support.notes.map(note => note.text), ...intake.support.files.map(file => file.text)].filter(Boolean);
    const supported = (mapped, claim) => Boolean(claim && (mapped ? claims(mapped).includes(claim) : context.some(text => text.includes(claim))));
    const triggers = values.reproSteps?.split(/\n+/).filter(Boolean);
    variant.mapped = Boolean((triggers ? fingerprint(triggers) === fingerprint(row.actions) : row.actions.every(action => supported(null, action))) &&
      checks.every(check => supported(values.expected, check.expected)) && supported(values.expected, row.expected) && supported(values.actual, row.symptom) &&
      row.expected.trim().toLowerCase() !== row.symptom.trim().toLowerCase() &&
      dimensions.every(name => !values[name] || values[name] === conditions[name]));
    if (!variant.mapped) gaps.push(row.id + ' does not establish the original trigger, conditions and discrepancy.');
    if (row.reuse) variant.reuse = compareCase(roots, {...variant, reuse: row.reuse}, intake);
    return variant;
  });
  unique(variants.map(({actions, expected, symptom, conditions}) => fingerprint({actions, expected, symptom, conditions})), 'original behavior');
  gaps.push(...coverageGaps(values, variants));
  const scope = {kind: 'bug', ...intake, mode, variants, deploymentProof: deploymentProof(roots, intake, input.candidate), candidate: input.candidate ?? null, sample: samplePlan(input.sample), gaps, deviations};
  const title = `${target.key} · ${values.title ?? 'Defect verification'}`;
  const scenarios = variants.map(variant => ({id: variant.id, title: `${title} · ${variant.id}`, steps: variant.actions.map((action, i) =>
    ({action, expected: checksAt(variant, i + 1)}))}));
  const source = prepareNeutralSource({version: 1, id: 'verification', title, scenarios}, scope);
  for (const [i, scenario] of source.scenarios.entries()) if (!variants[i].mapped) for (const check of scenario.expectations) check.synthetic = true;
  return source;
}

export async function prepareBug(roots, key, options, input, dependencies) {
  const environment = loadEnvironment(roots, options.environment);
  let intake;
  if (options.capture) {
    requireThat(/^[a-f0-9]{64}$/.test(options.capture), 'Invalid intake fingerprint.');
    intake = readBounded(capturePath(roots, options.capture));
    const client = tracker(roots, key, options, dependencies), config = client.configuration, target = intake.item.target;
    requireThat(fingerprint(intake) === options.capture && target.key === key && target.provider === itemProvider(client) &&
      target.project === config.project && target.site === (config.siteUrl ?? config.organizationUrl) && intake.environmentFingerprint === fingerprint(environment), 'Captured defect or environment differs.');
  } else {
    const {capture, ...saved} = await inspectBug(roots, key, options, {}, dependencies);
    intake = saved;
  }
  const source = bugSource(roots, intake, input);
  return {...prepareCapturedExecution(roots, source, environment, options), scope: source.scope};
}
