# Reviewed changes

For task creation or changes use [task rows](tasks.md). For the operations below
use one verb and 1–20 explicit `items` in one destination. Store sanitized
consumer input privately. Do not include queries, arbitrary routes or credentials.
A new intentional operation can include a distinct stable `requestId`. Keep it
unchanged through preview, delivery and recovery.

- `comment` adds `text` and optional `mentions` (verified Azure team identities
  or exact Jira account IDs). Check the rendered body, recipients and visibility.
- `edit-comment` requires one item, `commentId`, original `revision` and new
  `text`. Only an authenticated author's plain comment can be proposed.
  Check author, source, original body, visibility and version or updated time.
  Eligible edits use the exact preview, native permission, immediate re-read
  and verified readback. Disclose the best-effort limitation from the preview;
  hold stale or unsupported content. See [provider details](../../../../docs/tracker-providers.md).
- `update` uses `fields` keyed by native IDs on mapped defects. Use plain narrative
  text, typed custom values, native option IDs such as `{"priority":{"id":"2"}}`,
  an exact account ID string for assignment, or arrays for additive labels/tags.
  Preserve evidence, protected markers and verdicts. Unspecified fields stay intact.
- `transition` without a target lists eligible choices. Supply an available
  `transition` (Azure destination state or Jira transition ID) and any required
  custom `fields`. Hold ambiguous or lifecycle moves for retest-bug.
- `testing` adds reviewed testing `tags` or sets native custom `fields` listed
  in the selected project’s optional `testingFields` array.
  `link` uses `kind` of `case-requirement`, `bug-requirement`, `task-requirement` or `related-defects`
  and one `to` endpoint. Select native Jira `linkType` ID when ambiguous.
  Azure uses process categories. For Jira requirement changes and links, verify
  `jira.issueTypes.requirement` with the project owner. Hold missing or conflicting
  mappings. Never auto-configure. `requirementType` only confirms the mapped ID.

Review permissions and limitations. Azure uses validateOnly with a revision test
for item patches. Jira rechecks updated time and content without atomic version
protection. Plugin permissions may be enforced only at dispatch. Never bypass rules.

A null fingerprint blocks execution. Cancel by stopping before execution.
After interruption repeat the original authorized command for receipt-based
reconciliation. Verified effects stay complete. Uncertain effects remain held.
On rejection or drift preview only remaining authorized IDs with a fresh request ID.
Keep ignored consumer integration state intact. Never roll back remotely.
