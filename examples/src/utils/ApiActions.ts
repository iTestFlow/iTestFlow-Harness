import { AsyncLocalStorage } from 'node:async_hooks';
import { ReadStream } from 'node:fs';
import { types } from 'node:util';
import { randomUUID } from 'node:crypto';
import { test, type APIRequestContext, type APIResponse, type TestInfo } from '@playwright/test';
import { loggingDefaults } from '../config/logging.js';
import { Logger } from './Logger.js';

type FetchOptions = NonNullable<Parameters<APIRequestContext['fetch']>[1]>;
export type ApiRequestOptions = Omit<FetchOptions, 'method'>;

export interface ApiActionsOptions {
  consoleLogs?: boolean;
  /** One instance per identity, environment and origin. Use another client for the token endpoint. */
  bearerTokenProvider?: () => Promise<string>;
  /** Lower the 16 KiB body collection limit. Zero disables previews. */
  maxBodyLength?: number;
  /** @deprecated Raw API content is always omitted. */
  redact?: boolean;
  /** Skip response body collection entirely. */
  redactResponseBody?: boolean;
}

const providers = new AsyncLocalStorage<Set<ApiActions>>();

/** One operation with bounded bearer recovery. The caller owns the context, response and verdict. */
export class ApiActions {
  private token?: Promise<string>;
  private tokenOrigin?: string;
  // Late 401s from the same generation share its failed refresh, even after a new login.
  private readonly failedRefresh = new WeakMap<Promise<string>, Promise<string>>();

  constructor(private readonly request: APIRequestContext, private readonly options: ApiActionsOptions = {}) {}

  /** Send a GET. */
  async get(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('GET', url, options);
  }

  /** Send a POST. */
  async post(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('POST', url, options);
  }

  /** Send a PUT. */
  async put(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('PUT', url, options);
  }

  /** Send a PATCH. */
  async patch(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('PATCH', url, options);
  }

  /** Send a DELETE. */
  async delete(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('DELETE', url, options);
  }

  /** Send a HEAD. */
  async head(url: string, options?: ApiRequestOptions): Promise<APIResponse> {
    return this.dispatch('HEAD', url, options);
  }

  /** Arbitrary native method, with the same safeguards as named verbs. */
  async fetch(url: string, options?: FetchOptions): Promise<APIResponse> {
    return this.dispatch(options?.method?.toUpperCase() ?? 'GET', url, options);
  }

  /** The promise itself identifies the generation, even if two tokens have equal text. */
  private acquire(): Promise<string> {
    if (!this.token) {
      const stack = new Set(providers.getStore()).add(this);
      const generation = Promise.resolve().then(() => providers.run(stack, () => this.options.bearerTokenProvider!()))
        .catch(error => {
          if (this.token === generation) this.token = undefined;
          throw error;
        });
      this.token = generation;
    }
    return this.token;
  }

  private async dispatch(method: string, url: string, input: FetchOptions = {}): Promise<APIResponse> {
    if (providers.getStore()?.has(this)) throw new Error('Recursive bearer token provider');
    const options = { ...input, headers: { ...input.headers } };
    // Playwright can apply a descriptor's URL after the positional URL.
    if ('url' in options && options.url !== url) throw new Error('Conflicting options.url and positional URL');
    const names = Object.keys(options.headers).map(name => name.toLowerCase());
    const explicit = names.includes('authorization');
    const provider = !explicit && !!this.options.bearerTokenProvider;
    if (provider) {
      if (names.includes('host')) throw new Error('Provider auth requires no Host override');
      const origin = providerOrigin(url);
      // Verify the same parameters Playwright receives, even if the caller later mutates them.
      if (options.params instanceof URLSearchParams) options.params = new URLSearchParams(options.params);
      else if (options.params && typeof options.params === 'object') options.params = { ...options.params };
      this.tokenOrigin ??= origin;
      if (origin !== this.tokenOrigin) throw new Error('Use a separate bearer provider instance per origin');
    }

    const info = this.currentTestInfo();
    const label = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'FETCH';
    let operationId = 'unavailable';
    try { operationId = randomUUID(); } catch { /* Reporting is optional. */ }
    let rejected: Promise<string> | undefined;
    const attempt = async (number: 1 | 2) => {
      const title = label + ' API ' + operationId + (number === 2 ? ' (401 recovery)' : '');
      const run = async () => {
        let limit = 0;
        try { limit = Math.min(this.options.maxBodyLength ?? 16384, 16384); } catch { /* Omit previews. */ }
        const submitted = info ? requestPreview(options, limit) : undefined;
        let started: number | undefined;
        try { started = performance.now(); } catch { /* Timing is optional. */ }
        let status: number | undefined;
        let outcome = 'not-sent';
        let failure: unknown;
        let authentication: string | undefined;
        let response: APIResponse | undefined;
        try {
          options.signal?.throwIfAborted();
          const generation = provider ? (rejected && this.failedRefresh.get(rejected)) ?? this.acquire() : undefined;
          if (generation) {
            try {
              options.headers = { ...options.headers, authorization: 'Bearer ' + await generation };
            } catch (error) {
              if (rejected) this.failedRefresh.set(rejected, generation);
              throw error;
            }
          }
          options.signal?.throwIfAborted();
          outcome = 'uncertain';
          response = await this.request.fetch(url, { ...options, method });
          outcome = 'returned';
          try {
            const code = response.status();
            if (Number.isInteger(code) && code >= 100 && code <= 599) status = code;
          } catch { /* An unreadable status cannot change the native result. */ }
          if (status === 401 && generation) {
            const destination = recoveryDestination(url, options, response);
            const current = this.token === generation;
            if (current && destination !== 'different') this.token = undefined;
            if (destination === 'different') {
              authentication = 'Bearer recovery skipped. Returned destination differs from submitted URL.';
            } else if (destination === 'unknown') {
              authentication = 'Bearer recovery skipped. Original destination could not be verified. ' +
                (current ? 'The matching token was invalidated for subsequent requests.' : 'The token was no longer current.');
            } else if (options.multipart && Object.values(options.multipart).some(value => value instanceof ReadStream)) {
              authentication = 'Bearer recovery skipped. A multipart file stream cannot be sent again.';
            } else {
              if (number === 1) rejected = generation;
              authentication = number === 1 ? 'Bearer rejected. Attempting recovery once.' : 'Replacement bearer rejected. Recovery exhausted.';
            }
          }
          return response;
        } catch (error) {
          failure = error;
          throw error;
        } finally {
          try {
            const durationMs = started === undefined ? undefined : Math.floor(performance.now() - started);
            const category = outcome === 'returned' ? undefined : failureCategory(failure);
            try {
              if (category) Logger.error('API', title + ' ' + outcome + ' ' + category + ' (' + durationMs + ' ms)');
              else if (this.shouldConsoleLog()) Logger.info('API', title + ' returned HTTP ' + (status ?? 'unknown') + ' (' + durationMs + ' ms)');
            } catch { /* Still attempt the attachment. */ }
            if (info) {
              const auth = provider ? 'provider bearer' : explicit ? 'caller authorization' : 'context';
              await attach(info, 'Request details', { operationId, attempt: number, method: label, endpoint: endpoint(url), auth,
                headers: safeHeaders(options.headers), body: submitted });
              const result = { operationId, attempt: number, status, durationMs, outcome, authentication };
              if (response) {
                const details = await responsePreview(response, options.params === undefined ? url : undefined,
                  this.options.redactResponseBody ? 0 : limit);
                await attach(info, 'Response details', { ...result, ...details.metadata });
                if (details.preview) await attach(info, 'Response body', details.preview);
              } else {
                await attach(info, 'Request error', { ...result, category });
              }
            }
          } catch {
            reportWarning();
          }
        }
      };

      if (!info) return run();
      // Reuse the same promise even if the step fails before, during or after its callback.
      let work: Promise<APIResponse> | undefined;
      const once = () => work ??= run();
      try {
        await test.step(title, async () => {
          try { await once(); } catch { throw new Error('API operation failed'); }
        });
      } catch { /* Return the original native outcome below. */ }
      return once();
    };
    const first = await attempt(1);
    return rejected ? attempt(2) : first;
  }

  /** Constructor, environment, project metadata, then consumer config. */
  private shouldConsoleLog(): boolean {
    if (this.options.consoleLogs !== undefined) return this.options.consoleLogs;
    if (process.env.API_CONSOLE_LOGS) return process.env.API_CONSOLE_LOGS === 'true';
    return Boolean(this.currentTestInfo()?.project.metadata?.apiConsoleLogs ?? loggingDefaults.api);
  }

  /** Also support global setup and standalone callers. */
  private currentTestInfo(): TestInfo | undefined {
    try { return test.info(); } catch { return undefined; }
  }
}

/** Compare only observable endpoints. Playwright exposes no context base URL or redirect chain. */
function recoveryDestination(url: string, options: FetchOptions, response: APIResponse) {
  if (options.maxRedirects === 0) return 'verified';
  try {
    const submitted = new URL(url);
    const params = options.params;
    if (typeof params === 'string' || params instanceof URLSearchParams) {
      const query = String(params);
      if (query) submitted.search = query;
    } else if (params) {
      for (const [name, value] of Object.entries(params)) {
        if (value !== undefined) submitted.searchParams.append(name, String(value));
      }
    }
    const final = response.url();
    if (!final || !URL.canParse(final)) return 'unknown';
    return submitted.href === final ? 'verified' : 'different';
  } catch {
    return 'unknown';
  }
}

/** Relative calls share the trusted context base. Never mix them with absolute destinations. */
function providerOrigin(url: string): string {
  if (typeof url !== 'string' || /[\\\x00-\x1f]/.test(url) || /^\s/.test(url) || url.startsWith('//')) throw new Error('Ambiguous API origin');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return 'context';
  if (!/^https?:\/\/[^/]/i.test(url)) throw new Error('Invalid API origin');
  const target = new URL(url);
  if (target.username || target.password) throw new Error('Unexpected URL credentials');
  return target.origin;
}

/** Only allowlisted categories leave the facade. Never copy free-form exception text. */
function failureCategory(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  const name = error.name;
  if (name === 'AbortError' || name === 'TimeoutError') return name;
  const code = (error as NodeJS.ErrnoException).code;
  if (code && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)) return code;
  const message = error.message;
  if (typeof message !== 'string') return 'unknown';
  if (message.startsWith('apiRequestContext.fetch: socket hang up')) return 'ECONNRESET';
  return /^apiRequestContext\.fetch: (?:connect )?(ECONNREFUSED|ECONNRESET|ETIMEDOUT|Timeout)\b/.exec(message)?.[1] ?? 'unknown';
}

function reportWarning(): void {
  try { Logger.warn('API', 'Could not attach API operation'); } catch { /* Best effort. */ }
}

async function attach(info: TestInfo, name: string, value: unknown): Promise<void> {
  try {
    const text = JSON.stringify(value, null, 2);
    const body = Buffer.byteLength(text) <= 4096 ? text : '{"omitted":"Attachment exceeds 4 KiB"}';
    await info.attach(name, { body, contentType: 'application/json' });
  } catch { reportWarning(); }
}

// Only fixed route names and media types can reach the report. Never echo a URL or header value.
function endpoint(url: string): string {
  try {
    if (url.length > 4096) return 'unlisted route';
    const path = new URL(url, 'https://example.invalid').pathname;
    const route = /^\/(?:api\/)?(orders|users|accounts|customers|payments|login)(\/[^/]+)?\/?$/.exec(path);
    if (route) return route[1] + (route[2] ? ' / item' : '');
  } catch { /* Unknown route. */ }
  return 'unlisted route';
}

function safeHeaders(headers: Record<string, string>) {
  const safe: Record<string, string> = {};
  const media = ['application/json', 'application/problem+json', 'application/merge-patch+json',
    'application/octet-stream', 'text/plain', 'text/html', 'text/event-stream', '*/*'];
  let left = 32;
  for (const key in headers) {
    if (--left < 0) break;
    if (key.length > 32) continue;
    const name = key.toLowerCase();
    if (name !== 'content-type' && name !== 'accept') continue;
    const value = headers[key];
    if (typeof value !== 'string' || value.length > 128) continue;
    const type = value.split(';', 1)[0].trim().toLowerCase();
    if (media.includes(type)) safe[name] = type;
  }
  return safe;
}

/** Project only approved data properties. Do not invoke getters, serializers or walk unknown keys. */
function preview(input: unknown): unknown {
  let remaining = 48;
  function visit(value: unknown, depth: number): unknown {
    if (!value || typeof value !== 'object' || depth > 3 || types.isProxy(value)) return;
    const read = (key: string) => {
      const field = Object.getOwnPropertyDescriptor(value, key);
      return field?.enumerable ? field.value : undefined;
    };
    if (Array.isArray(value)) {
      const items = [];
      for (let i = 0; i < Math.min(value.length, 5) && remaining > 0; i++) {
        remaining--;
        const item = visit(read(String(i)), depth + 1);
        if (item !== undefined) items.push(item);
      }
      return items.length ? items : undefined;
    }
    const fields: Record<string, unknown> = {};
    for (const key of ['success', 'status', 'state', 'quantity', 'count', 'page', 'data', 'items', 'result']) {
      const item = read(key);
      if (item === undefined) continue;
      if (--remaining < 0) break;
      if (key === 'success' && typeof item === 'boolean') fields[key] = item;
      if ((key === 'status' || key === 'state') && typeof item === 'string' && item.length <= 16 &&
          /^(pending|processing|active|inactive|draft|submitted|approved|rejected|completed|failed|cancelled|success|error)$/i.test(item)) {
        fields[key] = item;
      }
      if (['quantity', 'count', 'page'].includes(key) && Number.isInteger(item) && item >= 0 && item <= 9999) fields[key] = item;
      if (['data', 'items', 'result'].includes(key)) {
        const child = visit(item, depth + 1);
        if (child !== undefined) fields[key] = child;
      }
    }
    return Object.keys(fields).length ? fields : undefined;
  }
  return visit(input, 0);
}

function requestPreview(options: FetchOptions, limit: number) {
  try {
    if (options.multipart || options.form) return 'Omitted: form or multipart';
    if (options.data === undefined) return undefined;
    if (!(limit > 0)) return 'Omitted: previews disabled';
    if (types.isUint8Array(options.data) || typeof options.data !== 'object') return 'Omitted: unstructured or binary';
    const safe = preview(options.data);
    if (!safe) return 'Omitted: no approved fields';
    return Buffer.byteLength(JSON.stringify(safe)) <= limit ? safe : 'Omitted: preview too large';
  } catch { return 'Omitted: preview unavailable'; }
}

async function responsePreview(response: APIResponse, url: string | undefined, limit: number) {
  const metadata: { headers?: Record<string, string>; destination?: string; bodyOmitted?: string } = {};
  const omit = (bodyOmitted: string) => ({ metadata: { ...metadata, bodyOmitted }, preview: undefined });
  try {
    const headers = response.headers();
    metadata.headers = safeHeaders(headers);
    if (url === undefined) return omit('Cannot verify submitted destination with separate params');
    const submitted = url.length <= 4096 && URL.canParse(url) ? new URL(url) : undefined;
    if (!submitted || !/^https?:$/.test(submitted.protocol)) return omit('Cannot verify submitted destination');
    const final = response.url();
    if (submitted.href !== final) return omit('Returned destination differs from submitted URL');
    metadata.destination = 'Matches submitted URL';
    if (!(limit > 0)) return omit('Response previews disabled');
    if (!metadata.headers['content-type']?.endsWith('json')) return omit('Unsupported or non-JSON content');
    if (headers['content-encoding'] || headers['transfer-encoding']) return omit('Encoded or streaming body');
    const length = headers['content-length'];
    if (!length || !/^[1-9]\d{0,8}$/.test(length)) return omit('Empty or unknown body length');
    metadata.headers['content-length'] = length;
    if (Number(length) > limit) return omit('Body exceeds collection limit');
    const bytes = await response.body();
    if (bytes.length !== Number(length)) return omit('Unexpected body length');
    const safe = preview(JSON.parse(bytes.toString('utf8')));
    return safe ? { metadata, preview: safe } : omit('No approved fields');
  } catch { return omit('Invalid JSON or unavailable evidence'); }
}
