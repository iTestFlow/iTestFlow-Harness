# Moving from v5 to iTestFlow Harness v6

**Use the new release assets once.** The installed v5 setup skill and v5 README
construct a legacy filename even when “latest” resolves to v6. They fail before
setup runs. Ask your agent to follow this guide from the intended tag, or use
the same steps yourself. Until that tag is published, keep using the instructions
and asset names from your installed release.

Select one published tag (explicit or latest) and inspect its assets.
For v5.1.0 use `playwright-pom-harness-5.1.0.tgz` and
`playwright-pom-harness-5.1.0.tgz.sha256` with
`npx --yes --package "<absolute path to the .tgz>" pom-harness setup`.
For older tags use that tag's README. For v6 use `itestflow-harness-<version>.tgz`
and `itestflow-harness-<version>.tgz.sha256` with `itestflow-harness setup`.
Verify SHA-256 before executing anything. Stop if the pair is missing, mixed,
inconsistent with the tag or fails verification. Recheck the tag and assets.
If latest is v5, wait for a published v6 tag to migrate.

The oldest published migration fixture exercised here is v3.1.0. This evidence
does not establish support for every historical version.

## Verify and preview

Preserve current changes on a branch and save untracked work separately. Record
the last known good commit, package version, required features, and passing
automation and report paths. Use Node 24 and npm 11 or 12 from the consumer root.
For v6.0.0, confirm the two named assets exist on the same GitHub release.
In PowerShell with authenticated GitHub CLI when access requires it, run

```powershell
$tag = 'v6.0.0'
$name = "itestflow-harness-$($tag.Substring(1)).tgz"
$dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid()))
gh release download $tag --repo iTestFlow/iTestFlow-Harness --pattern $name --pattern "$name.sha256" --dir $dir.FullName
if ($LASTEXITCODE) { throw 'Cannot obtain both assets' }
$archive = Join-Path $dir.FullName $name
$expected = ((Get-Content -Raw "$archive.sha256").Trim() -split '\s+')[0]
if ((Get-FileHash -Algorithm SHA256 $archive).Hash -ne $expected) { throw 'Checksum mismatch' }
npx --yes --package "$archive" itestflow-harness setup --dry-run
```

On Linux download the same pair to a new directory outside the project, run
`sha256sum -c itestflow-harness-6.0.0.tgz.sha256` inside it, then return to the
consumer root. Use the absolute archive path in the preview and apply commands.
Stop on any discrepancy. Keep the verified pair for recovery.

Review the previous identity, proposed files, hook and both link roots. Resolve
edited blocks, foreign links, ambiguous dependencies and custom shell logic with
the project owner before proceeding. Run only the approved plan from the same
directory, using the same absolute path.

```sh
npx --yes --package "<absolute path to itestflow-harness-6.0.0.tgz>" itestflow-harness setup
npx --no itestflow-harness check
git diff
git status --short
```

Use `npx --no itestflow-harness check --json` for file-level comparisons or add
`--reassess` to revisit a verified upgrade. A local check compares the installed
package with its locked archive. It cannot establish the latest publication or
authenticated host discovery. Broken installations and invalid settings exit 1.
Unavailable features and improvements alone remain nonfatal. A different file
may be intentional. Without matching local history, review the relevant
numbered CHANGELOG sections manually. Setup reports its plan separately from
observed changes and leaves consumer utility adoption to the authorized scope.

## What to review

- **Automatic** — Setup replaces the verified legacy development dependency,
  updates the npm lock and vendor pin, keeps the historical legacy archive,
  and changes the managed postinstall segment in place. For example,
  `node -e "import('playwright-pom-harness/scripts/postinstall.mjs').catch(()=>{})"`
  becomes `node -e "import('itestflow-harness/scripts/postinstall.mjs').catch(()=>{})"`.
  Check the order and effects of neighboring commands. Setup refreshes known
  AGENTS.md and CLAUDE.md blocks, pointers and links to one canonical catalog.
  Review the diff and commit the new archive, lock and managed files together.
- **Manual** — Replace `npx --no pom-harness check` with
  `npx --no itestflow-harness check` and review scripts, saved commands, Claude
  hooks, GitHub Actions, Azure pipelines and package-qualified imports. Search
  tracked files with `git grep -n pom-harness`. Review matches individually.
  Setup preserves existing Playwright versions, tests, POMs, services, utilities,
  environments, team config, history and pipelines. One explicit approval may cover related edits within a defined
  scope. Preserve other changes and ask before expanding that scope. Never rewrite pending operations or retry an uncertain delivery.
- **Required for affected automation** — Review [API and Playwright migration](reference/api-replay.md#upgrade-or-roll-back)
  before changing query construction, redirects or credentials. Align both
  runner packages with 1.66.1, their lock, installed browsers and matching
  TypeScript declarations for generation verification. Run the project type
  check. Follow [UI readiness](reference/ui-readiness.md) for retired
  `clickUntilRevealed`. Use `ensureExpanded` only in setup with reliable,
  initialized ARIA state. Exercise and assert business transitions explicitly.
- **Required for reporting** — Change the module path from
  `playwright-pom-harness/scripts/lib/reporting/allure.mjs` to
  `itestflow-harness/scripts/lib/reporting/allure.mjs`. That edit alone fails.
  The v5.1.0 three-argument capture has no verified attempt map. Merge
  AllureReport, Evidence, Logger, related helpers, reporting settings, runner
  config, matching dependencies and invocation-specific CI uploads together
  following [reporting adoption](reporting.md#v6-adoption-and-rollback).
  Treat missing fresh delivery as a reporting failure even if native tests
  pass. Never publish a prior report as a fallback.
- **Unchanged** — Skill names, utility classes and requests such as “Automate
  test case 12345”, “Retest bug 456” and “Execute test case 789” still apply.
  Historical release assets, instruction delimiters, provider markers including
  `pom-harness.delivery`, recovery keys, Docker ownership and database monitoring
  labels retain their technical identities.
- **Optional host refresh** — Remove stale registration, reload skills or
  restart the host. Verify [actual discovery](reference/hosts.md#native-proofs)
  before updating saved qualified prompts such as
  `$itestflow-harness:automate-test` or `/itestflow-harness:retest-bug`.
  Use bare names where supported. Confirm one registration and actual reads
  of the installed SKILL.md and references in each host.

Verify a clean teammate checkout with `npm ci`, then inspect check details,
both skill roots and representative native automation, fresh native HTML and
associated Allure HTML. Optional unavailable integrations do not block an
unrelated project. After runtime changes invalidate old verification, review
the final candidate and run the selected tests twice with `--retries=0`.
Keep historical receipts distinct.

## Recovery

**Latest uncommitted setup only.** Inspect the latest run under
`.harness/state/setup/` first. A repeat setup or repair becomes the latest
operation. Save later edits separately. Run `npx --no itestflow-harness setup --restore`
or, if that executable is missing, run
`npx --yes --package "<absolute path to the verified new archive>" itestflow-harness setup --restore`.
On nonzero status keep the journal and backups, resolve the reported conflict,
permissions or npm problem and retry that same run. Do not create a new setup
run first. Never discard later work to force a retry.

After an interrupted identity change, restore that run before starting a new
setup. A second restore cannot select an older operation. If npm stopped
mid-install, preserve the working files first. Compare package.json and
package-lock.json with the numbered blobs referenced by their entries in
`.harness/state/setup/<run>/journal.json`. Restore the pre-run pair manually
after saving later edits separately. For a previously absent file move the
new file aside. Retry the verified archive's restore command.

**Committed upgrade.** Protect work on a recovery branch. Use
`npx --no itestflow-harness unlink` before changing Git paths, especially on
Windows where a junction can redirect writes. If the CLI is missing, reinstall
the committed candidate with `npm ci` first or inspect the recorded links and
detach only verified package links, never their targets. Stop on foreign or
unreadable paths. Use `git revert <upgrade-commit>` for a dedicated change or
restore reviewed paths from the known good commit, including the manifest,
lockfile, vendor bytes, instructions and link record. If necessary recover
`playwright-pom-harness-5.1.0.tgz` and its checksum from **v5.1.0**, verify
as above and restore the archive to its original lockfile path. A historical
archive cannot reconstruct missing custom files. Restore separately approved
utility, automation, configuration and pipeline edits together from their own
backups. Neither recovery method undoes external effects.

Run `npm ci`, `npx --no pom-harness help` and `npx --no pom-harness check`.
Verify the recorded version, required dependencies and readiness, both roots
and pointers, representative Playwright tests and fresh reports against the
baseline. A zero check exit alone cannot establish recovery.
