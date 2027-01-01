<a id="automation-pipeline"></a>

# Automation workflow

Turn local scenarios or Azure/Jira plugin cases into durable Playwright POM
automation. This is the current generation procedure: each phase below describes
its inputs, outputs, commands and gates. Start with [getting started](getting-started.md)
and [configuration](configuration.md) before using these command-level interfaces.
The [canonical conventions](../.agents/skills/pom-architecture/references/design-conventions.md)
and owning specialist skills govern the authored code.

Agents run the pipeline through the
[automate-test skill](../.agents/skills/automate-test/SKILL.md):

```text
/automate-test story <id> on <environment>
/automate-test suite <id> [plan <id>] on <environment>
/automate-test local <source.json> on <environment>
/automate-test local payment-tests.md on qa
```

All source routes follow the same workflow. Standalone
[manual execution](manual-execution.md) accepts the same sources and
produces reports without generating POM code. Dated native-host proof and limits
are retained in the [validation archive](archive/milestones/M15-VALIDATION.md).
Use [tracker providers](tracker-providers.md) for Azure, Xray, Zephyr Scale and
no-plugin selection. Provider adapters share the scripts and skill library.

To update original ADO case titles, actions or expected results, use the separate
[case-editing workflow](ado-case-editing.md). Refetch with `--revisions` into a fresh
output folder and preserve the executed source/history. Revised expectations still
need accepted requirement evidence and the existing maintenance/revision gates;
editing the source does not make automation READY. Jira plugin/local case revisions
use shared [test case design](test-case-design.md) with the same source review gates.

An optional accepted [testing plan](test-planning.md#baseline-and-criteria-contract)
can supply selected scope, risk/criterion links and source/baseline versions. It
does not replace accepted scenario expectations, authorize execution or become a
required phase. Its plan identity is distinct from an ADO test-plan ID; generation
readiness, independent review, verification and repair limits remain unchanged.

```text
SOURCE → REFINE → EXPLORE → PREPARE → AUTHOR → CANDIDATE → REVIEW → VERIFY ×2 → READY → DELIVER
                                        ▲                    │        │                 (optional)
                                        └─ plan repair ──────┴────────┘
```

Each case has three repair rounds. Shared fixes have a separate three-round
budget per source batch. [Explicit approval](#repair-budgets-and-user-approval)
is required for round four and every later round on each affected budget.

| Phase | Purpose | Main output | Command or interface | Further reading |
|---|---|---|---|---|
| [SOURCE](#1-source) | Load scenarios unchanged | Loader record with source fingerprint | `load-source`, `fetch-suite`, `fetch-story` | [Configuration](configuration.md), [Tracker providers](tracker-providers.md) |
| [REFINE](#2-refine) | Make steps executable without changing what they prove | Frozen refinement artifact | Agent work | [Refinement](../.agents/skills/execute-test/references/refinement.md) |
| [EXPLORE](#3-explore) | Run against the configured application | Run snapshot, observations, evidence | Runtime libraries | [Execution model](reference/execution-model.md) |
| [PREPARE](#4-prepare) | Bind each source expectation to an observation | Generation history | `generate-tests.mjs prepare` | [Library interfaces](#generation-library-interfaces) |
| [AUTHOR](#5-author) | Write or reuse POM code | Page, service, spec and data files | Layer skills | [POM architecture](architecture.md) |
| [CANDIDATE](#6-candidate) | Map each scenario to one native test | Candidate revision | `generate-tests.mjs candidate` | [Mapping](#candidate-mapping) |
| [REVIEW](#7-review) | Independent attempt to refute the candidate | Recorded verdict | `generate-tests.mjs review` | [Framework review](../.agents/skills/framework-review/SKILL.md) |
| [VERIFY](#8-verify) | Two scoped green processes | Verification receipts | `generate-tests.mjs verify` | [Compatibility](#verification-compatibility-and-integrity), [Reporting](reporting.md) |
| [READY](#9-ready) | Confirm readiness | Status | `generate-tests.mjs status` | [Verification](#8-verify) |
| [DELIVER](#10-deliver-optional) | Optional, authorized delivery | PR, published native outcomes or local metadata | `pr` (Azure source control), `publish-results` | [Tracker providers](tracker-providers.md), [Azure DevOps](azure-devops.md) |

## Before you start

- Adopt the package into a separate consumer and select its environment profile
  deliberately ([getting started](getting-started.md)). Node 24 is the supported runtime.
- Configure the targets the scenarios need in `.harness/project.json` and
  `.harness/targets.json`: browser ([browser runtime](reference/browser.md)),
  API ([API runtime](reference/api.md)), or SQL Server/PostgreSQL/MySQL
  ([database runtimes](reference/databases.md)). The `environmentMode` (`test`, `protected` or `custom`)
  decides which operations are allowed. In `test`, ordinary permitted mutations need
  no per-operation approval.
- The release dependency supplies the pinned official Playwright CLI. Browser
  binaries and host readiness are checked separately; see the
  [browser runtime](reference/browser.md).
- For verification, the consumer needs Playwright Test **1.66.1**. TypeScript consumers
  enable `allowJs: true`, `checkJs: false` and `maxNodeModuleJsDepth: 1` while keeping
  `strict: true` ([automation workflow](PIPELINE.md#8-verify)).
- Remote credentials are needed only for selected remote reads or delivery.
  Configure `.harness/integrations.json` using [tracker providers](tracker-providers.md).
- Work on a feature branch, following the branch rule that setup adds to the project's
  `CLAUDE.md` and `AGENTS.md`: for example `automation/<source-id>-<slug>` for
  generated suites, delivered through a pull request.

Run harness commands from the consumer folder as `npx --no itestflow-harness <command>`;
`npx --no itestflow-harness help` lists them. The underlying scripts also accept
`--project-root <consumer>`, and the convention checker `--root <consumer>`. Store generation command inputs and review
artifacts under `.harness/state/`, so recording them does not change the candidate's
file snapshot.

## 1. SOURCE

Load the scenarios to automate without changing them. Choose a
[Markdown file or suite](configuration.md#markdown-test-cases), neutral local JSON,
or native Azure, Xray or Zephyr Scale cases exported to the neutral format.
Jira without a plugin uses reviewed local cases and Jira story references.

For “Generate Playwright automation from payment-tests.md”, run
`load-source --source payment-tests.md --environment qa` and review the scope.
Set `source` in the generation input to that same relative Markdown path.
For a subset, pass `--selected TC-001,TC-003` during loading and reporting and
`"selected": ["TC-001", "TC-003"]` in preparation, revision and repair-plan
inputs. Use the returned step positions, including setup, for all observation
bindings and candidate mappings. Generation retains the Markdown provenance
beside the validated source. Run the verified specs in ordinary Playwright CI
without an AI session. For later reports, `generate report --id <source-id>`
uses the retained history.

- **Inputs:** a local source file, for example `.harness/sources/<name>.json` (format in
  [local source format](configuration.md)), or an ADO plan/suite or story ID with
  ADO configured. Jira uses `fetch-story --story <key> --provider jira` or
  `fetch-suite --suite <key> --provider jira` (Xray Test Set / Zephyr cycle).
- **Outputs:** a loader record (`--out`) holding the source's relative path and SHA-256
  fingerprint, with status `LOADED` and `executed: false`. An ADO fetch also writes
  `_suite.json` and one Markdown spec per case under `execution-tests/ado-suite-<suiteId>/` or
  `execution-tests/ado-story-<storyId>/`; `--source-out` exports the neutral format.
- **Rules:** keep the source immutable and preserve every action, expectation and
  external reference. Each scenario needs at least one expectation. Limits are 2 MiB,
  1–500 scenarios and 1–1000 steps per scenario. `LOADED` means the source was read,
  not that anything passed. The loader refuses an existing `--out` destination. ADO
  fetches never change ADO; Jira fetches are also read-only. Parameterized or incomplete native cases fail conversion and
  must be refined into the neutral format explicitly.

Existing `test/ado-suite-*` and `test/ado-story-*` folders need a one-time manual
move; see [fetch storage and migration](azure-devops.md).

```text
npx --no itestflow-harness load-source --source .harness/sources/<name>.json --environment <env> --out .harness/runs/source.json
npx --no itestflow-harness fetch-suite --plan <planId> --suite <suiteId> --source-out .harness/sources/<name>.json
npx --no itestflow-harness fetch-story --story <storyId> --source-out .harness/sources/<name>.json
```

Details: [local source format](configuration.md), [Jira modes](tracker-providers.md) and
[ADO suite/story retrieval](azure-devops.md).

## 2. REFINE

Rewrite human-oriented steps so an agent can execute them, without changing what the
scenario covers or proves.

- **Inputs:** the loaded source and reviewed consumer knowledge under
  `.harness/knowledge/`, including `prerequisites.md` for recurring setup states
  ([prerequisite knowledge](../.agents/skills/automate-test/references/prerequisite-dictionary.md)).
- **Outputs:** a separate refinement artifact in consumer run storage, bound to the
  source and frozen before exploration. Facts that cannot be resolved, such as missing
  data or unknown setup states, are reported rather than guessed.
- **Allowed:** add implicit steps (opening the application, signing in as a configured
  user, dismissing banners); expand prose preconditions into explicit setup steps;
  split compound steps and make vague ones concrete; bind data to configured values or
  secret references; tag whether each expectation is best proven through the UI or
  through an API/DB check.
- **Forbidden:** dropping, weakening or rewording any expectation, or changing its key;
  adding validations outside the scenario's scope; inventing data that must be real.
  Report a broken source case so it is fixed at the source.

There is no command; the agent refines with native file tools. Section 2 of the
[compatibility playbook](../.agents/skills/automate-test/references/playbook.md) has
the detailed allowed and forbidden list. Its file layout (a `## Refinement log` in each
fetched spec) is the legacy ADO one.

Details: [reviewed knowledge](configuration.md),
[refinement procedure](../.agents/skills/execute-test/references/refinement.md).

For missing DB lookups/verification, follow
[schema-backed discovery](reference/databases.md#schema-backed-query-discovery)
during refinement/exploration. Reuse methods, supplied queries and current reviewed
knowledge first; an empty query folder is not a blocker by itself. Establish
schema and identity through permitted SQL Server metadata, derive a parameterized
candidate, then review and verify it through the configured runtime. Save reviewed
knowledge before generation freeze. Read discovery does not supply missing seed
or cleanup operations, replace suitable API preparation, or remove UI checks.

## 3. EXPLORE

Run each refined scenario against the configured application with the shared runtimes,
and record what actually happens before any code is written.

- **Inputs:** the frozen refinement and the configured targets, capabilities and
  credential references.
- **Outputs:** one run directory per execution, for example `.harness/runs/<run-id>/`,
  holding the frozen run snapshot (`inputs.json`), `observations.json` and registered
  evidence; an assessed result; and unreviewed knowledge candidates under
  `.harness/knowledge-candidates/`.
- **Rules:** resolve uncertain effects, missing evidence and required cleanup before
  continuing. A reliable FAIL can support a failing regression test; it never becomes
  a new expected value. Cleanup follows scenario intent and ownership: temporary data is
  cleaned up, required restorations are explicit, and intentionally persistent outcomes
  may remain. Knowledge candidates need review before promotion.

The shared browser boundary also writes `api-discovery.json` and sanitized,
source-bound candidates under `.harness/knowledge-candidates/api/`. This is passive
observation, without extra application requests. Reuse existing business methods and
applicable supplied collections first. When an operation is missing, follow
[observed API review and verification](reference/api.md#observed-api-knowledge).
Review establishes route, required inputs, authentication/session, extraction,
effects and lifecycle from permitted evidence; verification uses the configured API
runtime. Neither capture nor an observed response changes the source's expectations.

Use reviewed definitions through ordinary service/facade layers; an exported
collection is optional. Preserve API/DB preparation where supported, source GUI
journeys and required UI checks, shared `beforeEach` preconditions, case-owned inputs,
fresh contexts and owned cleanup. A missing cleanup route or unresolved prerequisite
stays visible. Discovery before the first API seed needs an already permitted setup
path or fixture. Review/promote useful knowledge and optional observed collections
before CANDIDATE; later file changes use the existing review and two-green gates.
Summarize relevant discoveries, verified/reused operations, gaps and any saved
collection path without claiming complete API coverage or changing run verdicts.

For a specific record on a list page, apply
[search-first targeting](../.agents/skills/pom-architecture/references/design-conventions.md#4b-record-targeting-on-list-pages).
Observe the real control, supported identifiers, match semantics and search scope;
demonstrate off-page coverage when needed. Record asynchronous completion, stale
filter/sort state, permission or virtualization limits and any justified fallback.
A generic input or zero current-page matches is insufficient evidence. Keep frozen
pagination, sorting and browsing steps and expectations unchanged.

For UI explorations, record reusable facts through the browser evidence API and
stage them with `generate ui-candidates`. The orchestrator reviews the candidate
facts before selecting them for PREPARE. See the
[consumer page map](../.agents/skills/automate-test/references/page-map.md#exploration-and-review).

Standalone manual execution uses the [execute-test skill](../.agents/skills/execute-test/SKILL.md)
and [manual execution](manual-execution.md), with no code generation. Automation exploration
continues to use these library interfaces:

| Need | Interface | Contract |
|---|---|---|
| Freeze scope, environment, definitions, expectations and limits | `createRun` | [execution model](reference/execution-model.md) |
| Browser steps through the official Playwright CLI skill | `runBrowserScenario` | [browser runtime](reference/browser.md) |
| API operations | `defineApiOperation`, `createApiRuntime` | [API runtime](reference/api.md) |
| SQL Server, PostgreSQL or MySQL operations | `defineDatabaseOperation`, `createDatabaseRuntime` | [database runtimes](reference/databases.md) |
| One scenario mixing UI, API and DB (`setup`, `exercise`, `verify`, `cleanup`) | `runSequentialScenario` | [execution model](reference/execution-model.md) |
| Opt-in bounded batch of independent scenarios (default concurrency 1) | `runScenarioBatch` | [execution model](reference/execution-model.md) |

To render a saved run as JSON, Markdown and HTML reports (optional; output defaults to
a fresh `reports/harness/` directory):

```text
npx --no itestflow-harness render-results --snapshot .harness/runs/<run-id>/inputs.json --run-root .harness/runs/<run-id>
```

Details: [reporting execution reports](reporting.md).

## 4. PREPARE

Bind every source expectation to an observed result and open the generation history.

- **Inputs:** a preparation JSON file containing `source` (the neutral source file),
  `author`, `executions` (each a consumer-relative `snapshot` and `runRoot`) and
  `bindings` (`{key, runId, scenarioId, expectationId}` for every key that
  `sourceExpectations(source)` returns). When generating a supported subset, also
  include `reporting: { "source": "<original-source.json>", "notes": "<blockers.json>", "observed": "<observed-scope.json>" }`
  with consumer-relative paths; `notes` and `observed` are optional. Preserve the
  original source before selecting the subset and bind blocker notes to its
  fingerprint. The observed descriptor contains `source`, `executions` and
  `bindings` (`{sourceScenarioId, runId, scenarioId}` once per observed source case),
  including cases outside the executable subset.
- **Outputs:** append-only generation history under
  `.harness/state/generation/<source-id>/`. The command prints `PREPARED` with the
  expectation count. With `uiReview.accepted`, it also writes the selected reviewed
  UI facts under `.harness/knowledge/ui/` and returns their paths.
- **Rules:** preparation rebuilds and fingerprints the inputs and reassesses the
  evidence bytes; it never trusts saved result JSON. It refuses a source ID that
  already has history. Run outputs and credentials are not copied into generated test
  data. The original reporting inventory is stored separately and must contain the
  selected cases unchanged. Incomplete blocked cases remain reportable but cannot
  enter generation preparation. Reporting observations independently reassess all
  execution statuses, including unresolved or skipped cases; the executable handoff
  still requires complete, reliable expectation bindings and lifecycle obligations.
  Report-only observations never bypass those gates or establish automation readiness.

```text
npx --no itestflow-harness generate prepare --input .harness/state/<preparation>.json
```

Details: [generation library interfaces](#generation-library-interfaces).

## 5. AUTHOR

Write durable POM code for the scenarios, reusing existing business methods before
adding new ones.

- **Inputs:** the handoff, exploration observations, relevant reviewed page maps and
  the consumer's existing framework.
- **Outputs:** page and service classes, specs and test data in the consumer.
- **How:** start with the [pom-architecture skill](../.agents/skills/pom-architecture/SKILL.md)
  and use only the layer skills the change touches (locators, actions, validations,
  services, test classes, test methods, test data).
- **Rules:** use ordinary business validations and standard Playwright imports.
  Default GUI tests to the built-in isolated `page`. Keep source keys in the
  candidate mapping, never in business parameters or tracing-only JSON. Await
  asynchronous Allure calls with literal real IDs; local scenarios retain their
  `testCaseId`. Tests use unique resources and domain cleanup from ordinary hooks,
  retaining a fresh attempted identity before creation and proving ownership before
  deletion. Catalogs, deterministic helpers and fixed inline definitions remain peers;
  imported team libraries are derive-only.
  Directly routable pages follow [the navigation contract](../.agents/skills/page-classes/references/playbook.md#3-every-directly-routable-page-exposes-navigate); preserve source journeys and prerequisites and document unsupported direct-entry exceptions.

For record targeting, reuse intent-named search, row action and validation methods
under the [list-record rule](../.agents/skills/pom-architecture/references/design-conventions.md#4b-record-targeting-on-list-pages).
Wait for the observed query-specific refresh, verify exact identity and a unique
match inside the row/card, then act. Define scoped absence and unresolved ambiguity;
current-page/no-search alternatives need documented evidence and scenario compatibility.
Keep selectors, technical iteration and waits out of specs, protect confidential terms,
and avoid a generic list framework. The
[runnable orders example](../harness-tests/fixtures/list-search-consumer/README.md)
shows targeting and the pagination exception.

```ts
await expectToHaveText('the confirmation message', this.confirmation_msg, expected);
```

Run the consumer's TypeScript check and the convention checker; the checker's file and
rule counts must be nonzero. Their results go to the reviewer. A file change after
registration invalidates the candidate, so fix check failures before registering.

```text
npx --no itestflow-harness check-conventions
```

Details: [POM architecture](architecture.md) and
[candidate mapping](#candidate-mapping).

## 6. CANDIDATE

Register the code as a candidate and map each source scenario to exactly one native
Playwright test.

- **Inputs:** a candidate JSON file with `config`, and `tests` entries of
  `{scenarioId, spec, project, titlePath, mapping}`. `titlePath` is the complete chain of
  describe and test titles. `project` is explicit, with an empty name for an unnamed
  project. Map every source step and expectation exactly once to action/validation
  references using the [candidate mapping](#candidate-mapping).
  Add `repair` for repairs or `migration: 'case-assertions'` for the one-time legacy
  transition (see [Repairs](#repairs)).
- **Outputs:** a frozen candidate revision covering consumer files, configured targets
  and knowledge, dependency declarations and the shared library version. The command
  prints `NEEDS_REVIEW` with the revision.

```text
npx --no itestflow-harness generate candidate --id <source-id> --input .harness/state/<candidate>.json
```

### Candidate mapping

The candidate JSON names the consumer's Playwright configuration and one native
test per source scenario. For example:

```json
{
  "config": "playwright.config.ts",
  "tests": [
    {
      "scenarioId": "scenario-1",
      "spec": "tests/ConfirmationTests.spec.ts",
      "project": "",
      "titlePath": ["Confirmation", "confirms the request"],
      "mapping": [
        {
          "step": 1,
          "actions": ["ConfirmationPage.submitRequest"],
          "expectations": [
            {
              "key": "<actual source expectation key>",
              "validations": ["ConfirmationPage.verifyConfirmation"]
            }
          ]
        }
      ]
    }
  ]
}
```

Use the source's one-based step numbers and actual expectation keys. Every step
and expectation appears exactly once, and every expectation has a nonempty
validation reference. Each step has an action or validation reference; composed
methods and one method covering several expectations are allowed. These are
review references, not a direct-call or lexical-resolution requirement. The
reviewer checks actual semantic coverage rather than trusting these names.

Await public Allure metadata with literal real identities: `allure.testCaseId`
for local scenarios, matching `allure.tms` templates for native cases, or explicit
native links with site-qualified `testCaseId` for mixed sites/plugins. Follow
[tracker providers](tracker-providers.md) for Jira/Xray versus Zephyr URLs. Source
keys belong to this mapping, not business parameters or tracing-only test data.
Use ordinary business validations and the existing assertion facades. The old
`sourceExpectation(test, key, callback)` helper is a deprecated pass-through;
new automation does not use it. See [reporting](reporting.md) for link templates.

## 7. REVIEW

When exploration or verification ends with failures, blockers or partial work,
complete the [post-run bug review](bug-reporting.md#post-run-review) before the
final handoff. Classify the recorded failures, prepare editable application-bug
drafts, group only evidence-supported related defects, and show unresolved causes
as attention items. Filing selected drafts requires their exact preview approval.
This review preserves generation verdicts and the existing review/green gates.

A fresh, independent reviewer tries to refute the candidate. The author cannot review
their own work, and a self-review cannot release verification.

- **Inputs:** the candidate revision, the source and handoff, file hashes and check
  results, given to a reviewer who follows the
  [framework-review skill](../.agents/skills/framework-review/SKILL.md).
- **The reviewer checks** that the executable assertions keep the source's meaning,
  including the chosen observation layer, plus reuse, selector quality, expected
  values, operation scope, cleanup and retention, imported dependencies and external
  environment references. Mapping completeness and assertion counts do not prove
  semantic equivalence or that every source expectation executed.
  Refute search-first record targeting against its observed scope and completion:
  reject first-row selection, current-page filters presented as global search,
  stale-result absence checks, unjustified fallbacks and altered pagination/sorting/
  browsing journeys. Confirm exact same-row identity, ambiguity handling and term
  protection through the owning specialist guidance.
- **Outputs:** a consumer-relative Markdown review artifact and a review JSON file with
  the revision, a reviewer identity different from the author's, the verdict
  (`APPROVE` or `CHANGES-REQUIRED`) and findings. Each finding has an ID, a blocking
  flag, a resolution (`open`, `resolved` or `accepted`) and a `reason`.
- **Rules:** an open blocking finding prevents approval. An `accepted` finding must
  point to the user's explicit acceptance in the review artifact; an agent cannot
  accept on the user's behalf. `CHANGES-REQUIRED` leads to a [repair](#repairs).

```text
npx --no itestflow-harness generate review --id <source-id> --input .harness/state/<review>.json
```

Details: [framework review procedure](../.agents/skills/framework-review/references/procedure.md).

## 8. VERIFY

When a reviewed candidate includes a [locator repair](../.agents/skills/automate-test/references/page-map.md#verified-locator-repairs),
the second green also attempts the exact planned page-map update. A pending
write can resume through `generate page-maps --id <source-id>` using the existing
verification receipts. Status shows `PAGE_MAPS_PENDING` until the planned
page-map changes are present.

Run the approved candidate in two fresh, independent Playwright processes. Both must
pass the same reviewed candidate.

- **Inputs:** the approved candidate and the consumer's Playwright Test 1.66.1.
- **Outputs:** one verification receipt per process (`PASS`, `FAIL`, `BLOCKED` or
  `NEEDS_REVIEW`). Exit code 0 is a pass, 1 an unsuccessful verification and 2 a
  failed precondition.
- **How it runs:** the verifier collects tests first and stops if the selection would
  also run an unselected test. It forces one worker, zero retries and one repetition,
  forbids `only`, disables project dependencies and bounds time and output. Put
  required prerequisites in reviewed per-test fixtures or hooks.
- **What counts as green:** v2 receipts show every selected test ran once and passed,
  with at least one completed passing assertion outside hooks/fixtures, no failed
  assertions and no skipped steps. Count outermost native expectations by their final
  outcome, including successful polling. Traverse ordinary step containers to detect
  caught failures. Utility-origin nonasserting `Probe` expectations are the sole
  exemption. Scope, expected-status, worker, retry and repetition rules still apply.
  The gate is `case-assertions`; independent review assesses full scenario coverage.

```text
npx --no itestflow-harness generate verify --id <source-id>
npx --no itestflow-harness generate verify --id <source-id>
```

For optional Allure 3 capture, add `--allure` to `verify` and render after it returns.
This needs `allure-playwright` 3.13.0 and the Node-based `allure` 3.34.1 in the
consumer; Java is not required. Reporting never grants or revokes a green.

```text
npx --no itestflow-harness generate verify --id <source-id> --allure
npx --no itestflow-harness generate-allure --input .harness/runs/allure/<timestamp>[-NNN]
```

Pass the exact recording directory returned by `verify`; the verification ID stays
internal. Each independent green keeps immutable native evidence under
`.harness/runs/allure/<timestamp>[-NNN]/`. Current HTML is
`reports/allure-report/index.html`; older HTML alone is archived under
`reports/allure-history/<timestamp>[-NNN].html`. Harness QA reports remain separate
and include the full requested case inventory, blockers and readiness.

Details: [verification compatibility](#verification-compatibility-and-integrity)
and [Allure reporting](reporting.md).

### Repairs

For failed, flaky, changed or blocked cases, start with
[maintenance](maintenance.md). It records diagnosis, source/caller impact and
verified unblock conditions before resuming these gates. An external application
fix with unchanged requirements uses an evidence-backed `application-change`
candidate. An accepted source revision uses `generate revise` with reassessed
observations and acceptance evidence. Both preserve the source ID and history,
charge the affected repair budgets, and require fresh review and two green runs.

After a failed verification or a `CHANGES-REQUIRED` review, classify the repair as
`script-defect`, `environment` or `review-findings`. Check the budget before editing,
then register the repair and go through REVIEW and VERIFY again.

- Each case has **three case-specific repair rounds**. Each source batch has **three
  separate shared repair rounds**. Include environment-only fixes in the applicable
  budget. Initial generation, diagnosis, and verification use zero rounds.
- A repair resets the review and the green count, never the history.
- Verification refuses to rerun an unchanged failed or interrupted candidate.
  A new process can repeat business effects.
- Genuine application failures stay failures. Never repair them by weakening
  assertions.
- After an interruption, reconcile possible effects and required cleanup before
  replaying, and include that evidence in the new review. An abandoned process leaves
  its `STARTED` record, reported as `NEEDS_REVIEW`. Generation can recover a lock
  after its owner exits. A lock with an unknown owner requires operator inspection.

A legacy candidate may use the [one-time migration](#legacy-candidate-migration)
without charging a repair round, including at round three. It preserves scope and
history, requires fresh review and two v2 greens, and cannot be reused. Unrelated
repairs still need a classification and available repair budget.

#### Repair budgets and user approval

Use stable source case IDs. Set `repairScope.cases` to the cases with independent
fixes and `repairScope.shared` to the two or more cases affected by a common fix. Omit an unused
field. A candidate with both fields charges each listed case once and the shared
budget once. A shared fix alone uses zero case rounds. Verification covers the
complete candidate scope, including every affected case.

Before editing or starting repair work, run `generate repair-plan` with the repair
classification, an explicit `repairScope`, and a sanitized `summary`
that describes the proposed fix and supporting evidence. For example:

```json
{
  "repair": "script-defect",
  "repairScope": {"cases": ["checkout"], "shared": ["checkout", "refunds"]},
  "summary": "Fix checkout fixture ownership and the login helper used by both cases."
}
```

For `requirement-change`, also supply `targetSource` with the path to the exact
revised source JSON. Approval binds to that revision. Include all changed, added,
and removed case IDs in the planned scope.

```sh
npx --no itestflow-harness generate repair-plan --id <source-id> --input .harness/state/repair-plan.json
npx --no itestflow-harness generate status --id <source-id>
```

`AVAILABLE` permits the planned repair. `APPROVAL_REQUIRED` means wait before starting
the affected work. For **round 4 and every later round**, show the user each affected
case or shared budget, the next round, prior attempts, and the evidence for the
proposed fix. The plan returns `priorAttempts` with retained summaries and charges.
Wait for an explicit answer. A pending or declined decision pauses that
repair. Other eligible repairs can proceed independently. `DECLINED` indicates at
least one recorded decline. Re-running the same plan returns its recorded decisions.

Record each actual decision with `generate repair-decision --id <source-id> --input
.harness/state/repair-decision.json`. Supply `proposalId` from `proposal.id` in the plan,
`caseId` for the budget (`null` for shared), `decision` (`approved` or `declined`),
and `artifact` pointing to the saved user decision in consumer state. Keep the artifact
intact through registration, review, and verification.

After completing the planned fix, pass its ID as `repairProposalId` in the candidate
or revision input. The proposal supplies the scope and every required decision.
Registration commits all charges together. If registration is interrupted, retry
with the same proposal ID and input to recover the original revision without
another charge. Independent review and two fresh scoped green runs still apply.
Review the declared scope against the changes and confirm the fix matches the proposal.

`generate status` includes `repairBudgets` with case counts, the shared count,
`legacyRounds`, and current proposals. On upgrade, historical rounds without case
attribution count against the shared allowance. The top-level `rounds` field remains
the total number of registered repair candidates.

See [verification compatibility and integrity](#verification-compatibility-and-integrity).

### Verification compatibility and integrity

The verifier requires `@playwright/test` and `playwright` **1.66.1** on Node 24,
separately from the [exploration CLI](reference/browser.md) and its browser.
Other versions fail verification explicitly. Setup preserves existing frameworks.
Review [migration and rollback](reference/api-replay.md#upgrade-or-roll-back)
before changing dependencies, copied helpers or signed requests. TypeScript
consumers of installed JavaScript runtime libraries use `allowJs: true`,
`checkJs: false` and `maxNodeModuleJsDepth: 1` with `strict: true`, or reviewed
consumer declarations. Runtime validation still applies; this does not claim
complete static typing of the JavaScript libraries.

The candidate snapshot covers consumer behavior files and additions/deletions,
configured targets and knowledge, dependency declarations and shared runtime
version/content. A change invalidates the candidate. Installed dependency bytes,
arbitrary environment variables and secret files are not independently attested;
review external references and verify lockfile installation in CI. Secret values
are never copied into the snapshot. Consumer behavior links are rejected;
installed package links remain read-only dependencies.

Verification receipts use version 2 and the harness-derived `case-assertions`
gate. Expected failures, skips, flaky retries, extra/missing tests and nonzero
exits cannot earn a green. Hook/fixture assertions earn no passing credit, while
genuine failures in them still fail verification. History detects accidental
edits and gaps; it is not tamper-proof against its filesystem owner. Reviewer
identities are attestations, not authentication or proof that a review occurred.

### Legacy candidate migration

To continue an eligible legacy candidate, register the existing configuration
and native test identities with the new mapping and
`migration: "case-assertions"`. Eligibility requires no case-level candidate
anywhere in that source's history. Preserve the source, handoff, configuration
path and scenario-to-test identities.

```text
npx --no itestflow-harness generate candidate --id <source-id> --input .harness/state/migration.json
```

This exception is usable once and does not charge a repair round, including at
round three. It preserves all old history, requires a fresh independent review
and two fresh version-2 greens, and does not reuse old approvals. Invalid inputs
consume nothing. Unrelated repairs still require a repair classification and
available repair budget. Setup does not rewrite customized consumer test code.

## 9. READY

Check whether the candidate is ready:

```text
npx --no itestflow-harness generate status --id <source-id>
npx --no itestflow-harness generate report --source .harness/sources/<name>.json --id <source-id>
npx --no itestflow-harness generate report --id <subset-source-id> --scope .harness/sources/<original-source>.json [--input .harness/state/blockers.json]
npx --no itestflow-harness generate report --id <subset-source-id> --scope .harness/sources/<original-source>.json --observed .harness/state/observed-scope.json
```

`READY` means the current approved candidate has two scoped greens from distinct
processes, and its review and receipts are intact. Each green receipt is
integrity-checked again when status is requested. `READY` does not authorize delivery.
For a subset, READY describes only the selected candidate. The standard report uses
the saved original inventory, observations and blocker notes to show every requested
case once, with partial coverage and outstanding work explicit. Recorded native
statuses and exploration outcomes survive later subset selection; historical
results do not grant the current candidate readiness. An observed case without
a generated test remains NOT_GENERATED with its exploration outcome visible.
Use `--scope` to associate
the original inventory with an older subset history; later automatic reports and
`report --id` reuse it. Add `--observed` with `--scope` and `--id` to capture reassessed
observations outside that subset. `--source` retains exact generation-source validation.
Without explicit original scope, request completeness is unknown. Summary and
Defects companions share the report's full inventory; no supplemental scope document
is needed.
The hash-linked history detects accidental edits and gaps; it is not tamper-proof
against the filesystem's owner.

Details: [verification compatibility and integrity](#verification-compatibility-and-integrity).

## 10. DELIVER (optional)

Delivery happens only when the user authorizes it. The generation commands never
contact trackers, create PRs, publish, push or merge.

- **Inputs:** a READY candidate committed on a pushed feature branch, and selected
  provider configuration for remote delivery.
- **Outputs:** a PR, published test outcomes and work-item updates, each with a durable
  write receipt.
- **Rules:** remote mutation commands preview by default; repeat with `--execute` after
  authorization. Azure outcome publication is suite-scoped because test points exist
  inside a plan/suite. Jira results target an explicit native execution/cycle with
  configured status mapping; no-plugin outcomes remain local. Durable automation
  metadata binds the exact case, test file/title and source revision. Run
  `--mark-automated` only after the PR is merged. The harness
  never pushes, merges or changes branch policy.

```text
npx --no itestflow-harness pr --source <branch> --title "<title>" --description-file <description>.md
npx --no itestflow-harness publish-results --suite <suiteId>
```

Details: [tracker providers](tracker-providers.md), [Azure DevOps](azure-devops.md),
[publication and linking](azure-devops.md).

## Where state lives

| Path | Contents |
|---|---|
| `.harness/sources/` | Versioned scenario sources |
| `.harness/runs/` | Loader records, exploration runs and evidence (ignored) |
| `.harness/knowledge/` | Reviewed, sanitized project knowledge |
| `.harness/knowledge/api/records/` | Immutable reviewed and runtime-verified API definitions |
| `.harness/knowledge-candidates/` | Unreviewed observations awaiting review (ignored) |
| `.harness/state/` | Generation command inputs and review artifacts |
| `.harness/state/generation/<source-id>/` | Append-only, hash-linked generation history |
| `reports/harness/automation-YYYY-MM-DD_HH-mm-ssZ[-NNN]/` | Automation QA bundle: full case inventory, readiness, blockers and defects |
| `reports/harness/execution-YYYY-MM-DD_HH-mm-ssZ[-NNN]/` | Execution QA bundle: assessed cases, attempts and defects |
| `reports/harness/<run-id>-<unique-id>/` | Generic validated-runtime case report; existing naming is unchanged |
| `.harness/runs/allure/<timestamp>[-NNN]/` | Immutable native Allure capture, HTML and receipts |
| `reports/allure-report/index.html` | Current completed Allure single-file HTML |
| `reports/allure-history/<timestamp>[-NNN].html` | Older published HTML only |

All of this belongs to the consumer; the installed package stays unchanged. See
[consumer-owned state](getting-started.md).

## Generation library interfaces

Agents normally use the CLI commands above. Integration code imports the handoff,
history, candidate and review functions from
`itestflow-harness/scripts/lib/generation/index.mjs`. Import `verifyGeneration`
from `itestflow-harness/scripts/lib/generation/verify.mjs`.

| Operation | Interface |
|---|---|
| Bind unchanged source expectations to reassessed observations | `createGenerationHandoff(source, executions, bindings)` |
| Capture report-only execution outcomes for cases outside generation | `createReportingAssessment(source, executions, bindings)` |
| Open consumer history, optionally retaining original reporting scope | `beginGeneration(roots, handoff, author, reporting?)` |
| Associate original scope or refresh its observations/blocker notes | `recordGenerationReporting(roots, sourceId, { source, notes?, observed? })` |
| Freeze a candidate and its mapping | `registerCandidate(roots, sourceId, candidate)` |
| Continue an accepted source revision in the same history | `reviseGeneration(roots, sourceId, handoff, candidate, reporting?)` |
| Record the independent verdict and review artifact | `recordGenerationReview(roots, sourceId, review)` |
| Run one scoped verification process | `verifyGeneration(roots, sourceId)` |

An in-process handoff uses actual run, roots and observation records. CLI
preparation instead reconstructs them from consumer-relative `snapshot` and
`runRoot` paths and reassesses registered evidence bytes. Neither route trusts
a saved claimed verdict. Catalogs, deterministic helpers and fixed parameterized
inline operations remain peers; imported team libraries are derive-only.
The optional library `reporting` value is `{ source, notes?, observed? }`, containing
the original neutral source object, its fingerprint-bound notes, and an optional
live `createReportingAssessment` result for assessed cases in that inventory.
Its case bindings use `{sourceScenarioId, runId, scenarioId}` once per observed source
case. Serialized claimed assessments are rejected at ingestion. CLI `prepare` and `revise` load the source
and notes from `input.reporting` paths and reconstruct `observed` from a descriptor
with `source`, `executions` and `bindings`; all evidence is reassessed. Saved reporting
observations survive refreshes that omit them. Newly assessed cases lose retained
blocker notes, while explicit conflicting notes are rejected. Accepted revisions
may explicitly update that inventory while retaining its original case IDs; prior
history remains intact, and newly selected or changed observed cases need reassessed
evidence. See [reporting observation descriptors](reporting.md#case-results-and-blocker-notes).

Promote observations into `.harness/knowledge/` only after review and
sanitization. Active-run inputs remain frozen; promoted knowledge does not
silently alter a run or a reviewed candidate.

## Legacy ADO phase names

The [compatibility playbook](../.agents/skills/automate-test/references/playbook.md)
keeps the older ADO workflow and its resume rules (`_suite.json`,
`_verify-state.json`). Its historical host, catalog, parallelism and cleanup
assumptions do not override this procedure. Its phase names map to this guide as
follows:

| Legacy phase | This guide |
|---|---|
| BRANCH | [Before you start](#before-you-start) |
| FETCH | SOURCE |
| REFINE | REFINE |
| EXPLORE (AgenTeX) | EXPLORE, with the shared runtimes; AgenTeX is not required |
| GENERATE | PREPARE, AUTHOR, CANDIDATE, REVIEW |
| VERIFY | VERIFY, READY |
| DELIVER | DELIVER |
