# Replay in consumer API tests

Use this guide when changing a consumer's `ApiActions`, generating an API service or
reviewing a retry. First inspect the actual helper, context factory, configuration
and callers in the consumer. A newer package can coexist with older generated code.
Manual execution and exploration have their own [effects and verdicts](execution-model.md#effects-recovery-and-verdicts).

## Establish the transport contract

A lost reply or HTTP 401 can follow a committed change. Check the resource before
deciding how to proceed. An HTTP method, status, disconnected socket or client-supplied
header alone proves nothing about the effect.

1. Verify the actual Playwright request context at creation, including project,
   fixture and per-test overrides. Bind one instance to one trusted base URL, identity
   and environment. Use a separate instance and context when any of these change.
   Check cookies, default headers, proxies and any wrappers for hidden replay or
   changes to request identity. Playwright has no public getter for effective
   HTTP credentials. The constructor declaration is the context owner's attestation.
   If you cannot establish it, leave it unset and dispatch will fail before sending.
2. Prefer a context without `httpCredentials`. In the 1.63.0 loopback fixture,
   challenge authentication sent two POSTs from one native call even with
   `maxRetries: 0` and `maxRedirects: 0`. If the endpoint explicitly authorizes
   preemptive Basic auth, set [HTTP credentials](https://playwright.dev/docs/api/class-apirequest#api-request-new-context)
   with `send: 'always'` and the exact `origin` on that dedicated context only.
   Mirror just `{send: 'always', origin}` in the declaration. Keep credentials out
   of it. Do not combine preemptive auth with bearer or explicit Authorization.
3. Pin the session for any replay. For a stateless endpoint set `cookies: 'omit'`
   to suppress automatic cookie lookup with an empty Cookie header. If the operation
   requires a cookie, pass the same approved explicit Cookie header for the call.
   Otherwise a Set-Cookie or concurrent operation could switch the account and
   invalidate key-based deduplication. A single send can use the normal cookie jar.
4. Use the starter's `apiTest` base in timed specs. It creates and disposes a
   dedicated request context from the credential options it verifies. Inject
   its facade into services. Do not assert a credential mode inside a service
   or substitute a raw request fixture. Extend this base with project automatic
   fixtures so their setup time counts. Request `apiCleanup` at the start of
   the first afterEach when cleanup uses the API.

```ts
import { apiTest } from '../src/utils/ApiActions';
const test = apiTest(applications.app.url, 'omit'); // stateless service
let users: ApisUserManagement;
test.beforeEach(({ apiActions }) => { users = new ApisUserManagement(apiActions); });
test.afterEach(async ({ apiCleanup }) => { await users?.cleanupUserIfOwned(userToClean); });
```

For bearer authentication, supply a provider backed by a separate token client.
Keep the provider scoped to this identity and pass its budget through.

```ts
const test = apiTest(applications.app.url, 'omit', ({ signal, timeout }) =>
  tokenClient.acquire({ signal, timeout }));
```

The fixture rejects Host overrides in context headers. It records the default
Content-Type for JSON objects and preserves per-call overrides. When creating a
standalone facade, set `transport.contentType` to the effective JSON media type
(for example, `application/merge-patch+json`). If unknown, the helper measures
serialization before dispatch and passes only plain JSON to Playwright so native
context defaults apply. Custom serializers and objects with undefined fields
remain single-send. Their serialization counts against the deadline. A serializer
returning a top-level string needs an explicit or verified JSON content type to
preserve its quotes. Unserializable JSON fails before dispatch.

The first automatic fixture starts a conservative clock with a 250 ms runner
reserve. Playwright exposes no exact remaining time. Body duration is used only
to detect phase completion. A timed call without a registered phase fails closed.
A pending operation cannot borrow the cleanup phase. If earlier chargeable work
cannot be accounted for, do not enable managed recovery. The helper prepares
supported JSON before dispatch, including single sends, and reserves at least 50 ms or the preparation
time, whichever is longer, before sending a data body or retrying. This is dispatch headroom,
not a guarantee of server arrival time.

The facade resolves relative URLs once, rejects foreign origins, URL credentials,
Host overrides and conflicting native settings, and calls [Playwright fetch](https://playwright.dev/docs/api/class-apirequestcontext#api-request-context-fetch)
with zero redirects and native retries. Native redirects could forward headers
or resend a body. Inspect a returned redirect separately. Native `maxRetries`
only handles ECONNRESET in this version. Context `failOnStatusCode` stays in force
unless the call overrides it. A thrown HTTP error remains terminal. Use
`failOnStatusCode: false` when you need to inspect or recover a returned status.

## Choose per operation

- **Unknown or changing work** defaults to one send, including GET, PUT and DELETE.
  Set `replay: false` or `maxAttempts: 1` to disable all repeats. For negative cases,
  disable recovery and assert the original response in the service validation.
- **Verified reads** use `safety: 'read-only'` only when the endpoint has no effects.
  **Repeatable operations** require an independent endpoint guarantee that repeating
  the same request is safe. Use `safety: 'repeatable'` for that guarantee.
- **Deduplicated writes** require documented server deduplication for this key,
  identity, payload and full retry window. Supply `safety: 'deduplicated'` with the
  original `idempotencyKey`. The facade binds it to `Idempotency-Key` and never
  generates one. If the endpoint lacks support, leave replay off. Snapshot plain
  JSON, strings, buffers, simple forms and query parameters before sending.
  Multipart, streams, custom objects and FormData are limited to one send.
  Keep the session and operation inputs stable across attempts.

```ts
// The lookup contract establishes a read without effects.
return this.apiActions.get(this.lookupCustomer_serviceName + customerId, {
  failOnStatusCode: false,
  replay: { safety: 'read-only', statuses: [503], maxAttempts: 3,
    delayMs: 100, backoff: 'exponential', jitterMs: 25, maxDelayMs: 2000, maxElapsedMs: 6000 },
});

// Separate negative login action. The spec supplies the wrong password and expected 401.
return this.apiActions.post(this.loginCustomer_serviceName, {
  data: {email, password}, replay: false, failOnStatusCode: false,
});
```

Keep assertions and expected failures in service methods. Keep the retry loop in
`ApiActions`. See the [generated customer service](../../harness-tests/fixtures/disposable-consumer/src/apis/ApisCustomers.ts)
and [wrong-password test](../../harness-tests/fixtures/disposable-consumer/tests/CustomerAccessTests.spec.ts).

## Budget and outcomes

The provider is lazy and shared per instance. A per-call Authorization header of
any casing bypasses it. Use a separate token client. Honor the provider's
`{signal, timeout}` and avoid recursion. Calls using an expired generation share
one refresh, including its failure, even if a new operation later acquires a token.
A successfully acquired token rejected by the server can be superseded.
The initiating operation bounds that work.
Cancelling a waiter leaves other callers' acquisition alone. One auth replay is
allowed only with an explicit guarantee. Set `refreshOn401: false` to disable it.
A second 401 ends the operation. A terminal 401 with provider authentication
marks only the matching generation stale for the next independent call.
`replay: false` and `refreshOn401: false` leave the cached generation alone.

| Setting | Meaning and default |
| --- | --- |
| `maxAttempts` | 1–20 total sends. With a guarantee, default 2 including the initial send. An initial 401 then a 503 leaves one send under a cap of 3. |
| `statuses`, `errors` | Both empty by default. Select only needed statuses from 408, 425, 429, 500, 502, 503, 504 and transport categories from ECONNRESET, ECONNREFUSED, ETIMEDOUT, EAI_AGAIN. Socket hang up maps to ECONNRESET. |
| `delayMs`, `backoff`, `jitterMs` | Fixed 100 ms, or exponential doubling per transient wait. Add uniform whole milliseconds from zero through jitterMs (default zero). |
| `maxDelayMs` | 5,000 ms. Caps the client delay. Retry-After seconds or HTTP date (RFC 9110 §10.2.3) set a minimum even on auth recovery. Ignore invalid and past dates. Stop if the minimum exceeds the cap or leaves no time to send. |
| `maxElapsedMs` | 30,000 ms for recovery. Single sends honor an explicit positive timeout even above 30 seconds. An explicit elapsed limit still applies to one attempt and multipart fallback. For recovery the smaller positive per-call timeout and remaining test budget also apply. Omitting `timeout` preserves the native context limit for each send. The deadline signal enforces the total even with a zero native timeout. Time values are whole milliseconds through 2,147,483,647. |

Acquisition, sends, disposal, waits, refresh and reporting share one deadline.
Cancellation during recovery after a lost reply preserves the original transport error and records the interrupted recovery separately. Provider calls are separate from sends. Timers and abort signals cannot interrupt
synchronous work or force a callback that ignores cancellation to stop. Playwright
may still be reading multipart streams after cancellation. The facade bounds the
wait, discards any late response and never resends that upload. Playwright
test reruns are independent operations and can repeat setup and effects. Use
`--retries=0` for both scoped verification runs and review CI rerun settings before
running changing work.

The terminal response belongs to the caller. Intermediate responses are disposed
once. The original terminal failure propagates. A lost reply leaves effects uncertain
even if a later response succeeds. Reconcile with authoritative state before further
writes. The `API attempts` attachment records the bounded decisions, waits and final
outcome. A recovered response still needs its business assertions. Custom output omits
URLs, headers, bodies, keys and exception text. Restrict [native artifacts](../reporting.md#attachments-links-and-protection)
and errors separately.

## Upgrade or roll back

1. Save a clean baseline of the helper, configuration and generated callers. Inspect
   all uses of implicit 401 replay, raw attachments, native auth, redirects and retries.
   Disable unsupported replay immediately in deployed helpers.
2. Run verified setup. Package updates and managed guidance affect future generation.
   Setup skips existing starter files. Compare the installed `examples/src/utils/ApiActions.ts`,
   `ApiReplay.ts`, `Logger.ts` and `examples/src/config/logging.ts` against the consumer.
   Merge the matching files together, preserving consumer customizations. Check
   Playwright, Node and TypeScript compatibility before migrating callers. An older
   helper may silently ignore new policy options. Keep it out of use until verified.
3. Update context declarations, fixture wiring and existing service methods together.
   Check negative cases, lost replies and exact request counts against a local
   fixture. Typecheck, run conventions, obtain independent review and run twice
   with test retries disabled. Keep consumer settings and state in the consumer.
4. After interrupted setup, rerun setup or use `npx --no pom-harness setup --restore`
   before manual edits. The journal cannot undo subsequent code merges. For committed
   changes, unlink first, revert the caller/helper merge and setup commit in reverse
   order, then run `npm ci`. Check both skill links and rerun the same tests.
   Keep unsafe callers disabled if rollback restores implicit replay.
