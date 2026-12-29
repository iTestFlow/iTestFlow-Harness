# Local input route

For new UI pages use ui.goto and native-backed interactions. See [UI migration](../../../../docs/reference/ui-readiness.md).

For current neutral generation, [the automation workflow](../../../../docs/PIPELINE.md) owns the
candidate mapping, case-level assertion gate and explicit legacy migration. The ADO
traceability artifact below applies to legacy layouts only. Generated business code
uses ordinary validation parameters, built-in isolated fixtures by default and direct
domain teardown under [§4a](../../pom-architecture/references/design-conventions.md#4a-test-data-ownership-method-contracts-and-disposable-inputs).


For a local source, load it with `scripts/load-local-source.mjs` from the installed
package and the explicitly selected consumer environment. No ADO configuration,
credentials, network request or AgenTeX installation is needed for this route.
Keep the original source immutable, retain its fingerprint and external references,
and put refinement notes in consumer run storage. Preserve every expected result.
Missing facts are reported, not guessed. Existing helpers and fixed parameterized
definitions remain valid; no catalog migration is required. Imported team resources
are immutable sources for derived assets.

Local Markdown and JSON use the current neutral generation workflow above.
This playbook retains the earlier Azure DevOps artifact layout for compatibility.

# Automate-Test Playbook

## Compatibility scope

The numbered sections describe the historical Azure DevOps layout. For active
execution, repair budgets, verification and delivery, follow the
[automation workflow](../../../../docs/PIPELINE.md). Inspect existing artifacts for
migration or compatibility and reconcile uncertain effects before replay.

---

## 0. Preflight, triage & branch (run once per pipeline, minutes)

### 0a. Checks

| Check | Command | On failure |
|---|---|---|
| Check the legacy Azure parser | `node node_modules/itestflow-harness/scripts/fetch-ado-suite.mjs --self-test` | Report any failing parser checks |
| Azure config | `.harness/integrations.json` (or the legacy `azure` section of `config/project.json`) | Ask the user, then configure it through the harness-setup skill |
| PAT | script exits 1 with a clear message if `AZURE_PAT` / `AZURE_DEVOPS_EXT_PAT` missing in `.env` | Ask the user to fill `.env` (never ask them to paste the PAT in chat) |
| Browser exploration (EXPLORE only) | `npx --no itestflow-harness check` reports `browser exploration` ready | Rerun `npx --no itestflow-harness setup`, which downloads the browser for the CLI the harness ships with |
| Playwright deps (VERIFY only) | `npx --no itestflow-harness check` reports `generation verification` ready | Install the versions it names — use the registry approved for the consumer project |
| Conventions linter clean | `npx --no itestflow-harness check-conventions` | Report new violations and check the relevant diff and baseline |

The PAT needs **Work Items: Read & Write**, **Test Management: Read & Write** (both
verified in this project), and **Code: Read & Write** for PR creation.
For EXPLORE, follow the configured native-runtime readiness and handoff checks in
[automation workflow](../../../../docs/PIPELINE.md).

### 0b. Triage — depth from blast radius × reversibility

Triage inputs are the suite's case titles and steps — with only a suite id in hand,
run 0a and 0c now and **finalize triage right after FETCH prints its case table,
always before dispatching EXPLORE**. Take caution from the worse answer; re-triage
when a case turns out riskier than its suite name suggested.

| The suite's cases… | EXPLORE mode | Extra guard |
|---|---|---|
| Read-only (navigation, content, search, dashboards) | sequential | configured targets |
| Create records (quotes, registrations, uploads) | sequential by default | seed/cleanup plan reviewed before dispatch |
| Hard-to-reverse (payment, policy issuance, cancellation, anything sending real notifications) | sequential, human-in-the-loop ONLY | write-steps flagged in REFINE; never dispatched autonomously; disposable data only |

### 0c. Branch — before anything touches a file

All pipeline work rides a purposefully-named feature branch; **nothing is ever
committed to or pushed to master directly** (repository rule, with optional advisory hooks). In order
(Bash tool — the `&&` chains are not PowerShell 5.1 syntax):

1. **Dirty tree is a STOP.** `git status --porcelain` must be empty; anything else
   is reported to the user (whose work is it? commit/stash is their call) — never
   silently stashed, never carried onto the automation branch.
2. **Resume before create.** `git branch --list "automation/ado-suite-<suiteId>-*"`
   — if a branch exists, `git checkout <it>` and skip step 3 (never restart from
   master while an automation branch for the suite has unmerged work).
3. **Create fresh**: `git checkout master && git pull && git checkout -b
   automation/ado-suite-<suiteId>-<feature-slug>`. If the pull fails (diverged
   local master, proxy), report it and ask whether to proceed from local master —
   don't guess.

---

## 1. FETCH — pull the suite from Azure DevOps

```
npx --no itestflow-harness fetch-suite --plan <planId> --suite <suiteId>
npx --no itestflow-harness fetch-suite --suite <suiteId>            # azure.testPlanId set in config
npx --no itestflow-harness fetch-suite ... --env <env>              # when the user said "on <env>"
npx --no itestflow-harness fetch-suite --list-plans                 # discovery
npx --no itestflow-harness fetch-suite --list-suites <planId>       # discovery
```

The script (zero-dependency Node, REST + PAT — it does not need the az CLI) resolves
org/project from `config/project.json`'s `azure` block, fetches every test case in the
suite (steps XML parsed, shared steps inlined, parameter data tables extracted), and
writes:

- `execution-tests/ado-suite-<suiteId>/tc-<id>-<slug>.md` — one AgenTeX spec per test case, in
  the exact markdown grammar the browser-testing skill expects (Target from the
  default environment's `portalUrl`, expected results as acceptance criteria,
  steps as a stateful scenario chain).
- `execution-tests/ado-suite-<suiteId>/_suite.json` — the manifest: case ids/titles/tags, the
  raw parsed steps per case (the ADO source of truth for phase 4, independent of any
  spec refinement), spec-file map, and `suggestedFeature` / `suggestedSpecFile` /
  `suggestedDataFile` for phase 4.

Then **show the user a table** of fetched cases (id, title, steps, state) before
continuing. Refetching overwrites raw fetched `.md` files but **preserves any spec
carrying a `## Refinement log`** (use `--force` to overwrite those too). Hand edits
outside the REFINE phase belong in ADO, not in these files.

Failure handling: exit 1 = config/PAT missing (fix `.env` / config); exit 2 = PAT
rejected (regenerate with the scopes above); exit 3 = wrong plan/suite id OR the
suite exists but holds zero test cases — in both cases STOP the pipeline and report
(offer `--list-plans` / `--list-suites`), never proceed with an empty manifest;
exit 4 = network/API (corporate proxy or org URL — try
`--org-url https://dev.azure.com/your-org` style URLs).

---

## 2. REFINE — make the fetched specs executable (scope-preserving)

ADO manual steps are written for humans. Before running anything, review EVERY
fetched spec and restructure only as much as smooth agent execution needs. This
phase changes **how steps are expressed — never what the test case covers or
proves**.

Allowed (log each change):

- Add the plumbing steps a human does implicitly: open the portal, login as a
  handle from `environments/<env>.json` `users`, dismiss cookie banners/popups.
- Resolve every precondition expressed as prose (e.g. "user has an active paid
  policy", "a pending cancellation request exists" — any state a case assumes
  before its own steps) against
  [prerequisite-dictionary.md](prerequisite-dictionary.md) — the costed map of the
  plan's recurring state chains. Expand it into explicit seed steps: `api:`/`db:`
  where the dictionary records a sanctioned route (catalog entries only — a
  route the catalog lacks becomes a PROPOSED entry, same flow as the query library
  below); where the dictionary says GUI-only, prepend the chain's steps or point to
  the tc that builds the state, and copy its consumability warning
  (consumed-per-run / poisons-shared-state) into the spec's Notes. A prose state
  the dictionary doesn't know is **NEEDS-FIXTURE**: report it with the NEEDS-DATA
  list and, once the route is resolved, add the entry — the dictionary is a living
  document, updated in the same PR as the refinement that discovered the gap.
- Split compound steps, reorder mis-ordered ones, make vague actions concrete
  ("enter valid data" → the exact fields and where each value comes from).
- Bind every data need to a real source: `users.<handle>`, `defaults.password` /
  `otp` / `captcha` / `Iqama`, or a disposable value (`qa.tester@example.com`
  pattern) for data the case invents. Reference handles symbolically — never paste
  secret values into a spec.
- Convert verification intents that have a cataloged path into `api:` / `db:` steps
  (entries in `integration/*_api.json` / `*_db.json` only — an uncataloged need is
  noted as a gap, not improvised). Consult `resources/Queries/` (the team's DB-query
  knowledge library) to recognize which verification/seed intents the team already
  has SQL for: a library query a case needs but the catalog lacks becomes a PROPOSED
  catalog entry — adapted per `resources/Queries/README.md` (single statement,
  parameterized, sample literals stripped, connection coordinates mirroring
  `src/config/databases.ts` — the named catalog — credentials only via the
  environment variables it reads), added to `integration/*_db.json` and confirmed
  with the user before EXPLORE. Never SQL invented from scratch when the library
  already knows the tables. Symmetrically, consult `resources/apisCollections/`
  (the team's API-collection knowledge library) for api intents: a collection
  request a case needs but the catalog lacks becomes a PROPOSED catalog entry —
  adapted per `resources/apisCollections/README.md` (auth and base URLs via env
  keys, sample literals stripped), added to `integration/*_api.json` and confirmed
  with the user before EXPLORE. Never HTTP invented from scratch when the
  collection already knows the endpoint.
- Tag each expected result's proof layer as you resolve it (the 2026-09-01
  validation-layer ruling): does this need the GUI to prove it, or does an API/DB
  check prove it better? Cataloged `api:`/`db:` steps and the service layers are
  the destinations for the latter; the tag guides GENERATE's `verify*` placement
  and lands in the Refinement log like every other change.
- Mark the stateful chain and make per-step expected results explicit.

Forbidden:

- Dropping, weakening, or rewording-away ANY expected result that came from ADO —
  every validation point must survive, traceably.
- Adding validations beyond the case's scope (the standard "no console errors" AC
  is boilerplate, not scope creep), changing the covered flow, or inventing expected
  results ADO doesn't claim.
- Inventing data that must be real (accounts, credentials, national ids): when
  `environments/<env>.json` can't supply it, list the case under **NEEDS-DATA** in
  your message to the user and mark its spec `Notes: blocked — needs data` — never
  guess.

Close each spec with a `## Refinement log` section listing the changes ("- step 2
split into 2–3; added login as users.customer; bound OTP to defaults.otp") or
`- no changes needed` when the fetch is already clean. That section doubles as the
refetch-preservation marker (the script skips refined files unless `--force`). If
ADO steps changed upstream, refetch that suite with `--force` and redo this phase
using the old refinement log as a guide. When refinement reveals the ADO case itself
is broken (impossible order, missing AC), tell the user — the source of truth is
fixed in ADO, not silently patched here.

Two refinement assists:
- Consult the **page map** (`.harness/knowledge/ui/`) first — element names, login
  landmarks, and gotchas already proven for these pages make concretization exact
  instead of guessed.
- A case too ambiguous to refine on paper routes to a live walkthrough:
  `/define-flow execution-tests/ado-suite-<suiteId>/tc-<id>-*.md` — the user answers each
  ambiguity while the step executes, and the proven spec it saves becomes the
  refined spec (record the walkthrough in the Refinement log).

---

## 3. EXPLORE — shared native runtimes

Use the current [automation workflow exploration and handoff](../../../../docs/PIPELINE.md). Browser, API and DB observations enter the execution-core evidence boundary. Preserve source-to-assertion bindings and lifecycle dispositions for generation. Do not weaken an expectation to fit an observed defect.

For a specific list record, observe suitable search, supported identifiers, actual coverage and a query-specific completion signal under [§4b](../../pom-architecture/references/design-conventions.md#4b-record-targeting-on-list-pages). Record limitations/fallbacks and preserve pagination, sorting or browsing intent; generation consumes this evidence through intent-named page methods and exact row identity checks.

For standalone manual execution with no code generation, route to [execute-test](../../execute-test/SKILL.md) and [manual execution](../../../../docs/manual-execution.md). That route produces reports and defects without changing POM code or tracker state. It is not the automation pipeline's exploration handoff.

---

## 4. GENERATE — skill-first POM automation

Inputs: the source cases and refinement from phase 2, the assessed exploration and
frozen generation handoff described in [automation workflow](../../../../docs/PIPELINE.md), the git-tracked
`.harness/knowledge/ui/` (selector, landmark, and rendered-string authority proven by
earlier runs), and the existing framework code as the living style reference.

Before selecting a supported subset, retain the complete original neutral source.
Record each excluded case's known status and explanation. Capture pre-execution
blockers in notes bound to that source's fingerprint and assessed exploration
outcomes through a report-only observation descriptor. Supply preparation's optional
`reporting: { "source": "<full-source.json>", "notes": "<blockers.json>", "observed": "<observed-scope.json>" }` paths;
generation still accepts only the unchanged, supported subset with assessed evidence.
For existing history, associate it explicitly with `generate report --id <source-id>
--scope <full-source.json> --input <blockers.json>`, adding `--observed <observed-scope.json>`
for reassessed outcomes. The descriptor has `source`, `executions` and case-level
`bindings` (`{sourceScenarioId, runId, scenarioId}` once per observed source case).
It retains all execution statuses, including skipped and unresolved cases, without
weakening generation preparation. Later automatic reports and `report --id` retain
that context. See [case results and blocker notes](../../../../docs/reporting.md#case-results-and-blocker-notes).

**Route through the skills — never from memory** (CLAUDE.md's common-flow order):

**Reuse gate (2026-08-24 ruling) — before writing ANY new action or validation
method** in steps 3–4: build the method inventory once per GENERATE pass — grep the
public method surface across all three business homes (e.g.
`grep -rn "async [a-zA-Z]" src/pages/ src/apis/ src/dbs/`) — then, for each business step a case
needs, reuse or extend an existing equivalent per action-methods practice 8
(case/suffix-tolerant search, legacy `assert*` names included; parameterized actions
count as coverage). Create a new method only when nothing covers the intent, via the
owning skill. The PR description lists the methods newly created per case; the
independent framework-review re-checks every new method against the inventory.

For technical helpers, apply the [consumer utility reuse rule](../../utility-classes/references/playbook.md#13-extend-by-pattern-matching-the-canonical-facades).

1. `pom-architecture` — layer decisions; which pages/services exist vs. are new.
2. `test-data` — `resources/testData/<Feature>TestJsonFile.json`: inputs and expected
   values from the ADO steps (copy expected strings EXACTLY as the app renders them,
   not as ADO paraphrases them — the harvest notes are the authority, and the string
   must match the locale the environment actually renders: source wording may differ from the configured application locale). Externally provisioned access goes to
   `process.env`; fixed synthetic/invalid inputs stay in paired JSON; disposable
   generation and local schema ownership follow [§4a](../../pom-architecture/references/design-conventions.md#4a-test-data-ownership-method-contracts-and-disposable-inputs). Mutable
   inputs land in per-case `tc<id>` clusters (id = the case's tms id from the
   manifest); record-creating bases carry the TC id inside the value where the field
   tolerates a suffix — format-constrained fields get distinct valid per-case values
   instead — and compose with the module timestamp (test-data practice 7). Shared
   read-only families (error messages, app-universal expectations) stay file-level.
3. `page-classes` + `element-locators` + `action-methods` + `validation-methods` —
   extend existing page classes first; new ones only when the journey enters a page
   no class covers. Selectors come from the harvest notes, re-ranked by the
   element-locators strategy order.
4. `service-classes` — every seed/cleanup that has an API/DB path (iron law 8: never
   seed through the GUI). Harvested network calls are the endpoint candidates; the
   `integration/` catalog and the named DB catalog `src/config/databases.ts`
   tell you what backends exist; `resources/Queries/` tells you what SQL the team already
   uses — source `<operation>_query` fields from it first (service-classes practice
   3: derive-only, `@param`-parameterized, never raw); `resources/apisCollections/`
   tells you what endpoints and payload shapes the team already uses — source
   `<operation>_serviceName` fields from it first (service-classes practice 3:
   derive-only).
5. `test-classes` + `test-methods` — one spec per ADO suite is the single-feature
   default, `tests/<Feature>Tests.spec.ts`. Naming resolution, in order:
   - `<Feature>` starts from the manifest's `suggestedFeature`. If that is the
     fallback `Feature` (non-Latin suite name), derive an English feature name from
     the cases' domain and confirm it with the user — never ship
     `FeatureTests.spec.ts`.
   - The target file already exists and its describe/feature matches this suite's
     domain → EXTEND it, adding only the manifest tms ids it lacks. It exists but
     covers a different app/feature (foreign describe title or tms ids) → pick a new feature-law name instead (e.g.
     `ApplicationLoginTests`).
   - A suite spanning multiple features splits into one spec per feature — the
     feature-naming law beats "one file per suite".
   - Record the outcome in the manifest: `"resolvedSpecFiles": ["tests/…"]`.

   One test per supported test case. Keep `stepCount: 0` and other blocked cases in
   the original reporting inventory with their recorded blockers; do not generate
   them. Each test's first body lines:
   `allure.feature('<describe title>')` then `allure.tms('<TC id>')` — the ADO id
   from the manifest, one per test. A parameterized case (manifest `dataTable`)
   becomes one test per data row, titled with the distinguishing param value, all
   rows sharing that case's tms id, the rows an array INSIDE that case's `tc<id>`
   cluster — a record-creating row composes its distinguishing param value into the
   base before the timestamp, so sibling rows never collide. Tags from
   the ADO tags where they map to the repo's tag set. Login strategy for the spec
   (beforeEach login vs storage state) is a test-classes decision — surface the
   choice to the user when the suite is login-gated.

Environment note: page navigation resolves through the owning application's configured
URL, or the runner's `baseURL` when the project uses relative routes. Follow
[page-classes practice 3](../../page-classes/references/playbook.md#3-every-directly-routable-page-exposes-navigate); preserve source link/menu journeys. If configuration differs from the cases' target
(`_suite.json.target`), raise that mismatch rather than hardcoding URLs in specs.

Before leaving this phase, the diff must pass an **independent framework review**:
invoke the `framework-review` skill with a fresh subagent as the reviewer (never the
session that generated the code), handing it the explicit changed-file list from
`git status --porcelain` — generated files are still UNTRACKED here and invisible to
a bare `git diff`. CHANGES-REQUIRED loops back into this phase — fix via the owning
skills, re-review the delta; **two CHANGES-REQUIRED verdicts on the same finding
class ⇒ stop and put the disagreement to the user** (it is probably an open
decision), never a third silent loop. Only an APPROVE verdict releases VERIFY.

---

## 5. VERIFY — current verification and legacy state

Use [current verification](../../../../docs/PIPELINE.md#8-verify) for two
independent scoped processes on the same reviewed candidate. The verifier sets
zero retries. On failure, use [maintenance](../../../../docs/maintenance.md) to
classify the outcome, verify unblock conditions and plan the repair before
resuming. Keep scoped diagnostic runs separate from verification evidence.

Historical Azure classifications in `_verify-state.json`:

| Class | Signal | Action |
|---|---|---|
| Script defect | wrong/brittle locator, timing, wrong test data, strict-mode violation | Fix via the matching skill (element-locators for locators, etc.), re-run |
| Data reusability (script-defect family) | passed an earlier run, now fails with already-exists / duplicate / unique-constraint / leftover-record symptoms — typically on the confirmation run | Fix via the test-data reusability ladder (practice 8): per-case + per-run unique data → API/DB seed-and-cleanup (consult `resources/apisCollections/` / `resources/Queries/`) → GUI cleanup in teardown under design-conventions §4a ONLY when no lower-layer path exists (flag it in the PR). Record as `script-defect` with note `data-reusability: …` |
| App defect | EXPLORE phase saw the same failure on the manual path | Keep the assertion and failure; prepare an editable draft through [bug-report](../../bug-report/SKILL.md); link a verified existing/filed issue only |
| Environment | connectivity, credentials, seed API down | Report BLOCKED to the user; do not "fix" the test around it |
| Unclassifiable | EXPLORE was skipped, no manual-path data | Retain unresolved cause and evidence. Investigate through the current maintenance workflow |

Legacy `execution-tests/ado-suite-<suiteId>/_verify-state.json` records a source
fingerprint and each case's `status`, `rounds`, `greens`, `classification` and
`note`. A single green meant `pending-confirmation`. Compatibility publication
still requires two scoped greens for `passed`. `metrics` reads legacy terminal
states for triage. Current repair budgets, approvals and status come from
`generate status` and generation history. Preserve assertions and failed results.

**Every locator repair proposes a drift entry**: record `old → new + cause + date`
in `.harness/knowledge-candidates/ui/`; review and sanitize before appending to the
page's drift ledger in `.harness/knowledge/ui/<page>.md`. Three drift entries for one
element = flag it in the next framework review — that selector strategy is wrong,
not unlucky.

---

## 6. DELIVER & REPORT

These are the historical Azure delivery artifacts. For active delivery, use the
[selected provider's preview, approval and recovery contract](../../../../docs/tracker-providers.md#deliver-and-recover).

1. **Lint gate**: `npx --no itestflow-harness check-conventions --changed` must show 0 new FAILs
   (--changed includes staged and untracked files).
2. **Traceability table** (2026-08-27 ruling): write
   `execution-tests/ado-suite-<suiteId>/_traceability.md` — one section per test case, one row per
   executable step: `| # | Step | Method | Class | Layer | Why this layer |`
   (Layer = UI / API / DB), mapping every refined step to the business method that
   implements it (composed calls listed together; nested plumbing like a token fetch
   noted once at the top). **Why this layer** is filled ONLY on API/DB rows (UI rows
   get `—`): a code from the closed vocabulary plus one short clause —
   `per-ADO` (the case itself specifies the channel) · `seed` (state built below the
   GUI, iron law 8) · `oracle` (the expected result is only observable in that
   channel) · `cross-check` (second channel strengthening a UI assertion) ·
   `reroute` (the original observable is unreachable; the clause MUST name what it
   replaces — the detailed story stays in the spec's Refinement log). Codes combine
   with `+` (`oracle+reroute`); extending the vocabulary is a design-conventions
   change, never a per-file invention. Skipped/blocked cases get a one-line entry
   stating why. **Correction:** `execution-tests/` is fully gitignored by this framework's
   delivery convention — `git ls-files execution-tests/` is empty, and no suite delivery ever
   commits an `execution-tests/ado-suite-*/` folder. This file is therefore local-only, NOT a
   committed/versioned artifact — its content reaches the PR only via the
   description matrix or a separately authorized PR comment. The legacy framework
   review cross-checks the local file against the spec.
3. **Commit ONLY the pipeline's artifacts** on the `automation/ado-suite-<suiteId>-*`
   branch: the generated `tests/` / `pages/` / `apis/` /
   `dbs/` / `resources/testData/` files, `.harness/knowledge/ui/` updates, and the
   class-ledger row. `execution-tests/ado-suite-<suiteId>/` (including `_traceability.md`,
   `_verify-state.json`, `_suite.json`) stays local-only per the gitignore — never
   `git add` it, never force-add against the ignore rule. Run `git status --porcelain`
   first — anything else in the tree is REPORTED to the user, never swept into the
   suite PR. Message: suite, cases automated, verify matrix. Never on master (the
   harness guard warns about master pushes; remote branch policy must enforce them).
4. **Push**: Compare `git rev-parse HEAD` to `git ls-remote --heads origin refs/heads/<branch>` for the approved feature branch and remote. If they match, the commit is already published. Otherwise use `git push -u origin <branch>` and verify the remote ref resolves to that commit before creating the PR.
5. **Pull request** (authorized external delivery; preview without `--execute` first):
   ```
   npx --no itestflow-harness pr --title "Automate ADO suite <suiteId> — <suiteName>" --description-file <path> --json --execute
   ```
   Record the result in the manifest: `"pr": { "id": <n>, "url": "..." }` in
   `_suite.json`. The description carries: the TC ↔ test ↔ verify-status matrix, a
   pointer to the (local-only) `_traceability.md` (the full TC ↔ step ↔ method ↔ layer
   matrix stays local because `execution-tests/` is gitignored).
   keep the description within the adapter’s 4000-character limit; longer text is
   refused without truncation. Additional PR comments require separate authorized
   delivery and are not posted by this command.
   The description also carries: defects found during EXPLORE (with evidence paths),
   what was NOT automated and why, the suite's current NEEDS-HUMAN QUEUE entries
   (from `npx --no itestflow-harness metrics` — terminal cases must not hide in run
   reports), the methods newly created per case (the
   reuse-gate output), any
   GUI cleanup last resorts under design-conventions §4a (reusability-ladder step 3 flags), and
   the framework-review verdict. A nonzero exit means delivery is incomplete;
   inspect the redacted diagnostic and receipt before retrying.
6. **Publish outcomes to ADO** (opt-in, confirm with the user first — it writes to
   the shared plan; once per pipeline, never per loop iteration):
   ```
   npx --no itestflow-harness publish-results --suite <suiteId> --dry-run
   npx --no itestflow-harness publish-results --suite <suiteId> --execute
   ```
7. **After the PR is merged** (merged is not "PR opened" — check the PR's status via
   its recorded URL or the REST API before this step):
   ```
   npx --no itestflow-harness publish-results --suite <suiteId> --mark-automated --execute
   ```
   This sets the standard `Microsoft.VSTS.TCM.*` automation fields and any
   explicitly configured custom automation field on every eligible case whose
   **script works** — VERIFY-passed, or failing on a classified `app-defect` (a
   valid assertion correctly detecting a real bug counts as automated; team ruling
   2026-08-22). Script-defect and environment failures are never marked. The team's
   rule is that a case is "Automated" only once its script is on master. Record
   `"markedAutomated": true` in `_suite.json` after confirming the write. On resume,
   verify the merge and reconcile existing delivery receipts. Preview the marking
   operation and obtain explicit authorization before writing.

**Report to the user** (also the PR description's source):
- Render and share the standard QA report with its Summary and Defects companions.
  Return one complete QA report as the primary deliverable, with verification
  receipts and optional native run reports retained as supporting evidence.
  It must include every originally requested case exactly once, including cases
  blocked, failed, skipped, pending, not run or awaiting review. Preserve recorded
  exploration outcomes separately from automation results; exploration alone cannot
  grant an automation pass or READY. Historical results remain historical after
  subset changes. State separately whether the selected automation
  subset is READY and whether the complete requested scope is finished. Without a
  recorded original inventory, report completeness as unknown. A separate manually
  assembled full-scope summary is unnecessary.
- Matrix: TC id → title → EXPLORE verdict → generated test title → VERIFY status → note.
- Artifacts: `execution-tests/ado-suite-<suiteId>/`, `executions/execu_<ts>/report.md`, the
  generated spec + data files, PR link, Allure TMS links (wired via `allure.tms`).
- Defects: perform the [post-run review](../../../../docs/bug-reporting.md#post-run-review),
  present editable application-bug drafts and evidence, and retain unresolved causes
  as attention items. Filing requires approval of the selected exact previews.
- What was NOT automated and why (blocked cases, missing backends, NEEDS-DATA), the
  methods newly created per case, and any GUI-cleanup last-resorts awaiting a
  backend path.
- The suite's NEEDS-HUMAN QUEUE (`npx --no itestflow-harness metrics`): every
  terminal case — rounds exhausted, blocked, app-defect awaiting triage,
  unclassified — listed by TC id so none hides in the run report.

**Learning step (closes every pipeline — run at session end regardless of merge
state).** Scan the run for durable knowledge and route each item once. The
discriminator: if an existing skill already implies the rule, it is a **gap** →
one ROW in the framework-review class ledger (date, class, file, scope
`pipeline-learning` — the three-row proposal mechanism then works unchanged); if no
skill takes a stance, it is a **decision** → flag it for a Decision-records row
(the team rules, you don't). Page facts → `.harness/knowledge-candidates/ui/` for review before promotion; a broken ADO case →
tell the user to fix it at the source. "Nothing durable this run" is a valid result
— never manufacture learnings.

---

## 7. Resume after a failure

Preserve the failed attempt and follow [repair and recovery](../../../../docs/PIPELINE.md#repairs).
Resume from `generate status`. Keep uncertain effects and cleanup open until
reconciled. Command variations and Playwright retries do not release the failed
candidate gate or earn a green.

---

## 8. State on disk (resume rules)

Use this inventory to interpret existing Azure records. Current resumption uses
[neutral generation state](../../../../docs/PIPELINE.md#where-state-lives).

| Historical phase | Compatibility artifact |
|---|---|
| BRANCH | current branch is `automation/ado-suite-<suiteId>-*` (never master) |
| FETCH | `execution-tests/ado-suite-<suiteId>/_suite.json` exists (with ≥1 case) |
| REFINE | every spec in the suite folder ends with a `## Refinement log` section, and every prose precondition is resolved per [prerequisite-dictionary.md](prerequisite-dictionary.md) (seed steps, GUI-chain expansion, or NEEDS-FIXTURE) |
| EXPLORE | Assessed exploration has a verified frozen [automation workflow generation handoff](../../../../docs/PIPELINE.md), preserving each source expectation and its evidence; missing evidence requires scoped exploration before generation |
| GENERATE | every file in `_suite.json.resolvedSpecFiles` exists and, across them, every manifest tms id appears in an `allure.tms` call (grep `tests/*.spec.ts` before declaring a partial), AND the framework-review verdict is APPROVE |
| VERIFY | `_verify-state.json` shows every case green with `greens ≥ 2` (two consecutive passing runs — the rerun-reusability gate) or records a terminal classification |
| DELIVER | PR exists for the branch (`_suite.json.pr` records its id/url); outcomes published when the user opted in; `--mark-automated` run only after merge |

Legacy refetch preserves refined specs unless `--force` is supplied and carries
forward `_suite.json` keys such as `explore`, `resolvedSpecFiles`, `pr` and
`markedAutomated`. Assess source changes before reusing any refinement.

M12 compatibility: configure the optional ADO adapter in the consumer; see
[ADO configuration and receipts](../../../../docs/azure-devops.md). All external writes
require authorized `--execute`, and incomplete receipts require reconciliation.
Unknown/pending verification states, missing points and stale source fingerprints
refuse publication. Do not use `--all` to bypass verification.
