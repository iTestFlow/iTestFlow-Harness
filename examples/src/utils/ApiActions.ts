import { AsyncLocalStorage } from 'node:async_hooks';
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
  /** @deprecated API evidence is metadata only. */
  maxBodyLength?: number;
  /** @deprecated Raw API content is always omitted. */
  redact?: boolean;
  /** @deprecated Raw API content is always omitted. */
  redactResponseBody?: boolean;
}

const providers = new AsyncLocalStorage<Set<ApiActions>>();

/** One business request. The caller owns the context, response and verdict. */
export class ApiActions {
  private token?: Promise<string>;
  private tokenOrigin?: string;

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
      // Native redirects may forward our bearer. Caller-owned credentials keep native behavior.
      if (options.maxRedirects || names.includes('host')) throw new Error('Provider auth requires no redirects or Host override');
      options.maxRedirects = 0;
      const origin = providerOrigin(url);
      this.tokenOrigin ??= origin;
      if (origin !== this.tokenOrigin) throw new Error('Use a separate bearer provider instance per origin');
    }

    const info = this.currentTestInfo();
    const label = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'FETCH';
    let operationId = 'unavailable';
    try { operationId = randomUUID(); } catch { /* Reporting is optional. */ }
    const title = label + ' API ' + operationId;
    const run = async () => {
      let started: number | undefined;
      try { started = performance.now(); } catch { /* Timing is optional. */ }
      let status: number | undefined;
      let outcome = 'not-sent';
      let failure: unknown;
      try {
        options.signal?.throwIfAborted();
        const generation = provider ? this.acquire() : undefined;
        if (generation) options.headers.authorization = 'Bearer ' + await generation;
        options.signal?.throwIfAborted();
        outcome = 'uncertain';
        const response = await this.request.fetch(url, { ...options, method });
        outcome = 'returned';
        try {
          const code = response.status();
          if (Number.isInteger(code) && code >= 100 && code <= 599) status = code;
        } catch { /* An unreadable status cannot change the native result. */ }
        if (status === 401 && generation && this.token === generation) this.token = undefined;
        return response;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        try {
          const durationMs = started === undefined ? undefined : Math.floor(performance.now() - started);
          const category = outcome === 'returned' ? undefined : failureCategory(failure);
          const entry = { operationId, method: label, status, durationMs, outcome, category,
            auth: explicit ? 'caller' : provider ? 'provider' : 'context' };
          try {
            if (category) Logger.error('API', title + ' ' + outcome + ' ' + category + ' (' + durationMs + ' ms)');
            else if (this.shouldConsoleLog()) Logger.info('API', title + ' returned HTTP ' + (status ?? 'unknown') + ' (' + durationMs + ' ms)');
          } catch { /* Still attempt the attachment. */ }
          if (info) await info.attach('API operation', { body: JSON.stringify(entry), contentType: 'application/json' });
        } catch {
          try { Logger.warn('API', 'Could not attach API operation'); } catch { /* Best effort. */ }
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

/** Relative calls share the trusted context base. Never mix them with absolute destinations. */
function providerOrigin(url: string): string {
  if (typeof url !== 'string' || /[\\\x00-\x20]/.test(url) || url.startsWith('//')) throw new Error('Ambiguous API origin');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) return 'context';
  if (!/^https?:\/\/[^/]/i.test(url)) throw new Error('Invalid API origin');
  const target = new URL(url);
  if (target.username || target.password) throw new Error('Unexpected URL credentials');
  return target.origin;
}

/** Only allowlisted categories leave the facade. Never copy free-form exception text. */
function failureCategory(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown';
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return error.name;
  const code = (error as NodeJS.ErrnoException).code;
  if (code && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)) return code;
  if (typeof error.message !== 'string') return 'unknown';
  return /^apiRequestContext\.fetch: (?:connect )?(ECONNREFUSED|ECONNRESET|ETIMEDOUT|Timeout)\b/.exec(error.message)?.[1] ?? 'unknown';
}
