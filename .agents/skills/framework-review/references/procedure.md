# Framework Review — procedure

<a id="neutral-generation-review-m13"></a>

## Neutral generation review

For maintenance, inspect the old/current source diff and caller impact, every blocker
condition and its current evidence, and the cumulative repair history. For
`requirement-change`, verify the actual owner acceptance and revised expectation
coverage; for `application-change`, verify the external fix against unchanged
expectations. An artifact or closed bug alone proves neither. Refute budget resets,
lost failures, unsupported flake classifications, and `done` based only on unblocking.
Use the [maintenance contract](../../../../docs/maintenance.md).

For generated automation, review the frozen handoff, candidate file hashes, source-to-observation bindings and candidate step/expectation review mappings described in the [automation workflow](../../../../docs/PIPELINE.md). The legacy ADO traceability table below applies to legacy ADO artifacts. Neutral local cases carry `allure.testCaseId`; native cases preserve captured identity using matching link templates or explicit native links with site-qualified `testCaseId` (see [tracker providers](../../../../docs/tracker-providers.md)). Require the actual assertions to preserve source intent, and review operation definitions and lifecycle dispositions. A reviewer identity field alone is not evidence of independent review. User-authorized branch and delivery choices take precedence over template defaults.

Inputs: a diff scope (default: `git diff master...HEAD` plus unstaged changes,
**plus untracked files from `git status --porcelain`** — at the pipeline's GENERATE
gate the generated code is still untracked and a bare diff sees nothing; or the file
list the caller names). Output: the verdict block in §4.

## 1. Mechanical pass (always first — cheap facts before judgment)

```
npx --no itestflow-harness check-conventions --changed
```

Every new FAIL/WARN it prints becomes a pre-confirmed finding (evidence is the
`file:line` it names). Do not re-litigate what the linter already proved; do not
proceed to §2 while the linter itself errors (exit 2).

## 2. Classify the diff by layer

Map each changed file through the pom-architecture layer map: `tests/` → test-classes
+ test-methods; `pages/` → page-classes + element-locators + action-methods +
validation-methods; `apis/`/`dbs/` → service-classes; `utils/` + lifecycle scripts →
utility-classes; `resources/testData/` → test-data; config/reporting paths →
pom-architecture's report-output contract. Files outside the layer map (scripts/,
.claude/, docs) get a consistency read only.

## 3. Walk the checklist — each box with its owner

For each box of design-conventions §6 that the diff's layers make applicable, read
the diff against the box; on doubt, open the owning playbook section (the box ↔ owner
mapping is in the §6 text itself) and judge by ITS checklist, not memory. Record per
box: PASS / FAIL / N-A, with `file:line` evidence for every FAIL.

Apply §6, with these review procedures and additional harness checks:
- Generated tests carry identities matching their captured source: Azure `allure.tms`,
  local `testCaseId`, or matching Jira/plugin links with site-qualified `testCaseId`.
  Compare native keys and site/project/plugin binding against the source manifest.
- **Traceability table** (legacy ADO artifacts only, 2026-08-27 ruling): the diff carries
  `execution-tests/ado-suite-<id>/_traceability.md`; it covers every tms id the spec carries,
  every method it names exists on the named class (grep), every API/DB row carries
  a `Why this layer` code from the closed vocabulary (`per-ADO`/`seed`/`oracle`/
  `cross-check`/`reroute`), and every `reroute` names the observable it replaced.
  A missing, stale, method-inventing, or reason-less table is a finding
  (class: `traceability-table-stale`).
- Apply [§4a](../../pom-architecture/references/design-conventions.md#4a-test-data-ownership-method-contracts-and-disposable-inputs) to actual JSON loading, schema dependencies and credential provenance. Reject aggregate schemas, cross-spec bases and indexed/aliased/`Pick` slices of complete spec schemas; genuine business-response slices remain valid.
- Shared operation types need demonstrated reuse; reject generic API classes introduced merely to collect types/constants, and expected outcomes hidden in defaults.
- Check optional attempted identities retained before creation, safe attribution before deletion, lost-response reconciliation, verified absence, failure-path cleanup and preserved original errors under §4a. Inspect negative-input relationships and the documented limits of redaction.
- For case-level candidates, review every step/expectation mapping against actual business behavior, including composed methods. Detect dummy assertions and missing coverage; do not require a second traceability file, direct calls or an automated method resolver. Receipts prove case-level assertion execution only.
- Classify each changed/generated page against observed supported entry under [page-classes practice 3](../../page-classes/references/playbook.md#3-every-directly-routable-page-exposes-navigate). Confirm required public async navigation, configured route ownership/typed parameters, one action step, separate arrival validations, and documented shared/flow-only exceptions. Reconcile customized navigation and ambiguous lexical warnings semantically; reject fabricated entry/no-op methods. Cross-check source direct-entry versus link/menu/redirect steps and preserve authentication/data prerequisites and context ownership.
- For the one-time legacy migration, confirm unchanged source/handoff/config/native identities and release-related scope, classify unrelated repairs normally, and reconcile prior failed/interrupted effects before replay. Require fresh review and two v2 runs.
- For specific list records, refute compliance with [§4b](../../pom-architecture/references/design-conventions.md#4b-record-targeting-on-list-pages): require observed search control/keys/scope/completion, off-page evidence where needed, unchanged source intent, exact same-row identity and uniqueness before acting, explicit scoped absence/ambiguity and justified fallbacks. Reject arbitrary first-row selection, global claims from current-page/virtualized/permission-limited results, stale-result assertions, silent waits/retry/page loops, or a generic list framework where existing methods suffice. Inspect confidential search terms in titles/annotations/native artifacts under utility-classes §20. These are semantic checks; a generic input or clean linter does not prove search capability.
- Review nonstandard test imports for concrete public fixture value. Existing warning suppression is sufficient for reviewed exceptions; no dated ruling or resource-count threshold. Confirmed private API violations cannot be suppressed or baselined. Warnings alone do not block ordinary consumer CI.
- Literal dependency checks do not prove ownership: independently inspect dynamic/helper-mediated loads, indirect type dependencies and the provenance of generated/synthetic inputs.
- Page-map edits honor [its contract](../../automate-test/references/page-map.md)
  (orchestrator-written, drift ledger append-only), and any element with **three or
  more drift-ledger entries** becomes a finding — its selector strategy is wrong, not
  unlucky.
  For a candidate with a page-map repair plan, check the before and replacement
  selectors, the cited browser evidence, and whether the scoped tests exercise
  the intended element. Match the planned ledger cause to the evidence.
- The change is on a feature branch, not master (`git branch --show-current`).
- **Every NEW public action/validation method** in the diff: search `pages/`, `apis/`,
  `dbs/` for an existing equivalent intent (case/suffix-tolerant, legacy `assert*`
  names included, parameterized actions count as coverage). A duplicate of an existing
  intent is a blocking finding (class: `duplicate-action-method`).
- For new technical helpers, apply the [consumer utility reuse rule](../../utility-classes/references/playbook.md#13-extend-by-pattern-matching-the-canonical-facades) and check existing callers of any changed utility.
- **Record-creating test data**: mutable inputs live in per-case `tc<id>` clusters
  (ids matching the tests' `allure.tms`), suffix-tolerant bases carry the TC id,
  and no two tests consume the same mutable key (class: `shared-case-data`) — the
  data rows of ONE parameterized case sharing its cluster and tms id are the
  sanctioned exception, not a finding.
- **New SQL** in the diff: when `resources/Queries/` already holds a matching team
  query, the field must derive from it (`@param`-parameterized, single statement,
  sample literals stripped) — from-scratch SQL the library covers is a finding
  (class: `query-library-bypassed`); raw sample literals surfacing in test data or
  code is a finding (class: `query-sample-literal-leaked`). Exported library files
  themselves are never edited in a diff (README/index maintenance excepted).
  Consumer-owned `<application>-discovered.md` documents are the recorded exception:
  require immutable reviewed operation authority, bounded schema evidence, matching
  configured-runtime verification, fresh-schema reuse checks and atomic promotion.
  Refute invented status meanings, copied runtime values, implicit mutation recipes,
  changed supplied exports or discovery used to bypass lifecycle/UI/review gates.
- **New API endpoints** in the diff: when `resources/apisCollections/` already holds
  a matching request, the `<op>_serviceName` field / `integration/*_api.json` entry
  must derive from it (path as the field, base URL via config/env keys, payload as
  typed parameters) — from-scratch endpoint definitions the collection covers are a
  finding (class: `collection-library-bypassed`); collection sample literals
  surfacing in test data or code are a finding
  (class: `collection-sample-literal-leaked`). Supplied collections change only
  through their import ritual. Separate observed collections require reviewed,
  sanitized capture provenance, configured runtime verification, resolved lifecycle
  and authentication contracts, and their incremental promotion ledger. Confirm
  business-method/supplied-source precedence, visible conflicts and no invented
  endpoints, oracles or captured values. Collection export is not a reuse gate.
  Additionally: `integration/*_db.json` connection coordinates
  contradicting `src/config/databases.ts` are a finding
  (class: `db-config-forked`).

## 4. The verdict block (fixed format)

```
FRAMEWORK REVIEW — <scope> — <date>
Reviewer: <independent subagent | self (smoke test only)>
Mechanical pass: <n> FAIL / <n> WARN (new)
Boxes: <n> PASS · <n> FAIL · <n> N/A

F1. Verdict: confirmed | Blocking: yes|no
    Where: <file:line>
    Rule: <skill + section, e.g. element-locators §8>
    Scenario: <what goes wrong if shipped>
    Class: <kebab-slug, e.g. strict-mode-papered, secret-in-title>
    Fix: <route to the owning skill + one-line direction>

OPEN-DECISION notes: <touched open decisions, if any>
Questions (unproven): <suspicions needing the author's answer>

VERDICT: APPROVE | CHANGES-REQUIRED (any blocking finding ⇒ CHANGES-REQUIRED)
```

## 5. After the verdict

- Append each finding's `class` to the consumer’s `.harness/state/review/class-ledger.md` (use the [template](../assets/class-ledger-template.md)) (date,
  class, file). **Three entries for one class** ⇒ add a proposal line to the ledger:
  either a concrete new rule for `scripts/check-conventions.mjs` or "cannot mechanise
  because <reason>". Implementing the rule is a normal reviewed change.
- When the review gates the automate-test pipeline: CHANGES-REQUIRED loops back to
  GENERATE (fix via the owning skills, re-review); APPROVE releases VERIFY/commit.
- Never fix and approve in the same breath as the reviewer — findings go back to the
  author (or the session acting as author), the fix lands, the re-review is scoped to
  the diff since the last verdict.
