# Harness and POM architecture

The harness is a reusable package of conventions, workflow skills and execution tools.
Your consumer project contains the application-specific Playwright automation it helps
you author. The annotated layouts below distinguish reusable harness files from
consumer-owned files.

## Harness source

This repository supplies the reusable harness. Its internal tests and examples
are separate from the application tests in your project.

```text
iTestFlow-Harness/
├── .agents/skills/                 # Canonical routing, conventions and workflow skills
│   └── <skill>/                    # SKILL.md, references and optional templates
├── .claude/skills/                 # Compatibility entrypoints for the same library
├── .claude-plugin/plugin.json      # Native Claude plugin packaging for proofs
├── scripts/
│   ├── cli.mjs                     # itestflow-harness command entrypoint
│   ├── lib/                        # Adoption, execution, generation, reporting and provider adapters
│   ├── hooks/                      # Optional advisory host hooks
│   ├── ci/                         # Package, contract and installed-consumer gates
│   ├── spikes/                     # Focused experiments
│   └── probes/                     # Opt-in live validation fixtures
├── harness-tests/                  # Harness regression tests and fixtures
├── examples/                       # Starter source and illustrative POM code
├── resources/                      # Team-library contracts
├── docs/                           # Task guides, references and historical archive
├── .github/workflows/              # Automatic validation and on-demand draft releases
├── AGENTS.md / CLAUDE.md            # Repository and agent instructions
├── package.json / npm-shrinkwrap.json # Package interface and locked dependencies
└── VERSION / CHANGELOG.md          # Release version and upgrade actions
```

The [documentation archive](archive/README.md) preserves dated records beside the current guides.

## Consumer POM layers

This is the POM structure the harness helps you author in **your project**. Names
are illustrative; API/DB layers and team libraries are used only when needed.

```text
your-test-project/
├── tests/                          # Specs orchestrate business flows
│   └── LoginTests.spec.ts          # May also be grouped one folder deep
├── src/
│   ├── pages/                      # UI page/skeleton-area locators, actions and verify* validations
│   │   └── LoginPage.ts
│   ├── apis/                       # Optional API business services: Apis<Domain>
│   ├── dbs/                        # Optional DB business services: Dbs<Domain>
│   ├── utils/                      # Technical interaction, transport, assertions, reporting and lifecycle
│   └── config/                     # Environment coordinates, timeouts and reporting settings
├── resources/
│   ├── testData/
│   │   └── LoginTestJsonFile.json  # One paired JSON per spec
│   ├── apisCollections/            # Team API knowledge; derive-only
│   └── Queries/                    # Team SQL knowledge; derive-only
├── .harness/                       # Consumer-owned configuration and workflow state
│   ├── vendor/                     # Committed release archive
│   ├── sources/                    # Versioned local scenarios
│   ├── project.json                # Selected environments
│   ├── targets.json                # Destinations and secret references
│   └── runs/                       # Generated evidence (ignored)
├── .agents/skills/                 # Codex links to the installed skills
├── .claude/skills/                 # Claude Code links to the same skills
├── AGENTS.md / CLAUDE.md           # Your instructions plus a managed harness block
├── playwright.config.ts           # Test runner and reporters
├── global-setup.ts                 # Run hygiene, not business setup
├── .env                           # Local secrets (ignored)
└── reports/                        # Generated reports (ignored)
```

Specs call business methods on page/service objects; those methods delegate technical
work to utilities. Business classes stay readable and straight-line. Shared behavior
uses composition, with no base page or service classes. Add a layer or method only
when a current test needs it. Setup creates configuration and utilities when Playwright
is absent, not a full tree of empty layers or demo tests.

Page classes organize locators, construction, actions and validations in the canonical
order. Actions name business operations and own Allure steps. Validations use `verify*`
names and the appropriate UI/API/DB observation layer. Tests use isolated Playwright
fixtures by default, explicit expected values, and unique per-case/per-run resources.
Setup and teardown remain ordinary hooks with scenario-appropriate cleanup and ownership.
Secrets remain local references; test inputs and expected values belong in paired data.

The [canonical design conventions](../.agents/skills/pom-architecture/references/design-conventions.md)
and owning specialist skills define the exact naming, class layout, locator priority,
metadata and code review rules. This guide explains their structure, without replacing
their checklists. Start framework work with the
[architecture skill](../.agents/skills/pom-architecture/SKILL.md), then follow its routing.

## Package and consumer ownership

Setup installs an exact archive development dependency under the consumer's `node_modules`
and links each skill for both hosts. Hooks are optional and setup does not enable them.
The package's skills, templates and scripts remain
immutable. The consumer owns code, configuration, local sources, reviewed knowledge,
candidate observations, reports and workflow state. Native discovery links share one
rule library; do not maintain host-specific copies.

Separate roots make this boundary explicit: `packageRoot` for immutable assets,
`projectRoot` for consumer files, and `runRoot` for consumer evidence. Never infer output
storage from a skill installation directory. Setup preserves custom rules and code,
preflights conflicts, and journals writes for recovery; see [getting started](getting-started.md).

## Workflows and shared runtimes

The [automation workflow](PIPELINE.md) loads local, Azure or Jira plugin sources, preserves their
expectations through refinement and exploration, authors POM code, obtains independent
review and earns two scoped green runs. Generated POM tests run in the consumer's
Playwright framework. The exploration runtimes establish observations and evidence
before authoring; they are not a replacement framework for generated tests.

[Standalone manual execution](manual-execution.md) runs local or selected native cases through
the same browser/API/DB runtime boundaries and produces verified reports without
generating code. [Execution contracts](reference/execution-model.md) own frozen scope,
typed values, effects, recovery, evidence and verdicts. The native Playwright CLI owns
browser mechanics; concrete HTTP and database adapters own their respective protocols.
There is no second browser command language or generic dependency-graph engine.

Sequential execution is the default. Explicit bounded batches can run independent
scenario lifecycles concurrently, including required cleanup and browser shutdown.
They do not change generated Playwright worker settings. Cleanup follows intent and
ownership: temporary fixtures need cleanup, explicit restoration needs guards, and
intentional persistent outcomes can remain.

## Local sources and provider adapters

The local source loader validates version 1 scenarios for JSON and Markdown.
The [Markdown reader](../scripts/lib/markdown-source.mjs) decodes the full
case tables. The loader checks managed designs through their reviewed handoff.
Paths, selection, hashes and coverage stay beside the scenarios. Generation
keeps that provenance with the observed handoff.

| Component from [draft #137](https://github.com/iTestFlow/iTestFlow-Harness/pull/137) | Implementation in [#203](https://github.com/iTestFlow/iTestFlow-Harness/issues/203) |
|---|---|
| Neutral scenario capture and tests | Reused `captureScenario` and `prepareNeutralSource(input, scope)` in [execution source](../scripts/lib/execute/source.mjs). Preserves opaque IDs, external references, ordered checks and case fingerprints. |
| Local JSON CLI branch | Replaced the draft's inline preparation with [`prepareLocalExecution`](../scripts/lib/execute/prepare.mjs) for both formats. Current refinement, freeze, report, refresh and snapshot replay apply to both. Azure keeps its revision and export handling. |
| Defect identity | Reused the provider and source identity fields in [execution reporting](../scripts/lib/execute/report.mjs). Azure fingerprints remain compatible. |

Jira adapters validate native selections and call the same neutral
capture with site, project and plugin scope. Keep native IDs, revisions, step
IDs and delivery checks in the adapter. Without a test-management plugin, reuse
local preparation. Standalone local input never selects a provider. For
[#205](https://github.com/iTestFlow/iTestFlow-Harness/issues/205), the scheduling
input is the ordered frozen selection. A worker should never rediscover files,
expand scope or infer independence from the source format. Manual runs remain
sequential.

## What checks establish

Mechanical convention checks cover a subset of the code rules; nonzero scope and
independent review still matter. Typechecking, test listing and empty tracker/report
output do not prove successful application execution. Evidence integrity checks
verify association and bytes; they cannot independently prove an observation truthful.

Optional host hooks are advisory and fail open. They do not enforce execution policy,
grant permissions or replace native-host proof. External provider writes and source-control
delivery are separate authorized steps. See [hosts](reference/hosts.md),
[Azure DevOps](azure-devops.md), [reporting](reporting.md), and
[contributing](contributing.md) for the relevant operational boundaries.
