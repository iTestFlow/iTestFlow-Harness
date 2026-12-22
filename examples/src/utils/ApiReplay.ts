import type { APIRequestContext, APIResponse } from '@playwright/test';

type NativeOptions = NonNullable<Parameters<APIRequestContext['fetch']>[1]>;
const transientStatuses = [408, 425, 429, 500, 502, 503, 504] as const;
const transientErrors = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'] as const;
type TransportError = typeof transientErrors[number];

/** A per-call assertion about this endpoint and input. Never infer it from the method. */
export type ApiReplayPolicy = (
  | { safety: 'read-only' | 'repeatable' }
  | { safety: 'deduplicated'; idempotencyKey: string }
) & {
  maxAttempts?: number;
  refreshOn401?: boolean;
  statuses?: readonly (typeof transientStatuses[number])[];
  errors?: readonly TransportError[];
  backoff?: 'fixed' | 'exponential';
  delayMs?: number;
  jitterMs?: number;
  maxDelayMs?: number;
  maxElapsedMs?: number;
};

export type FetchOptions = NativeOptions & { replay?: ApiReplayPolicy | false };

/** The context owner verifies these facts at creation. Playwright has no public credentials getter. */
export interface ApiTransport {
  baseURL: string;
  httpCredentials: 'none' | { send: 'always'; origin: string };
  /** Ignore the mutable context cookie jar. Explicit per-call cookies stay fixed. */
  cookies?: 'omit';
  /** Effective media type for object data. Omit when context defaults are unknown. */
  contentType?: string;
}

/** Stay within the Node timer range and limit per-operation evidence. */
function integer(value: number, min = 0, max = 2_147_483_647): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError('Invalid API attempt or time limit');
  return value;
}

/** Snapshot only reproducible JSON values. A custom serializer, stream or cycle cannot authorize a repeat. */
function copyJson(value: unknown, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || ancestors.has(value) || 'toJSON' in value ||
      (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError('One-shot or non-JSON input');
  }
  ancestors.add(value);
  const result = Array.isArray(value) ? value.map(item => copyJson(item, ancestors))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyJson(item, ancestors)]));
  ancestors.delete(value);
  return result;
}

/** Fail closed on hidden resends and bind the target, options and proof before the first await. */
export function prepare(transport: ApiTransport | undefined, url: string, input: FetchOptions, provider: boolean) {
  if (!transport?.baseURL) throw new Error('Verify the request context baseURL and httpCredentials before dispatch');
  const base = new URL(transport.baseURL);
  const target = new URL(url, base);
  if (!['http:', 'https:'].includes(base.protocol) || target.origin !== base.origin ||
      base.username || base.password || target.username || target.password) {
    throw new Error('Use a credential-free URL on the verified API origin');
  }
  const { maxRetries = 0, maxRedirects = 0, replay, headers: source, timeout = 0, signal,
    failOnStatusCode, ignoreHTTPSErrors, multipart } = input;
  if (maxRetries !== 0 || maxRedirects !== 0) throw new Error('ApiActions requires maxRetries: 0 and maxRedirects: 0');
  const headers: Record<string, string> = Object.create(null);
  for (const [name, value] of Object.entries(source ?? {})) {
    const key = name.toLowerCase();
    if (key === 'host' || key in headers || typeof value !== 'string') throw new Error('Invalid or duplicate API header');
    headers[key] = value;
  }
  const auth = transport.httpCredentials;
  if (auth !== 'none' && !(auth?.send === 'always' && auth.origin === base.origin && !provider && !('authorization' in headers))) {
    throw new Error('Verify httpCredentials are absent or explicitly preemptive for this origin without competing Authorization');
  }

  const policy = replay === false || replay === undefined ? undefined : { ...replay };
  if (policy !== undefined && (!policy || !['read-only', 'repeatable', 'deduplicated'].includes(policy.safety))) {
    throw new Error('An endpoint replay guarantee is required');
  }
  if (policy?.safety === 'deduplicated') {
    const key = policy.idempotencyKey;
    if (typeof key !== 'string' || !key.trim() || key.trim() !== key ||
        ('idempotency-key' in headers && headers['idempotency-key'] !== key)) {
      throw new Error('Provide one stable endpoint-supported Idempotency-Key');
    }
    headers['idempotency-key'] = key;
  }
  const { statuses = [], errors = [], backoff = 'fixed', refreshOn401 = true, maxAttempts = 2,
    delayMs = 100, maxDelayMs = 5_000, jitterMs = 0, maxElapsedMs = 30_000 } = policy ?? {};
  if (!Array.isArray(statuses) || !Array.isArray(errors) ||
      !statuses.every(value => transientStatuses.includes(value)) || !errors.every(value => transientErrors.includes(value)) ||
      !['fixed', 'exponential'].includes(backoff) || typeof refreshOn401 !== 'boolean') {
    throw new Error('Invalid API retry allowlist, refresh or backoff');
  }
  integer(timeout);
  integer(maxElapsedMs, 1);
  integer(maxAttempts, 1, 20);
  integer(maxDelayMs);
  integer(delayMs, 0, maxDelayMs);
  integer(jitterMs, 0, maxDelayMs);
  const { data, form, params } = input;
  const native: NativeOptions = { maxRetries, maxRedirects, failOnStatusCode, ignoreHTTPSErrors, data, form, params, multipart };
  let eligible = !!policy && multipart === undefined;
  if (eligible) {
    try {
      Object.assign(native, {
        form: form === undefined ? undefined : copyJson(form),
        params: params === undefined ? undefined : params instanceof URLSearchParams ? params.toString() : copyJson(params),
      });
    } catch { eligible = false; }
  }
  // Losing replay permission must never defer a caller's serializer until native dispatch.
  if (Buffer.isBuffer(data)) native.data = Buffer.from(data);
  else if (typeof data === 'string') {
    let text = data;
    if (headers['content-type'] === 'application/json') {
      try { JSON.parse(text); } catch { text = JSON.stringify(text); }
    }
    native.data = Buffer.from(text);
  } else if (data !== undefined) {
    let value = data;
    if (eligible) {
      try { value = copyJson(data); } catch { eligible = false; }
    }
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new TypeError('API data cannot be serialized as JSON');
    const media = headers['content-type'] ?? transport.contentType;
    if (media !== undefined) {
      headers['content-type'] = media;
      native.data = Buffer.from(serialized);
    } else {
      // Preserve native context defaults with plain JSON only. A top-level string
      // would be treated as raw text by Playwright, losing its JSON quotes.
      if (serialized.startsWith('"')) throw new TypeError('Declare the JSON content type for a string serializer');
      native.data = JSON.parse(serialized);
    }
  }
  // Set-Cookie (even on a lost reply) or a parallel operation can switch the context identity.
  // An explicit empty Cookie suppresses Playwright's automatic jar lookup on every attempt.
  if (transport.cookies === 'omit') headers.cookie ??= '';
  if (eligible && maxAttempts > 1 && !('cookie' in headers)) {
    throw new Error("Replay requires a fixed Cookie header or verified stateless transport with cookies: 'omit'");
  }
  return {
    url: target.href, native, headers, signal, overrideTimeout: input.timeout !== undefined,
    useProvider: provider && !('authorization' in headers),
    safety: policy?.safety ?? 'unknown', eligible, maxAttempts: eligible ? maxAttempts : 1,
    elapsedLimit: timeout && policy?.maxElapsedMs === undefined && (!eligible || maxAttempts === 1)
      ? timeout : Math.min(maxElapsedMs, timeout || maxElapsedMs),
    refreshOn401: replay !== false && refreshOn401,
    statuses: new Set<number>(statuses), errors: new Set<string>(errors),
    delayMs, maxDelayMs, jitterMs, backoff,
  };
}

/** Only known socket failures. Playwright 1.63 strips code but prefixes native fetch diagnostics. */
export function transportError(error: unknown): TransportError | undefined {
  try {
    if (!(error instanceof Error) || error.name !== 'Error') return;
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined) return transientErrors.find(value => value === code);
    if (typeof error.message !== 'string') return;
    const match = /^apiRequestContext\.fetch: (?:(?:connect|read|write|getaddrinfo) )?(socket hang up|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN)(?=\s|$)/.exec(error.message);
    if (match) return match[1] === 'socket hang up' ? 'ECONNRESET' : match[1] as TransportError;
  } catch { /* An opaque exception is terminal. */ }
}

/** Accept delta seconds and HTTP dates. Ignore malformed/past dates. Overflow or inaccessible headers veto replay. */
function retryAfter(response: APIResponse): number {
  try {
    const value = response.headers()['retry-after']?.trim();
    if (!value) return 0;
    if (/^\d+$/.test(value)) return Number(value) * 1000;
    // Reject permissive Date.parse inputs such as negative or fractional seconds.
    if (!/^(?:[A-Z][a-z]{2}, \d\d [A-Z][a-z]{2} \d{4} \d\d:\d\d:\d\d GMT|[A-Z][a-z]+, \d\d-[A-Z][a-z]{2}-\d\d \d\d:\d\d:\d\d GMT|[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4})$/.test(value)) return 0;
    // RFC 9110 uses a rolling 50-year horizon for obsolete RFC 850 dates.
    const shortYear = /-(\d\d) /.exec(value);
    let date: number;
    if (shortYear) {
      const horizon = new Date(Date.now());
      horizon.setUTCFullYear(horizon.getUTCFullYear() + 50);
      const year = Math.floor(horizon.getUTCFullYear() / 100) * 100 + Number(shortYear[1]);
      const expand = (y: number) => Date.parse(value.replace(shortYear[0], '-' + y + ' '));
      date = expand(year);
      if (date > horizon.getTime()) date = expand(year - 100);
    } else {
      date = Date.parse(value.endsWith('GMT') ? value : value + ' GMT');
    }
    return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
  } catch {
    return Infinity;
  }
}

/** Cap only the client delay. A server minimum must fit in full, even on a 401. */
export function retryDelay(plan: ReturnType<typeof prepare>, response: APIResponse | undefined, transientIndex: number) {
  const scale = plan.backoff === 'exponential' ? 2 ** transientIndex : 1;
  const jitter = plan.jitterMs && transientIndex >= 0 ? Math.floor(Math.random() * (plan.jitterMs + 1)) : 0;
  const local = transientIndex < 0 ? 0 : Math.min(plan.maxDelayMs, plan.delayMs * scale + jitter);
  return Math.max(local, response ? retryAfter(response) : 0);
}
