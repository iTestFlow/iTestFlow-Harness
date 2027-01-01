# iTestFlow Harness

**One intelligent testing lifecycle, from requirements to verified automation.**

iTestFlow helps **Claude Code** and **Codex** analyze requirements, design and run tests,
generate reviewed **Playwright / TypeScript** automation, and maintain existing tests.
Adopt the complete lifecycle or use any workflow independently in a new or existing project.

Start with **local Markdown or JSON**, **Azure DevOps Test Plans**, or **Jira Cloud with Xray or Zephyr Scale**.
With Jira alone, keep cases and results local and link cases to Jira stories.
[Jira Cloud, Xray Cloud and Zephyr Scale Cloud are not yet live-validated.](docs/tracker-providers.md#validation-and-native-limits)

[Get started](#get-started) · [Skills & documentation](#skills-and-documentation) ·
[Latest release](https://github.com/iTestFlow/iTestFlow-Harness/releases/latest) · [For AI agents](#for-ai-agents)

<a id="harness-workflow-and-phases"></a><a id="from-a-requirement-to-a-maintained-test"></a>

## The testing lifecycle

**Requirements → Impact → Planning → Test design → Execution → Automation → Maintenance**

Build or refresh business context, report verified outcomes, and reproduce, report or retest defects. Planning is optional; start wherever you have a testing need.

![A team reviews the expired-discount rule, plans coverage, designs and executes TC-002, automates it and investigates a later change to the checkout button.](docs/assets/itestflow-lifecycle.gif)

## Get started

You need **Node 24**, git, and Claude Code or Codex.

1. **Install:** Open your project and ask: **"Install the harness from https://github.com/iTestFlow/iTestFlow-Harness."**
   The agent verifies one release archive and previews setup. Review the proposed changes and setup summary.
   Reload skills in Claude Code or restart Codex if discovery needs refreshing.
2. **Configure:** Ask **"Here is my project information; configure the harness and use it."**
   Choose environment modes (whether runs may change data) and supply the application URLs and API/DB targets
   your workflow needs. Fill in empty local `.env` keys yourself; keep secrets out of chat.
   For planning or local design, defer live targets and tracker credentials until needed.
3. **Try a workflow:** In your agent, design local cases from this example requirement (no live application,
   tracker or database connection needed):

   > Use test-case-design for the Checkout project. A buyer has a cart subtotal of $20.
   > Applying the expired code EXPIRED must show an error and leave the subtotal unchanged.
   > Design local test cases for review. Do not execute tests or publish cases.

   Review the proposed cases in chat; compare the [example TC-002](docs/templates/test-cases.md).
   Choose another workflow from the [skills table](#skills-and-documentation) when ready.

<a id="manual-installation"></a>
<details>
<summary>Manual installation (without AI)</summary>

Open the [latest release](https://github.com/iTestFlow/iTestFlow-Harness/releases/latest).
Select one published tag (explicit or latest) and inspect its assets.
For v5.1.0 use `playwright-pom-harness-5.1.0.tgz` and
`playwright-pom-harness-5.1.0.tgz.sha256` with
`npx --yes --package "<absolute path to the .tgz>" pom-harness setup`.
For older tags use that tag's README. For v6 use `itestflow-harness-<version>.tgz`
and `itestflow-harness-<version>.tgz.sha256` with `itestflow-harness setup`.
Download the archive and checksum from that same tag and keep them adjacent.
Verify SHA-256 before executing anything. Stop if the pair is missing, mixed, inconsistent with the tag or fails verification. Recheck the tag and assets.
If latest is v5, wait for a published v6 tag to migrate.

From your project, preview v6 setup with `--dry-run` first, then apply the reviewed plan:

```sh
npx --yes --package "<absolute path to the .tgz>" itestflow-harness setup --dry-run
npx --yes --package "<absolute path to the .tgz>" itestflow-harness setup
npx --no itestflow-harness check
```

See [manual installation and configuration](docs/getting-started.md#install-manually) for environment setup.
Teammates and CI use `npm ci` to install the committed archive and restore skill links.

</details>

<details>
<summary>Update an existing installation or migrate from v5 to v6</summary>

Ask **"Update the harness to the latest release and preserve my project customizations."**
For a specific version, give the release tag instead. Review the preview and diff. The old v5 README and installed setup skill construct the wrong archive name for v6.
Follow the [one-time v5-to-v6 migration guide](docs/migration-v6.md) and preview with `setup --dry-run` first. For a historical release, use that tag's README, archive and command.
Check the [upgrade actions](CHANGELOG.md) and [update, recovery and rollback guide](docs/getting-started.md#update-recover-and-roll-back).

</details>

**Check installation health:** `npx --no itestflow-harness check` checks the installed v6 package and readiness.
See [getting started](docs/getting-started.md#check-readiness-and-choose-a-workflow) for readiness, conflicts and rollback;
[optional ChaosEngine Core](docs/getting-started.md#install-manually) and the [selective Git ignore policy](docs/getting-started.md#selective-git-ignore-policy).

<a id="capabilities"></a><a id="choose-your-first-workflow"></a><a id="plan-coverage-and-assess-changes"></a><a id="execute-cases-manually"></a><a id="documentation"></a><a id="skills-and-documentation"></a>

## Skills & documentation

Ask in ordinary language or name the relevant skill. **Explicitly invoke context-qa** for saved-context questions.

| I want to… | Skill | Documentation |
|---|---|---|
| Install, update, configure or recover the harness | [harness-setup](.agents/skills/harness-setup/SKILL.md) | [Getting started](docs/getting-started.md) |
| Build or update business context from selected evidence | [project-context](.agents/skills/project-context/SKILL.md) | [Project context](docs/project-context.md) |
| Refresh saved business context | [context-update](.agents/skills/context-update/SKILL.md) | [Project context](docs/project-context.md) |
| Ask business questions with citations from saved evidence | [context-qa](.agents/skills/context-qa/SKILL.md) (explicit only) | [Context Q&A](docs/context-qa.md) |
| Analyze requirements and review gaps or decisions | [requirements-analysis](.agents/skills/requirements-analysis/SKILL.md) | [Requirements analysis](docs/requirements-analysis.md) |
| Understand change impact and select regression coverage | [impact-analysis](.agents/skills/impact-analysis/SKILL.md) | [Change impact](docs/impact-analysis.md) |
| Plan a risk-based testing cycle | [test-planning](.agents/skills/test-planning/SKILL.md) | [Test planning](docs/test-planning.md) |
| Design, review or revise test cases | [test-case-design](.agents/skills/test-case-design/SKILL.md) | [Test case design](docs/test-case-design.md) |
| Execute local or native cases without generating code | [execute-test](.agents/skills/execute-test/SKILL.md) | [Manual execution](docs/manual-execution.md) |
| Draft a bug, review evidence and file with approval | [bug-report](.agents/skills/bug-report/SKILL.md) | [Bug reporting](docs/bug-reporting.md) |
| Reproduce an existing Azure/Jira bug or verify a fix | [retest-bug](.agents/skills/retest-bug/SKILL.md) | [Bug retesting](docs/retesting.md) |
| Generate reviewed Playwright POM automation | [automate-test](.agents/skills/automate-test/SKILL.md) | [Automation workflow](docs/PIPELINE.md) |
| Diagnose or repair failed, flaky, changed or blocked tests | [maintain-test](.agents/skills/maintain-test/SKILL.md) | [Maintenance](docs/maintenance.md) |
| Review framework changes against the conventions | [framework-review](.agents/skills/framework-review/SKILL.md) | [Conventions and review](docs/contributing.md#checks-for-a-change) |
| Read tracker items and discussions, manage tasks or review testing changes | [tracker-ops](.agents/skills/tracker-ops/SKILL.md) | [Tracker providers](docs/tracker-providers.md) |
| Track automation progress or regenerate its report | [plan-tracker](.agents/skills/plan-tracker/SKILL.md) | [Tracker and metrics](docs/reporting.md#tracker-and-metrics) |

Explore the [complete canonical skills library](.agents/skills/README.md), including specialist POM and technical conventions.
External tracker updates, PR delivery and publication require explicit authorization.
Manual execution and automation produce [verified case reports](docs/reporting.md#case-results-and-blocker-notes).

<a id="how-automation-works"></a><a id="automation-phases"></a><a id="automate-test-cases"></a>

## See it in action

**Automate a test case.** Save the [Markdown sample](docs/templates/test-cases.md) as `checkout.md`,
configure `qa` for a matching checkout, and ask `/automate-test local checkout.md selected TC-002 on qa`.
The agent explores, authors and independently reviews a candidate before two separate scoped passing
Playwright runs of the same reviewed candidate. See the [complete automation procedure](docs/PIPELINE.md)
for phase contracts, repair budgets, cleanup and optional delivery. For execution without code generation,
use `/execute-test local checkout.md selected TC-002 on qa` instead.

![iTestFlow selects a local case, explores checkout, generates a Playwright test, reviews three checks and reports two passing runs.](docs/assets/itestflow-workflow.gif)

<a id="reproduce-and-verify-bugs"></a>

<details>
<summary>Reproduce or retest an existing bug</summary>

Use `/retest-bug PROJ-123 on staging` for a local verification report from a Jira issue key (or an Azure bug ID).
A passing run alone does not establish Fixed: verify deployment evidence and all original conditions.
The [retesting guide](docs/retesting.md#what-the-result-means) explains the outcome and separate approval for updates.

![The harness reproduces the discount bug on v6, verifies the fix on v7, reports locally and waits for approval before closing the Jira issue.](docs/assets/itestflow-retest-bug.gif)

</details>

<a id="diagnose-and-repair-existing-tests"></a>

<details>
<summary>Diagnose and maintain automation</summary>

Ask `/maintain-test cases 701,702 from <run-or-report> on qa` and choose **diagnose only** or
**diagnose and fix**. Verified repairs need independent review and two fresh passing runs.
See the [maintenance guide](docs/maintenance.md#choose-the-requested-outcome) for evidence and repair boundaries.

![TC-002 fails on a renamed button. The agent checks the trace and affected tests, repairs the locator and verifies the reviewed change twice.](docs/assets/itestflow-maintenance.gif)

</details>

<a id="expected-automation-structure"></a><a id="components-and-compatibility"></a><a id="harness-structure"></a>

## Architecture & resources

The harness supplies reusable skills, conventions and tools while your project owns its test code,
customizations, configuration and evidence. UI/API/DB automation uses composition-based POM.
See the [annotated consumer and harness layouts](docs/architecture.md) and [configuration guide](docs/configuration.md).
[Tracker providers](docs/tracker-providers.md) · [Azure DevOps](docs/azure-devops.md) · [Reporting](docs/reporting.md) ·
[Documentation hub](docs/README.md) · [Archive](docs/archive/README.md)

<a id="package-validation-and-release"></a><a id="validation-and-releases"></a>

[Contributing and validation](docs/contributing.md) · [Releasing](docs/RELEASING.md) · [Security](SECURITY.md) ·
[Provenance](docs/PROVENANCE.md) · [License](LICENSE) · [VERSION](VERSION) · [CHANGELOG](CHANGELOG.md)

## For AI agents

<details>
<summary>Installation and update protocol for agents</summary>

1. Resolve "latest" to one published release tag: `tag_name` from
   `https://api.github.com/repos/iTestFlow/iTestFlow-Harness/releases/latest`, or the tag the user named.
2. Inspect that tag's assets and follow the [manual release selection](#manual-installation) above.
   For v5 use its README and stop here; for older releases follow their own README.
   For v6 download `itestflow-harness-<version>.tgz` and `itestflow-harness-<version>.tgz.sha256`
   from that same tag into the project folder:
   `https://github.com/iTestFlow/iTestFlow-Harness/releases/download/<tag>/<file>`.
   Keep the pair adjacent; verify SHA-256 against the checksum before execution. Stop if the pair is missing,
   mixed, inconsistent with the tag or fails verification; recheck the tag and assets.
3. From the project folder, run `npx --yes --package "<absolute path to the .tgz>" itestflow-harness setup --dry-run`.
   Show the preview and apply only the user-approved plan from the same folder and archive with
   `npx --yes --package "<absolute path to the .tgz>" itestflow-harness setup`. Never use a bare path.
4. Show the actual summary and `git status`. If setup stopped, show its reasons and ask the user; never work around conflicts.
   If it failed, report recovery steps; disclose incomplete readiness. See [recovery and rollback](docs/getting-started.md#update-recover-and-roll-back).
5. Run `npx --no itestflow-harness check` for readiness, then confirm actual skill discovery in the host
   (links alone are not proof). If missing, ask the user to run `/reload-skills` in Claude Code or restart Codex.
6. Follow the installed `harness-setup` skill for configuration, updates or rollback, then route to the relevant
   workflow skill and load its references only when needed.

Rules:

- Never extract the archive or copy package files by hand. In Codex, approve network access and npm cache
  for download and install. Never ask for, read, print or write secret values; the user fills empty local `.env` keys.
- Preserve the project's instructions, code, settings, customizations and imported team libraries.
  Files in `resources/Queries` and `resources/apisCollections` are derive-only sources.
- `VERSION` and `CHANGELOG.md` belong to the harness; a project never bumps them.
  Changes to a project's `scripts/conventions-baseline.json` need a team decision.
- Commit, push, publish or deliver only with the user's authorization.

</details>
