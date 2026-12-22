import {data, fingerprint, keys, requireThat, unique} from '../execution-core/data.mjs';
import {coverageGaps, deploymentProof} from './bug-source.mjs';
import {reviewedText} from '../integrations/existing-item.mjs';
import {ownedFile, readOptional, writeJson} from './storage.mjs';

const advice = {
  Reproduced: 'Record the reproduction and any untested scope.',
  Fixed: 'Consider the permitted resolve or close action if requested.',
  'Still Reproducible': 'Record persistence. Reopen only if applicable and requested.',
  'Partially Fixed': 'Keep open and follow up on the remaining variants.',
  'Not Reproducible': 'Record the tested limits without attributing a fix.',
  Blocked: 'Resolve the recorded obstacle before another safe attempt.',
  Inconclusive: 'Resolve gaps, contradictory evidence or missing proof before deciding.'
};

/** Presence is existential. A correction requires positive coverage of the whole original scope. */
export function classifyBug(scope, variants, integrity, otherRecurrences = []) {
  const clean = variants.filter(v => v.clean);
  const post = scope.mode === 'post-fix', candidate = post && scope.candidate;
  if (integrity) return ['Inconclusive', 'The run history or its supporting evidence failed integrity checks.'];
  if (variants.some(v => v.occurrences) || otherRecurrences.length) {
    if (!post) return ['Reproduced', 'The original symptom occurred under comparable conditions.'];
    if (!candidate) return ['Inconclusive', 'Symptom observed without proof of the candidate deployment.'];
    if (clean.length) return ['Partially Fixed', 'Distinct variants show both correction and persistence on the candidate.'];
    return ['Still Reproducible', 'The original symptom occurred on the verified candidate.'];
  }
  if (variants.some(v => v.blockers.length && !v.clean)) return ['Blocked', 'A required check could not complete.'];
  if (!variants.length || clean.length !== variants.length || scope.gaps.length || scope.deviations.length)
    return ['Inconclusive', 'Missing, conflicting or noncomparable checks prevent confirmation.'];
  return candidate ? ['Fixed', 'Every original check has positive evidence on the verified deployment.']
    : ['Not Reproducible', 'Comparable triggers completed without the symptom. Fix attribution is unavailable.'];
}

function agreesWithMeasurement(condition, text) {
  if (condition.httpStatus) {
    // Strip durations before matching so a latency cannot become a status.
    const message = text.replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|seconds?|milliseconds?)\b/gi, '');
    const status = /\b(?:http(?:\s+status)?|status)(?:\s+code)?(?:\s+is|\s+was|\s+returned)?[\s:=]+([1-5]\d{2})\b/i.exec(message);
    return Boolean(status && Number(status[1]) === condition.scalar && !/\d/.test(message.replace(status[0], '')));
  }
  if (condition.scalar === undefined) return true;
  const values = text.toLowerCase().match(/-?\d+(?:\.\d+)?|\b(?:true|false)\b/g) ?? [];
  return values.length === 1 && values[0] === String(condition.scalar);
}

function inspectAttempt(run, variant, scope, review, trigger) {
  const result = run.result, execution = result?.scenarios[0];
  const proof = fingerprint({run: run.runId, result: result ?? null, state: run.state});
  const replaySafe = run.state === 'START_FAILED' || Boolean(execution?.requiredLifecycleComplete && !execution.attempts.some(a => a.effect.certainty === 'uncertain' && a.reconciliation?.kind !== 'confirmed-no-effect')
    && !(execution.resources ?? []).some(row => ['pending', 'failed', 'conflict'].includes(row.lifecycle?.status)));
  const record = {runId: run.runId, proof, replaySafe, native: result?.status ?? run.state, stability: result?.stability ?? null,
    checks: (run.conditions ?? []).map(c => ({id: c.id, status: c.status, evidence: c.evidenceIds, ...(c.scalar === undefined ? {} : {actual: c.scalar})})),
    effects: execution?.attempts.map(a => a.effect.certainty) ?? [], finding: 'unknown'};
  if (!execution || result.status === 'BLOCKED' || result.status === 'SKIPPED') {
    if (run.state === 'INTERRUPTED' || result) record.blocker = review?.blocker ?? 'Interrupted or blocked execution';
    return record;
  }
  if (!review || review.proof !== proof) return record;
  const {observed, build, deviation, blocker} = review;
  Object.assign(record, {observed, build: build ?? null, deviation: deviation ?? null, blocker: blocker ?? null});
  const reliable = condition => Boolean(assertionAttempt(run, condition));
  const conditions = run.conditions;
  if (!variant.mapped || !variant.expected || !variant.symptom || deviation || blocker || !review.reached || !review.comparable ||
      review.environment !== scope.environment || fingerprint(review.conditions) !== fingerprint(variant.conditions) ||
      scope.candidate && (scope.candidate.build !== build || review.deployment !== scope.candidate.deployment) ||
      !conditions.length || !replaySafe || result.stability === 'unstable') return record;
  const triggerChecks = conditions.filter(c => c.key === trigger);
  if (review.symptom === 'same' && observed === variant.symptom && triggerChecks.some(c =>
      c.id === review.check && reliable(c) && c.status === 'FAIL' && agreesWithMeasurement(c, observed))) record.finding = 'present';
  if (review.symptom === 'absent' && observed !== variant.symptom && result.status === 'PASS' &&
      triggerChecks.length && triggerChecks.every(c => agreesWithMeasurement(c, observed)) &&
      conditions.every(c => reliable(c) && c.status === 'PASS')) record.finding = 'absent';
  if (record.finding !== 'unknown') record.reviewedChecks = conditions
    .filter(c => c.key === trigger && (record.finding === 'absent' || c.id === review.check)).map(c => c.id);
  return record;
}
export function assertionAttempt(run, condition) {
  if (condition.legacy || condition.synthetic || condition.condition.ambiguous || condition.condition.precondition ||
      !['checked', 'observed', 'mixed'].includes(condition.method) || !condition.evidenceIds.length) return;
  return run.result.scenarios[0].attempts.find(a => a.identity.invocationId === condition.stepId && a.assertions.some(assertion =>
    assertion.id === condition.id && assertion.reliable && assertion.status === condition.status &&
    fingerprint(assertion.evidenceIds) === fingerprint(condition.evidenceIds)));
}
function validateReview(row, runs) {
  keys(row, ['runId', 'proof', 'environment', 'build', 'deployment', 'conditions', 'reached', 'comparable', 'symptom', 'observed', 'check', 'deviation', 'blocker'], 'evidence review');
  const run = runs.find(r => r.runId === row.runId);
  requireThat(run?.state === 'ASSESSED' && row.proof === fingerprint({run: row.runId, result: run.result, state: run.state}), 'Reassess the selected run before recording observations.');
  requireThat(typeof row.reached === 'boolean' && typeof row.comparable === 'boolean' && ['same', 'absent', 'different', 'unknown'].includes(row.symptom), 'Record trigger reachability, comparability and symptom review.');
  keys(row.conditions, ['role', 'data', 'configuration', 'prerequisites'], 'observed conditions');
  for (const value of [row.environment, row.observed]) reviewedText(value);
  for (const value of [row.check, row.build, row.deployment, row.deviation, row.blocker, ...Object.values(row.conditions)]) if (value != null) reviewedText(value);
  if (row.symptom === 'same') requireThat(run.conditions.some(c => c.id === row.check && c.status === 'FAIL'), 'Identify the failed check showing the exact discrepancy.');
}

function samplingProblem(sample, required, exposures) {
  if (!sample && required) return 'An intermittent defect requires an explicit sample plan for this deployment.';
  if (sample && exposures > sample.budget) return 'Exposure budget exhausted. Review the sample plan before proceeding.';
}

export function verifyBug(roots, view, input) {
  const {execution, source, runs} = view;
  requireThat(source.scope.kind === 'bug' && source.provider === 'bug', 'Verification requires a captured defect.');
  // Recheck claim coverage for snapshots captured before independent checks were required.
  const missing = coverageGaps(source.scope.item.values, source.scope.variants);
  const scope = {...source.scope, gaps: [...new Set([...source.scope.gaps, ...missing])]};
  const file = name => ownedFile(roots, execution.id, 'verification/' + name + '.json');
  const reviews = new Map(), reviewFile = runId => file('review-' + fingerprint(runId));
  const seal = observation => fingerprint({source: execution.sourceFingerprint, observation});
  let invalidReview = false;
  for (const {runId} of runs) {
    try {
      const saved = readOptional(reviewFile(runId));
      if (!saved) continue;
      requireThat(saved.observation.runId === runId && seal(saved.observation) === saved.digest, 'Recorded observation changed.');
      validateReview(saved.observation, runs);
      reviews.set(runId, saved.observation);
    } catch {invalidReview = true;}
  }
  if (input) {
    keys(input, ['observations'], 'evidence review');
    requireThat(Array.isArray(input.observations) && input.observations.length > 0, 'Supply reviewed observations.');
    requireThat(!invalidReview, 'Recorded observation failed integrity checks.');
    const observations = data(input.observations);
    unique(observations.map(row => row.runId), 'reviewed run');
    for (const row of observations) {
      validateReview(row, runs);
      const prior = reviews.get(row.runId);
      requireThat(!prior || seal(row) === seal(prior), 'A recorded observation cannot be replaced.');
    }
    for (const observation of observations) {
      if (reviews.has(observation.runId)) continue;
      writeJson(reviewFile(observation.runId), {observation, digest: seal(observation)}, {exclusive: true});
      reviews.set(observation.runId, observation);
    }
  }
  let deployment;
  try {deployment = deploymentProof(roots, scope, scope.candidate);} catch {deployment = undefined;}
  const integrity = scope.deploymentProof !== deployment || Boolean(view.prior?.integrity) || runs.length !== execution.runs.length ||
    new Set(runs.map(r => r.runId)).size !== runs.length || new Set(execution.runs.map(r => r.runId)).size !== runs.length ||
    runs.some(r => r.state === 'INTEGRITY_FAILURE' || !execution.runs.some(row => row.runId === r.runId && row.scenarioId === r.scenarioId && row.startedAt === r.startedAt)) ||
    invalidReview;
  const variants = scope.variants.map((variant, index) => {
    const scenario = view.scenarios[index];
    const trigger = source.scenarios[index].expectations.at(-1).key;
    const attempts = runs.filter(r => r.scenarioId === scenario.id).map(r => inspectAttempt(r, variant, scope, reviews.get(r.runId), trigger));
    // Only passes under the same controls and frozen checks satisfy the minimum.
    // Other exposures still consume budget, and a recurrence always counts.
    const plan = fingerprint({sample: scope.sample, checks: variant.checks, steps: view.freeze?.scenarios[index].steps ?? null,
      references: view.freeze?.referenceValues ?? null});
    const history = [...(view.prior?.variants[index].attempts ?? []), ...attempts.map(a => ({
      executionId: execution.id, runId: a.runId, proof: a.proof, finding: a.finding, replaySafe: a.replaySafe, effects: a.effects,
      ...(a.native === 'START_FAILED' ? {notStarted: true} : {}), ...(a.finding === 'absent' ? {plan} : {})
    }))];
    const exposures = history.filter(a => !a.notStarted);
    const occurrences = exposures.filter(a => a.finding === 'present').length;
    const positives = exposures.filter(a => a.finding === 'absent' && a.plan === plan).length;
    const blockers = attempts.flatMap(a => a.blocker ? [a.blocker] : []);
    if (scenario.status === 'BLOCKED' && scenario.reason) blockers.push(scenario.reason);
    const sampleRequired = Boolean(scope.sample || view.prior?.variants[index].sampleRequired);
    const problem = samplingProblem(scope.sample, sampleRequired, exposures.length);
    if (problem) scope.gaps.push(variant.id + ' — ' + problem);
    const clean = !problem && attempts.some(a => a.finding === 'absent') && positives >= (scope.sample?.samples ?? 1) &&
      exposures.every(a => a.finding === 'absent') && !blockers.length;
    return {...variant, attempts, history, occurrences, sampleRequired, exposures: exposures.length, comparable: positives + occurrences,
      excluded: history.length - positives - occurrences, clean, blockers, native: scenario.status ?? scenario.state};
  });
  const otherRecurrences = view.prior?.otherRecurrences ?? [];
  const [outcome, rationale] = classifyBug(scope, variants, integrity, otherRecurrences);
  const {item, candidate, environment, mode, deviations, gaps, sample} = scope;
  const result = data({executionId: execution.id, source: execution.sourceFingerprint, freeze: execution.freezeFingerprint ?? null, target: item.target,
    revision: item.revision, url: item.url, title: item.values.title, mode, environment, candidate, variants, gaps, deviations, sample,
    ...(otherRecurrences.length ? {otherRecurrences} : {}), outcome, rationale, recommendation: advice[outcome], integrity}, 1024 * 1024);
  const decision = fingerprint(result);
  if (input) writeJson(file(decision), result);
  return {...result, decision};
}
export function verificationText(result) {
  const conditions = v => Object.entries(v.conditions).map(([key, value]) => key + ' ' + (value ?? 'unknown')).join(', ');
  const {target, title, mode, environment, candidate, outcome, rationale, recommendation, variants, gaps, deviations} = result;
  return [`${target.key} · ${title ?? 'Defect verification'} · ${mode} on ${environment} · build ${candidate?.build ?? 'unattributed'}`,
    `${outcome}. ${rationale}`, ...(candidate ? [`${candidate.fix} · ${candidate.deployment}`] : []),
    ...(result.sample ? [`Sample target ${result.sample.samples} · budget ${result.sample.budget} · ${result.sample.justification} · stop ${result.sample.stop}`] : []),
    ...variants.flatMap(v => [
      ...(v.reuse ? [`Case ${v.reuse.caseId} · revision ${v.reuse.revision} · matched ${v.reuse.matched.length} steps · excluded ${v.reuse.excluded.length}`] : []),
      `${v.id} · ${v.native} · ${v.occurrences}/${v.comparable} occurrences · ${v.excluded} excluded${v.clean ? ' · verified absence' : !v.occurrences ? ' · unverified' : ''}`,
      `Conditions — ${conditions(v)}`,
      `Trigger — ${v.actions.join(' → ')}`,
      ...v.checks.map(c => `Step ${c.position} — ${c.expected} (${c.source})`),
      `Expected — ${v.expected ?? 'unknown'} (${v.source}). Reported — ${v.symptom ?? 'unknown'}`,
      ...v.attempts.map((a, i) => `Attempt ${i + 1} · ${a.native} · ${a.build ?? 'build unknown'} · ${a.observed ?? 'unreviewed'}${a.deviation ? ' · ' + a.deviation : ''}`),
      ...v.blockers.map(b => 'Blocked — ' + b)]),
    ...(result.otherRecurrences ?? []).map(v => `Confirmed in another variant — ${v.variantId} · ${conditions(v)} · ${v.symptom}`),
    ...[...gaps, ...deviations].map(text => 'Remaining — ' + text), recommendation].join('\n');
}

/** A rerun is never permission to replay a business effect. */
export function guardRepetition(roots, view, scenario) {
  const result = verifyBug(roots, view);
  const index = view.scenarios.findIndex(row => row.id === scenario.id), variant = result.variants[index];
  requireThat(!result.integrity, 'Stop and reconcile incomplete execution evidence before replay.');
  requireThat(result.variants.every(v => v.history.every(row => row.replaySafe)), 'Resolve prior effects and cleanup before repetition.');
  requireThat(fingerprint(scenario) === fingerprint(view.freeze.scenarios[index]) && !view.prior.variants[index].priorMutation,
    'Consequential replay requires a newly isolated scope and verified reset.');
  const problem = samplingProblem(result.sample, variant.sampleRequired, variant.exposures + 1);
  requireThat(!problem, problem);
  requireThat(!result.sample || !variant.occurrences, 'Stop and reconcile the confirmed recurrence.');
}
