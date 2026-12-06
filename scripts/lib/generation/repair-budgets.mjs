import {randomUUID} from 'node:crypto';
import {data, fingerprint, frozen, id, keys, requireThat, unique} from '../execution-core/data.mjs';
import {reviewArtifact, transaction} from './storage.mjs';

const LIMIT = 3;
const APPROVAL_REQUIRED = 'Explicit user approval is required for the next repair round.';

export function validateRepair(repair) {
  requireThat(['script-defect', 'environment', 'review-findings', 'application-change', 'requirement-change'].includes(repair),
    'Classify the repair; preserve application failures rather than weakening assertions.');
}

function repairScope(input, scenarios, revising = false) {
  const known = new Set(scenarios.map(scenario => scenario.id));
  // Older callers supplied only a category. Keep that work charged to the batch.
  if (input === undefined) return {shared: [...known].sort()};
  keys(input, ['cases', 'shared'], 'repair scope');
  const scope = {};
  for (const kind of ['cases', 'shared']) {
    if (!Object.hasOwn(input, kind)) continue;
    const ids = input[kind];
    unique(ids, 'repair case IDs');
    ids.forEach(id);
    requireThat(ids.length >= (kind === 'shared' && known.size > 1 && !revising ? 2 : 1) && (revising || ids.every(caseId => known.has(caseId))),
      'Repair scope must name affected source cases.');
    scope[kind] = [...ids].sort();
  }
  requireThat(scope.cases || scope.shared, 'Repair scope must name affected source cases.');
  return scope;
}

function nextRound(budgets, caseId) {
  if (caseId === null) return budgets.shared + 1;
  return Object.hasOwn(budgets.cases, caseId) ? budgets.cases[caseId] + 1 : 1;
}

export function repairBudgets(state) {
  const recorded = state.candidates.filter(candidate => candidate.repairCharges);
  const legacyRounds = state.rounds - recorded.length;
  const cases = new Map(state.handoff.source.scenarios.map(({id}) => [id, 0]));
  let shared = legacyRounds;
  for (const candidate of recorded) {
    for (const {caseId, round} of candidate.repairCharges) {
      if (caseId === null) shared = round;
      else cases.set(caseId, round);
    }
  }
  const budgets = {limit: LIMIT, legacyRounds, shared, cases: Object.fromEntries(cases)};
  const requests = (state.repairRequests ?? []).filter(request => request.sourceFingerprint === state.handoff.fingerprint &&
    request.round === nextRound(budgets, request.caseId));
  return {...budgets, requests};
}

function nextCharges(budgets, scope) {
  const caseIds = [...(scope.shared ? [null] : []), ...(scope.cases ?? [])];
  return caseIds.map(caseId => ({caseId, round: nextRound(budgets, caseId)}));
}

function requireApprovalEvidence(roots, request) {
  let evidence;
  try { evidence = reviewArtifact(roots, request.evidence.path); } catch { /* Missing or unreadable evidence is invalid. */ }
  requireThat(evidence && fingerprint(evidence) === fingerprint(request.evidence), 'Repair approval evidence changed.');
}

export function verifyRepairApprovals(roots, state, candidate) {
  for (const {approvalId} of candidate.repairCharges ?? []) {
    if (!approvalId) continue;
    const request = state.repairRequests?.find(item => item.id === approvalId);
    requireThat(request?.decision === 'approved', APPROVAL_REQUIRED);
    requireApprovalEvidence(roots, request);
  }
}

export async function planGenerationRepair(roots, sourceId, input) {
  const checked = data(input, 64 * 1024);
  keys(checked, ['repair', 'repairScope', 'summary'], 'repair plan');
  validateRepair(checked.repair);
  requireThat(typeof checked.summary === 'string' && checked.summary.trim() && checked.summary.length <= 4000,
    'Summarize the proposed repair and supporting evidence.');
  return transaction(roots, sourceId, (state, save) => {
    requireThat(state && (state.candidates.length || checked.repair === 'requirement-change'), 'A repair plan requires existing generation history.');
    // A revision may introduce case IDs before its observed handoff is available.
    const scope = repairScope(checked.repairScope, state.handoff.source.scenarios, checked.repair === 'requirement-change');
    const budgets = repairBudgets(state);
    const charges = nextCharges(budgets, scope);
    const scopeFingerprint = fingerprint(checked.repairScope === undefined ? null : scope);
    const sourceFingerprint = state.handoff.fingerprint;
    const requests = [];
    for (const charge of charges.filter(({round}) => round > LIMIT)) {
      const existing = budgets.requests.find(request => request.caseId === charge.caseId && request.repair === checked.repair &&
        request.scopeFingerprint === scopeFingerprint && request.summary === checked.summary);
      if (existing?.decision === 'approved') requireApprovalEvidence(roots, existing);
      requests.push(existing ?? {...charge, id: `repair-${randomUUID()}`, sourceFingerprint, scopeFingerprint,
        repair: checked.repair, summary: checked.summary, decision: 'pending'});
    }
    const fresh = requests.filter(request => !budgets.requests.includes(request));
    if (fresh.length) {
      state.repairRequests = [...(state.repairRequests ?? []), ...fresh];
      save(state);
    }
    const status = requests.some(request => request.decision === 'declined') ? 'DECLINED'
      : requests.some(request => request.decision === 'pending') ? 'APPROVAL_REQUIRED' : 'AVAILABLE';
    return frozen({status, charges, requests});
  });
}

export async function recordRepairDecision(roots, sourceId, input) {
  const checked = data(input, 4096);
  keys(checked, ['requestId', 'decision', 'artifact'], 'repair decision');
  id(checked.requestId);
  requireThat(['approved', 'declined'].includes(checked.decision), 'Record an explicit repair approval or decline.');
  return transaction(roots, sourceId, (state, save) => {
    requireThat(state, 'Begin from a validated handoff.');
    const request = repairBudgets(state).requests.find(item => item.id === checked.requestId);
    requireThat(request, 'The repair approval request is missing or stale.');
    const evidence = reviewArtifact(roots, checked.artifact);
    if (request.decision === checked.decision && fingerprint(request.evidence) === fingerprint(evidence)) return frozen(request);
    requireThat(request.decision === 'pending', 'The repair approval request already has a decision.');
    Object.assign(request, {decision: checked.decision, evidence, decidedAt: new Date().toISOString()});
    save(state);
    return frozen(request);
  });
}

export function chargeRepair(roots, state, input, previousHandoff) {
  const scenarios = [...state.handoff.source.scenarios, ...(previousHandoff?.source.scenarios ?? [])];
  const scope = repairScope(input.repairScope, scenarios);
  const covered = new Set([...(scope.cases ?? []), ...(scope.shared ?? [])]);
  if (Array.isArray(input.uiRepairs)) requireThat(input.uiRepairs.every(repair => covered.has(repair?.sourceScenarioId)),
    'Repair scope must include all locator repairs.');
  const budgets = repairBudgets(state);
  const charges = nextCharges(budgets, scope);
  const approvals = input.repairApprovals === undefined ? [] : input.repairApprovals;
  unique(approvals, 'repair approval IDs');
  const required = charges.filter(({round}) => round > LIMIT);
  requireThat(approvals.length === required.length, APPROVAL_REQUIRED);
  // A requirement revision replaces the handoff in this transaction. The user approved against its predecessor.
  const sourceFingerprint = (previousHandoff ?? state.handoff).fingerprint;
  const scopeFingerprint = fingerprint(input.repairScope === undefined ? null : scope);
  const requests = required.map(charge => {
    const request = (state.repairRequests ?? []).find(request => approvals.includes(request.id) && request.decision === 'approved' &&
      request.sourceFingerprint === sourceFingerprint && request.caseId === charge.caseId && request.round === charge.round &&
      request.repair === input.repair && request.scopeFingerprint === scopeFingerprint);
    requireThat(request, APPROVAL_REQUIRED);
    return request;
  });
  requireThat(new Set(requests.map(request => request.summary)).size <= 1, APPROVAL_REQUIRED);
  for (const [index, request] of requests.entries()) {
    requireApprovalEvidence(roots, request);
    required[index].approvalId = request.id;
  }
  return {repairScope: scope, repairCharges: charges};
}
