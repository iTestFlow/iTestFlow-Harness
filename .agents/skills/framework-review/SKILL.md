---
name: framework-review
description: "Use to review framework changes against the skill-library conventions and produce a verdict — \"review this diff/MR against the conventions\", \"run framework review\", the exit gate of automate-test GENERATE, or any pre-commit conventions check. Runs the mechanical linter, classifies the diff by layer, walks design-conventions §6 with the owning playbook checklists, and emits a findings matrix with an APPROVE / CHANGES verdict. Convention-focused — for bug-hunting use the generic code-review instead."
---

# Framework Review (Conventions Verdict)

For diagnosis, start with authorized compact facts. Retrieve one verified artifact only for a specific gap or mandatory check. Follow [evidence boundaries](../../../docs/reporting.md#protected-evidence) before disclosure. Off grants no access.

For UI changes flag business replay, stale confirmations, redundant waits and bypassed ui.goto defaults on new starter pages. See [UI migration](../../../docs/reference/ui-readiness.md).

Use the shared [tracker provider contract](../../../docs/tracker-providers.md) for
Azure, Jira with Xray or Zephyr Scale, and Jira without a plugin. Keep the same
workflow and gates; select native adapters and preserve the captured source identity.

Review Jira/plugin opaque IDs against the captured site/project/plugin binding.
Accept matching native templates or explicit native links with site-qualified
`testCaseId`; no-plugin cases keep local identity. Publication or an automation
status field never substitutes for independent review and two scoped green runs.

Resolve this skill to its real path before following references. Read the
[package and consumer boundaries](../ROOTS.md); mutable state belongs to the consumer.

Turns the design-conventions §6 merged checklist into a runnable review with a
machine-usable verdict. Two iron rules borrowed from the adversarial-review contract:

1. **The reviewer is never the author.** When this skill gates work you produced in
   the same session, dispatch a fresh subagent (general-purpose) with the procedure
   file and the diff scope — prompted to REFUTE the work, not approve it. A
   self-review is a smoke test, not a review; label it as such in the verdict.
2. **A finding that cannot name its evidence is not a finding.** Every finding
   carries `file:line`, the violated rule's source (skill + section), and a concrete
   fix route. Unproven suspicions are listed separately as questions, never as
   findings — and an empty findings list is a valid, complete result.

For API changes inspect the actual consumer helper, context and call sites against
the [consumer API guide](../../../docs/reference/api-replay.md) and its [query guidance](../../../docs/reference/api-replay.md#query-parameters). Check credential
origins, effective baseURL resolution for migrated calls, native challenges, redirects, bounded bearer recovery, documented success data, rejection codes, required details and
credential masking. Inspect only relevant attempts and fields when investigating. Distinguish explicit retry tests and
bounded state polling from hidden recovery. Require two retry-free runs.

Follow [references/procedure.md](references/procedure.md) step by step. Findings use
the fixed block format defined there; each finding also carries a `class` slug, and
the consumer’s `.harness/state/review/class-ledger.md` (initialize from the [template](assets/class-ledger-template.md)) accumulates classes across reviews — **when a
class reaches three entries, propose a rule for `scripts/check-conventions.mjs`**
(or record why it cannot be mechanised). That is how reviews teach the enforcement
layer instead of repeating themselves.

## Boundaries

- Bug hunting (logic errors, race conditions) → the generic `code-review` skill.
- Fixing a failed box → the owning specialist skill (the procedure maps every §6 box
  to its owner); this skill never restates their content.
- Review `getByRole`, `getByLabel` and `getByTestId` against the
  [locator playbook](../element-locators/references/playbook.md#3-choose-the-selector-by-the-evaluation-order).
  Flag unresolved decisions about other `getBy*` APIs, test-title grammar or
  raw-context retention as OPEN-DECISION notes.
