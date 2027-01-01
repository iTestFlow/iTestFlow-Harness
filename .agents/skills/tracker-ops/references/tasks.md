# Task changes

Use `npx --no itestflow-harness tracker-ops task --input .harness/state/tasks.json`
from the consumer. Use `read` and `fields` for selection. Only translate explicit
instructions or accepted plan rows. Gather missing native choices together.
For existing task field choices use `fields` with `{"item":"ABC-45","task":true}`.
Use one provider and project, 1–20 `rows` and an optional stable `requestId`.
Keep input private. No queries, generated backlog, credentials or API paths.

For creation supply the Azure task category member name or Jira issue type ID
as `type`, an eligible `parent` when applicable and native `fields` including title.
For changes supply an existing `item` native ID or key. Omit untouched fields. Give
`transition:null` to list choices, then use the exact Azure state or Jira
transition ID and required fields. Jira combined changes need the transition
screen to support them. Use an exact Azure team GUID or assignable Jira account
ID for assignment. Use plain description text, additive tag arrays and reviewed
native custom values. Activity is optional unless requested or required.
See [provider limits](../../../../docs/tracker-providers.md#task-management).

```json
{
  "azureUnit":"h",
  "estimates":{"remaining":"original"},
  "rows":[
    {"type":"Task","parent":12345,"fields":{"System.Title":"Prepare staging environment"},"estimates":{"original":{"amount":3,"unit":"h"}}},
    {"type":"Task","parent":12345,"fields":{"System.Title":"Review API documentation"},"estimates":{"original":{"amount":4,"unit":"h"},"remaining":{"amount":90,"unit":"m"}}}
  ]
}
```

```json
{"rows":[{"item":"ABC-45","fields":{"assignee":"selected-account-id"},"estimates":{"remaining":{"amount":2,"unit":"hours"}},"transition":"31"}]}
```

Only apply shared estimates or equality when explicit. Each row overrides shared
values independently. Never infer original from prior work, change actual effort,
log time, replace parents or automatically transition from test outcomes.

Show one complete preview. Cancel by stopping. Execute only with explicit approval
of the exact input and fingerprint. After interruption repeat that command with
the original approval. Report verified IDs and receipts, skipped, rejected,
uncertain and unsent rows. Never retry a creation by title or roll back remotely.
After definitive rejection or drift review only outstanding unsent or rejected
rows with a new request ID. Never change IDs to bypass pending reconciliation.
