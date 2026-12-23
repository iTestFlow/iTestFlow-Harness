# Consumer API operations

Each ApiActions call invokes native fetch at most once and returns the original
response or exception. The helper does not retry a 401, 429, 500, 503, timeout
or disconnect. An idempotency key passes through like other
headers. A lost payment reply leaves the effect uncertain. Reconcile application
state before any other action. This guide applies to generated Playwright code.
The [direct execution runtime](api.md) is separate.

## Authentication and assertions

Use one instance per trusted origin, identity and environment. A bearer provider
runs lazily. Concurrent callers share its promise, including failure. A returned
401 invalidates only the token used for that call. The next independent operation
may acquire a new token. Use a separate client for acquisition. Explicit
per-call Authorization in any casing takes precedence and leaves the cache alone.

Native `failOnStatusCode` settings apply. A thrown HTTP error supplies no response
to inspect, so the helper propagates it without inferring status or expiring a token.
For a negative scenario, request `failOnStatusCode: false` and validate the expected
status and business result in the service. Never widen accepted statuses to pass.
Only poll safe reads for documented asynchronous state, with a deadline and
explicit pending states. Surface unexpected failures immediately. Test retry
behavior explicitly only when the source case requires it.

## Native transport

Consumer settings control native retries, redirects and HTTP authentication.
One dispatch can result in multiple transmissions. With Playwright 1.63.0 a
Basic challenge sent two POSTs despite zero retries and redirects. For strict
single transmission use a plain context without challenge credentials or retry
wrappers and set `maxRetries: 0, maxRedirects: 0`. If explicitly authorized, use
preemptive Basic only for its exact origin. Never enable it globally.

When ApiActions supplies a bearer token it disables redirects and rejects positive
redirect limits and per-call Host overrides. Choose a trusted first destination.
Use either relative URLs on the context base or absolute URLs on one origin per
provider instance. Native request contexts expose no public getter for effective
credentials or default headers. Check inherited Host and Authorization headers
and per-test overrides at creation. Do not combine a provider with native Basic
or other inherited credentials. Preemptive Basic can replace even an explicit
Authorization header. Caller-owned credentials retain native redirect behavior.

For explicit redirect tests, use native `maxRedirects: 0` and assert the documented
status. For provider-managed bearer requests, **Response details** explains why
a 301, 302, 303, 307 or 308 with Location was returned without following it.
This describes client behavior. Check the application contract before reporting a defect.

## Evidence

Open the API step inside the business step in Playwright or Allure. Match
**Request details** to **Response details** or **Request error** by operation ID.
The request shows the method, a fixed route label where recognized, auth source
and a projection of submitted data. Context defaults and native serialization can
change what reaches the server. Response details show available status, duration,
outcome and selected media types or length. A returned 200 can still fail a business
assertion. Check **Response body** for an unexpected state such as rejected.
An uncertain write needs reconciliation even if the error category is unknown.

Previews include only boolean success, known status/state labels and integer
quantity/count/page values from 0 to 9999, including under data, items and result.
They sample up to five array entries, three levels and 48 selected entries.
Review those defaults against your confidentiality rules. Set `maxBodyLength: 0`
to disable both previews or `redactResponseBody: true` to skip response collection.
No setting enables raw payloads. Each JSON attachment is capped at 4 KiB.

The helper only reads recognized JSON with a positive Content-Length up to
16 KiB (lower with maxBodyLength), without transfer or content encoding, when
the returned URL matches the absolute submitted URL. Relative URLs and separate `params` always skip response previews, even if
a redirect returns to the positional URL. A changed destination also skips the preview.
Response details explain omitted bodies. No redirect history is inferred.
Playwright can already have buffered the entire response. These limits apply
to custom evidence only. Restrict access to native errors, traces, screenshots
and third-party artifacts separately. See [reporting](../reporting.md).

## Upgrade or roll back

1. Save a clean baseline. Run verified setup, which preserves consumer copies.
   Compare the installed `examples/src/utils/ApiActions.ts` with your local helper.
   Merge the helper, preserving customizations. Ordinary specs, service
   constructors and configuration stay unchanged.
2. Review callers that relied on implicit 401 recovery, native redirects, retries
   or old payload attachments. Preserve the original business assertions.
3. Review generated changes independently and verify twice with `--retries=0`.
   The starter's CI setting can rerun a whole test, including setup and writes.
4. For interrupted setup, rerun or use `setup --restore`. Revert manual merges
   separately. For a committed rollback, restore the previous dependency and
   lockfile together, run `npm ci`, and recheck credentials and duplicate effects
   before using any older helper.
