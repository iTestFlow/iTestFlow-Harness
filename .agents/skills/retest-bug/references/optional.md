# Separate follow-up work

Only for a requested outcome, use its owner in the same conversation.

- [Impact analysis](../../impact-analysis/SKILL.md) identifies affected rules,
  dependencies and existing checks. Analysis alone runs nothing. For requested
  regression execution use [execute-test](../../execute-test/SKILL.md) separately.
  Label proposed and executed scope, links and results separately. An unrelated
  failure cannot alter the defect decision.
- [Test case design](../../test-case-design/SKILL.md) revises a matching case
  first or drafts reusable scenarios for genuine gaps, with supported requirements
  and defect traceability. Require independent review and separate approvals for
  saving or publishing. Temporary verification steps are not durable designs.
- [Automation](../../automate-test/SKILL.md) requires a supported reviewed source,
  composition, independent framework review, two scoped green runs and standalone
  execution without AI. Diagnostic attempts do not count.
- [Bug reporting](../../bug-report/SKILL.md) owns distinct new findings.
  [Maintenance](../../maintain-test/SKILL.md) owns diagnosis, repair and blocked
  recovery. Leave tracker-only edits separate and reserve plan-tracker for automation.
