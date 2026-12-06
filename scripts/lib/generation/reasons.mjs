const GATES = new Map([
  ['No generated candidate.', ['No test candidate has been registered.', 'Author and register the candidate before review and verification.']],
  ['Generation has not started.', ['Generation has not been prepared for this source.', 'Complete exploration and prepare a validated generation handoff.']],
  ['Begin from a validated handoff.', ['A validated generation handoff is unavailable.', 'Complete observed execution and prepare generation first.']],
  ['Resolve indeterminate execution and lifecycle obligations before generation.', ['Exploration contains unresolved outcomes or incomplete cleanup obligations.', 'Resolve the recorded exploration and lifecycle blockers before preparing generation.']],
  ['Generation needs observed execution.', ['No observed execution was supplied.', 'Explore the source cases and provide their recorded execution evidence.']],
  ['Run snapshot differs from assessed inputs.', ['Saved exploration inputs differ from their recorded fingerprint.', 'Reassess the original exploration snapshot and evidence before preparing generation.']],
  ['An intact independent approval is required.', ['Independent approval is missing, rejected, or its evidence has changed.', 'Obtain independent approval of this exact candidate revision.']],
  ['Consumer files changed; register and review a repair before verification.', ['Consumer files changed after candidate registration.', 'Register and independently review the updated candidate before verification.']],
  ['Three cumulative repair rounds maximum; classify a repair before continuing.', ['The repair classification is missing or the three-round repair budget is exhausted.', 'Check the recorded repair count; classify an available repair or request an owner decision at the limit.']],
  ['Classify a repair before continuing.', ['This candidate needs a repair classification.', 'Classify the cause and affected cases before registering the repair.']],
  ['Explicit user approval is required for the next repair round.', ['The next round on an affected repair budget requires explicit user approval.', 'Run generate repair-plan, ask the user about each exhausted budget, and record the decision before editing.']],
  ['The repair proposal is missing or stale.', ['No matching repair proposal applies to the current source and round.', 'Run generate repair-plan and use the current proposal ID.']],
  ['The repair budget already has a decision.', ['This budget already has a decision for the repair proposal.', 'Read the current repair plan before resuming.']],
  ['This repair proposal already registered a different candidate.', ['This proposal was used to register a different candidate.', 'Inspect the recorded candidate and plan a separate repair if needed.']],
  ['Repair approval evidence changed.', ['The recorded repair approval evidence changed.', 'Confirm the current evidence before resuming the repair.']],
  ['Repair scope must name affected source cases.', ['The repair scope must identify valid affected cases.', 'Use stable IDs from the source and identify the cases affected by each fix.']],
  ['Repair scope must include every changed, added, and removed case.', ['The repair scope omits cases affected by the source revision.', 'Include every changed, added, and removed case in the repair scope.']],
  ['A requirement repair plan needs the exact revised source.', ['The repair plan needs the accepted revised source.', 'Pass the revised source JSON path as targetSource.']],
  ['A requirement repair plan needs a changed source with the same source ID.', ['The planned revision must change the source and retain its ID.', 'Select the accepted source revision for this batch.']],
  ['Native test collection failed.', ['The native runner could not collect the scoped tests.', 'Check the configured test files, project and native runner before resuming.']],
  ['Native verification did not complete cleanly.', ['The scoped native verification did not finish cleanly.', 'Inspect the recorded native outcome and repair or resolve its cause before a new reviewed run.']],
  ['Native test failed or retried.', ['A scoped native test failed or retried.', 'Investigate its recorded failure and preserve the original failed attempt.']],
  ['Case assertions were missing, failed or skipped.', ['A case had missing, failed or skipped assertions.', 'Inspect assertion counts and failed checks; preserve source expectations when repairing.']],
  ['Execution changed files or exceeded its deadline.', ['Verification changed frozen files or exceeded its deadline.', 'Inspect the recorded run, resolve the changed files or timeout, and review a new candidate.']],
  ['Repair/review the failed or interrupted candidate before another verification; no retry-to-green.', ['The current candidate has a failed or interrupted verification.', 'Repair and independently review the candidate before another verification.']],
  ['Two independent green runs are already recorded.', ['This candidate already has two recorded scoped green runs.', 'Read the existing generation status and report rather than rerun verification.']],
  ['UI knowledge needs bounded, sanitized browser evidence and explicit review.', ['UI knowledge lacks valid reviewed browser evidence.', 'Use the staged evidence IDs from the bound exploration and review the observations for sensitive details.']],
  ['UI page map changed or contains conflicting reviewed facts.', ['A reviewed page map changed or contains conflicting facts.', 'Reconcile the facts from the current map and run evidence before retrying the write.']],
  ['UI locator changes require a classified repair.', ['UI locator changes require a classified repair.', 'Register the repair with reviewed locator evidence.']]
]);
const MAPPING = {
  MAPPING_STEPS: 'The candidate mapping does not cover every source step exactly once.',
  MAPPING_KEYS: 'The candidate mapping is missing or duplicates source expectations.',
  MAPPING_REFERENCES: 'The candidate mapping lacks valid business action or validation references.'
};
export const GENERATION_STAGES = Object.freeze(['SOURCE', 'REFINE', 'EXPLORE', 'PREPARE', 'AUTHOR', 'CANDIDATE', 'REVISE', 'REVIEW', 'VERIFY', 'STATUS', 'REPORT', 'PREPARATION', 'COLLECTION', 'EXECUTION', 'ASSERTION_COVERAGE', 'UI-CANDIDATES', 'PAGE-MAPS', 'REPAIR-PLAN', 'REPAIR-DECISION', 'COMMAND']);

/** Only known gate text is public; native errors and input values remain protected. */
export function generationBlocker(error, stage = 'PREPARE') {
  stage = GENERATION_STAGES.includes(stage) ? stage : 'COMMAND';
  const known = GATES.get(error?.message);
  if (error?.code === 'MODULE_NOT_FOUND') return {stage, reason: 'A required generation or native-runner module is unavailable in the consumer.', nextAction: 'Restore the configured, pinned consumer dependencies before resuming the named stage.'};
  return {stage, reason: MAPPING[error?.code] ?? known?.[0] ?? 'The named generation stage could not complete. Reason unavailable; investigation is needed.',
    nextAction: MAPPING[error?.code] ? 'Correct the candidate mapping against the frozen source and register it again.' : known?.[1] ?? 'Inspect the recorded stage and protected diagnostics, then resolve the prerequisite before resuming.'};
}
