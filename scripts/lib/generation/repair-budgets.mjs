import {randomUUID} from 'node:crypto';
import {data, fingerprint, frozen, id, keys, requireThat, unique} from '../execution-core/data.mjs';
import {validateLocalSource} from '../local-source.mjs';
import {reviewArtifact, transaction} from './storage.mjs';

const LIMIT = 3;
const APPROVAL_REQUIRED = 'Explicit user approval is required for the next repair round.';
const STALE_PROPOSAL = 'The repair proposal is missing or stale.';
const SCOPE_REQUIRED = 'Repair scope must name affected source cases.';

export function validateRepair(repair) {
  requireThat(['script-defect', 'environment', 'review-findings', 'application-change', 'requirement-change'].includes(repair),
    'Classify the repair; preserve application failures rather than weakening assertions.');
}

function repairScope(input, source, revised) {
  requireThat(input !== undefined, SCOPE_REQUIRED);
  keys(input, ['cases', 'shared'], 'repair scope');
  const known = new Set([...source.scenarios, ...(revised?.scenarios ?? [])].map(scenario => scenario.id));
  const scope = {};
  for (const kind of ['cases', 'shared']) {
    if (!Object.hasOwn(input, kind)) continue;
    const ids = input[kind];
    unique(ids, 'repair case IDs');
    requireThat(ids.length >= (kind === 'shared' ? 2 : 1) && ids.every(caseId => known.has(caseId)), SCOPE_REQUIRED);
    scope[kind] = [...ids].sort();
  }
  requireThat(scope.cases || scope.shared, SCOPE_REQUIRED);
  if (revised) {
    const covered = coveredCases(scope);
    const before = new Map(source.scenarios.map(scenario => [scenario.id, fingerprint(scenario)]));
    const after = new Map(revised.scenarios.map(scenario => [scenario.id, fingerprint(scenario)]));
    requireThat([...known].every(caseId => before.get(caseId) === after.get(caseId) || covered.has(caseId)),
      'Repair scope must include every changed, added, and removed case.');
  }
  return scope;
}

const coveredCases = scope => new Set([...(scope.cases ?? []), ...(scope.shared ?? [])]);
const nextRound = (budgets, caseId) => (caseId === null ? budgets.shared : Object.hasOwn(budgets.cases, caseId) ? budgets.cases[caseId] : 0) + 1;

function counters(state) {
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
  return {limit: LIMIT, legacyRounds, shared, cases: Object.fromEntries(cases)};
}

function currentProposal(proposal, sourceFingerprint, budgets) {
  return proposal.sourceFingerprint === sourceFingerprint &&
    proposal.charges.every(({caseId, round}) => round === nextRound(budgets, caseId));
}

export function repairBudgets(state) {
  const budgets = counters(state);
  const proposals = (state.repairProposals ?? []).filter(proposal => currentProposal(proposal, state.handoff.fingerprint, budgets));
  return {...budgets, proposals};
}

function requireApprovalEvidence(roots, charge) {
  let evidence;
  try { evidence = reviewArtifact(roots, charge.evidence.path); } catch { /* Missing or unreadable evidence is invalid. */ }
  requireThat(evidence && fingerprint(evidence) === fingerprint(charge.evidence), 'Repair approval evidence changed.');
}

function requireApprovals(roots, charges) {
  for (const charge of charges.filter(({round}) => round > LIMIT)) {
    requireThat(charge.decision === 'approved', APPROVAL_REQUIRED);
    requireApprovalEvidence(roots, charge);
  }
}

export function verifyRepairApprovals(roots, state, candidate) {
  if (candidate.repairProposalId) {
    const proposal = state.repairProposals?.find(item => item.id === candidate.repairProposalId);
    requireThat(proposal, STALE_PROPOSAL);
    requireApprovals(roots, proposal.charges);
  }
  for (const {approvalId} of candidate.repairCharges ?? []) {
    if (!approvalId) continue;
    const request = state.repairRequests?.find(item => item.id === approvalId);
    requireThat(request?.decision === 'approved', APPROVAL_REQUIRED);
    requireApprovalEvidence(roots, request);
  }
}

export async function planGenerationRepair(roots, sourceId, input) {
  const checked = data(input);
  keys(checked, ['repair', 'repairScope', 'summary', 'targetSource'], 'repair plan');
  validateRepair(checked.repair);
  requireThat((checked.repair === 'requirement-change') === (checked.targetSource !== undefined),
    'A requirement repair plan needs the exact revised source.');
  const revised = checked.targetSource === undefined ? undefined : validateLocalSource(checked.targetSource);
  requireThat(typeof checked.summary === 'string' && checked.summary.trim() && checked.summary.length <= 4000,
    'Summarize the proposed repair and supporting evidence.');
  return transaction(roots, sourceId, (state, save) => {
    requireThat(state && (state.candidates.length || revised), 'A repair plan requires existing generation history.');
    if (revised) requireThat(revised.id === sourceId && fingerprint(revised) !== fingerprint(state.handoff.source),
      'A requirement repair plan needs a changed source with the same source ID.');
    const scope = repairScope(checked.repairScope, state.handoff.source, revised);
    const budgets = repairBudgets(state);
    const targetFingerprint = revised ? fingerprint(revised) : null;
    const {repair, summary} = checked;
    let proposal = budgets.proposals.find(item => item.repair === repair && item.summary === summary &&
      item.targetFingerprint === targetFingerprint && fingerprint(item.scope) === fingerprint(scope));
    if (!proposal) {
      const caseIds = [...(scope.shared ? [null] : []), ...(scope.cases ?? [])];
      const charges = caseIds.map(caseId => {
        const round = nextRound(budgets, caseId);
        return {caseId, round, ...(round > LIMIT ? {decision: 'pending'} : {})};
      });
      proposal = {id: randomUUID(), sourceFingerprint: state.handoff.fingerprint, targetFingerprint, repair, summary, scope, charges};
      (state.repairProposals ??= []).push(proposal);
      save(state);
    }
    const {charges} = proposal;
    for (const charge of charges.filter(item => item.decision === 'approved')) requireApprovalEvidence(roots, charge);
    const status = charges.some(charge => charge.decision === 'declined') ? 'DECLINED'
      : charges.some(charge => charge.decision === 'pending') ? 'APPROVAL_REQUIRED' : 'AVAILABLE';
    const summaries = new Map(state.repairProposals.map(item => [item.id, item.summary]));
    const legacySummaries = new Map((state.repairRequests ?? []).map(item => [item.id, item.summary]));
    const priorAttempts = state.candidates.flatMap(candidate => {
      const {repairCharges, revision, repair, repairProposalId} = candidate;
      if (!repairCharges?.some(previous => charges.some(charge => charge.caseId === previous.caseId))) return [];
      const summary = summaries.get(repairProposalId) ?? legacySummaries.get(repairCharges.find(charge => charge.approvalId)?.approvalId);
      return [{revision, repair, charges: repairCharges, ...(summary ? {summary} : {})}];
    });
    return frozen({status, proposal, priorAttempts, legacyRounds: budgets.legacyRounds});
  });
}

export async function recordRepairDecision(roots, sourceId, input) {
  const checked = data(input, 4096);
  keys(checked, ['proposalId', 'caseId', 'decision', 'artifact'], 'repair decision');
  id(checked.proposalId);
  if (checked.caseId !== null) id(checked.caseId);
  requireThat(['approved', 'declined'].includes(checked.decision), 'Record an explicit repair approval or decline.');
  return transaction(roots, sourceId, (state, save) => {
    requireThat(state, 'Begin from a validated handoff.');
    const proposal = repairBudgets(state).proposals.find(item => item.id === checked.proposalId);
    const charge = proposal?.charges.find(item => item.caseId === checked.caseId && item.round > LIMIT);
    requireThat(charge, STALE_PROPOSAL);
    const evidence = reviewArtifact(roots, checked.artifact);
    if (charge.decision === checked.decision && fingerprint(charge.evidence) === fingerprint(evidence)) return frozen(proposal);
    requireThat(charge.decision === 'pending', 'The repair budget already has a decision.');
    Object.assign(charge, {decision: checked.decision, evidence, decidedAt: new Date().toISOString()});
    save(state);
    return frozen(proposal);
  });
}

export function chargeRepair(roots, state, input, previousHandoff) {
  const previous = previousHandoff ?? state.handoff;
  const proposal = state.repairProposals?.find(item => item.id === input.repairProposalId);
  const targetFingerprint = previousHandoff ? fingerprint(state.handoff.source) : null;
  requireThat(proposal?.repair === input.repair && proposal.targetFingerprint === targetFingerprint &&
    currentProposal(proposal, previous.fingerprint, counters(state)), STALE_PROPOSAL);
  const covered = coveredCases(proposal.scope);
  if (Array.isArray(input.uiRepairs)) requireThat(input.uiRepairs.every(repair => covered.has(repair?.sourceScenarioId)),
    'Repair scope must include all locator repairs.');
  requireApprovals(roots, proposal.charges);
  return {repairScope: proposal.scope, repairCharges: proposal.charges.map(({caseId, round}) => ({caseId, round})),
    repairProposalId: proposal.id};
}
