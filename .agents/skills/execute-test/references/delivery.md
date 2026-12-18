# Azure delivery

This reference describes Azure-specific delivery. Jira Xray/Zephyr native outcomes
and local/no-plugin history use the same execution workflow; follow the
[provider guide](../../../../docs/tracker-providers.md) for their destination and status mapping.

Run `file-bugs <exec>` or `publish-results <exec>` to preview. All runs are
reassessed and source revisions checked only at this boundary. An integrity
failure blocks delivery until an explicit valid rerun replaces it; its old
audit record remains. Earlier valid FAILs still dominate.
One delivery operation owns an execution at a time; another receives `BUSY`.
After it completes, retries resume the persisted delivery identities and receipts.

Bug previews validate the process's Bug category, fields, required defaults,
picklists, area/iteration paths and validateOnly request.
`.harness/integrations.json` can configure `ado.bugs` defaults. Use `--drafts <json>`
to edit title, severity, priority and notes, keyed by defect fingerprint. Set
`file: false` to exclude a specific defect. Default candidates are reliable matching
FAILs; `--include needs-review,diagnostics` explicitly includes those other categories.
Generated titles are bounded to ADO's limit; invalid edited titles identify the
fingerprint before any filing writes. Legacy eligibility is checked per occurrence.
ReproSteps and verified evidence remain source-derived.

For severity/priority suggestions, follow the single
[bug-report impact rubric](../../bug-report/references/playbook.md#severity-and-priority-advice).
Use actual project choices and supported impact/urgency, preserve configured
defaults and user choices, and give one-line reasons in the editable chat review.
Store accepted values in the existing draft keys; unclear evidence gets no guess.

Story-scoped bugs use a Parent link by default. `ado.bugs.storyLink` accepts
`"parent"`, `"related"`, legacy `true` (Related), or `false` (no link). Without
story scope no story link is added. Review the relation before approving creation;
existing references are never re-parented. See the
[configuration and recovery limits](../../../../docs/bug-reporting.md#story-links).

Defect fingerprints stay local. Review possible duplicates in the bug-report
workflow; delivery never chooses an existing bug. `file-bugs <exec> --reconcile`
uses local requests and receipts to verify known IDs and shows candidates for
missing IDs. Use `--confirmation <json>` with the user-confirmed `fingerprint`,
`requestFingerprint` and `adoId`. An unknown create stays UNCERTAIN until validated.
Attachment acknowledgement identities survive interrupted delivery. When Azure
saved an attachment but its acknowledgement was lost, use `--confirmation` with the
bug `fingerprint`, the upload's `requestFingerprint`, and its confirmed `attachmentId`.
Reconciliation checks the uploaded bytes before resuming the link. Unrelated
defects can proceed while an upload awaits its ID.

Suite results group all parameter iterations: FAIL, else NEEDS_REVIEW, else
BLOCKED, else all-SKIPPED, else PASS. Review maps to ADO Blocked. No-verdict,
changed-revision and no-test-point cases are omitted and listed. Use
`--include-changed` to report captured revisions despite remote changes and
`--point-map <json>` for ambiguous points. Story scope does not publish outcomes.

Publication IDs are persisted before dispatch. Lost responses are reconciled by
paged List Runs with planId and exact client-side run-name matching. Repeated
commands resume that run. UNCERTAIN requires reconciliation or explicit `--new-run`.
New publications have distinct names; no automatic create retries occur.
Resume reassesses the saved run selection and reuses the persisted comments, point
mapping and publication identity, even if Bugs were filed afterward. Use `--new-run`
only for a deliberately new publication scope.

Only add `--execute` when the user authorizes that delivery. Preview validates
without external writes; execution revalidates with an invocation-local cache.
The core verdict stays independent of delivery status. This route has no
two-green automation requirement and never marks a case automated.
