# For AI agents

The **iTestFlow Harness** supports Claude Code and Codex for manual test execution
and for authoring and maintaining native Playwright/TypeScript Page Object Model
automation. It accepts local scenarios and Azure DevOps or Jira sources.

If you are an AI agent asked to install, configure or update this harness in a project:
follow the **"For AI agents"** section of [README.md](README.md) exactly. It resolves one
release tag, downloads and verifies the archive, and runs
`npx --yes --package "<archive>" pom-harness setup`. After installation, follow the
`harness-setup` skill to configure, update or roll back.

After adoption, the managed block in the project's `AGENTS.md` and `CLAUDE.md`, plus the
skills linked under `.claude/skills/` and `.agents/skills/`, become your operating
contract there: skill-first routing for every framework task, the ongoing feature branch,
delivery through pull requests.

## Code Review Guidelines

Apply these guidelines to harness pull requests in Codex GitHub, independent AI
and maintainer reviews.

## Code Review Rules

For security-sensitive changes, use the
[security review guidelines](SECURITY.md#security-review-guidelines).

- Check the diff against the linked issue, acceptance criteria, affected callers
  and existing contracts. Trace changed behavior and check for proportionate
  positive, negative, regression and edge-case coverage. Passing CI or an author
  summary alone cannot establish correctness.
- Flag retry-to-green behavior, weaker assertions or gates, and success claims
  that hide failures or unknown outcomes. Preserve original failure and recovery
  evidence, independent review and two scoped green runs where the
  [automation workflow](docs/PIPELINE.md) requires them.
- Follow the [architecture](docs/architecture.md). Preserve composition-based
  POM, native Playwright behavior, host and provider neutrality, and generated
  tests that run without AI. Keep harness logic, consumer code and generated
  automation distinct. Prefer deterministic scripts for mechanical work and AI
  for judgment. Flag duplicate mechanisms and unnecessary dependencies or layers.
- Preserve supported workflows, interfaces, configuration and consumer-owned
  files. Call out breaking behavior, migrations and upgrade risks. Check whether
  a fix reaches existing consumers through the installed package or only changes
  starter files copied at setup. Keep defaults lightweight and optional features
  opt-in. Flag unnecessary settings, approvals, commands and manual steps.
- Keep context selective and execution bounded. Flag repeated instruction loads,
  context retrieval, AI or tool calls, redundant processing and avoidable serial
  work. Require proportionate measurements for material changes in latency or
  AI consumption and for claimed improvements.
- Report actionable defects with the changed location, concrete failure scenario
  and consumer impact. Keep unverified risks and optional improvements separate.
  Skip style nits and unrelated proposals. Codex GitHub code review reports
  [P0 and P1 findings](https://learn.chatgpt.com/docs/third-party/github).
