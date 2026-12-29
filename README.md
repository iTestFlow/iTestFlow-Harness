# iTestFlow Harness

**Upgrading from v5?** The old README and installed setup skill construct the
wrong archive name for v6. Follow the [one-time migration](docs/migration-v6.md)
to verify both assets from one tag and preview with `setup --dry-run` first.
For a historical release, use that tag's README, archive and command.

iTestFlow helps Claude Code and Codex design, run and maintain tests in your
project. Automate a case with Playwright and TypeScript using the Page Object
Model, independent review and two passing runs. You can also execute the case
manually and get a verified report without generating automation.

Start with **local Markdown or JSON**, **Azure DevOps Test Plans**, or **Jira Cloud
with Xray or Zephyr Scale**. The harness reads these sources into a
[common scenario format](docs/PIPELINE.md#1-source). Markdown is optional.
With Jira alone, keep cases and results local and link cases to Jira stories.

![iTestFlow selects a local case, explores checkout, generates a Playwright test, reviews three checks and reports two passing runs.](docs/assets/itestflow-workflow.gif)

This example uses [TC-002](docs/templates/test-cases.md) from a Markdown file.
Applying an expired discount should show an error and leave the $20 subtotal
unchanged. To try it, save the sample as `checkout.md`, configure `qa` for a
matching checkout and give Claude Code or Codex this prompt.

```text
/automate-test local checkout.md selected TC-002 on qa
```

The harness fits teams starting a test project or extending an existing one. It
preserves your code and customizations, keeps test data outside business classes,
and organizes UI, API and database testing into clear layers.

See [tracker providers](docs/tracker-providers.md) for setup options. **Jira Cloud,
Xray Cloud and Zephyr Scale Cloud are not yet live-validated.** See the
[offline checks and compatibility limits](docs/tracker-providers.md#validation-and-native-limits).

Version: [VERSION](VERSION); changes and upgrade
actions: [CHANGELOG.md](CHANGELOG.md).

[Get started](#get-started) · [Workflow and phases](#harness-workflow-and-phases) ·
[Bug retesting](#reproduce-and-verify-bugs) ·
[Test maintenance](#diagnose-and-repair-existing-tests) ·
[Documentation](#documentation) · [Validation and releases](#validation-and-releases)

## Expected automation structure

This is the POM structure the harness helps you author in **your project**. Names
are illustrative; API/DB layers and team libraries are used only when needed.

```text
your-test-project/
├── tests/                          # Specs orchestrate business flows
│   └── LoginTests.spec.ts          # May also be grouped one folder deep
├── src/
│   ├── pages/                      # UI locators, actions and validations
│   │   └── LoginPage.ts
│   ├── apis/                       # Optional API business services: Apis<Domain>
│   ├── dbs/                        # Optional DB business services: Dbs<Domain>
│   ├── utils/                      # Technical facades, assertions and reporting
│   └── config/                     # Environment coordinates and runtime settings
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

Specs call page and service methods; those methods use technical utilities.
Shared behavior uses composition, with no base page classes. Setup supplies a
minimal configuration-and-utilities starter when Playwright is absent. Pages,
services, specs and paired data are created or reused for the scenarios you
automate. See [architecture](docs/architecture.md) for ownership, optional layers
and code conventions.

<a id="components-and-compatibility"></a>

## Harness structure

This repository supplies the reusable harness. Its internal tests and examples
are separate from the application tests in your project.

```text
iTestFlow-Harness/
├── .agents/skills/                 # Canonical conventions and workflow skills
│   └── <skill>/                    # SKILL.md, references and optional templates
├── .claude/skills/                 # Compatibility entrypoints for the same library
├── .claude-plugin/plugin.json      # Native Claude plugin packaging for proofs
├── scripts/
│   ├── cli.mjs                     # itestflow-harness command entrypoint
│   ├── lib/                        # Adoption, execution, generation and reporting
│   ├── hooks/                      # Optional advisory host hooks
│   ├── ci/                         # Package and installed-consumer gates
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

Installation adds an exact development dependency to your project and links
skills for both hosts. The installed package stays immutable; your configuration,
code, knowledge and run outputs belong to your project. Hooks are optional and
setup does not enable them.

## Get started

You need **Node 24**, git, and Claude Code or Codex. Open your project and ask:

1. **"Install the harness from https://github.com/iTestFlow/iTestFlow-Harness."**
   The agent resolves one release, verifies its checksum and runs setup. Review
   the diff. Reload skills in Claude Code or restart Codex if discovery needs refreshing.
   For optional user-level ChaosEngine Core, see its
   [installation instructions](https://github.com/AutomatestHQ/chaos-engine#60-second-quickstart).
2. **"Here is my project information; configure the harness and use it."**
   Supply application URLs and environments, plus any API/DB targets you need.
   The agent asks whether runs may change data in each environment, records the
   approved modes, and adds empty `.env` keys for you to fill in.
3. **Choose a workflow below.** The agent uses the matching skills and configured targets.
4. **"Update the harness to the latest release and preserve my project customizations."**
   Use this if the harness is already installed. To target a specific version,
   replace `the latest release` with the release tag. Review the diff and confirm
   readiness with `npx --no itestflow-harness check`. See the
   [upgrade and rollback guide](docs/getting-started.md#update-recover-and-roll-back).

Without AI, open the [latest release](https://github.com/iTestFlow/iTestFlow-Harness/releases/latest).
Select one published tag (explicit or latest) and inspect its assets.
For v5.1.0 use `playwright-pom-harness-5.1.0.tgz` and
`playwright-pom-harness-5.1.0.tgz.sha256` with
`npx --yes --package "<absolute path to the .tgz>" pom-harness setup`.
For older tags use that tag's README. For v6 use `itestflow-harness-<version>.tgz`
and `itestflow-harness-<version>.tgz.sha256` with `itestflow-harness setup`.
Verify SHA-256 before executing anything. Stop if the pair is missing, mixed,
inconsistent with the tag or fails verification. Recheck the tag and assets.
If latest is v5, wait for a published v6 tag to migrate.

For v6, preview with `--dry-run` before applying these commands from the project.

```sh
npx --yes --package "<full path to the .tgz>" itestflow-harness setup
npx --no itestflow-harness check
```

Teammates and CI use `npm ci` to install the committed archive and restore skill
links. Follow the [selective Git ignore policy](docs/getting-started.md#selective-git-ignore-policy)
to share required `.harness/` inputs while ignoring local output.
See [getting started](docs/getting-started.md) for installation details, readiness,
conflict recovery and rollback.

<a id="how-automation-works"></a>

## Harness workflow and phases

### From a requirement to a maintained test

The checkout example follows one rule through [requirements analysis](docs/requirements-analysis.md),
impact analysis, planning, [case design](docs/test-case-design.md), manual execution,
automation and maintenance. Choose the workflows you need. You can start with
an existing case and go straight to automation.

![A team reviews the expired-discount rule, plans coverage, designs and executes TC-002, automates it and investigates a later change to the checkout button.](docs/assets/itestflow-lifecycle.gif)

### Automation phases

After installation and configuration, automation follows these phases. Local
scenarios and configured Azure/Jira cases use the same workflow.

| Phases | What happens |
|---|---|
| **SOURCE → REFINE** | Load the scenarios and clarify executable steps while preserving every expectation. |
| **EXPLORE** | Run the scenarios against the application through UI, API or DB runtimes and capture evidence. |
| **PREPARE → AUTHOR** | Connect expectations to observations, then write or reuse POM code and paired test data. |
| **CANDIDATE → REVIEW** | Map scenarios to tests and obtain an independent review of the candidate. |
| **VERIFY ×2 → READY** | Pass two separate scoped Playwright runs of the same reviewed candidate. |
| **DELIVER (optional)** | With explicit authorization, deliver a PR or publish selected native outcomes; no-plugin results remain local. |

Review or verification failures return to authoring. Each case has three repair
rounds, and each source batch has three separate rounds for shared fixes. Ask the
user before starting a fourth or later round on either budget. See the
[automation workflow](docs/PIPELINE.md) for the
full phase contracts. [Manual execution](docs/manual-execution.md) follows its own
prepare, refine, freeze, execute and report flow without generating POM code.

<a id="capabilities"></a>

## Choose your first workflow

### Plan coverage and assess changes

Ask **"Plan a two-day testing cycle from these requirements, risks and capacity."**
The [test-planning skill](docs/test-planning.md) produces a versioned scope, strategy,
feasibility and criteria plan. Planning is optional and performs no execution or
progress updates; individual design/execution requests keep their existing routes.

Ask **"What does this story or bug fix affect, and which existing cases should we
retest?"** or use `/impact-analysis local <selected-change.md>`. The
[change impact analysis](docs/impact-analysis.md) workflow identifies affected areas
and recommends regression scope without running tests or repairing automation.

### Automate test cases

Generate durable automation from local scenarios or configured Azure/Jira plugin cases:

```text
/automate-test local .harness/sources/<name>.json on qa
/automate-test local payment-tests.md on qa
/automate-test suite <id> [plan <id>] on qa
/automate-test story <id> on qa
```

Required cleanup follows scenario intent and ownership. The
[automation workflow](docs/PIPELINE.md) covers the commands and gates behind
the phases above.

### Execute cases manually

For live manual execution, select a [Markdown file or directory](docs/configuration.md#markdown-test-cases),
a local JSON source, an ADO suite or story, or native Xray or Zephyr Scale cases. Copy the
[Markdown template](docs/templates/test-cases.md) to write your own cases.

```text
/execute-test local login-tests.md on qa
/execute-test local checkout.md selected TC-001,TC-003 on qa
/execute-test local tests/smoke/ on qa
/execute-test suite <id> [plan <id>] [on qa]
/execute-test story <id> [on qa]
```

The [manual execution guide](docs/manual-execution.md) covers verified dashboards,
evidence and defect lists, with optional bug filing and suite outcome publication.
Both execution and automation finish with an offline HTML report: a case-outcome pie
chart, a status-filtered case list, and visible failure/blocker reasons with known next
actions. See [case reports](docs/reporting.md#case-results-and-blocker-notes), including
reports for cases that stop before execution or generated tests exist.

### Reproduce and verify bugs

The `retest-bug` skill and its CLI commands are available starting in v5.1.0.

Start with an Azure DevOps bug ID or Jira issue key. No test case or test
management plugin is required.

Ask **“Reproduce bug 12345 on QA”** to check whether the reported problem
occurs. To verify a deployed fix, ask **“Retest PROJ-123 on staging and close
it if fixed”**. For a local report only, use `/retest-bug PROJ-123 on staging`.

In this example, an expired code drops the subtotal from $20 to $15. The
harness confirms which build contains the fix, repeats the same checkout
steps and checks both the error message and the unchanged $20 subtotal.

![The harness reproduces the discount bug on v6, verifies the fix on v7, reports locally and waits for approval before closing the Jira issue.](docs/assets/itestflow-retest-bug.gif)

A passing run alone cannot establish **Fixed**. The harness needs deployment
evidence and successful checks for every original condition. Results stay
local unless you request and explicitly approve the exact tracker update.
See [bug retesting and verification outcomes](docs/retesting.md#what-the-result-means).

### Diagnose and repair existing tests

Use `/maintain-test cases <ids> from <run-or-report> on qa` for failed, flaky,
changed or blocked cases. You can also select a local source, suite or story.
Choose **diagnose only** to get findings and next steps, or **diagnose and fix**
to continue with a supported repair. The [maintenance workflow](docs/maintenance.md#choose-the-requested-outcome)
preserves the original evidence, history and
[repair budgets](docs/PIPELINE.md#repair-budgets-and-user-approval).

In this example, the checkout button changed from **Apply** to **Redeem**.
The agent confirms that the discount rule still holds, updates the page
locator and keeps all three checks. The repair needs independent review and
two fresh passing runs.

![TC-002 fails on a renamed button. The agent checks the trace and affected tests, repairs the locator and verifies the reviewed change twice.](docs/assets/itestflow-maintenance.gif)

## Documentation

| Need | Guide |
|---|---|
| Install, check readiness, update or roll back | [Getting started](docs/getting-started.md) |
| Understand POM layers and project ownership | [Architecture](docs/architecture.md) |
| Configure environments, targets, secrets and knowledge | [Configuration](docs/configuration.md) |
| Build or refresh business context from selected items, saved criteria and documents | [Project context](docs/project-context.md) |
| Review requirements in chat and approve a story comment with requested team mentions | [Requirements analysis](docs/requirements-analysis.md) |
| Choose Azure, Jira with Xray/Zephyr Scale, or Jira without a plugin | [Tracker providers](docs/tracker-providers.md) |
| Design/revise test cases, review source coverage and publish an approved native selection or keep local cases | [Test case design](docs/test-case-design.md) |
| Explicitly ask business questions with readable citations from saved evidence | [Business context questions](docs/context-qa.md) |
| Generate automation or execute manual cases | [Automation workflow](docs/PIPELINE.md) · [Manual execution](docs/manual-execution.md) |
| Reproduce an Azure DevOps or Jira bug and verify a fix | [Bug retesting](docs/retesting.md) |
| Connect ADO, retrieve cases or deliver results | [Azure DevOps](docs/azure-devops.md) |
| Find reports, Allure and plan progress | [Reporting](docs/reporting.md) |
| Understand shared runtimes or develop the harness | [Documentation hub](docs/README.md) · [Contributing](docs/contributing.md) |
| Inspect dated implementation and validation records | [Archive](docs/archive/README.md) |

See [security](SECURITY.md), [provenance](docs/PROVENANCE.md), and the
[license](LICENSE) for protection and distribution guidance.

<a id="package-validation-and-release"></a>

### Validation and releases

Use [Contributing](docs/contributing.md) for package checks and harness regression
tests, and [Releasing](docs/RELEASING.md) for the validated archive and release
procedure. The [latest release](https://github.com/iTestFlow/iTestFlow-Harness/releases/latest)
contains the install archive and its checksum.

## For AI agents

<details>
<summary>Installation and update protocol for agents</summary>

Once installed, follow the `harness-setup` skill. To install or update:

1. Resolve "latest" to one release tag: `tag_name` from
   `https://api.github.com/repos/iTestFlow/iTestFlow-Harness/releases/latest`,
   or the tag the user named.
2. Follow the release selection above. For v5 use its README and stop here.
   For v6, from that same tag, download `itestflow-harness-<version>.tgz` and
   `itestflow-harness-<version>.tgz.sha256` into the project folder:
   `https://github.com/iTestFlow/iTestFlow-Harness/releases/download/<tag>/<file>`.
3. Verify the archive's SHA-256 against the `.sha256` file.
4. From the project folder, run `npx --yes --package "<absolute path to the .tgz>" itestflow-harness setup`.
   Never use a bare path.
5. Show the summary and `git status`. If setup stopped, show its reasons and ask the
   user; never work around them.
6. If the skills are not listed yet, ask the user to run `/reload-skills` in Claude Code,
   or to restart Codex.

Rules:

- Never extract the archive or copy package files by hand. Never ask for secret values:
  secrets go into empty `.env` keys that the user fills in.
- In Codex, approve network access and the npm cache for the download and the install.
- Preserve the project's instructions, code, settings and imported team libraries.
  Files in `resources/Queries` and `resources/apisCollections` are derive-only sources.
- `VERSION` and `CHANGELOG.md` belong to the harness; a project never bumps them.
- Changes to a project's `scripts/conventions-baseline.json` need a team decision.
- `npx --no itestflow-harness check` reports readiness. A link is not proof that a host loaded
  a skill: confirm that the skill is discovered in the actual host.
- Commit, push, publish or deliver only with the user's authorization.

</details>
