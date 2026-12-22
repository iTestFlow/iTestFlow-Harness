# Retest an existing bug

> **Unreleased.** This guide describes the source repository. The
> [v5.0.0 release](https://github.com/iTestFlow/iTestFlow-Harness/releases/tag/v5.0.0)
> lacks the `retest-bug` skill and its CLI commands.

Ask “Reproduce bug 12345 on QA” for local results, or “Retest PROJ-123 on
staging and close it if fixed” to review a conditional update. No test case,
plan, suite, test management plugin or automation is needed. On slash hosts use

```text
/retest-bug 12345 on qa
/retest-bug PROJ-123 on staging
/retest-bug 12345 on qa with regression
/retest-bug PROJ-123 on staging and update results
```

Use the discovered Codex skill, for example `$retest-bug` or
`$playwright-pom-harness:retest-bug`. Follow [host discovery](reference/hosts.md).
Once a release includes `retest-bug`, follow the [setup and upgrade guide](getting-started.md).
Check both host links and preserve any team-owned name on conflict. Existing
configuration, reports and pending delivery journals remain valid. No migration
or service is required.

## Intake and execution

Configure the selected [tracker](tracker-providers.md) and [target profile](configuration.md).
Azure uses `bugs.workItemType` and Jira uses `issueTypes.bug`. Both accept
`bugs.fieldMap` for title, description, reproSteps, expected, actual, prerequisites,
role, data, configuration, environment, build and fix. Azure also accepts resolution.
Use native field references such as `Custom.Expected` or `customfield_12345`.
For Jira's standard description alone, have the agent separate supported steps
and expectations. Missing fields remain unknown. An intake reads only mapped
fields and identity. Unsupported formats, sensitive values and omitted details
require review. Optional supporting downloads are limited to three explicitly
selected text, Markdown or JSON files of at most 16,000 bytes on the original
item. Never follow source links.

See [scope and review examples](../.agents/skills/retest-bug/references/verification.md).
The installed CLI uses `npx --no pom-harness execute` with `inspect-bug`,
`prepare bug`, then the regular [execution protocol](manual-execution.md).
The harness captures temporary steps, reuses exact matching case steps,
freezes the environment and drives the same browser, API and database host.
Keep inputs and reports in ignored consumer storage. `verify-bug` reassesses
registered evidence and binds each interpretation to its run. The existing
HTML and Summary show verification alongside the independent native result.
Check interrupted work and cleanup obligations before trying again.

For fix attribution select a release record from the deployment process, or a
captured fix field or selected comment with the same JSON format. All fields
must match exactly. Prose alone cannot establish deployment.

```json
{"key":"PROJ-123","environment":"qa","build":"v7","deployment":"release record 32","fix":"change 44","deployed":true}
```

## What the result means

| Outcome | Evidence |
|---|---|
| Reproduced | Initial attempt showed the same discrepancy at the original trigger. |
| Fixed | Every original variant has positive comparable evidence on the confirmed deployment. |
| Still Reproducible | The original symptom recurred on a build confirmed to contain the claimed fix. |
| Partially Fixed | Distinct variants show both correction and persistence. |
| Not Reproducible | Sufficient comparable checks passed without attribution to a fix. |
| Blocked | A known obstacle prevents a required observation. |
| Inconclusive | Missing, conflicting, invalid or noncomparable evidence prevents a decision. |

The agent compares conditions, actual symptom and deployment evidence. No status
label, passed execution or unrelated failure can establish the decision alone.
Map each independent expected result to a separate assertion. Unmapped lines
prevent closure. Comparable attempts on the same deployment still count across
tracker revisions and snapshot branches. History uses the frozen environment
with runtime defaults applied. Making a default explicit preserves prior attempts
and sampling requirements. Changing the destination keeps the histories separate.
A confirmed recurrence in any original variant on that deployment blocks closure
and invalidates earlier close approvals, even if the current selection omits
that variant. Passes and exposure counts stay with the tested behavior.
Reconcile missing evidence before replay.
For intermittent defects, count only passes under the same sampling plan and
checks toward the required minimum. Other exposures still consume budget.
Omitting a known plan blocks further sampling and closure for that behavior
and deployment. A failed startup can be retried when the host has recorded
recovery before dispatch. The replay check covers sibling variants and earlier
executions, even if response headers or deployment attribution change.
[Optional work](../.agents/skills/retest-bug/references/optional.md)
keeps regression results, design, publication and automation independent.

## Tracker updates

Local reporting is the default. “Update results” requests a comment only.
[Review the exact action plan](../.agents/skills/retest-bug/references/update.md).
Use `update-bug <exec> --input update.json` and add `--execute --approval <fingerprint>`
only after explicit review. Evidence-only, comment-only, transition-only and combined
requests use the same gate. Inspect sanitized images yourself before confirming pixel
review. A byte hash cannot establish privacy.

Azure uses [state categories](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-item-type-states/list?view=azure-devops-rest-7.1)
and [validate-only updates](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1)
with revision tests. Jira uses [available transitions and their fields](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/).
Jira transition validators and concurrent edits cannot be ruled out by preflight.
The harness confines edits to the reviewed transition, checks freshness and
verifies the resulting fields. A lost acknowledgement can require manual
reconciliation. Resume the original execution before another update to the same
item. If a later execution changed the decision, the original approval permits
readback of acknowledged effects only. Review a new preview for remaining writes.
A new transition requires a reviewed attempt in the current execution.
Keep all receipts. A matching name, text or state alone cannot
prove a write. Never retry uncertain sends or undo completed effects automatically.

See the [validation and cost results](reference/retesting-validation.md) for
provider fixtures, installation checks and measurement limits.
