# For AI agents

**iTestFlow Harness** supports Claude Code and Codex across requirements, test
planning and design, manual execution, reporting, automation and maintenance.
It uses Playwright/TypeScript with a composition-based Page Object Model and
supports Azure DevOps and Test Plans, Jira Cloud with optional Xray Cloud or
Zephyr Scale Cloud, and local Markdown or JSON cases.

If you are an AI agent asked to install, configure or update this harness in a project:
follow the **"For AI agents"** section of [README.md](README.md) exactly. It resolves one
release tag, downloads and verifies the archive, and runs
`npx --yes --package "<archive>" itestflow-harness setup`. After installation, follow the
`harness-setup` skill to configure, update or roll back.

After adoption, the managed block in the project's `AGENTS.md` and `CLAUDE.md`, plus the
skills linked under `.claude/skills/` and `.agents/skills/`, become your operating
contract there: skill-first routing for every framework task, the ongoing feature branch,
delivery through pull requests.
