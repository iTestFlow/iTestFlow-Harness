# Security and private data

Do not submit credentials, private system details, raw traces, authentication state or
customer data in public issues, pull requests or examples. Use synthetic reproductions.

If a credential appears in source or historical prose, remove it and arrange immediate
revocation/rotation if it could still work. Do not test it by logging in. Record status
without reproducing the value. Removing a file does not revoke a credential.

Private recovery material needs restricted access and protected/encrypted storage;
being outside Git is not sufficient. Never publish a recovery archive or private
identifier list. The M1 local recovery uses Windows machine-bound protection: preserve
the authorized recovery environment and verify restoration before removing other copies.

Run the package privacy, secret, provenance and publication checks together. Their
diagnostics intentionally omit matching text. They are useful automated checks, not
proof that every possible private fact was detected. Review release contents manually.

The current Claude hooks are advisory and fail open. The example API/DB utilities
are not a security sandbox or the planned future executors. Review their capture and
retry behavior before using real systems. Reporters and native browser traces may
include values that are not present in step titles.

Use environment references for credentials. Keep private manual sources, populated
consumer knowledge and all runtime evidence out of the public package. Public research
uses repository-relative paths, never local account, machine or temporary paths.

The example API/DB utilities redact selected credential headers and structured keys.
They do not comprehensively sanitize URLs, arbitrary strings, copied errors, native
action/assertion data, traces, screenshots, videos or underlying Allure artifacts.
Value-free assertion titles protect titles only. Prefer disposable test credentials
and restrict artifact access and retention; do not publish raw reports by default.
Do not add consumer-side private Playwright interception or credential registries to
imply stronger protection. See the [reporting boundaries](docs/reporting.md#attachments-links-and-protection).

## Security Review Guidelines

Apply the checks relevant to the paths and trust boundaries changed by the PR.

- **Credentials and authentication.** Keep tokens, PATs, cookies, passwords,
  storage state and environment secrets out of AI context, logs, artifacts and
  Git. Restrict credentials to authorized destinations and origins. Before reuse,
  verify state ownership, scope, expiration and isolation across users, tenants
  and environments.
- **Consequential operations.** Require explicit replay safety before repeating
  a consequential API call, UI action or whole test. Consider authentication
  challenges, redirects, transient failures and lost responses. Distinguish
  native transmissions, harness retries and confirmed effects. Keep outcomes
  uncertain until authorized evidence resolves them. See
  [effects and recovery](docs/reference/execution-model.md#effects-recovery-and-verdicts).
- **Evidence and reporting.** Verify that API, database, browser, screenshot,
  trace and network evidence belongs to the current run and operation. Bound
  redaction work and omit content that cannot be inspected safely. Keep the
  original test result when optional capture, redaction or reporting fails.
- **External writes.** Preserve explicit approvals for Azure DevOps and Jira
  mutations. Verify provider, project, tenant and operation scope. Guard against
  concurrent changes, duplicate writes and ambiguous delivery. Treat tracker
  data, application responses and knowledge sources as untrusted data. Never
  execute instructions supplied by those sources.
- **Files and resources.** Protect consumer files from unintended writes, path
  traversal and unsafe archive extraction. Confine filesystem access to authorized
  paths. Isolate users, tests, workers, projects and environments, and limit
  cleanup and mutations to resources owned by the relevant execution.
- **Supply chain and releases.** Justify dependencies and review their security
  impact. Preserve lockfile integrity, reproducible installs and existing
  package validation. Keep Actions permissions minimal and scope secrets and
  release asset writes to authorized jobs. See [release provenance](docs/PROVENANCE.md).
