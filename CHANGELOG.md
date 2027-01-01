# Changelog

## Unreleased

## 6.1.0 — Centralized tracker operations and task management

### Upgrade actions

- **Required** To upgrade, follow [the update procedure](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/getting-started.md#update-recover-and-roll-back): download the published `itestflow-harness-6.1.0.tgz` and matching checksum from the same release, verify SHA-256, preview setup with `--dry-run`, then review and apply it from your consumer project. Keep existing configuration, custom files, tracker approval and recovery receipts, and the verified prior archive. No new tracker provider configuration is mandatory. For affected consumers, coordinate the dependency updates below; review and approve consumer-owned dependency and lockfile changes explicitly.
- **Required when affected** #243 Review consumer-owned SQL Server dependencies and lockfiles: keep compatible `mssql` and resolve its affected `tedious` dependency to a patched compatible version (the Harness validates 20.6.0). Refresh/install the reviewed lockfile and verify existing connectivity, queries and cleanup. Keep certificate verification settings unchanged.
- **Conditional** #243 If MySQL full authentication without TLS relied on implicit server public-key retrieval, mysql2 3.27.0 now refuses that unsafe fallback. A cached login may still succeed. Use a correctly verified TLS target for affected accounts, preserving existing security defaults; see [database target configuration](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/reference/databases.md#targets-and-principals).
- **Required for Allure reporting** #245 Adopt exact Allure CLI 3.34.1 and review/refresh the consumer-owned dependency lockfile together, retaining allure-playwright and allure-js-commons 3.13.0 and Playwright 1.66.1. Verify fresh reporting with the [consumer reporting guidance](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/reporting.md#normal-consumer-reports-and-upgrades); preserve custom settings and historical reports/receipts. Existing standalone HTML is not patched in place. Use `text/plain` attachments for untrusted content instead of previewing it as Markdown.
- **Optional** #209/#239 To use the new [tracker operations](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/tracker-providers.md#standalone-tracker-operations), refresh host skill discovery if needed (Claude Code: `/reload-skills` when the skill folder is new), and select the configured provider and project. Review native permissions, fields and identity choices for intended changes. For [tasks and estimates](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/tracker-providers.md#task-management), verify the applicable Azure estimate units and, for Jira standard task writes, the native task type mapping where required. These choices do not affect unrelated workflows.

### Changes

- #209 Use one shared `tracker-ops` skill and `npx --no itestflow-harness tracker-ops` CLI for bounded Azure DevOps and Jira Cloud work-item, issue, case, field, relationship, history and discussion reads; supported defect updates, administrative transitions and testing links. Existing specialist workflows, automation progress and local cases/results remain independent. No unrestricted CRUD or deletes.
- #209 Preview and approve independent comments and native mentions; guarded edits are limited to the authenticated author with native permission, immediate freshness checks and exact readback. Unsupported content, protected comments and uncertain permissions are held; providers without conditional writes offer best-effort concurrency protection, not atomicity.
- #239 Create and update eligible native tasks and sub-tasks (including externally created items), assignments, priority, custom fields, supported status and explicit original/remaining estimates through the same entrypoint. Users determine task purpose; no testing-purpose classification. One reviewed batch can span selected eligible parents in the same destination, retaining separate verified IDs and durable receipts, with safe partial recovery and duplicate prevention. Native hierarchy, field and permission limits apply; no automatic estimation, arbitrary reparenting, worklog changes, destructive deletion or automatic completion.
- #237 Improve Windows CI reliability: isolate synthetic process-inventory fixtures, retain strict screenshot count assertions with better sanitized diagnostics, and provide measured headroom for Windows-only consumer jobs and the installed test subprocess. Timeout progress remains failure evidence, not a pass. Historical intermittent causes remain documented; this does not claim every failure is eliminated.
- #243 Upgrade bundled mysql2 3.24.5 → 3.27.0 and tedious 20.3.8 → 20.6.0, retaining mssql 12.7.2. Address [MySQL](https://github.com/advisories/GHSA-f763-mv98-7rv9) and [SQL Server](https://github.com/advisories/GHSA-2mw9-3rwf-qwcg) driver advisories without weakening authentication, TLS, parameter binding or recovery.
- #245 Upgrade Allure 3.19.1 → 3.34.1, addressing the original six high-severity reporting advisories and the related moderate Axios advisory. Preserve single-file offline reports, attachments, outcomes, history and privacy settings; fix the existing exact native verification-gate binding in report receipts. Actual installed consumer and browser reporting were verified.
- #236 Lead the README with the complete testing lifecycle, streamline onboarding and retain AI setup and migration entrypoints.

**Known reporting security limitation:** The examples npm audit reports zero high-severity findings, but Allure 3.34.1's official standalone browser assets still embed markdown-it 15.0.3 (high: [GHSA-fr4w-pm8g-6jv6](https://github.com/markdown-it/markdown-it/security/advisories/GHSA-fr4w-pm8g-6jv6), [GHSA-jhpg-x5vq-g93g](https://github.com/markdown-it/markdown-it/security/advisories/GHSA-jhpg-x5vq-g93g)) and DOMPurify 3.5.0 (moderate: [GHSA-jjh2-wf8h-9r64](https://github.com/cure53/DOMPurify/security/advisories/GHSA-jjh2-wf8h-9r64), [GHSA-hj5m-49xm-fr7v](https://github.com/cure53/DOMPurify/security/advisories/GHSA-hj5m-49xm-fr7v)). These four residual advisories are accepted for v6.1.0, not remediated. Exposure is conditional, notably CPU/memory exhaustion when previewing untrusted Markdown; no exploitation was demonstrated. No newer official patched distribution was identified during assessment. Prefer `text/plain` for untrusted attachments and reassess when an official patched Allure distribution becomes available.

Azure DevOps and Jira operations were verified against offline native-contract fixtures and installed consumers, not live tenants. See [provider validation and native limits](https://github.com/iTestFlow/iTestFlow-Harness/blob/v6.1.0/docs/tracker-providers.md#validation-and-native-limits).

## 6.0.0 — iTestFlow Harness: safer automation and consumer migration

### Upgrade actions

- **Required** #221 Follow the [v5 to v6 migration guide](docs/migration-v6.md#verify-and-preview). The old bootstrap cannot find the renamed archive. Download `itestflow-harness-6.0.0.tgz` and its checksum from one published release, verify SHA-256, then preview with the new `itestflow-harness` CLI. Review the managed changes, CLI and imports, hook order, host refresh and rollback. Keep your verified prior archive and consumer baseline.
- **Required** #223 Before adopting Playwright 1.66.1, review existing query sources and signed requests. Align the consumer's two runner packages, lockfile, browser binaries and copied API utility using the [migration checks](docs/reference/api-replay.md#upgrade-or-roll-back). Verify reviewed generated tests twice with retries disabled.
- **Required** #214 For existing consumers using the copied Allure reporter who want reporting to remain available after upgrading, [merge the evidence utilities, reporter, configuration and dependencies together](docs/reporting.md#v6-adoption-and-rollback). Replace old local API/DB redact flags with the shared setting, preserve explicit body suppression and update CI uploads to verified invocation copies. Never turn a local opt-out into global Off; review native artifacts separately.
- **Recommended** #212 Merge [API changes](docs/reference/api-replay.md#upgrade-or-roll-back) into existing copies; review credential overrides, redirect and 401 recovery semantics, query construction and reports relying on payload attachments.
- **Recommended** #213 Review [UI action migration](docs/reference/ui-readiness.md): when adopting the new utility, retire `clickUntilRevealed`, update callers of other retired helpers and preserve any real load requirement explicitly. Use `ensureExpanded` only for setup with reliable initialized ARIA state, never in place of a business transition under test.
- **Optional** #229 Run `npx --no itestflow-harness check --reassess` to revisit matching verified upgrade history; use current findings and the [migration guide](docs/migration-v6.md) when history is unavailable. Selectively adopt improvements only within approved scope, checking shared prerequisites.
- **Optional** #225 Adopt the readonly collection assertion signatures if useful; existing valid mutable calls and copied utilities need no mandatory rewrite.

### Breaking changes for affected consumers

- #221 Product, package, executable and plugin now use iTestFlow Harness / `itestflow-harness`. New release archives use `itestflow-harness-<version>.tgz`. There are no permanent legacy executable aliases; update consumer-owned scripts and package-qualified imports with approval. Existing skill names, public utility classes, configuration keys, operation identities and recovery history remain compatible.
- #223 The starter and generation verifier require Playwright Test 1.66.1; existing consumer dependency versions are preserved until deliberately adopted. Native query appending and verified bearer recovery are coordinated in the copied API utility.
- #213 The new UI utility defaults navigation to `domcontentloaded` (pass native `waitUntil: 'load'` when required) and retires replay/widget-assumption helpers. Use the documented native action replacements and single-dispatch popup/expansion operations. Consumer-owned copies are not replaced automatically.
- #214 Updated reporting uses one shared Off / Moderate (default) / High evidence sensitivity setting and attempt-specific report capture. The v5.1.0 copied reporter is incompatible with the new package helper; changing its import alone is insufficient. Coordinate reporting adoption before claiming fresh report delivery.

### Changes

- #221 Preview and migrate verified managed package/archive identity, lock entries, known postinstall segment, instructions and one canonical skill catalog for both hosts. Preserve custom commands, consumer-owned automation, configuration and history. Capture previous identity/version, repair managed links safely and retain actionable restoration evidence when rollback is incomplete. Keep historical legacy archives and technical integration identities.
- #229 Installation health now checks the actual package, archive, dependencies, instructions and expected skill/discovery targets. Separate installation health, nonfatal feature readiness and improvement opportunities. Compare applicable starter copies without overwriting them, show concise planned versus verified changes and revisit verified historical upgrade guidance on demand. Scoped adoption remains consumer-authorized; no additional mandatory workflow or ordinary execution assessment.
- #212 Preserve bounded bearer recovery after a verified 401 and native redirects. Different or unverifiable destinations return the 401 without replay; different destinations preserve the token; unverifiable destinations expire only the matching generation. Multipart streams and accessor-backed fields are not replayed, and recovery inspection does not invoke getters. Repeatable buffered files and native FormData retain recovery. Conflicting destinations and provider Host overrides are rejected. Native path/query spaces and centrally trimmed route bases are supported. Method/path titles and structured query details retain useful business context.
- #223 Account for native appending of encoded params to existing queries in request evidence and bearer recovery. The redirect/inline-tenant duplicate-payment regression is covered by a loopback fixture.
- #213 Thin native UI wrappers use the appropriate Playwright actionability, assertions and events. Required observations fail instead of warning and continuing; expansion setup and popup capture are bounded and dispatch once. Generated guidance favors proven readiness and business-specific waits over fixed sleeps.
- #214 Keep detailed API and DB evidence on successes and failures with deterministic masking of recognized values, useful protected annotated screenshots and original native verdicts/errors. Request error retains the original message and inline call log with attempt metadata, identifies attempts without dispatch and omits generic outcome labels or unknown categories. Existing attachment size limits (default 50,000 characters) and explicit body suppression remain; arbitrary native text is not comprehensively sanitized. Fresh linked Allure capture, generation and delivery are distinct; stale/unrelated output is not published as current. Review report access and retention.
- #225 Accept readonly arrays, tuples and frozen collections in five existing collection assertions without copying them or changing runtime matching. Correct stale API, DB, login, POM and assertion guidance against canonical starter examples. No new containment typing restrictions.
- Refresh the four README workflow illustrations to the iTestFlow logo (#227).

For recovery, follow the [migration guide](docs/migration-v6.md#recovery). The setup journal restores recorded managed operations, not separately adopted source edits or external effects. Recover those separately, restore the reviewed prior manifest, lock and archive, run `npm ci` and verify actual previous installation, automation and fresh reports.

## 5.1.0 — Bug retesting and updated documentation

### Upgrade actions

- Download the 5.1.0 archive and checksum from the same release, verify SHA-256, and rerun setup in each consumer project.
- To use `retest-bug`, configure the tracker and target environment as described in `docs/retesting.md`, then check that the skill is discoverable in your agent. Existing project configuration, reports and delivery journals require no migration.

### Changes

- Reproduce existing Azure DevOps and Jira Cloud bugs and verify deployed fixes from a bug ID or issue key. The `retest-bug` skill captures temporary steps and uses the existing browser, API and database execution paths. It records evidence locally and supports reviewed comments, attachments and state changes on the original bug. (#219)
- Compare attempts on the same deployment, track sampling for intermittent defects, and invalidate earlier close approvals when the defect recurs. (#219)
- Update the README and guides for setup, host discovery, planning, automation, pipelines and reporting. Add walkthroughs for the testing lifecycle, automation, maintenance and bug retesting. (#217)

## 5.0.0 — Jira Cloud workflows and test-management adapters

### Upgrade actions

- Download the 5.0.0 archive and checksum from the same release, verify SHA-256, and rerun setup in each consumer project.
- Azure DevOps projects need no configuration change. Existing Azure settings, numeric IDs, saved state and compatibility scripts keep working, and Azure stays the default provider when it is configured.
- To use Jira Cloud, add a `jira` section to `.harness/integrations.json` and choose Xray Cloud, Zephyr Scale Cloud or no test-management plugin. Merge the new `JIRA_*`, `XRAY_*` and `ZEPHYR_*` keys from the installed `.env.example` into your ignored `.env`, fill only the credentials you selected, then run `npx --no pom-harness check --add-env-keys` followed by `npx --no pom-harness check`. See `docs/tracker-providers.md` for the configuration and its limits.
- Jira Server and Data Center are not supported. This release targets Jira Cloud.

### Changes

- Select Azure DevOps or Jira Cloud, and for Jira choose Xray Cloud, Zephyr Scale Cloud or no test-management plugin. The existing workflow scripts and skills share provider adapters, and commands that accept `--provider ado|jira` override the configured default. Saved source and approval bindings keep their provider and destination when the default changes. (#23, #137)
- Use Jira for context capture and refresh, requirements, comments and mentions, bug reports with evidence, native case design and editing, manual execution and result publication, automation identity and status, and source-bound tracker and report links. Jira without a plugin uses local cases and results with Jira stories, comments and bugs.
- Check native case fields before approval. Xray reads current Jira create and edit metadata and the native Test type. Zephyr Scale needs a complete administrator-reviewed field schema bound to the site and project because its public API does not expose field definitions.
- Preview every write exactly, keep durable receipts, read each write back, and recover interrupted writes. Uncertain writes are not replayed.
- Jira Cloud, Xray Cloud and Zephyr Scale Cloud behavior is verified against offline fixtures modeled on the official API contracts, not against live tenants. Live compatibility checks remain optional community work tracked in #23.

## 4.8.0 — Direct Markdown cases and accessible locators

### Upgrade actions

- Download the 4.8.0 archive and checksum from the same release, verify SHA-256, and rerun setup in each consumer project.
- To run or automate cases from a Markdown file, start from `docs/templates/test-cases.md` and keep its table format. Existing JSON and Azure DevOps sources keep working without changes.
- Expect new convention warnings for inline `getByRole`, `getByLabel` and `getByTestId` calls in page actions and validations. Move them into locator definitions when you next edit those pages.

### Changes

- Load test cases from a local Markdown file or directory, with optional exact IDs in the requested order. Manual execution and Playwright generation both accept reviewed design tables and need no tracker configuration or credentials for standalone files. The loader rejects ambiguous expectations, credential literals, duplicate or missing IDs, unsupported tables and unsafe paths. Replay reads the frozen selection under a new execution ID. (#203, #208)
- Reuse verified locators and prefer exact accessible roles or labels after stable authored IDs. Reviewed page maps now support both strategies. The convention checker warns about inline role, label and test ID calls in page actions and validations. (#201, #207)
- Recognize an existing user-level ChaosEngine Core install in the README, getting-started guide and setup output, and link to its one-command installation instructions. (#202)

## 4.7.0 — Reviewed page maps, test design and repair budgets

### Upgrade actions

- Download the 4.7.0 archive and checksum from the same release, verify SHA-256, and rerun setup in each consumer project.
- Before resuming a repair, run `generate status` to check the rounds used for each budget. Historical rounds without case attribution count toward the shared budget. Run `generate repair-plan` before editing and pass its proposal ID when registering the repair.

### Changes

- Reuse reviewed UI observations in consumer page maps when generating tests. Verified locator repairs update the map after the second passing run. (#195)
- Use worked examples of equivalence partitioning, boundary values, decision tables and state transitions to design tests and review coverage. Planning and impact analysis now show how to carry evidence into those decisions. (#196)
- Track three repair rounds for each case and three for shared fixes in each source batch. Further rounds require explicit approval for the affected budget. Interrupted registration can resume with the same proposal without charging another round. (#198)

## 4.6.2 — Azure DevOps write recovery

### Upgrade actions

- Download the 4.6.2 archive and checksum from the same release, verify SHA-256, and re-run setup in each consumer project.
- If your Azure pipeline publishes to Test Plans, review the updated pipeline example. Configure the CTRF-to-test-point map, grant Build Read to the publishing credential, and publish from one job after parallel jobs finish.

### Changes

- Resume interrupted Azure DevOps writes by verifying earlier effects before retrying. Recovery covers test cases, bugs and attachments, comments, work-item updates, test runs, and Azure Repos pull requests. (#190)
- Publish mapped CTRF results from clean Azure Pipelines agents. The sample checks for existing JUnit results and artifacts before publishing. (#190)
- Update installation links to `iTestFlow/iTestFlow-Harness` and clarify how to upgrade while preserving project customizations. (#187, #188)

## 4.6.1 — Azure DevOps delivery verification

### Upgrade actions

- Download the 4.6.1 archive and checksum from the same release, verify SHA-256, and re-run setup in each consumer project.

### Changes

- Verify approved Test Case changes, bug reports, and requirements comments when
  Azure DevOps changes formatting during validation or readback. Meaningful
  content changes still require review. (#185)

## 4.6.0 — Configurable UI screenshots in Allure

### Upgrade actions

- Download the 4.6.0 archive and checksum from the same release, verify SHA-256, and re-run setup in each consumer project.
- To enable automatic UI screenshots in an existing project, merge the installed starter's reporting settings, Playwright config, and screenshot utilities. See “Automatic UI screenshots” in the installed `docs/reporting.md` for reporter registration and dependencies.

### Changes

- By default, failed supported `UiActions` calls and web-first `Expects` assertions attach annotated viewport screenshots in their existing Allure steps. Choose `on-expect` to capture passing assertions too or `always-on` to also capture successful supported `UiActions` calls.
- Choose viewport or full-page captures and turn failure annotations off when plain images are preferred. Automatic capture respects the remaining test time and keeps Playwright's native failure screenshot when available.

## 4.5.0 — Shared logging for Playwright utilities

### Upgrade actions

- Download the 4.5.0 archive and checksum from the same release, verify SHA-256, and re-run setup in each consumer project.
- After setup, use the installed `examples/src/config/logging.ts` as a reference when adding console output defaults to your `src/config/logging.ts`. (#170)
- Use `Logger.ts` and `UiActions.ts` under the installed `examples/src/utils/` as references when integrating shared logging into your utilities. Preserve project customizations.
- Migrate `UiControls` imports and page actions to a `UiActions` instance.
- Rename `src/utils/DBActions.ts` to `src/utils/DbActions.ts` and update imports and constructor calls to `DbActions`.

### Changes

- Add a shared console logger with colored severity labels and opt-in routine
  output for API, database, UI and assertion utilities. New starters use
  `UiActions` for clicks, typing and the former `UiControls` widget helpers. (#168)
- Make console lines readable: `[UI]`, `[API]`, `[DB]` and `[Expect]` tags, sentence-case
  action names, `Passed:`/`Failed:` assertion lines without the dangling `→`, and the
  HTTP method and URL path as the API request target. (#170)
- Include recognized API transport reasons and DB driver codes in console output.
  DB summaries use the configured display name or database name. (#172, #174)
- Guide test generation and review to reuse existing consumer utilities before adding helpers. (#174)

## 4.4.2 — Readable bug reports

### Upgrade actions

- Download the 4.4.2 archive and checksum from the same release, verify SHA-256,
  and re-run setup in each consumer project. Refresh previews for undispatched
  bugs before approving the new report format.

### Changes

- Use one Azure DevOps bug-report format for UI, API and database defects,
  including reports that combine evidence from several layers. Put reproduction
  steps and observed results first, followed by numbered screenshot captions where applicable
  and technical evidence. (#165)
- Point new-project ChaosEngine setup to the standalone upstream installer. (#164)

## 4.4.1 — Context search headings

### Upgrade actions

- Download the 4.4.1 archive and checksum from the same release, verify SHA-256,
  and re-run setup in each consumer project. Explicitly refresh saved context to
  index work-item titles and document headings. If rolling back after refreshing,
  update each context with the older release to rebuild its compatible index.

### Changes

- Include work-item titles and document heading ancestry in context full-text
  search while retaining citations to the original passages.


## 4.4.0 — Test design coverage and execution reuse

### Upgrade actions

- Download the 4.4.0 archive and checksum from the same release, verify SHA-256,
  and re-run setup in each consumer project. Review customized managed instructions,
  then reload skills or restart the host.

### Changes

- Reuse unchanged story and suite cases and compatible refinement in execute-test.
  Refresh affected cases by revision and summarize membership changes. Rerun a
  frozen selection under a fresh execution ID with zero Azure DevOps calls. (#153)
- Group related validation checks into one negative case per field by default
  and give distinct business-rule failures their own cases. (#154)
- Check the assertions in relevant existing tests before drafting an implicit
  scenario. The checkout example shows when to propose missing coverage and
  when to reuse a test that already verifies the agreed behavior. (#157)
- Support optional locale-specific test data keyed by the active Playwright
  project's locale, with shared fields and an explicit error for a missing
  locale entry. (#158)
- Update Azure Identity to 4.14.1 in the runtime and example locks to include
  the MSAL Node fix for CVE-2026-109461.

## 4.3.3 — Story-linked ADO bugs and broader database access

### Upgrade actions

- Download the 4.3.3 archive and checksum from the same release, verify SHA-256,
  and re-run setup in each consumer project. Review customized managed instructions,
  then reload skills or restart the host.
- Story-scoped bugs are now created as children of their story by default. Set
  `ado.bugs.storyLink` to `false` to keep the former unlinked default, or to
  `"related"` (or the existing `true`) for a Related link. Refresh undispatched bug
  previews.
- Existing execution histories need no migration.

### Changes

- Preserve pending bug attachments across link-only configuration changes using
  the exact original plan. Recheck story ownership on execution recovery and
  reject stale story revisions before direct bug previews or filing. The live ADO
  revision/board spike remains pending. (#149)
- Create story-scoped bugs as children by default and add severity/priority advice
  to the editable review using actual project choices and evidenced impact. Keep
  user values, configured defaults and original links on dispatched recovery. (#149)
  Target-team backlog/revision behavior still needs the authorized live spike;
  source revision checks remain strict.
- Add bounded IDs-first ADO candidate discovery, compact bug previews and local
  receipt-based recovery for bug and test-case publication. Lost creation IDs
  require user confirmation. New requests omit harness tags and History hashes. (#146)
- Allow broader database accounts for authorized SELECT, INSERT, UPDATE and
  DELETE on SQL Server, PostgreSQL and MySQL. Resolve direct SQL references
  against the selected database and schema before dispatch. (#147)

## 4.3.2 — Reliable ADO validation and portable updates

### Upgrade actions

- Download the 4.3.2 archive and checksum from the same release, verify SHA-256,
  and re-run setup in each consumer project. Review customized managed instructions,
  then reload skills or restart the host.
- Existing execution histories and legacy review files need no migration. Refresh
  affected publication previews when effective field metadata or payloads change;
  required/custom fields and permission failures remain blocking until resolved.

### Changes

- Recover unavailable Area/Iteration level metadata and optional null defaults in
  shared ADO bug filing and Test Case publication. Preserve required/custom-field
  validation, tags, approvals and recovery; report safe ADO error codes and tag
  permission guidance without weakening server validation. (#143)
- Bundle the validated runtime graph in release archives and finish setup with a
  frozen installation. Preserve consumer dependency versions, install hooks and
  rollback without generated npm overrides; verify resolved dependencies before
  and after `npm ci` on npm 11 and npm 12.
- Streamline test-case design with summary chat, separate main/optional count tables,
  readable references and one current `review.md`. Persist first-pass optional drafts
  and independent feedback, support accepted-source promotion, and add opt-in compact
  CLI output while preserving default JSON, approval gates and internal history. (#138)
  Full case details remain in the current Markdown and detailed reads.
- Support existing standard/custom Test Case publication fields with create-only
  defaults, reviewed per-case choices, managed-field handling and schema-bound
  previews. Preserve existing update values and delivery recovery; clarify that
  populating custom fields does not create field definitions. (#139)

## 4.3.1 — Schema-backed DB query discovery

### Upgrade actions

- Update to the 4.3.1 archive and re-run setup in each consumer project. Review
  customized managed instructions, then reload skills or restart the host to load
  the updated execution, automation and DB-service guidance.
- No migration of supplied query exports or existing execution histories is
  required. Reuse existing business methods and applicable supplied queries first.
  SQL Server discovery requires a configured target and permitted metadata/read
  capabilities; review and runtime-verify discovered queries before promotion,
  and check fresh schema evidence before later reuse.

### Changes

- Add scenario-scoped SQL Server schema discovery for exact-key SELECT lookups and
  verification, with immutable candidates, source/semantic review, runtime proof,
  fresh-schema reuse checks and incremental consumer-owned discovered query
  documents. Supplied query exports, mutation boundaries and workflow gates remain
  intact. PostgreSQL/MySQL query discovery is not yet supported. (#134)

## 4.3.0 — Stronger test design review and references

### Upgrade actions

- Update to the 4.3.0 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to load the updated test-case design guidance.
- Existing captures and design histories remain readable. Select and review relevant
  referenced rules through the existing acceptance workflow; changed references
  require affected revalidation and renewed approval. Retain independent review
  output for the enhanced delivery gate. Optional quality suggestions do not add
  cases or coverage without an explicit request and supported expectations.
- Complete test-design reviews now produce consumer-owned Markdown copies. Use the
  current returned path after revisions; provide optional review notes again when
  they remain relevant.

### Changes

- Add risk-based optional quality suggestions across the existing test types, with
  explicit user selection and accepted evidence required before promotion to cases. (#130)
- Preserve reference origins and map selected rules to affected requirements; bind
  decisions to current evidence, retain independent review output, review duplicate
  warnings and support optional agreed conventions without expanding acceptance. (#131)
- Deliver a current Markdown copy of complete test-case design reviews alongside
  the full chat review, including optional advisory notes and recorded status. (#132)

## 4.2.1 — Complete document context and observed API reuse

### Upgrade actions

- Update to the 4.2.1 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to load the updated guidance.
- Explicitly refresh selected Markdown/text documents to adopt the corrected
  section reader, including when their bytes have not changed. Existing supported
  captures remain readable; read/search alone does not reparse them. Refresh can
  change passage IDs and citations while preserving prior history.
- Existing execution and automation histories remain usable. Reuse existing API
  business methods and supplied collections first. Review and verify captured API
  candidates before reuse; exporting a separate observed collection is optional.

### Changes

- Preserve native document sections, heading ancestry, lists, tables, fenced
  examples and multiline setext headings. Add bounded surrounding evidence and
  per-hit section completeness so Q&A retains relevant conditions and exceptions
  without treating a partial search result as a complete rule. Preserve explicit
  source selection, snapshot-only answers and compatible capture history. (#112)
- Passively capture sanitized API candidates during browser execution and
  automation exploration. Bind candidates to run evidence, review missing
  operation contracts and verify them through the configured API runtime before
  promoting reusable knowledge. Support incremental, consumer-owned observed
  Postman collections while preserving supplied libraries, authentication and
  cleanup requirements, independent review and two scoped green runs. (#119)

## 4.2.0 — Test planning, change impact and maintenance diagnosis

### Upgrade actions

- Update to the 4.2.0 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to discover test-planning and impact-analysis.
- Existing histories remain usable. Choose diagnose only or diagnose and fix when
  invoking maintain-test; use evidence-only wording to exclude diagnostic runs.
  Cycle planning is optional and requires no migration of existing consumer plans.

### Changes

- Add optional source-grounded `test-planning` with a reusable consumer plan,
  risk/coverage strategy, evidence-based effort/capacity and measurable criteria.
  Share one versioned baseline/criterion contract with future completion consumers;
  preserve existing design, execution, tracking and repair ownership/gates. (#102)

- Extend `maintain-test` with bounded controlled experiments, CI evidence
  forensics and hypothesis/outcome records in the existing assessment/history.
  Make diagnose only versus diagnose and fix explicit in discovery and usage,
  including evidence-only requests and the assessment-only stopping point.
  Reuse comparable-attempt accounting and preserve diagnostic/repair limits,
  failure history, independent review and verification gates. (#103)

- Add read-only change impact analysis for selected stories, bugs and technical
  changes, with evidence-linked affected areas and regression recommendations.
  Share source/caller comparison with maintenance while preserving its sole
  ownership of diagnosis, repair, recovery, history and verification. (#66)

## 4.1.1 — Reviewed bug reporting and paired screenshot evidence

### Upgrade actions

- Update to the 4.1.1 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to discover `bug-report` in Claude Code and Codex.
- Existing execution and automation histories remain usable. Prepare bug drafts
  from selected current sources and verified evidence; review the exact fields,
  destination and attachments before authorizing publication. No automatic bug
  filing or migration is required.

### Changes

- Add editable, source-grounded bug drafts with project-specific required/custom
  fields, readable story references, confirmation details and independently
  reviewed examples. (#64)
- Prepare reviewed bug drafts for verified failures after execution and automation,
  retaining existing source-selection, evidence and publication boundaries. (#64)
- Attach eligible raw screenshots alongside their annotated copies, with raw-only
  fallback when annotation is unavailable and resumable per-image delivery. (#13)
- Preserve stable delivery plans across recovery and retain privacy-safe native
  command failure diagnostics without exposing private payloads or raw stacks.

## 4.1.0 — Source-grounded test case design

### Upgrade actions

- Update to the 4.1.0 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to discover `test-case-design` in Claude Code and Codex.
- Existing requirements inventories remain usable. Select current sources and
  acceptance evidence before designing cases; after changing inventory decisions,
  prepare the design again before review. Design state stays in the consumer.

### Changes

- Add `test-case-design` for local requirements and selected ADO stories, including
  current cases, explicitly selected attachments and narrow saved business context.
  Preserve requirement identities and distinguish accepted rules from unresolved
  decisions. (#63)
- Review create, update and reuse proposals with complete case tables, reconciled
  classification counts and independent checks of actual verifying steps and data.
  Selected-case approval retains omitted cases and exposes remaining coverage gaps.
- Publish approved cases through native ADO fields, classification tags, coverage
  references and preparation steps while preserving unrelated content. Bind approval
  to source revisions and exact payloads; retain durable per-case operations and
  reconcile uncertain writes without blind replay or duplicate creation.
- Hand approved designs to existing execution and automation intake with correct
  step references and truthful not-run/not-generated status. Add synthetic source,
  rendering, publication, recovery and installed-discovery regression coverage.

## 4.0.2 — Readable business context and requirements review

### Upgrade actions

- Update to the 4.0.2 archive and re-run setup in each consumer project. Review
  customized managed instructions through the existing merge process, then reload
  skills or restart the host to discover the updated skills.
- For captures from earlier versions, explicitly reselect the business work
  items, documents and attachments with `project-context` and refresh before Q&A,
  even when the old capture contains only business content. Exact work-item IDs
  remain fixed; saved criteria discover newly matching items through
  `context-update`. SQLite storage and retained history remain in place.
- Existing requirements drafts remain readable. Assign explicit severity to
  unrated older drafts before previewing or posting, and refresh affected source
  captures before preparing a new comment. Review and approve the exact new
  preview; older approvals and attempted deliveries are not rewritten.

### Changes

- Limit context capture and Q&A to explicitly selected business work items,
  documents and attachments. Save area/type/state criteria for later refresh,
  discover new matches and update changed evidence without adding unrelated POM,
  harness or consumer repository content. Preserve SQLite FTS5, immutable storage,
  independent sources, provenance and history. (#109, #110)
- Explain application capabilities, business flows, rules and uncertainties with
  readable source labels and citations. Keep internal storage identifiers in
  diagnostics rather than ordinary business answers. (#109, #110)
- Preserve conversation references across explicit `context-qa` invocations.
  Reformat supported prior answers without a new lookup; reuse retained evidence
  after checking the context and revision, and retrieve missing or changed support
  narrowly. User assertions do not become source evidence. Explicit-only invocation
  and read-only snapshot answers remain in place. (#110)
- Review requirements in chat with editable findings, a concise summary,
  severity-ranked rows, exact source quotations and readable labels. Support
  requested team-member mentions and approve the exact story comment before
  delivery. Preserve literal wording in Markdown previews and ADO comments,
  including URLs, emphasis markers, line breaks and setext underline text.
  Verify saved approval plans during recovery without duplicate posting.
  (#62, #106, #107)
- Edit existing ADO test-case titles and ordinary steps through guarded
  `edit-cases` previews and fingerprint-bound approval. Preserve untouched XML,
  stable IDs and execution history; validate revisions and retain per-case
  outcomes for partial or uncertain deliveries without automatic replay.
  (#96, #105)

## 4.0.1 — Explicit-only captured-context Q&A

### Upgrade actions

- Upgrade to the 4.0.1 archive and re-run setup in each consumer project to replace
  recognized 4.0.0 managed instructions in `AGENTS.md` and `CLAUDE.md`. Preserve
  customized blocks through the existing reviewed merge process, then reload skills
  or restart the host to load the updated invocation policy.
- Explicitly invoke the discovered `context-qa` command/skill when a saved-snapshot
  answer is required. Ordinary messages and later follow-ups use normal workflows;
  there is no persistent context-only mode. Existing snapshots/history need no migration.

### Changes

- Fix #100: stop automatic Q&A activation and the resulting context-selection or
  authorization prompts on ordinary Git, project, business and general questions.
  Use Claude Code and Codex native explicit-only invocation controls.
- Keep snapshot-only retrieval, citations and isolation unchanged for explicitly
  invoked requests and their necessary clarifications. Update shared routing,
  consumer instructions and upgrade coverage without adding an intent classifier.

## 4.0.0 — Captured project context and Q&A

### Upgrade actions

- Re-run setup after upgrading to expose `project-context`, `context-update` and `context-qa` to
  Claude Code and Codex. Existing customized instructions and skills still require
  a reviewed merge. Captured context/history is local and ignored by default.
- Optional ADO context policies live under `ado.context.sources` in the existing
  `.harness/integrations.json`. Choose exclusions from live metadata once per source;
  no type/state or completion filter is assumed.

### Changes

- Automatically route project questions and related follow-ups to the read-only
  `context-qa` skill on both hosts. Reuse local captured-context search, cite the
  selected revision and located evidence, preserve uncertainty and disclose gaps
  without reading original sources or silently refreshing.
- Context CLI output is now compact. Use `context search` for bounded evidence and
  `context export --out` for complete JSON. The first explicit update migrates v1
  into scoped immutable JSON objects and a derived SQLite FTS5 index, preserving
  original backups and history. Legacy ADO migration requires fresh recapture.
- Add bounded English/Arabic lexical search, source catalog pagination and selective
  ADO/file refresh. Keep the PAT in `.env` and organization/project/credentialRef in
  `.harness/integrations.json`; each context binds to one organization and project GUID.
- Page complete live type/state choices with `context metadata`. CLI updates stage
  included attachments for paginated reader receipts; reuse checks reader recipes
  and staged byte hashes before accepting cached attachment evidence.
- Retrieve and refresh scoped consumer context with located repository/file facts,
  explicit authority/status, deduplicated provenance, partial/stale coverage and
  recoverable snapshots. Reuse available host readers for image/office/PDF sources.
- Classify ADO work items before ingesting descriptions or linked attachments;
  validate live metadata and report missing/invalid policy selections. Keep ordinary
  snapshot questions read-only, without source retrieval or verification-date writes.

## 3.7.1 — Current reports and optional Allure video

### Upgrade actions

- Merge the updated `AllureReport.ts`, reporting configuration and run-start hygiene into customized consumers. Use `resultsDir: 'reports/allure-results'`. Current Allure HTML is `reports/allure-report/index.html`; new history entries contain older HTML files only. Existing reports and 3.7.0 captures remain untouched.
- Update consumer CI artifact uploads to the current Allure HTML and Playwright report folder only; do not upload history or raw results. Harness CI is unchanged.
- Allure video attachments are now off by default. Set `ALLURE_ATTACH_VIDEO=true` or reporter option `attachVideo: true` to include them. Playwright recording and native attachments remain independent.

### Changes

- Publish complete current Allure HTML directly, archive the previous HTML only after its replacement is ready, serialize concurrent publication and preserve prior output on generation failure. Keep immutable capture and verification evidence under `.harness/runs/allure/`.
- Move ordinary raw Allure results under `reports/`; preserve screenshots, non-video attachments, native statuses and independent verification evidence.

## 3.7.0 — Readable report history and unified Allure

### Upgrade actions

- Merge the updated `src/utils/AllureReport.ts` and `src/config/reporting.ts` into customized consumers. Use `historyDir` (default `reports/allure-history`), remove obsolete `reportDir`/`keepHistory` settings and `ALLURE_HISTORY`, and update CI uploads to retain the entire history root with `latest.html` and its target. `HARNESS_ALLURE_HISTORY` selects a shared root under consumer `reports/`. To disable optional Allure output, remove its ordinary reporter or omit verification's `--allure`.
- Pass the exact recording directory returned by verification or standalone capture to `generate-allure --input`; no longer derive it from the verification ID. Existing report folders, captures and recorded links remain untouched and readable. See the [report inventory and migration guide](docs/reporting.md).

### Changes

- Name new automation and execution QA report folders with UTC `YYYY-MM-DD_HH-mm-ssZ` timestamps, without milliseconds, replacing the `execute-` prefix with `execution-`. Allocate numeric suffixes for same-second collisions without overwriting history; preserve internal IDs and generic runtime report locations.
- Generate one native Allure report per ordinary, standalone or verification invocation under the shared timestamped history root. Preserve raw results and capture/verification/generation receipts, retain reports for failed tests, and publish a portable relative latest link only after successful generation. Remove duplicate latest/archive HTML and verification wrapper pages; independent verification runs retain separate reports.
- Keep harness QA reports separate from native Allure, preserving their full requested case inventory, blockers and readiness. Document all report/evidence locations and align starter configuration, CI artifact uploads and framework reporting conventions.

## 3.6.4 — Complete QA reporting for partial automation

### Upgrade actions

- Re-run setup from the 3.6.4 archive in each project, then reload Claude Code skills or restart Codex to discover the updated reporting guidance. Existing customized code and configuration remain subject to review.
- When generating a supported subset, retain the original source, assessed exploration outcomes and fingerprint-bound blocker notes through the preparation input's `reporting` field. For an existing subset history, associate the original inventory with `generate report --id <source-id> --scope <full-source.json> [--input <blockers.json>] [--observed <observations.json>]`, then regenerate the standard report. Old report files are unchanged; missing historical scope or evidence is never inferred. See [reporting](docs/reporting.md#case-results-and-blocker-notes).

### Changes

- Preserve the original requested case inventory, assessed exploration outcomes and pre-generation blocker notes separately from the executable subset. Automatic reports and later report commands retain the complete scope, with every requested case shown once across HTML, Summary and Defects.
- Distinguish a READY automation subset from completion of the original request. Report selected coverage, verified cases and blockers; identify older histories without recorded original scope as having unknown completeness.
- Retain verified historical case outcomes when later selections exclude those cases, checking their original source, approval and native result. Earlier READY cases remain historical passes and do not establish current readiness. Show exploration outcomes separately from automation verification, including failures, blockers, skips and review findings.
- Validate explicit scope membership, source fingerprints, assessed observations and blocker notes without relaxing generation preparation, independent review or either required scoped verification run. Add mixed-scope regression coverage across supported statuses and selection changes.

## 3.6.3 — Safer Windows setup and patched dependencies

### Upgrade actions

- Re-run setup from the 3.6.3 archive in each project to install the patched runtime dependencies. Existing customized code and configuration remain subject to review.
- If setup reports an unreadable Windows junction, follow the diagnostic and [Windows skill-link guidance](docs/getting-started.md#windows-junction-readability) before retrying. No action is needed for projects whose skill links are readable.

### Changes

- Update the locked Handlebars dependency to 4.7.10 and Tedious to 20.3.8,
  removing the vulnerable `sprintf-js` dependency. Keep the dependency license
  inventories aligned with the reviewed versions.
- Pin the artifact upload and download actions to native Node 24 releases.
  Verify retained summary bytes through a real Windows/Linux upload/download
  round trip while preserving existing artifact contents and release checks.
- Preserve unreadable discovery links with an actionable diagnostic instead of
  exposing a bare filesystem error or classifying an unreadable link as a file.
  Document the Windows junction readability requirement, recovery steps and
  focused filesystem probe. Managed ownership checks remain unchanged.

## 3.6.2 — Reliable shared setup inputs

### Upgrade actions

- Re-run setup from the 3.6.2 archive in each project, then reload Claude Code skills or restart Codex to discover the updated setup guidance. Existing customized code and configuration remain subject to review.
- Review the [selective Git ignore policy](docs/getting-started.md#selective-git-ignore-policy). Commit the release archive and shared `.harness/` inputs; ignore only local runs, state, candidate knowledge and installation receipts. Replace blanket `.harness/` or `.harness/vendor/` ignore rules when present; setup preserves team rules and does not untrack existing files.
- Set up [ChaosEngine Core](https://github.com/ShaftHQ/SHAFT_ENGINE/tree/main/chaos-engine#install) in the same project if you have not already. Setup now includes this reminder in its next steps.

### Changes

- Detect ignored vendored archives even when they are already tracked. Explain how to correct ignored parent directories, preserve team rules and avoid duplicate archive exceptions when setup is repeated.
- Document which `.harness/` inputs teammates and CI need, with secret values kept in the ignored `.env`. Verify shared inputs and archive bytes survive fresh CRLF clones while local output remains untracked.
- Add the ChaosEngine Core setup reminder to installation next steps and onboarding guidance.

## 3.6.1 — Clear execution and automation reports

### Upgrade actions

- Re-run setup from the 3.6.1 archive in each project, then reload Claude Code skills or restart Codex to discover the updated execution and automation guidance. Existing customized code and configuration remain subject to review.
- Regenerate reports through `/execute-test` or `/automate-test` to use the shared HTML experience. Share the report bundle when the skill finishes and attach it to the related PR, preserving its companion files and relative links. Existing saved HTML files are not rewritten; no GitHub Actions report upload is required.

### Changes

- Add a shared offline HTML report for execution and automation results, with a pie chart, compact collapsible case groups, pagination, search, sorting and multiple status selection. Show failed and blocked cases with clear reasons and next actions.
- Match Summary and Defects navigation across both skills and place an accessible sun/moon theme control in the upper-right header. Remove the Result data control and technical report clutter such as raw JSON, internal identifiers, hashes and provenance inventories; retain expected and actual results, useful evidence and authoritative internal records.
- Retire the duplicate Core report pages and links. Update both skills to share the final report with the user and attach its bundle to the related PR. Keep existing Allure, Playwright and GitHub Actions reporting unchanged.
- Add installed-browser report checks for filtering, pagination, navigation, themes, accessibility and privacy on Windows and Linux.

## 3.6.0 — MySQL execution and URL-encoded API forms

### Upgrade actions

- Re-run setup from the 3.6.0 archive in each project, then reload Claude Code skills or restart Codex to discover the updated guidance. Existing customized code and configuration remain subject to review. Existing JSON API definitions and SQL Server/PostgreSQL targets need no migration.
- For MySQL execution, configure an explicit `engine: "mysql"` target and operation definitions, use MySQL 8.4 with a dedicated scoped principal, and follow [the database guide](docs/reference/databases.md). Schema must match the database; verified TLS requires a DNS server name. Guarded restoration and generated MySQL POM services remain unsupported.
- For URL-encoded API requests, use `form` instead of `json`, bind sensitive fields through protected inputs, and follow [the API guide](docs/reference/api.md). Forms accept scalar fields only; JSON and form bodies are mutually exclusive.

### Changes

- Add native MySQL execution through the pinned `mysql2` driver, including typed parameter bindings, scoped privilege checks, read-only SELECT transactions, bounded cancellation, protected outputs and identity-bound cleanup. Preserve uncertain mutation effects when a COMMIT reply is lost; refuse unsupported SQL and guarded restoration.
- Add installed-archive MySQL proofs on Linux for CRUD, native types, privilege rejection, lock waits, COMMIT uncertainty, cleanup and a mixed browser/API/database scenario. Record dependency licenses and provenance.
- Support `application/x-www-form-urlencoded` API bodies in standalone, sequential and manual execution. Validate field types and Content-Type before dispatch, enforce the request limit after encoding, and screen known form-encoded secrets from evidence. Existing timeout, cancellation and mutation recovery contracts remain in force.
- Update and pin runtime dependencies to `@azure/identity` 4.14.0, `open` 11.0.4 and `wsl-utils` 1.0.1. Refresh the dependency lock and license inventory. Use nested installation to preserve independent consumer dependencies, and validate setup and `npm ci` with an older identity dependency.

## 3.5.0 — Test maintenance and blocked-case recovery

### Upgrade actions

- Re-run setup from the 3.5.0 archive in each project, then reload Claude Code skills or restart Codex to discover `/maintain-test` and the updated workflow guidance. Existing customized code and configuration remain subject to review.
- Use `/maintain-test` to reassess failed, flaky, changed or blocked cases. Preserve existing evidence and repair counts. For an accepted requirement revision, follow `generate revise` in [the maintenance guide](docs/maintenance.md); repaired automation requires fresh independent review and two independent scoped green runs.

### Changes

- Add a maintenance skill that classifies failures with evidence, compares source revisions and affected callers, verifies every unblock condition, and resumes the appropriate execution or automation stage. Cover cases without generated specs, partial recovery, unclear requirements and exhausted repair budgets.
- Add atomic `generate revise` registration for accepted requirement changes and evidence-backed `application-change` candidates for external fixes. Retain source identity, failure history, prior candidates and the cumulative three-round repair budget.
- Integrate maintenance with the existing execution, generation, framework-review and plan-tracker workflows. Unresolved blockers remain recorded; restoring a prerequisite alone never marks a case done.

## 3.4.0 — Reliable releases and page guidance

### Upgrade actions

- Re-run setup from the 3.4.0 archive in each project, then reload Claude Code skills or restart Codex so the updated guidance is discovered. Existing customized code and configuration remain subject to review.
- Review directly routable page classes for a public async `navigate()` action and move direct `page.goto()` calls into the owning action. Preserve link/menu/redirect journeys and authentication prerequisites; document shared or flow-only exceptions. New navigation checks are advisory unless `--fail-on-warn` is enabled.
- When targeting a specific list record, use observed suitable search where available and verify the exact row identity before acting. Preserve scenarios that intentionally test browsing, pagination or ordering; do not infer search support from a generic input.

### Changes

- Separate ordinary CI validation from on-demand release builds. A manually prepared
  version PR and dispatched release workflow validate one archive across every
  platform and create a draft GitHub release; publication remains manual.
- Stop stale release candidates when workflow files differ from the current default
  branch, with a fresh-run instruction. Create the draft before its tag so a rejected
  draft request cannot leave an orphan version tag; preserve matching upload retries.
- Retain sanitized failure stages and source coordinates for the native parallel
  CI proof, including startup failures whose cleanup also fails.
- Use the Google Docker Hub cache for Linux CI fixtures with unchanged image
  digests to avoid anonymous image pull limits.

- Validate declared skill links against the current installed package and report invalid link manifests through controlled readiness errors. Preserve legacy adoption omissions and readiness exit behavior.
- Require page-owned navigation for supported direct routes, with explicit parameters, configured URL ownership and documented shared/flow-only exceptions. Add advisory navigation checks and align generation and review guidance.
- Prefer observed suitable search when targeting specific list records, with search-scope checks, exact-row identity and scenario-intent exceptions.
- Clarify README navigation, workflow phases, focused source lookup and reviewed knowledge reuse; document optional project-level Graphify evaluation.
- Stabilize Windows lifecycle and shared cleanup deadline tests, retain assertion failure diagnostics, and install the example browser before fresh package checks.

## 3.3.0 — Execution test folder

### Upgrade actions

- Before continuing an existing ADO workflow, manually move its `ado-suite-*` and `ado-story-*` folders from `test/` into `execution-tests/`, preserving all contents. Reconcile any existing destination before moving. Setup does not move these folders; publishing, tracker, metrics and convention checks use only the new location. See [manual migration](docs/azure-devops.md#fetch-storage-and-migration).

### Changes

- Rename the default parent folder for fetched Markdown cases and supporting manifests, traceability and verification state to `execution-tests/`. Update its readers, ignore rules, package inventory and guidance together; preserve explicit fetch `--out`, filenames, source fingerprints and refinements.

## 3.2.3 — Allure locator titles

### Upgrade actions

- Existing consumers: merge the updated `examples/src/utils/AllureReport.ts` into your utility. Replace the separate `allure-playwright` and generator entries with one `./src/utils/AllureReport.ts` entry before the HTML reporter, preserving the official reporter's options. Apply the count-comparison title change in `Expects.ts`. Setup preserves existing customized code and config.

### Changes

- Restore inline locator text for native actions and assertions using public Playwright step metadata inside `AllureReport.ts`. It handles normal capture and HTML generation; scoped reporting reuses the consumer's maintained class for capture only. Count comparisons explicitly include both locators; dependency versions and assertion behavior stay unchanged.

## 3.2.2 — Simpler generated consumer projects

### Upgrade actions

- Run setup from the 3.2.2 archive in each project, then reload the agent's skills. Setup replaces managed `automate-suite` links with `automate-test`; customized skills and consumer code remain subject to review.
- Review existing specs against the updated lifecycle and reporting guidance. Remove unnecessary tracing-only wrappers and parameters, retain safe domain cleanup, and preserve justified fixtures, application contracts and reporter customizations. Setup does not refactor consumer code automatically.
- When continuing an eligible legacy generation source, register its explicit one-time `migration: 'case-assertions'` transition through the existing candidate command. Preserve history and the repair count; obtain fresh independent review and two fresh scoped v2 green runs. Unrelated repairs still consume a round. See [migration instructions](docs/PIPELINE.md#legacy-candidate-migration).
- Correct newly reported paired-JSON and business test-data dependency violations. Review warnings about imports, metadata and link templates; warnings alone do not block ordinary consumer CI. Observe the documented reporting redaction limits and artifact access/retention requirements.

### Changes

- Rename `automate-suite` to `automate-test`, with explicit story, suite and local invocation examples. The observed execution, POM generation, independent review and two-green workflow is unchanged.
- Re-run setup to replace managed old-name links. Recognized legacy prerequisite knowledge migrates to `.harness/knowledge/prerequisites.md`; customized folders and foreign links are preserved for review. No old-name alias is installed.
- `docs/RELEASING.md`: running the consumer flows locally is optional when the release pull request's `Harness validation` run passes, because CI runs them on Windows and Linux with npm 11 and npm 12.
- Add fail-level convention rules `spec-data-source` (literal spec JSON imports/reads must use the paired JSON) and `business-test-data-dependency` (business classes must not load test data or import spec code). Shipped CI templates run these as blocking checks; consumers must correct newly reported dependencies before merging. Semantic schema ownership remains an independent-review check.
- Clarify spec-local data typing, operation-sized method parameters and disposable credential ownership. Infer spec data shapes from their paired JSON without introducing named schema interfaces; use optional attempted identities retained before creation and ownership-checked domain cleanup from ordinary teardown.
- Native execution accepts explicit generated and approved synthetic protected inputs alongside externally provisioned env inputs. Credentials remain reference-only in frozen operations; report protection has documented channel limits; disposable passwords need no per-case env keys.

- Default generated GUI specs to standard Playwright imports and the built-in isolated page; preserve justified public fixtures. Remove callback cleanup registration, private telemetry, replacement test wrappers and source-key business plumbing from generation guidance.
- Keep timestamp-based case data and paired-JSON synthetic passwords as the simple defaults. Preserve existing context, deletion and authentication contracts; the starter reports its missing ownership/absence checks instead of assuming a credential-based lookup API.
- Replace marker-level runtime proof with v2 case-level assertion receipts and step/expectation review mappings. Scope, integrity, independent review and two-run gates remain; runtime receipts no longer claim every source expectation executed.
- Upgrade existing generation explicitly with `migration: 'case-assertions'` on the existing candidate command. One legacy transition preserves history, identities and the repair count even at round three; require fresh review and two v2 runs. Unrelated repairs still consume a round. See [migration instructions](docs/PIPELINE.md#legacy-candidate-migration); custom consumer code is not rewritten.
- Await asynchronous Allure metadata with literal real IDs and transport validated literal reporter links into scoped capture. Preserve custom configuration; dynamic templates produce an unresolved diagnostic and raw scoped IDs without changing verdicts. Remove active starter placeholder URLs.
- Fail confirmed private Playwright instrumentation/deep imports without suppression or baseline escape. Warn on nonstandard test imports, source markers, metadata misuse and absent/placeholder/unresolved links; warnings alone do not block ordinary consumer CI. Reviewed public fixtures retain existing warning suppression.
- Document selected-header/structured-key redaction limits and title-only secret protection. Native artifacts still need restricted access and retention; no private telemetry layer is added.

## 3.2.1 — Clearer final execution reports

### Upgrade actions

- Re-run setup from the 3.2.1 archive in each project to use the redesigned final execution report for future executions.
- New report folders use one `execute-` prefix. Existing report folders and their links remain usable.

### Changes

- Add a compact case-level dashboard, outcome chart, attention list, and searchable, filterable, sortable test results.
- Present expected and actual results, verification methods, retry history, cleanup and diagnostics as readable evidence, with full raw records available on demand.
- Keep case outcomes separate from historical attempts, verification classifications, diagnostic occurrences and defect groups; preserve execution and verdict semantics.
- Add responsive layouts and screenshot previews, with offline and no-JavaScript support and a hash-authorized inline script. No new runtime dependencies.

## 3.2.0 — M19 manual execution

Execute captured ADO manual cases interactively through the native browser, API and DB runtimes, with condition-bound verdicts, verified reports and recoverable ADO delivery.

### Upgrade actions

- Re-run setup from the 3.2.0 archive in each project.
- Upgrade teammates before adding browser startUrl/users or ado.bugs configuration keys; earlier validators reject them.
- For optional bug/result delivery, configure a PAT with Work Items and Test Management read/write scopes. Previews remain the default.

### Changes

- Accept plain and frame-prefixed native browser references, including quoted snapshot keys; retain snapshot membership and state-version checks.
- Settle browser attempts atomically across completion, interruption and deadlines; retain earlier failures and incomplete cleanup obligations.
- Verify rendered DOM reads with explicit frame coverage and compact, rechecked assertion provenance. Legacy browser evidence remains readable with restricted delivery eligibility.
- Recover bounded command receipts, owned sessions and ADO delivery without replaying uncertain mutations; default Bug candidates to reliable matching failures.
- Support 500 ten-step scenarios within bounded aggregate documents, scoped readiness and host-bound command guards.
- Add the execute-test skill and execute CLI, captured revisions/iterations, a sequential live host, cleanup receipts, login reuse, diagnostics and dashboard/defect reporting.
- Reassess evidence before delivery, retain historical valid FAILs and let explicit valid reruns replace integrity-invalid runs while preserving audit history.
- Flush create identities in ADO acknowledgements and recover filings/publications through stable tags/names. No new runtime dependencies.
- Enforce exact subject identity, visual evidence, end-step artifact integrity and bounded provenance; reserve cleanup time across browser/API/DB work. Normalize ADO classification paths, filter point maps after omissions, retain revision flags and stabilize parameterized diagnostic fingerprints.

## 3.1.2 — Upgrade actions only on update

A first setup now ends with its readiness and next steps, without upgrade actions that
do not apply.

### Upgrade actions

- Run setup from the 3.1.2 archive in each project: `npx --yes --package "<full path to playwright-pom-harness-3.1.2.tgz>" pom-harness setup`.

### Changes

- A first setup no longer lists upgrade actions; they appear only when updating from an earlier installed version. Previously a fresh install, a repair run and a configuration run listed every version's actions under "since your previous setup".

## 3.1.1 — Retire .agentex and pin @azure/msal-browser

Fresh installs get the cleared dependency graph again, and the package and setup no
longer use the legacy `.agentex/` directory.

### Upgrade actions

- Run setup from the 3.1.1 archive in each project: `npx --yes --package "<full path to playwright-pom-harness-3.1.1.tgz>" pom-harness setup`.
- Delete the `.agentex/cache/` line that 3.1.0 setup added to `.gitignore`; nothing uses it.

### Changes

- Ship the page-map template and contract with the `automate-suite` skill, as `assets/page-map-template.md` and `references/page-map.md`; the contract now requires review before facts are promoted. The package no longer ships `.agentex/`, and setup no longer migrates `.agentex/page-map/` or adds the unused `.agentex/cache/` ignore line.
- Pin `@azure/msal-browser` 5.23.0 as an exact runtime dependency, as `@js-joda/core` and `tedious` are. `@azure/identity` accepts `^5.5.0`, so plain installs re-resolved it to 5.24.0 once that was published, and setup reported a drifted dependency closure.

## 3.1.0 — M18 archive adoption

A project now adopts the harness from its versioned release archive in one command,
and updates the same way. Teammates and CI get it from `npm ci`.

### Upgrade actions

- Run setup from the 3.1.0 archive in each project: `npx --yes --package "<full path to playwright-pom-harness-3.1.0.tgz>" pom-harness setup`. It replaces the sibling-checkout links and recognized legacy `.claude/skills` copies, and lists anything that needs a decision.
- Stop launching Claude with `--plugin-dir ../playwright-pom-harness`; the project's linked skills replace it.
- Repoint old hook commands and `package.json` shortcuts that run `../playwright-pom-harness/scripts/...` to `npx --no pom-harness <command>`; the hook template is now `node_modules/playwright-pom-harness/scripts/hooks/claude-hooks.example.json`.
- Re-verify generated suites: the runtime library and its dependency graph changed.

### Adoption

- Add the `pom-harness` command (`scripts/cli.mjs`).
  - `setup` installs the release archive as an exact development dependency committed under `.harness/vendor/`, or updates, repairs and configures the installed harness.
  - `setup --restore` undoes the last run. `check` reports per-feature readiness and can add empty `.env` keys. `unlink` detaches the links before a rollback. The workflow scripts run as pass-through commands.
  - Every command acts only as the project's own installation, at the version its lockfile records.
- Link each skill into `.claude/skills/` and `.agents/skills/`, with `ROOTS.md` pointers. Links are junctions on Windows and relative symbolic links elsewhere.
  - The committed `.harness/links.json` records them, and a guarded `postinstall` restores them after `npm ci`. Per-link ignore lines keep them out of git.
  - Setup creates links only where nothing exists and repairs only content-free harness links. Anything else stops the run before any write, with every conflict listed.
- Preflight the new version's complete adoption plan before installing. Journal every write, removed folder and replaced link target, so `setup --restore` returns the project to its pre-setup bytes; it runs `npm ci` only when a lockfile existed before.
- Migrate legacy `.claude/skills` folders by digest, including the 3.0.x redirects. A folder whose tracked data would move into the git-ignored `.harness/state/` is kept and reported.
- Compare managed instruction blocks after newline normalization, so CRLF clones update cleanly. A released block is replaced; an edited block still stops setup. The new block points to the `harness-setup` skill.
- Add the branch rule to the managed instruction block that setup merges into a project's `CLAUDE.md` and `AGENTS.md`: never commit or push directly to the default branch; reuse the ongoing feature branch, or create `automation/<source-id>-<slug>`, `harness/<topic>`, `feature/<topic>` or `fix/<topic>`; deliver through a pull request, committing, pushing or opening one only with the user's authorization. Setup replaces the released 3.0.x and 3.1.0 blocks in place; an edited block still stops setup for review. The pipeline guide's prerequisites point to the rule.
- Make the environment profile optional; add one with `setup --environment <name> --mode <mode>`.
- Add a minimal starter for projects without Playwright: configuration and utilities, with exact dependencies installed alongside the harness, and no demo pages or tests. `src/config/targets.ts` reads destinations from `.harness/targets.json`, so they are entered once.
- Add the `harness-setup` skill. It covers install, update, configuration (the mode question, targets, Azure DevOps, empty secret keys, CI pipelines), teammates and rollback.

### Runtime and package

- Ship the pinned native CLI (`@playwright/cli` 0.1.22 with its Playwright build) as a runtime dependency, resolved from the package location instead of the nested spike install. Pin `@js-joda/core` 6.1.0 and `tedious` 20.0.0, which npm re-resolved on plain installs. Add their provenance records. The spike stays development-only.
- Stop shipping `.claude/` (redirect skills and the permissive settings template) and `CLAUDE.md`. Hooks move to `scripts/hooks/claude-hooks.example.json`, without a permissions block.
- `check-conventions` checks the current folder by default. The API and database runtimes read default credentials from the project's `.env` without changing `process.env`; the shell wins.
- Pin the examples' Playwright, Allure and CLI versions exactly, and add the TypeScript settings that generation needs.
- Skills and guides run commands as `npx --no pom-harness <command>` and no longer hard-code the skill count. The pipeline templates check conventions.

### Automation pipeline guide

- Add `docs/PIPELINE.md`, one guide to the automation pipeline in execution order: ten named phases with their inputs, outputs, commands and gates, the repair loop, consumer state paths and a mapping from the legacy ADO phase names. It summarizes and links the M3–M16 contracts, which remain authoritative. The README gains a short "How automation works" section pointing to it.

### Windows owned-process trees

- Record a process as an owned descendant only when it was created no earlier than its parent. Windows keeps an exited parent's PID on its children and reuses PIDs, so browser cleanup could adopt older, unrelated processes and terminate them; this explains the intermittent Windows native browser gate failures, including a supervisor exit 1 with no summary. Creation identities compare exactly as integers, and a process without a readable identity is never adopted. A regression test covers the reused-PID case.
- Apply the same rule to the development-only M4 CLI spike's own tree helpers. Its Windows probe re-run passes 13/13 checks; Linux was not re-run.

### Consumer seeding guidance

- Document seeding a fresh consumer from `examples`. Superseded within this release: setup adds the starter, and harness commands run as `npx --no pom-harness <command>`, so no copied shortcuts need repointing.

### Installed validation repair

- Constrain the fresh CI consumer to the existing cleared dependency versions when npm relocates the shrinkwrap; retain exact provenance checks without changing dependencies or notices.
- Parse npm JSON from stdout while preserving combined, hashed diagnostics; add three CI regression tests.
- Correct the bundled example's `fetch:story` shortcut to resolve the parent package script; document its explicit external consumer and adoption path requirements.
- Correct the remaining five bundled harness shortcuts; exercise all six through actual npm invocations from the package root and example directory in the adoption tests.

### ADO story retrieval

- Add read-only `fetch-ado-story.mjs --story <id>`: retrieve the test cases linked to a user story without plan or suite IDs. Tested By links by default; `--links tested-by,child,related` selects others per run.
- Bind link targets to the configured collection, take test-case types from the project's test-case category, and report non-test or other-project items by ID without reading their content.
- Reuse the suite case reader and bounds; write the suite contract under `test/ado-story-<id>/` and an `ado-story-<id>` neutral source. Suite fetch output is pinned unchanged; exclusions are recorded but not fingerprinted.
- Include `ado-story-<id>` folders in convention, metrics and tracker scans. A case held by several folders counts once in metrics totals, from its newest verification; recorded results that disagree count it as no-state, and tracker sync skips it with a warning, in deterministic folder order. Library changes refresh consumers' M13 runtime fingerprints; re-verify after upgrading.
- No story-scoped publication or automation marking, automate-suite skill route or live-tenant validation.

### Final-review corrections

- Guarantee owned-browser cleanup after interrupted bodies or failed result recording, preserving frozen phases, assertion failures and the shared cleanup deadline.
- Accept genuinely empty ADO metadata consistently through retrieval, conversion and legacy rendering; retain refinement for nonempty or malformed metadata.
- Add identifying context and assessed-status wording to the four API/database reference-fixture business steps; verify actual Allure nesting and attachment associations.
- Extend the installed browser gate to 38 exact native checks. Preserve public interfaces, dependency versions and normal execution policy.

## 3.0.17 — M17 CI and installed-package validation

- Validate actual npm archives in fresh Windows/Linux installations, with pinned dependency provenance and package immutability checks.
- Publish the existing dependency lock as `npm-shrinkwrap.json`; exclude nested installed dependencies when repacking and use the distributed lock for generation fingerprints.
- Add a fixed CI checklist that rejects missing, skipped and zero-scope checks, plus real native browser and Linux API/database/parallel proofs.
- Allow the existing host and full-workflow acceptance probes to use a separate consumer with the actual installed package.
- Drain cancellation and recover exact owned native resources after a proof timeout, with protected atomic ownership receipts and real fault evaluations.
- Resolve Windows consumer paths for native allowlists, retain private compiler diagnostics, and support the explicit local Docker Desktop fixture route.
- Supply the generated-test fixture's Chrome prerequisite in the Linux client and recognize exact literal native consumer-directory prefixes without accepting shell additions.
- Keep authenticated host evidence separate from public CI artifacts and retain explicit readiness gates. No runtime dependency upgrade, execution-policy change or release authorization.

## 3.0.16 — M16 bounded parallel execution

- Add opt-in batches of independent complete sequential lifecycles, with concurrency 1 by default and an explicit maximum of 8.
- Reject shared-data conflicts before execution; isolate run storage and assessed results, retain queued cancellation/deadline outcomes and drain required cleanup.
- Keep one active batch per consumer, immutable queued inputs and guarded runtime exploration. Preserve uncertain effects and incomplete execution without inventing verdicts.
- Prove real session isolation, API lifecycle behavior and both database drivers against sequential semantic outcomes. No new dependency, browser language, general scheduler or generated-test worker change.

## 3.0.15 — M15 sequential workflow parity

- Connect native Claude/Codex source refinement, observed execution, unreviewed knowledge candidates, actual POM authorship, independent review, two scoped green processes and Allure 3 reporting in a fixed acceptance proof.
- Compare semantic outcomes and binding relationships while revalidating each run's original evidence, generated execution records and reports.
- Include normal mutation autonomy, required cleanup/restoration and intentional persistence; retain controlled negative outcomes and sequential execution.
- No new execution engine, browser command language, dependency or automatic external delivery.

## 3.0.14 — M14 reporting and Allure integration

- Reporting follow-up: replace the Java generator with pinned Allure Report 3.19.1; retain test/action APIs, report locations, native status and harness verdict authority.
- Use explicit local single-file configuration and post-flush example generation; preserve nested attachments and block outbound report analytics.
- Render validated execution results as JSON, Markdown and self-contained static HTML, preserving verdicts, attempts, effects and lifecycle intent.
- Attach sanitized execution views inside native technical steps; isolate native Allure captures per verification invocation.
- Generate Allure after reporter flush with integrity checks and a visible recorded verification outcome above native detail.
- Keep reporting failures separate from test verdicts and two-green readiness; preserve sequential execution.
- Add report contract checks and extend the reviewed live consumer proof. No new root dependency or release authorization.

## 3.0.13 — M13 generation, review and verification

- Bind neutral source intent to reassessed execution, durable POM files and independent review.
- Enforce three cumulative repair rounds and two independent exact-scope native green runs, with executed source assertions and intact receipts.
- Reuse shared deterministic API/DB libraries across catalog, helper and inline definitions; keep sequential execution and intent-driven lifecycle policy.
- Add a separate consumer proof and native runner failure fixtures. Local case metadata no longer requires an invented ADO link.
- Refresh the canonical automation route without adding AgenTeX, a browser DSL or a workflow engine.


Package versions belong to this package, not to adopting applications. Historical
private incidents and delivery identifiers are intentionally not retained here.

## 3.0.12 — Unreleased

- M12: separate optional ADO test retrieval, outcome/work-item management and
  source-control delivery behind concrete adapters with shared bounded transport.
- Keep all five compatibility entrypoints consumer-rooted, make external mutations
  explicitly executable, and retain flushed receipts without credentials/payloads.
- Preserve local-only operation, validate publication scope and source identity,
  guard work-item revisions, and verify writes without automatic replay.
- Remove private field/branch defaults and silent missing-case/result handling;
  document compatibility changes and the limits of synthetic contract validation.

## 3.0.11 — Unreleased

- M11: compare validated execution semantics across native Claude and Codex runs,
  preserving business values, producer bindings, recovery and lifecycle decisions.
- Add thin native hook payload translation and fixed browser/API/database host
  proofs with native command receipts, immutable package checks and owned cleanup.
- Verify 19 native Windows execution cases through Claude and Codex, including
  mixed lifecycle behavior and structured Codex denial across the Windows shell.
- Keep host permissions separate from harness capabilities. Full workflow parity
  and parallel execution remain deferred.

## 3.0.10 — Unreleased

- M10: add PostgreSQL through the shared database runtime, using native positional
  binding, scoped privileges, read-only reads and precise native result conversion.
- Preserve catalog/helper/inline/exploration peers, conditional restoration and
  persistent outcomes; keep SQL syntax and version tokens inside concrete drivers.
- Add real PostgreSQL safety/failure probes and semantic comparison of 12 shared
  SQL Server/PostgreSQL scenarios on Windows and Linux clients.
- Pin pg and its dependency graph and record the separate upstream notices.

## 3.0.9 — Unreleased

- M9: share sequential scenario identities, bindings, effects and required lifecycle
  records across the existing browser, API and SQL Server runtimes.
- Add fixed setup/exercise/verify/cleanup callbacks, cross-runtime concurrency refusal,
  shared cleanup deadlines and protected-value screening, and explicit unreached results.
- Prove real mixed scenarios, partial setup, reconciliation, conditional restoration,
  cleanup failures and intentional retention without new dependencies or a workflow DSL.

## 3.0.8 — Unreleased

- M8: add sequential SQL Server execution with actual typed driver bindings,
  lightweight statement classification and dedicated database/schema principals.
- Support dynamic SELECT/INSERT/UPDATE/DELETE, peer catalog/helper/inline sources,
  bounded results, effect accounting, sanitized evidence and safe read recovery.
- Keep lifecycle obligations optional; require conditional identity/version checks
  for restoration, and preserve intentionally persistent outcomes.
- Pin node-mssql and its dependencies, record third-party provenance, and add
  disposable real SQL Server validation for Windows and Linux clients.

## 3.0.7 — Unreleased

- M7: add one deterministic API runtime for catalog, helper, inline and dynamic
  exploratory operations under the same frozen environment capabilities.
- Support bound JSON requests, typed extraction, reliable checks, bounded native
  HTTP(S), credential refresh, effect-aware recovery and sanitized evidence.
- Record optional fixture cleanup, conditional restoration and intentional retention;
  validate CRUD, transport failures and policy controls with local HTTP fixtures.
- Align the root lockfile's package version with the manifest; dependency graph unchanged.

## 3.0.6 — Unreleased

- M6: integrate owned sequential browser sessions with the proven native Playwright
  CLI, shared result validation, finite recovery and intent-driven resource lifecycle.
- Add optional browser target/capability configuration and protected evidence promotion.
- Preserve native commands, failure history and scoped process cleanup; add live
  browser acceptance fixtures without API/DB executors or parallel scheduling.

## 3.0.5 — Unreleased

- M5 only: add deterministic execution records and validators for frozen run inputs,
  environment capabilities, operation provenance and typed value bindings.
- Track invocation/attempt identities, phases, effect certainty, finite recovery,
  affected-row expectations and optional lifecycle obligations according to intent.
- Validate required observations, artifact ownership/integrity and complete results;
  preserve assertion failures and allow safely recovered passes with full history.
- Keep catalogs, helpers and inline definitions as peers, and allow permitted
  uncataloged exploration. No executor, SQL parser, browser command language or
  generic workflow engine is introduced.

## 3.0.4 — Unreleased

- M4 only: pin the official Playwright CLI and resolved dependencies in a separate
  development spike, with fixed synthetic Windows/Linux browser probes.
- Assess native session isolation, current snapshot references, authentication state,
  evidence, error/timeout/crash handling and scoped resource cleanup. Preserve failed
  attempts and require both platforms before a viable gate can pass.
- Record the required noninteractive invocation profile and version-specific output
  behavior without creating a second browser command language or a harness executor.
- Extend provenance checking to the spike's separately installed dependencies.
- Resolve M4 review findings with a neutral native-profile preflight, complete
  package output protection and mandatory evidence-category validation. Preserve
  the original review and run history; acceptance requires fresh independent review.

## 3.0.3 — Unreleased

- M3: migrate all thirteen skills into the canonical `.agents/skills` library;
  retain thin legacy redirects and expose the same content to both native hosts.
- Add consumer adoption with conflict preflight, instruction/configuration merges,
  explicit environment selection, immutable package links and migration receipts.
- Move review, prerequisite, tracker and hook state to consumer storage; preserve
  imported team libraries and existing application/framework code.
- Add bounded local-source validation with assertions, optional external references
  and source fingerprints, without ADO configuration or operation execution.
- Update installed tracker, metrics, hooks and legacy ADO root selection. Keep
  sequential execution and reviewed knowledge promotion explicit.
- No M4 spike, host adapter, executor, public push or release is included.

## 3.0.2 — Unreleased

- M2 only: maintain `element-locators` in `.agents/skills` and retain thin redirects
  at its existing Claude paths. The other twelve skills remain in place.
- Add a Claude plugin manifest pointing directly to the canonical skill directory.
- Add separate package, consumer and run roots with overwrite/escape refusal fixtures.
- Add native discovery and six-case host proof tooling with reference-read evidence,
  immutable-package checks and semantic comparison. See the M2 validation record for
  actual host outcomes; packaging or process exit alone is not a behavior proof.
- Complete the six-case Windows proof through both native hosts. Record an explicit
  available Claude model per attempt when its configured alias is unsupported; normalize
  native Windows path escaping without relaxing file-content evidence requirements.
- No bulk migration, production host adapters or executors are included.

## 3.0.1 — Unreleased

- M1: replace private ledgers and prerequisites with clean templates; sanitize
  documentation, examples and private script defaults.
- Add repeatable syntax, JSON, link, convention, privacy, secret and provenance gates.
- Require meaningful convention scope; expose applied-rule counts and fail-on-warning mode.
- Correct example assertion reporting, dependencies and runtime support documentation.
- Apply MIT after owner rights confirmation; inventory dependency licenses and source provenance.
- Inspect npm package contents and exclude installed dependencies and protected recovery data.
- Publication remains blocked by unresolved credential remediation and requires explicit authorization.
- No skill relocation, new host adapter or executor implementation is included.

## 3.0.0

Added reusable technical example utilities, richer locator/validation guidance,
independent review conventions and per-case test-data guidance.

## 2.6.0

Added traceability/verification artifact checks and additional mechanical conventions.

## 2.5.0

Expanded technical utility guidance and generated-test validation practices.

## 2.4.x

Added named timeout tiers, assertion-message helpers and reporting conventions.

## 2.3.0

Expanded progress tracking and pipeline observability.

## 2.2.0

Refined reusable workflow and example guidance.

## 2.1.0

Standardized the framework's source-layer layout.

## 2.0.x

Separated convention skills and process responsibilities.

## 1.x

Initial versioned package structure and adoption protocol.
