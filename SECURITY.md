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

The optional Claude Code and Codex hooks are advisory and fail open. Host sandboxing
and permissions govern execution. The harness ships browser, API and database
runtimes for manual execution and automation exploration. The example API/DB utilities
serve generated Playwright code and provide no sandbox. Review capture and retry
behavior before using real systems. ApiActions can repeat a provider-authenticated operation once after a verified 401.
A changed or unverifiable destination blocks recovery. Only a confirmed different destination preserves the matching token.
Use `maxRedirects: 0` to prevent forwarding sensitive headers and bodies. Native retries and redirects still apply. Native HTTP Basic
challenge authentication can resend writes even with retries and redirects off.
Verify credential options, default headers and origins at context creation.
Reconcile uncertain writes before any subsequent action. Existing copied
helpers need a [reviewed migration](docs/reference/api-replay.md#upgrade-or-roll-back).

Keep browser authentication state private. The manual host can save or import it for
the current execution. `report` and `stop` normally clear the saved copy. `--keep-login`
retains it without establishing trust for reuse across executions.

Use environment references for credentials. Keep private manual sources, populated
consumer knowledge and all runtime evidence out of the public package. Public research
uses repository-relative paths, never local account, machine or temporary paths.

The starter API helper includes [business payloads and headers](docs/reference/api-replay.md#evidence).
Recognized credentials are masked by default. Free text, custom keys, personal and
financial data can remain visible. Disabling redaction can expose tokens. Request error includes the original message and any inline call log, subject to maxBodyLength. Structured masking does not sanitize exception strings, which may include credentials, headers or business data. Full stacks remain in native reports when available. Restrict
access and retention even for successful test runs. DB utilities redact selected keys.
They do not comprehensively sanitize URLs, arbitrary strings, copied errors, native
action/assertion data, traces, screenshots, videos or underlying Allure artifacts.
Value-free assertion titles protect titles only. Prefer disposable test credentials
and restrict artifact access and retention; do not publish raw reports by default.
Do not add consumer-side private Playwright interception or credential registries to
imply stronger protection. See the [reporting boundaries](docs/reporting.md#attachments-links-and-protection).
