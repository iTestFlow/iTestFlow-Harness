# Edit existing ADO test cases

See [tracker providers](tracker-providers.md) for shared Azure/Jira selection,
Xray/Zephyr Scale capabilities, and local cases without a plugin. This page retains the Azure-specific compatibility contract.

`itestflow-harness edit-cases` changes selected existing cases in the configured ADO
project. It does not create cases, alter suites, or accept changed requirements.
The process's `Microsoft.TestCaseCategory` determines eligible types.

## Input and approval contract

Keep proposals in an ignored consumer artifact, for example
`.harness/runs/case-edit/proposal.json`:

```json
{
  "version": 1,
  "cases": [
    {"id": 101, "revision": 7, "title": "Accepted case title"},
    {
      "id": 102,
      "revision": 3,
      "steps": [
        {"id": 4},
        {"id": 2, "expected": {"text": "The accepted result is visible"}},
        {"id": 9, "action": {"text": "Open the record"}, "expected": {"html": "<p>Record is <b>visible</b></p>"}}
      ],
      "removeStepIds": [6]
    }
  ]
}
```

`steps` is the complete desired order. Existing IDs with omitted content keep
their exact original XML. Omitted existing IDs require explicit `removeStepIds`;
removed IDs cannot also appear in `steps`. New IDs must exceed the source's
`last` allocation counter and provide both action and expected result. At least
one step remains. Each content value has exactly one of `text` or `html`.
Plain text is XML-escaped; supported formatted HTML is validated and XML-escaped.
Ordinary email addresses remain literal text. Include shared and parameterized
step IDs without changing their content or their order relative to one another.
Insertion advances `last`; removal/reordering never reuse previously allocated IDs.

Unknown fields, duplicate IDs, empty or over-255-character titles, empty actions, malformed XML, contradictory
removals, changes to shared or parameterized steps, and unsupported embedded content refuse
content editing. Title-only changes do not parse or rewrite steps/parameter data.
Input is limited to 2 MiB, 100 selected cases and 1,000 steps per case; individual
content values to 64 KiB. Requests also respect configured ADO body bounds.

```sh
npx --no itestflow-harness edit-cases --input .harness/runs/case-edit/proposal.json
# Review the destination, revisions, complete before/after changes and fingerprint.
npx --no itestflow-harness edit-cases --input .harness/runs/case-edit/proposal.json --execute --approval <preview-fingerprint>
```

Preview is the default; `--dry-run` is its explicit alias. It performs authenticated
reads and zero remote mutations. Its JSON contains case content: retain it only
in private consumer artifacts. Obtain explicit authorization for that exact
preview before using `--execute`; the flag alone supplies no approval fingerprint.
The approval binds the destination, proposal, and before/after content for each
case. Execution rereads the targeted fields and uses the current revision as its
write guard. A change to an unrelated field, such as a tag, keeps the approval valid.

## Outcomes and recovery

Only `System.Title` and `Microsoft.VSTS.TCM.Steps` may be patched. Every write
tests `/rev` and is followed by an uncached read of the case and new revision.
Unrelated fields, relations, parameters, tags and automation pointers are not
written. No-op cases generate no PATCH. The existing bounded client owns requests
and fsynced, sanitized delivery receipts under `.harness/state/integrations/`.

Execution returns per-case `completed`, `no-op`, `failed`, `uncertain` or
`not-executed`, plus the receipt. Incomplete batches exit 1, including acknowledged
writes whose readback is unavailable or mismatched. Independent approved cases
can finish while an affected case awaits review. Retry with the original proposal
and fingerprint. The harness skips completed edits and verifies outstanding work.
Use `--selected 101,102` to resume a subset. For a revised edit, preview and approve
only the affected case and leave it out of the selection for the earlier proposal.

## Refetch and maintenance

Fetch the affected suite/story with `--revisions` into a new `--out` location, preserving the old
manifest, snapshots and failure history. Compare the new revision against the
executed source. Expected-result changes need an explicitly accepted requirement
revision and its evidence; editing ADO does not provide that acceptance. Continue
through [maintenance](maintenance.md), retaining repair budgets, independent review
and two fresh scoped green verification runs. Case edits never mark automation
verified or rewrite frozen execution/generation state.

```sh
npx --no itestflow-harness fetch-suite --plan 1 --suite 2 --revisions --out .harness/runs/case-edit/refetched
```

## Implementation and proof

Reuse test-management's work-item ownership reads, category discovery, the shared
ADO transport and delivery receipts. Keep strict ordinary-step XML editing beside
the existing read-only parser; do not make that compatibility parser a serializer.
Injected-transport, CLI and installed-package tests cover preview/approval,
preservation, conflicts, bounds, partial batches and uncertain readback. They do
not establish live-tenant write compatibility; optional tenant proof is separate.

The revision guard follows Microsoft's [Work Items Update REST 7.1 contract](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1).
Title bounds follow the [documented work-item limit](https://learn.microsoft.com/en-us/azure/devops/boards/work-items/about-work-items?view=azure-devops).
