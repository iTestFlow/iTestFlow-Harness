<!-- Template: replace <your-repo> with your repository name. Everything else is
     project-agnostic convention and can be adopted as-is. -->

# <your-repo> — Playwright/TypeScript POM test framework

## Branch & delivery rule (repo-wide, with advisory hooks)

**Never commit to or push master/main directly.** Reuse the ongoing feature branch and add commits instead of creating a branch per milestone. Every change — framework code,
skills, scripts, docs — rides a purposefully-named feature branch
(`automation/<source-id>-<slug>` for generated suites, `harness/<topic>` for
harness work, `feature/<topic>` for framework code, `fix/<topic>` for fixes).
Deliver through a pull request with the user's authorization. Optional Claude
hooks are advisory and fail open. Follow the repository's branch policy.

Run `npx --no itestflow-harness check-conventions --changed` in the adopted project to
lint mechanical conventions. The optional post-edit hook warns only. Fix touched
legacy violations and extend the conventions baseline only with a team decision.
Classify failures before rerunning and use the verification path below.

## Skill-first rule (applies to every session in this repo)

In an adopted project, Claude discovers the shared skills via `.claude/skills/`.
For **any** framework code change or review, invoke the matching Skill **before**
touching files. Route by intent even when no skill is named. Read `SKILL.md` and
follow the references it calls for.

When several layers are involved, start with `pom-architecture` (the entry point and
router) and follow its routing table.

## Intent → skill routing

| When the user asks to… | Invoke |
|---|---|
| "Run these local or tracker cases manually", `/execute-test`, with no code generation | `execute-test` — live execution, verified reports and optional approved native delivery |
| "Design test cases for this story", "create or revise cases from these requirements", `/test-case-design` | `test-case-design` — source-grounded proposal, complete chat review and optional approved native publication or local handoff |
| Generate automation from a local source, story or native test group, or resume `/automate-test` | `automate-test` — source through verification, with routing to the layer skills |
| "Write or extend POM code for this test case or scenario" | `pom-architecture` first, then the per-layer skills below as the work touches each layer |
| Create or restructure a spec file — naming, `test.describe`, hooks, setup/teardown | `test-classes` |
| Write, review, or refactor an individual test — title, Allure metadata, tags, body flow | `test-methods` |
| Create or extend a page object, or a header/footer/side-menu (skeleton) class | `page-classes` |
| Find, name, or repair a locator; strict-mode violation; dynamic/parameterized locators | `element-locators` |
| Write or review an action method — naming, Allure step, params, dialogs, uploads | `action-methods` |
| Write or review a `verify*` method; matcher choice; migrate legacy `assert*` | `validation-methods` |
| Add or change test data — JSON files, expected values, secrets, unique per-case/per-run data (`tc<id>` clusters) | `test-data` |
| An `Apis<Domain>` / `Dbs<Domain>` class — endpoints (sourced from the team API-collection library `resources/apisCollections/`), SQL queries (sourced from the team library `resources/Queries/`), lifecycle | `service-classes` |
| Anything in `utils/` — facades, logging, Allure attachments, global setup/teardown | `utility-classes` |
| Review a diff/MR against the conventions, "run framework review", the generation REVIEW gate | `framework-review` — mechanical linter + §6 walk + verdict (independent reviewer, never the author) |
| Retrieve a standalone tracker item or discussion, or prepare an approved testing-related tracker edit | `tracker-ops` |
| Record, sync or report a plan's progress or scope | `plan-tracker` — registry and append-only history in `.harness/state/tracker/`, rendered by `npx --no itestflow-harness tracker` |
| "Install / update the harness", "configure the harness with my project information", add an environment, target, secret or CI pipeline, roll the harness back | `harness-setup` |
| Folder layout, naming, where new code belongs, or a full MR/code review | `pom-architecture` |
| Review requirements, identify coverage gaps, or revise the analysis | `requirements-analysis` |
| Compare a selected story revision or bug fix with affected tests | `impact-analysis` |
| Plan or revise a testing cycle | `test-planning` |
| Diagnose or repair failed, flaky, changed or blocked tests | `maintain-test` |
| Reproduce an existing Azure DevOps or Jira bug, verify a claimed fix, or update the original bug after verification | `retest-bug` — report locally by default and require explicit approval for tracker changes |
| Draft or review a defect report, or file an approved draft | `bug-report` |
| Capture source-backed project/application context | `project-context` |
| Explicitly invoke snapshot-only Q&A | `context-qa` — only for the invoked request and its clarifications; ordinary questions and later messages use normal workflows |
| Save, update or refresh project/application context | `context-update` — ordinary captured-context questions do not refresh sources |

## Automation workflow

Follow `automate-test` for local Markdown/JSON and configured Azure DevOps or
Jira plugin cases. Preserve assertions, use the shared runtimes, and follow the
skill's independent review, two independent scoped green runs and repair budgets.
Cleanup follows intent and ownership. Use the selected provider for authorized
external delivery. With Jira and no plugin, cases and outcomes stay local.

Read only the specific current run's registered evidence when preparing its generation handoff. Do not mine unrelated run artifacts for context.
