# Consumer API operations

ApiActions returns the native response or exception, with one bounded provider
401 recovery described below. It never retries 429, 5xx, timeouts or disconnects. An idempotency key passes through like other
headers. A lost payment reply leaves the effect uncertain. Reconcile application
state before any other action. This guide applies to generated Playwright code.
The [direct execution runtime](api.md) is separate.

## Authentication and assertions

Look for an existing test-scoped `ApiActions` before creating one. Customers,
payments and policies can share it when origin, user and role, environment and
request context are compatible. Separate clients for different origins, identities
or incompatible contexts, even at the same host. Reusing an authorized provider
function does not share the helper's token cache across instances. Preserve the
project's constructors and fixture ownership. No global singleton, extra hook
or dependency injection framework is needed.

The first provider destination establishes the origin lock. It cannot validate
that first choice. Use trusted configuration only, never response links or test
input as authenticated destinations. Use a separate appropriately authenticated
or anonymous client for external services.

A bearer provider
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
The same rule applies to multipart fields defined by accessors, even when a
getter returns a buffer. Reading a getter again could open another stream or
produce different bytes. Use an ordinary buffered file property or native
`FormData` for normal recovery. The helper never buffers or reopens a file to
repeat a request.

Explicit per-call `maxRedirects: 0` establishes that Playwright did not follow a
redirect. Otherwise the helper compares the final URL with the submitted absolute
URL including native query parameters. Matching endpoints cannot rule out an
intermediate redirect back to the same URL. Playwright exposes no context base
URL getter. Relative calls with redirects enabled therefore return the first
401 and acquire a fresh token on the next independent call if needed. An unrelated
redirect can cost one unnecessary token acquisition.

For new starter-style services, build absolute endpoints from the existing
authoritative API base as in ApisUserManagement. Preserve configured base paths,
reuse existing joining and encoding conventions and pass query parameters
through native options. Keep established relative
conventions in existing projects. Never duplicate configuration or infer the
original origin from a returned URL.

## Query parameters

Use one query source by default for new requests. Prefer a native `params`
object for filters and pagination, including on POST. Keep the body in `data`.
Use `URLSearchParams` for ordered repeated keys.

```ts
await api.get(customers, { params: { page: 2, limit: 20 } });
await api.post(orders, { params: { view: 'summary' }, data: order });
const filters = new URLSearchParams([['tag', 'A & B'], ['tag', 'C']]);
await api.get(policies, { params: filters });
```

An inline query alone or an encoded `params` string alone is also valid.
Pass a trusted signed URL unchanged, without adding params or re-encoding it.

Never automatically consolidate existing requests. Check the contract and the
installed Playwright version's effective URL first. Compare repeated keys, order,
empty values and encoding. Offer migration only with authorization and preserve
the wire behavior. See the [version-specific payment risk](#evidence).

## Native transport

Consumer settings control native retries, redirects and HTTP authentication.
One dispatch can result in multiple transmissions. With Playwright 1.63.0 a
Basic challenge sent two POSTs despite zero retries and redirects. For strict
single transmission omit the provider, use a plain context without challenge credentials or retry
wrappers and set `maxRetries: 0, maxRedirects: 0`. If explicitly authorized, use
preemptive Basic only for its exact origin. Never enable it globally.

Provider requests reject per-call
Host overrides. For a gateway requiring a custom Host, inspect the trusted routing
and credential configuration with its owner. Keep an established caller-owned
native client for specialized authentication. Do not bypass provider checks.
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

Open the business step, then the method and submitted path. A repeated step
ends in `(401 recovery)`. Relative paths cannot show an inherited base prefix. Match **Request details** to
**Response details** or **Request error** by operation ID and attempt. Request
details show the submitted path, per-call headers, authentication source and
body. Response details show the returned path, headers, HTTP status, standard
reason, duration and any recovery decision. Paths omit authority, query and
fragment. Request details show the submitted query separately, before redirects.
Playwright 1.63 appends object params but replaces inline search with nonempty
string or URLSearchParams input. Repeated keys retain ordered values. Recheck
combined queries on other versions. Custom URLSearchParams serializers run only
in Playwright. Their query is omitted and the destination cannot be verified
from entries alone. Opaque params may omit query evidence. Recognized credentials are masked by default.
Business IDs and filters remain visible. Protect reports and console paths.

**Payment risk on Playwright 1.65.** Avoid mixing inline queries with string
or URLSearchParams input on independently versioned clients until verified.
1.65 appended an encoded query where 1.63 replaced it. A payment with inline
`tenant=42` and encoded `view=current` was applied twice when a 303 led to a
401 at the view-only URL. That URL matched the 1.63 comparison and triggered
recovery. Use one query source and prevent redirects for sensitive writes.
[Playwright upgrade verification #223](https://github.com/iTestFlow/iTestFlow-Harness/issues/223)
is required before #213 implementation and the v6.0.0 release. It does not block #222.

Check **Response body** for the documented result, including error codes,
messages and validation details when HTTP 200 hides a business rejection.
Assert against the original response. A transport failure includes a category
when recognized. If dispatch never started, the diagnostic identifies the unsent request or recovery attempt. A missing response does not establish whether the server applied a write. Request error includes the original message and any inline call log, subject to maxBodyLength. Structured masking does not sanitize exception strings, which may include credentials, headers or business data. Full stacks remain in native reports when available. Reconcile uncertain writes before taking further action.

Reporting uses the same rules for relative, parameterized and redirected calls.
It reads a completed textual body once from Playwright, including decoded or
chunked JSON, XML and plain text. Binary or unreadable content gets a placeholder.
Request evidence includes forms and multipart summaries without reading files.
Repeated form values appear in order under their field name. Recognized credential
keys are masked in URL-encoded forms by default, including clear key/value strings
when the context supplies the media type. Pagination Link targets show paths and
relation names without query strings or credentials.
Playwright may already buffer the whole response. Truncation limits report size,
not the memory required to read and format it.

| Existing option | Behavior |
| --- | --- |
| `maxBodyLength` | Defaults to 50,000 characters per formatted attachment. Longer values become plain text with a truncation notice. |
| `redact` | Defaults to true. Masks recognized headers and structured keys such as Authorization, cookies, API keys, passwords and tokens. False can expose credentials. |
| `redactResponseBody` | Set true to replace the entire body with `***` without reading it, including when the endpoint returns a bare token. |
| `consoleLogs` | Enables routine status and duration summaries without dumping payloads. |

Treat reports as confidential. Personal and financial information, identifiers,
path segments, custom headers, unknown fields, malformed content and free text
can contain secrets even with masking enabled. Use synthetic test data and
restrict report access, sharing and retention. Native assertion messages,
errors, traces, screenshots and third-party artifacts have separate exposure.
See [reporting](../reporting.md).

## Upgrade or roll back

1. Save a clean baseline. Run verified setup, which preserves consumer copies.
   Compare the installed `examples/src/utils/ApiActions.ts` with your local helper.
   Merge the helper, preserving customizations. Ordinary specs, service
   constructors and configuration stay unchanged.
2. Identify provider calls using relative URLs. With redirects enabled, the
   original destination cannot be verified. The first 401 is preserved, only
   the matching generation expires and the next independent call reacquires.
   If recovery is needed, offer an authorized migration to configured absolute
   endpoints. Check the effective Playwright baseURL and existing joiner first.
   Against a base ending in `/gateway/`, `/users` resolves at the root while
   `users` retains the prefix. A base without the final slash replaces the last
   segment. Review [query parameters](#query-parameters) before any conversion.
   Preserve encoding, query, headers, options, redirect tests and
   assertions. Inspect copied config before relying on normalized route bases.
   Review native retries and consumers of the old report format.
3. Review generated changes independently and verify twice with `--retries=0`.
   The starter's CI setting can rerun a whole test, including setup and writes.
4. For interrupted setup, rerun or use `setup --restore`. Revert manual merges
   separately. For a committed rollback, restore the previous dependency and
   lockfile together, run `npm ci`, and recheck credentials and duplicate effects
   before using any older helper.
