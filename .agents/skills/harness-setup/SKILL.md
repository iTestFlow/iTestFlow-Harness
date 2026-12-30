---
name: harness-setup
description: "Use for installation health checks, upgrade reassessment, scoped consumer utility adoption, or when installing, updating, repairing, configuring or rolling back the iTestFlow Harness in a project — \"install the harness from <repository>\", \"update the harness and preserve my customizations\", \"here is my project information; configure the harness\", adding an environment, application URL, API or database target, Azure DevOps or Jira, secrets or a CI pipeline, or when the harness skills are missing."
---

# Harness setup

When adopting or reviewing reporting, follow [global sensitivity and manual v6 adoption](../../../docs/reporting.md#protected-evidence). Keep business calls free of local sensitivity flags.

Use the shared [tracker provider contract](../../../docs/tracker-providers.md) for
Azure, Jira with Xray or Zephyr Scale, and Jira without a plugin. Keep the same
workflow and gates; select native adapters and preserve the captured source identity.

Resolve this skill to its real path before following references. Read the
[package and consumer boundaries](../ROOTS.md); mutable state belongs to the consumer.

Follow only the requested path in [references/playbook.md](references/playbook.md).

- **Check or reassess** - use the installed `npx --no itestflow-harness check`.
  Add `--reassess` for verified history or `--json` for details. Keep it read-only.
- **Adopt selected utilities** - follow the requested consumer adoption guidance
  in the playbook. Respect the authorized scope and preserve custom logic.
  Neither path downloads a release or runs setup.

1. **Install or update** — download one release, verify it, run `setup`, report the
   summary and the diff (§1).
2. **Configure** — turn the user's project information into harness configuration,
   empty secret keys and CI steps, then report `check` (§2–§3).
3. **Roll back** — detach the links, revert the commit, reinstall (§5).

Hard rules:

- Never extract the archive or copy package files into the project; `setup` does
  every change and stops, before writing, on anything it cannot merge safely.
- Never ask for, read, print or write a secret value. Add empty keys with
  `npx --no itestflow-harness check --add-env-keys` and let the user fill them in.
- Report setup stops and conflicts as they are and ask the user; never work around
  them by deleting or overwriting project files.
- After installation, run every command as the project's own installation:
  `npx --no itestflow-harness <command>` from the project folder.

## Boundaries

- Explicitly invoked snapshot-only answers → [context-qa](../context-qa/SKILL.md); ordinary questions do not activate it
- Build/update selected business context → [project-context](../project-context/SKILL.md); refresh saved IDs/criteria/documents → [context-update](../context-update/SKILL.md)
- Where framework code belongs, and the layer skills → [pom-architecture](../pom-architecture/SKILL.md)
- How `src/config` consumes the configured targets → [test-data](../test-data/SKILL.md)
- Automating story-linked cases, a suite or local scenarios once the harness is configured → [automate-test](../automate-test/SKILL.md)
