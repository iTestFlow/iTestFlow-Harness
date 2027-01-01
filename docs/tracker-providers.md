# Azure and Jira providers

The harness uses one set of workflow scripts and skills. Select Azure DevOps or
Jira Cloud; for Jira, select Xray Cloud, Zephyr Scale Cloud, or no test-management
plugin. Provider adapters handle native reads, writes and identities. Review,
approval, execution, reporting, recovery and automation gates stay shared.

Existing Azure configuration, numeric IDs, saved state and compatibility scripts
remain supported. Existing consumers with Azure configured retain Azure as their
default. Local scenarios need no remote credentials.

## Standalone tracker operations

Use the [tracker-ops skill](../.agents/skills/tracker-ops/SKILL.md) from the consumer
root. The existing `tracker --json --dry-run` command still reports automation progress.
Keep private JSON input under ignored consumer storage. The CLI returns JSON by default.

```sh
npx --no itestflow-harness tracker-ops read --input .harness/state/selection.json
npx --no itestflow-harness tracker-ops update --input .harness/state/change.json
```

Use [read selections](../.agents/skills/tracker-ops/references/read.md) for
`read`, `cases` and `fields`. An empty object with `fields` lists project type IDs.
A selected Jira numeric issue ID resolves to its project key on read. Use that key
for subsequent changes. Search accepts a project-bounded predicate. For example
`{"query":"[System.State] = 'New'","limit":5}` selects up to five Azure items.
Check omissions and completeness before drawing conclusions. History offsets
are zero-based. Comments are newest first unless selected by ID. Paging and
filtering cover only accessible data. There is no recursive link or automatic file download.
Azure relation expansion needs a separate same-revision read and may include
unselected native fields. Only the requested projection is returned. A bounded
read can exit successfully with `complete:false`. Per-item errors return nonzero.

For [reviewed changes](../.agents/skills/tracker-ops/references/change.md), give
one explicit list and one effect. For example
`{"items":["QA-4","QA-5"],"fields":{"labels":["qa-reviewed"]}}` adds a label.
Use native IDs from edit metadata and the configured defect field map for narrative
fields. Existing values win over creation defaults. Azure validates the exact
revision-guarded patch. Jira uses the edit screen or available transition fields
and checks issue permissions. Read-only and absent fields cannot be forced.
Grant only the permissions needed for the selected operation, including project
access, directory access for mentions, issue editing, assignment, transitions or
issue linking as applicable. Azure comment and Zephyr link authorization can
still be rejected by the provider at dispatch.

Jira requirement links and testing metadata changes need a reviewed
`jira.issueTypes.requirement` in `.harness/integrations.json`. Verify the numeric
ID string against the project's native type and role with the project owner.
Level zero includes tasks. Missing hierarchy or conflicting roles block changes.
`requirementType` can only confirm that mapping. Reads and unrelated operations
need no mapping. Independent discussion uses native comment access on
standard and custom types, including tasks and sub-tasks. Comment approval grants
no authority to change fields, estimates, parents, links or execution results.
Azure uses the native requirement category. Testing tags are additive and use
the project's terminology. To update existing testing-only custom fields, list
their native IDs in the selected provider's optional `testingFields` array.
Use `testing` with `fields` keyed by these IDs. Never map business or verdict fields.
Xray needs a coverable Jira issue and an unambiguous Tests direction. Zephyr
uses native case-to-issue links. Local cases stay local.

Guarded own-comment editing requires the authenticated author, explicit native
permission and exact reviewed body, identity, revision and metadata. Jira uses
`EDIT_OWN_COMMENTS`; Azure discovers the non-localized native CSS action
`WORK_ITEM_SAVE_COMMENT` and its current bit, then
evaluates the caller on the item's full area-path token without an administrator
override. Unavailable or ambiguous metadata, denied permission, protected
comments and unsupported rich content are held. Neither native comment update
documents a conditional version or If-Match check. Fresh permission and comment
reads immediately before PATCH/PUT and exact readback provide best-effort
concurrency protection, not atomicity: an edit between the final read and
dispatch can still be overwritten.

Review every effect before appending `--execute --approval <fingerprint>` to the
same command. Failure, rejection and partial delivery return a nonzero exit code.
Never expand a query into a write automatically. The review binds actor, destination,
native identities, relevant values, revisions, rules and requests. Jira cannot
guarantee atomic freshness between last read and write. Receipts under
`.harness/state/integrations/` distinguish unsent requests, native acknowledgements
and verified outcomes. A recorded intent is not a new preview. Reuse the original
input and approval to reconcile. Retest and tracker changes share item locks. Jira comment
creation recovery requires a unique delivery marker and exact native readback.
Own-comment edit recovery requires exact comment readback and native last-updater
attribution with an advancing revision, never a blind replay. After a lost reply,
verified means the intended native state was observed with matching updater and
revision; an identical independent edit by the same account cannot be uniquely
attributed to that request.
Azure field and link recovery requires the next revision, matching actor,
approved delta and current readback. Without attributable evidence a dispatch remains uncertain even
if matching content exists. Keep receipts through upgrades and rollback.

### Task management

Use [task rows and examples](../.agents/skills/tracker-ops/references/tasks.md)
with `tracker-ops task` for native creation and changes, including externally
created tasks. The user's purpose is sufficient. No testing label, keyword,
activity, origin or prior receipt is required. Use `link` with
`kind: "task-requirement"` for separate related links to requirements.
Use `parent` for hierarchy only. Existing parents cannot be replaced or removed.

- Azure checks the complete native type category list (including Basic projects
  without separate Bug/Test Case categories), verifies task membership with no
  conflicting defect/case/requirement role, team identities and the exact
  validate-only document. Eligible new parents are native requirements, defects
  or tasks with a valid hierarchy. Existing parent links are verified, not relabeled.
  Updates include a revision test; child creation/attachment cannot atomically
  guard the parent's revision, so parent freshness uses best-effort reads.
  Supply the team's confirmed `azureUnit`
  with estimates. [Scheduling doubles](https://learn.microsoft.com/en-us/azure/devops/boards/queries/query-numeric)
  do not enforce units. Use hours or days in the matching convention. Minutes
  can convert to hours. No conversion between hours and workdays is inferred.
- Jira checks [native create, edit or transition metadata](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/),
  permissions and assignability. Select a discovered sub-task ID and a level-zero
  parent. A standard task can be standalone or have a level-one parent. Level
  zero alone cannot distinguish a task from a story. For standard tasks only,
  verify the optional `jira.issueTypes.task` numeric ID string in the existing
  mappings with the project owner. Missing or conflicting mappings block those
  changes. A clearly conflicting native type name vetoes the reviewed mapping;
  names never establish the role. Jira estimates require writable native time
  tracking and work permission. Use hours or minutes resolving to whole
  minutes. Verification checks seconds. Jira Cloud may couple the two estimates
  before work is logged (Atlassian Cloud support: "Time remaining not updating
  after changing original estimate in Jira Cloud").
  On an existing task's original-only edit with no recorded work, preserve a
  known whole-minute remaining estimate explicitly in the same native edit;
  if unavailable, not representable or not editable this way, request an exact
  remaining estimate before any write. Unsupported fields or units block approval.

Each distinct row binds its native type, parent, values and estimates. Repeat
parent IDs for siblings. A single approval covers the batch. Keep the original
input and approval for recovery. Acknowledged creates use their native IDs for
readback. Lost creation acknowledgements remain uncertain even if a title matches.
Only verified siblings with attributable parent changes can advance the batch.
Unexplained changes require a new review of remaining rows. No remote rollback,
worklog editing, completed-work changes or automatic completion occurs.

Specialists can call `trackerOps`, `readSelected` and the field and relationship
helpers in `scripts/lib/integrations/` directly. Selected evidence can be passed
through without activating another skill. Retest, review publication, native case
editing and result delivery retain their own eligibility and recovery rules.

## Choose the mode

| Mode | Case source and result destination | Story operations |
|---|---|---|
| Azure DevOps | Azure test cases, suites/plans and test runs | Azure work items, comments, tags, relations and bugs |
| Jira + Xray | Xray tests, test sets/plans/executions and native run/step results | Jira issues, comments, labels, issue links and bugs |
| Jira + Zephyr Scale | Zephyr cases, folders/plans/cycles and native execution/step results | Jira issues, comments, labels, issue links and bugs |
| Jira without a plugin | Local cases, execution/generation history and reports | Jira issues, comments, labels, issue links and bugs |

No-plugin mode does not invent Jira test cases, cycles, native results or remote
automation fields. Use the existing local source format and local handoff for
execution and automation. A Jira story link alone does not imply a test-management
capability. Test-source selection and bug-filing destination are independent;
keep both explicit in a mixed-provider project.

## Configure one selected provider

Keep consumer settings in `.harness/integrations.json`. Both providers can coexist:

```json
{
  "version": 1,
  "defaultProvider": "ado",
  "ado": {
    "organizationUrl": "https://dev.azure.com/your-org",
    "project": "Your Project",
    "credentialRef": "AZURE_PAT"
  },
  "jira": {
    "siteUrl": "https://your-site.atlassian.net",
    "project": "DEMO",
    "emailRef": "JIRA_EMAIL",
    "credentialRef": "JIRA_API_TOKEN",
    "testManagement": {"provider": "none"}
  }
}
```

Use `defaultProvider: "jira"` to select Jira by default. If omitted, an existing
Azure section takes precedence; a Jira-only configuration selects Jira. Commands
that accept `--provider ado|jira` override the default. Saved source/approval
bindings retain their provider and destination when the configured default changes.

Jira `siteUrl` is the HTTPS `*.atlassian.net` origin, with no path or credentials;
`project` is the exact project key. Classic API tokens use the default
`authType: "classic"`. Scoped tokens require `authType: "scoped"` and the site's
`cloudId` UUID; requests use the scoped Atlassian API route while provenance keeps
the same site URL. Jira Server/Data Center is outside this adapter's scope.

Replace only `jira.testManagement` to select a native plugin:

```json
{"provider":"xray","clientIdRef":"XRAY_CLIENT_ID","clientSecretRef":"XRAY_CLIENT_SECRET"}
```

```json
{"provider":"zephyr-scale","credentialRef":"ZEPHYR_API_TOKEN","region":"eu"}
```

Zephyr region is `eu` or `us`. These are separate plugin credentials; a Jira API
token is not an Xray client secret or Zephyr token. All integration references are
bare environment-variable names. Application targets still use `env:NAME`.
Add empty keys, let the user fill the ignored `.env` locally, and never put values
in requests, examples, screenshots, logs or receipts. Credentials resolve only
when the selected operation needs them; Jira-only work does not load plugin secrets.

Optional Jira mappings use stable native field/type IDs or verified type names:
`fields.acceptanceCriteria` and `issueTypes.bug`. Generic story/test-type overrides and
generic issue-to-test step mappings are not implemented and are rejected.
No acceptance-criteria mapping is required when the requirements are in Description.
Missing mappings never authorize invented rules. Configure native bug defaults in
`jira.bugs`; preview resolves current required fields and valid values.

Run `npx --no itestflow-harness check --add-env-keys`, then `check`. Readiness describes
configuration/access requirements; it is not evidence of a successful live operation.

## Capture and refresh requirements or context

Requirements use the same command and inventory in every mode. A Jira request is:

```json
{
  "version": 1,
  "project": "Demo product",
  "application": "checkout",
  "provider": "jira",
  "storyId": "DEMO-42",
  "sources": [],
  "attachmentIds": [],
  "includeHistory": true
}
```

```sh
npx --no itestflow-harness requirements prepare --id checkout --request requirements.json
```

Jira capture includes summary, Description, configured acceptance criteria and
paginated discussion; history is optional. ADF text, lists, tables and link
destinations retain provenance. Unsupported ADF nodes, incomplete pages and
unreadable attachments remain omissions. Only explicitly selected numeric Jira
attachment IDs belonging to that issue are downloaded; the default is none.
Shared readers sanitize text and enforce content-bound extraction receipts.

Native keys remain opaque. Freshness binds actual updated identity and selected
content, not an invented numeric revision. Irrelevant response fields such as
`lastViewed` do not invalidate evidence. Changed requirements, discussion, selected
attachments or relevant metadata require fresh review. Confirmed, exactly verified
owned links can be accounted for without hiding unrelated changes.

Business context uses the same `context` commands. Select a named Jira collection:

```json
{
  "version": 1,
  "contextId": "checkout-business",
  "identity": {"project": "Demo product"},
  "scope": {"application": "checkout", "environment": "qa"},
  "sources": [],
  "jira": {
    "sourceId": "backlog",
    "scope": {"issueKeys": ["DEMO-42", "DEMO-43"]},
    "includeDiscussion": true,
    "includeHistory": false,
    "attachments": []
  }
}
```

Use either fixed `scope.issueKeys` or `scope.jql`, such as
`{"jql":"issuetype = Story AND status != Closed"}`. JQL is a condition; project
scope is enforced by the adapter. Fixed keys stay fixed. Refresh reruns saved
criteria, includes new matches and checks membership. Optional type/state policy
uses current metadata; do not guess localized names or treat a failed query as an
empty project. Select attachments from returned `availableAttachments` using their
exact `id` and `attachmentId`; refresh retains that selection.

```sh
npx --no itestflow-harness context retrieve --request context.json
npx --no itestflow-harness context update --request context.json
npx --no itestflow-harness context update --id checkout-business
npx --no itestflow-harness context search --id checkout-business --work-item DEMO-42 --query confirmation
```

`retrieve` previews; `update` saves locally. Saved criteria take precedence over
later configuration defaults. Confirmed departures lose active support; unavailable
or partial sources retain their last valid evidence as stale/unverified. Preserve
history, omissions and owner decisions. Context capture never changes Jira or Azure.

## Design, execute and automate

Use the existing `test-case-design prepare/read/review/edit/assess/preview/publish/
reconcile/handoff` lifecycle. Its source request selects the tracker. `caseIds`
adds explicit native candidates (`"DEMO-300"` for Xray, `"DEMO-T25"` for Zephyr).
Reuse unchanged requires exact captured content; new cases retain temporary
`NEW-...` identities until a verified native identity is returned.

Native step `data` is optional. Preserve captured data when action and expectation
are unchanged. Changing a step with captured data requires an explicit reviewed
`data` value; an empty string clears it intentionally. Never silently drop inputs
while revising an action or expected result.

For Jira without a plugin, reviewed cases remain local. Optional `localCaseSource`
in the design selection reuses an existing validated local source. Approved local
handoff keeps Jira story references and enters either execution or generation.
No provider gets a separate case-design workflow or skill library.

Fetch ordinary native cases into the shared source format:

```sh
npx --no itestflow-harness fetch-story --provider jira --story DEMO-42 --source-out .harness/sources/checkout.json
npx --no itestflow-harness fetch-suite --provider jira --suite DEMO-100 --source-out .harness/sources/xray-set.json
npx --no itestflow-harness fetch-suite --provider jira --suite DEMO-R1 --source-out .harness/sources/zephyr-cycle.json
```

`suite` means an Xray test set or Zephyr cycle. Azure retains its suite/plan IDs
and configured plan default. Generic CLI actions dispatch through
`scripts/integration.mjs`; existing `fetch-ado-*`, `publish-ado-results`, tagging,
relinking and case-edit compatibility scripts remain Azure-specific.

Manual execution uses the same prepare/refine/freeze/run/report flow:

```sh
npx --no itestflow-harness execute prepare story DEMO-42 --provider jira --environment qa
npx --no itestflow-harness execute prepare case DEMO-T25 --provider jira --environment qa
npx --no itestflow-harness execute prepare local .harness/sources/checkout.json --environment qa
```

Jira native selectors also include `suite`, `plan`, `execution` and `folder` where
the chosen plugin supports them. Xray supports test sets, plans and executions;
Zephyr supports cycles, plans and case folders. Use `prepare local` for no-plugin
cases. No remote `--provider` or `--plan` applies to a local source. Local JSON,
Markdown files and Markdown directories share one preparation path.

Preparing the same scope again reports additions, changes and removals. Only
unchanged case content and native identities can reuse refinement. Review the
new draft before freezing. To replay an existing freeze offline, run
`execute prepare suite DEMO-R1 --provider jira --from-snapshot <exec>` with
the original selector and key. The fresh execution ID keeps the frozen input
and history separate. Repeat with the original path for `prepare local`.
Replay never refreshes the source or authorizes a write.

Automation consumes the same neutral source through [the generation workflow](PIPELINE.md).
Preserve every action, data item and expectation, independent review, cumulative
repair history and two fresh scoped green runs. Neither native publication nor
an automation flag proves that a test passed. Durable automation metadata records
the actual test name, relative source storage, framework type and stable identity;
setting or clearing it preserves unrelated native content.

For generated tests the shared `publish-results` command checks the current
candidate, independent approval, source scope and two intact green receipts.
It maps the exact spec, project and title path to the original scenario and,
for a fetched manifest, its native case key. Use the same source exported by
`fetch-suite` or `fetch-story` with `--source-out` for generation. Preview with

```sh
npx --no itestflow-harness publish-results --provider jira --manifest execution-tests/<captured-folder>/_suite.json --group DEMO-R1 --statuses statuses.json
npx --no itestflow-harness publish-results --provider jira --manifest execution-tests/<captured-folder>/_suite.json --mark-automated
npx --no itestflow-harness publish-results --source cases/checkout.md --mark-automated
```

Repeat the chosen command with `--execute --approval <preview-fingerprint>`
after review. Publish native results before marking automation. To clear owned
metadata use `--value "Not Automated"`. Changes to native metadata require a
fresh capture and verification for later publication. Local metadata stays
in consumer storage and requires no tracker credentials.

Legacy workflows without generation history can still supply the adjacent
`_verify-state.json` for a native manifest, or `--verification <state.json>`
for a local source. These summaries must bind the exact source and case IDs.
They rely on the legacy producer to report two greens for passed cases or
classify application defects. For legacy marking, `--test-map <map.json>`
maps each eligible ID to a literal test such as
`{ "file": "tests/Checkout.spec.ts", "title": "Customer completes checkout" }`.
A summary cannot override an existing generation record.

The same generic `tag-workitem --id <key> --tag <label>`,
`relink-story --id <key> --story <key> [--link-type <id>]`, and
`edit-cases --input <proposal.json>` commands select Jira with `--provider jira`.
They preview by default and require the exact `--approval` with `--execute` for
native writes. Case edits require a test-management plugin and the captured native
revision. No-plugin story labels and links remain available. Xray edits must
preserve retained step IDs in order. Append new steps at the end and supply
explicit data for a changed step that previously carried test data.

## Deliver and recover

Preview concrete changes before authorized delivery. Requirements comments use
`requirements preview/post/reconcile`; test cases use the shared design commands.
Requested Jira mentions resolve real active account IDs in the selected project;
never guess an account from a display name or substitute plain `@Name`.

Native result publication requires an existing Xray execution or Zephyr cycle,
explicit valid native status mappings, and verified case/step outcomes:

```sh
npx --no itestflow-harness execute publish-results <exec> --group DEMO-R1 --statuses statuses.json --step-statuses step-statuses.json
npx --no itestflow-harness execute publish-results <exec> --group DEMO-R1 --statuses statuses.json --step-statuses step-statuses.json --approval <preview-fingerprint> --execute
```

Mapping files map neutral outcomes such as `PASS`, `FAIL`, `BLOCKED`, `NOT_RUN` and
`REVIEW_REQUIRED` to actual available native status names. Read local results with
`execute report <exec>`. The publication CLI requires a managed destination.

For bugs, select the destination independently of the test source:

```sh
npx --no itestflow-harness bug-report preview <report> --provider jira
npx --no itestflow-harness bug-report approve <report> --preview <preview-hash>
npx --no itestflow-harness bug-report file <report> --provider jira --approved <preview-hash> --execute
```

Use the report preview's `hash` for both report commands. For direct execution
bugs, preview with `execute file-bugs <exec> --provider jira`. An explicit
`--story DEMO-42` can associate local execution evidence with a Jira story.
Repeat the same arguments with `--approval <planHash> --execute` only after
reviewing the exact defects, field choices, evidence and destination.

Keep source freshness tied to its original tracker. Show required/custom destination
fields, attachment eligibility and exact issue links. No cross-provider link or
default bug type is implied by an execution source. Jira has no Azure validate-only
write equivalent; metadata checks must not be described as proof that every server
rule will accept a write.

Shared receipts preserve exact intent, acknowledged identities and verified
readback. On partial or uncertain delivery, reconcile those identities or a unique
owned remote marker. Never recover by title alone, blindly retry a create, replay
completed writes, or call missing access an empty result.

Case-design `reconcile` is read-only by default. An explicit
`reconcile --id <id> --execute --approval <original-fingerprint>` may finish only
missing native steps or coverage links that readback and durable receipts prove
were never dispatched or were rejected without execution. Native result delivery
can similarly continue proven missing operations with the original approval and
`--execute`. An unknown dispatched effect is never permission to retry it.

## Allure and tracker identity

Xray checks tenant-qualified Jira project metadata returned by its native API.
Zephyr checks the project key and native/Jira project IDs, but those responses do
not prove the Jira site origin. Confirm the token, region, site and project pairing
before using a Zephyr destination. Matching project IDs alone cannot establish it.

Keep the native key plus provider and site/collection. Same-looking keys from
different sites must not collide. Preserve source-provided external URLs:

| Reference | Destination |
|---|---|
| Azure work item | Existing configured collection/project work-item URL |
| Jira issue or Xray test | `https://your-site.atlassian.net/browse/DEMO-123` |
| Zephyr Scale case | Its native case URL, for example `https://your-site.atlassian.net/projects/DEMO?selectedItem=com.kanoah.test-manager__main-project-page#!/testCase/DEMO-T25` |

A single-provider project may use matching literal reporter templates. Never apply
a Jira `/browse/%s` template to Zephyr case keys. Mixed sites or case systems use
explicit links plus a stable site-qualified test identity, for example:

```ts
await allure.feature('Checkout');
await allure.testCaseId('xray:https://your-site.atlassian.net:DEMO-123');
await allure.link('https://your-site.atlassian.net/browse/DEMO-123', 'DEMO-123', 'tms');
```

Keep local `testCaseId` values from their source; add issue links only for real
associated items. Retain existing Azure templates and consumer reporter options.
No URL helper or duplicated test body is needed solely for provider selection.

The shared tracker supports source-bound registries and opaque case IDs; see the
[plan-tracker skill](../.agents/skills/plan-tracker/SKILL.md). Scope each registry and
history event to the selected provider/site/project/plugin or local source. Status
still means the existing evidence: done requires two scoped greens, and failed,
blocked or uncertain work remains visible.

## Required native case fields

Use `nativeFields` on a case in the existing design or `edit-cases` input. Xray
uses Jira field IDs and native values; Zephyr uses custom field names and native
values. For example:

```json
{"nativeFields":{"customfield_12345":{"id":"10001"}}}
```

```json
{"nativeFields":{"Risk":"High"}}
```

Optional `jira.testManagement.caseFields` supplies creation defaults in the same
format; each case's explicit values take precedence. Updates preserve existing
values unless the reviewed proposal changes them. Required fields cannot be
cleared. `Reuse unchanged`, Azure and local/no-plugin proposals do not accept
`nativeFields`; Azure keeps its existing native field checks.

Preview reports missing required fields, unsupported types, read-only/unknown
fields and invalid options before any write. Fields and schema are included in
the approval fingerprint. Changed inputs require a new preview and approval;
readback and recovery verify the approved values as well as case content.

Xray resolves the native Test issue type from existing native tests and reads
Jira's current create/edit metadata. An empty project needs an explicit
`jira.testManagement.testIssueTypeId`, checked against the available Jira issue
types. A type's display name alone does not establish an Xray Test. See the
[Xray createTest API](https://xray.cloud.getxray.app/doc/graphql/createtest.doc.html).

Zephyr's [public API](https://support.smartbear.com/zephyr-scale-cloud/api-docs/)
does not expose custom-field definitions. Before case writes, record the complete
current field list from the selected project's Zephyr settings in
`jira.testManagement.caseFieldSchema`:

```json
{
  "siteUrl": "https://your-site.atlassian.net",
  "project": "DEMO",
  "reviewedAt": "2026-10-30T00:00:00Z",
  "fields": [
    {"name":"Risk","type":"Select List (Single Choice)","required":true,"allowedValues":["High","Low"]}
  ],
  "requiredStepFields": []
}
```

Use the exact [Zephyr field types](https://support.smartbear.com/zephyr/docs/en/configuration/advanced-customization-options/custom-fields-for-test-cases,-cycles,-plans,-steps,-and-executions.html)
and complete choices for select lists. Include optional fields too; `fields: []`
explicitly records a reviewed project with no case custom fields. List all mandatory
step-field names in `requiredStepFields`; nonempty lists block case step writes
because custom step values are not supported. Do not infer an empty list from
sample cases or failed creates.

Missing or mismatched Zephyr schema blocks writes while read-only use remains
available. Update this reviewed snapshot whenever project settings change; the
API cannot detect unrecorded schema changes. Zephyr updates send the complete
custom-field map, preserving existing values and representing optional blanks as
`null`. Automation metadata updates use the same checks. Metadata-only edits leave
steps in place. Required execution custom fields need native review. Xray step
writes require supported Action, Data and Expected Result settings. Supply Data
when required. Disabled standard fields, ambiguous names and required custom
step fields need native review.

## Validation and native limits

**Jira Cloud, Xray Cloud and Zephyr Scale Cloud are not yet live-validated.**
All providers use the same mandatory automated baseline. Run `npm run test:integrations`
for focused regression. The existing installed-package CI runs these tests as part
of the full suite against the distributed archive. Use the
[installed checks](contributing.md#installed-package-and-platform-checks) to reproduce it.
No provider subscription, external credential or live project is required for CI,
merge acceptance or subsequent roadmap work.

| Provider | Official contract used to review the mocks | What the deterministic tests check |
| --- | --- | --- |
| Azure DevOps | [Work Items REST](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1) and [Azure references](azure-devops.md) | Validation, field and revision rules, Test Plans, delivery receipts and recovery |
| Jira Cloud | [Issues](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/), [links](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/) and [search](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) | Project and permission checks, JQL pages, ADF and custom fields, comments, bugs, attachments and links. Cases and results stay local without a plugin |
| Xray Cloud | [GraphQL schema](https://xray.cloud.getxray.app/doc/graphql/) | Authentication, native test and step settings, grouped selection, run and step outcomes, automation properties and interrupted mutations |
| Zephyr Scale Cloud | [SmartBear REST and OpenAPI](https://support.smartbear.com/zephyr-scale-cloud/api-docs/) | Region, project, plan and cycle identity, case fields, steps and attachment metadata, execution results and recovery |

Use injected HTTP responses and synthetic identities. Assert the method, destination,
request body and response shape for the operation under test. Exercise success,
permission failures, incomplete pages, bounded rate limits, interrupted writes,
readback drift and recovery without duplicate writes. Update existing fixtures
when contracts change. Keep these checks independent of vendor availability.

### Optional community compatibility checks

Mocked responses verify adapter behavior against the modeled contracts. They cannot
establish tenant access, licensing, custom rules, rollout differences or server
defaults. Historical [Azure validation](azure-devops.md) applies only to the
recorded environments. Keep optional live evidence separate for each provider.

Volunteers with an authorized disposable project can record the package revision,
region, configuration and sanitized results. Check identity, permissions, metadata,
group membership and pagination first. For Xray confirm Test type and step settings.
For Zephyr verify the site pairing and reviewed field schema, including default,
omitted, empty and null values. Only with separate approval, compare each write
with its preview, read it back, interrupt a batch and verify recovery without
duplicates. Check results before automation updates. Record untested operations
as pending and omit tokens, tenant data and private URLs from shared evidence.

Unsupported called/shared/parameterized/dataset steps, attachments on native steps,
partial ADF or unavailable metadata remain explicit gaps. Do not flatten away their
meaning or claim feature parity by returning empty data. Use supported source-backed
refinement, local cases, or native review for the affected scope; preserve the same
readiness, approval, review and recovery gates.
