# Consumer API operations

ApiActions returns the native response or exception, with one bounded provider
401 recovery described below. It never retries 429, 5xx, timeouts or disconnects. An idempotency key passes through like other
headers. A lost payment reply leaves the effect uncertain. Reconcile application
state before any other action. This guide applies to generated Playwright code.
The [direct execution runtime](api.md) is separate.

## Authentication and assertions

Use one instance per trusted origin, identity and environment. A bearer provider
runs lazily. Concurrent callers share its promise, including failure. A returned
401 from a verified original destination invalidates only the matching generation.
The helper repeats the original call once with a replacement or newer cached
token, including POST. It returns the second response, even another 401, and
expires that rejected generation when verified. Both attempts share an operation
ID and appear in separate steps. Use a separate client for acquisition. Explicit
per-call Authorization in any casing takes precedence and leaves the cache alone.

Native `failOnStatusCode` settings apply. A thrown HTTP error supplies no response
to inspect, so the helper propagates it without inferring status or expiring a token.
For a negative scenario, request `failOnStatusCode: false` and validate the expected
status and business result in the service. Never widen accepted statuses to pass.
Only poll safe reads for documented asynchronous state, with a deadline and
explicit pending states. Surface unexpected failures immediately. Test retry
behavior explicitly only when the source case requires it.

HTTP 401 means the request was not applied and permits replacement credentials.
A gateway that rejects after a write can cause duplicate effects. A redirected
401 can belong to another resource. Response details explains skipped recovery.

| Destination on provider 401 | Cache | Repeat |
| --- | --- | --- |
| Verified original | Expire only the matching generation | Once, unless already recovering |
| Confirmed different | Preserve | Never |
| Unverifiable | Expire only the matching generation | Never |

A multipart upload containing an `fs.ReadStream` is sent once. The stream is
consumed by the first fetch. On a verified 401 the helper returns that response,
expires only the matching token and explains the omission in Response details.
A caller-provided buffered file supports normal recovery. The helper never
buffers or reopens a file to repeat a request.

Explicit per-call `maxRedirects: 0` establishes that Playwright did not follow a
redirect. Otherwise the helper compares the final URL with the submitted absolute
URL including native query parameters. Matching endpoints cannot rule out an
intermediate redirect back to the same URL. Playwright exposes no context base
URL getter. Relative calls with redirects enabled therefore return the first
401 and acquire a fresh token on the next independent call if needed. An unrelated
redirect can cost one unnecessary token acquisition.

For new starter-style services, build absolute endpoints from the existing
authoritative API base as in ApisUserManagement. Keep established relative
conventions in existing projects. Never duplicate configuration or infer the
original origin from a returned URL.

## Native transport

Consumer settings control native retries, redirects and HTTP authentication.
One dispatch can result in multiple transmissions. With Playwright 1.63.0 a
Basic challenge sent two POSTs despite zero retries and redirects. For strict
single transmission omit the provider, use a plain context without challenge credentials or retry
wrappers and set `maxRetries: 0, maxRedirects: 0`. If explicitly authorized, use
preemptive Basic only for its exact origin. Never enable it globally.

Provider requests reject per-call Host overrides. Choose a trusted first destination.
Use either relative URLs on the context base or absolute URLs on one origin per
provider instance. Native request contexts expose no public getter for effective
credentials or default headers. Check inherited Host and Authorization headers
and per-test overrides at creation. Do not combine a provider with native Basic
or other inherited credentials. Preemptive Basic can replace even an explicit
Authorization header. Caller-owned credentials retain native redirect behavior.

Playwright controls redirects for all requests. In 1.63.0, cross-origin 307/308
stripped Authorization but forwarded a custom API key and the POST body.
Consumer versions may differ. Set `maxRedirects: 0` for sensitive credentials,
payloads or explicit redirect tests. Assert the documented status.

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
