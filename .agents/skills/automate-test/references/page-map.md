# Consumer page map

One reviewed file per application page at `<projectRoot>/.harness/knowledge/ui/<page-slug>.md`
(e.g. `login.md`, `checkout.md`), named by a stable page slug and created from the
immutable [template](../assets/page-map-template.md). Record reviewed facts in that
consumer folder, never here. The page map is the compounding asset of this pipeline:
every suite run makes the next one cheaper.

- The orchestrator stages and reviews observations from the current
  [automation workflow](../../../../docs/PIPELINE.md). REFINE and AUTHOR reuse reviewed
  facts alongside the accepted scenario and current evidence. The scenario defines the
  expected outcome.
- Use a stable, project-wide page slug. Include the application in the slug when two
  configured browser targets have pages with the same name.
- Repeated observations are safe to reuse. When an existing fact conflicts, reconcile it
  against current evidence. Selector replacements use the verified repair path below.
  Keep the drift ledger append-only, including during Git conflict resolution.
- **Escalation**: an element with **three or more drift-ledger entries** is flagged
  in the next framework review — its selector strategy is wrong, not unlucky.
- **No secrets, ever**: user handles (`users.customer`) and `defaults.*` key names are
  fine; values are not.

Template sections: Identity (URL patterns), Elements (business name → best selector, in
the element-locators strategy order), Login & session (landmarks), Rendered strings (per
locale, exact), Network (endpoints the page calls — candidates for `integration/` and
`Apis<Domain>`), Gotchas (iframes, timing, RTL, dialogs), Drift ledger
(`old → new + cause + date`). Keep the `## Drift ledger` heading: `harness-metrics`
counts locator drift from it.

## Exploration and review

During a successful browser attempt in EXPLORE, follow the actual interaction or
read with a sanitized, structured fact in the existing evidence API.

```js
await context.evidence('observation', {pageMap: {
  page: 'orders', kind: 'locator', name: 'Edit order save (en)', strategy: 'role',
  selector: "page.getByRole('dialog', { name: 'Edit order', exact: true }).getByRole('button', { name: 'Save', exact: true })"
}});

await context.evidence('observation', {pageMap: {
  page: 'orders', kind: 'locator', name: 'Delivery address (fr)', strategy: 'label',
  selector: "page.locator('#delivery').getByLabel('Adresse', { exact: true })"
}});
```

Record one fact at a time. Reuse verified locators and apply the
[locator playbook](../../element-locators/references/playbook.md#3-choose-the-selector-by-the-evaluation-order)
to new or repaired controls. The accepted strategy values are `id`, `role`,
`label`, `test attribute`, `name`, `relative CSS` and `relative XPath`.
Keep existing verified entries as written.

For `role` and `label`, store the full single-line Playwright expression in
`selector`, including the frame, component or dialog chain, role where applicable,
observed name or label, and `exact: true`. Review this as text. Never execute
stored expressions. Verify that the original action or assertion used the unique
target in that scope. Record the locale when relevant and recheck it before reuse.

For `entry`, `search`, `landmark`, `text`
or `note`, use `{page, kind, name, value}`. For search, record the observed key,
scope or query completion signal with a descriptive name. Include relevant role or
locale in the name of a scoped fact. Use single-line values. Exclude personal data,
session values, absolute URLs and transient IDs. Capture stable labels and routes
only when the evidence supports them.

At the end of EXPLORE, pass an input containing the same `executions` array used by
PREPARE. This writes review candidates under `.harness/knowledge-candidates/ui/`.

```text
npx --no itestflow-harness generate ui-candidates --input .harness/state/ui-exploration.json
```

Review the returned facts and their run, scenario and evidence references. Pass
`"uiReview": {"accepted": ["<candidate-id>"]}` to `generate prepare` with the accepted
IDs. Omit candidates that remain uncertain or require redaction. PREPARE reassesses
the bound evidence, then updates the selected maps and prints their paths.
The staging result reports how many invalid observations it omitted. Use an empty
selection when the run has no reusable fact. If preparation stops during publication,
rerun PREPARE for the same source to resume the reviewed selection.

## Verified locator repairs

Check readiness, frame, dialog, component and record identity before replacing a
locator. Stop and report unresolved ambiguity. Exercise the intended action or
assertion with the replacement during scoped browser diagnosis.
Use the same execution scenario ID, environment and browser
target as the affected case. Record the new locator as `pageMap` and include
`pageMapRepair: {oldSelector, cause}` in the same evidence object. Both values
must be safe to publish. Reference that evidence in the classified generation
candidate input.

```json
{
  "uiRepairs": [{
    "sourceScenarioId": "orders-heading",
    "execution": {
      "snapshot": ".harness/runs/repair/inputs.json",
      "runRoot": ".harness/runs/repair"
    },
    "evidenceId": "artifact-replacement-locator"
  }]
}
```

Review the candidate's `pageMapPlan` in generation history against the repair
evidence and scoped tests. The second green writes the exact planned map change,
including the active selector and its drift row, after both verification receipts
are recorded. If delivery is pending, resolve any map conflict and retry delivery
from the same revision.

```text
npx --no itestflow-harness generate page-maps --id <source-id>
```

Replay recognizes already applied pages. After the second green, status stays
`PAGE_MAPS_PENDING` until every planned page is saved. An unrelated edit still
invalidates the frozen candidate. Each page is updated atomically. Keep the repair
evidence until delivery so the workflow can recheck it.

Network rows link to reviewed API knowledge and its capture/verification provenance;
they do not copy captured payload values or turn responses into expected outcomes.
The shared browser runtime saves unreviewed API candidates separately. Use
[observed API review](../../../../docs/reference/api.md#observed-api-knowledge) before
deriving services or prerequisite routes. Durable capture retains only fixed public
route words and removes unknown segments. Establish opaque segments from permitted
evidence; never guess a route template or change a retained literal. Preserve
supplied-contract conflicts and unresolved gaps.
