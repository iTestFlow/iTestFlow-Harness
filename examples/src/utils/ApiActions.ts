import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type APIRequestContext, type APIResponse, type TestInfo } from '@playwright/test';
import { loggingDefaults } from '../config/logging.js';
import { Logger } from './Logger.js';
import { prepare, retryDelay, transportError, type ApiTransport, type FetchOptions } from './ApiReplay.js';

export type { ApiReplayPolicy, ApiTransport } from './ApiReplay.js';
export type ApiRequestOptions = Omit<FetchOptions, 'method'>;

export interface ApiActionsOptions {
  /** Required before dispatch. Verify at context creation, including fixture overrides. */
  transport?: ApiTransport;
  consoleLogs?: boolean;
  /** One instance per identity, environment and origin. Use another client for the token endpoint. */
  bearerTokenProvider?: (budget: { signal: AbortSignal; timeout: number }) => Promise<string>;
  /** @deprecated API evidence is metadata only. */
  maxBodyLength?: number;
  /** @deprecated Raw API content is always omitted. */
  redact?: boolean;
  /** @deprecated Raw API content is always omitted. */
  redactResponseBody?: boolean;
}

interface Generation {
  token: Promise<string>;
  replacement?: Generation;
  rejected?: boolean;
}

interface Attempt {
  send: number;
  type: 'initial' | 'auth' | 'transient';
  status?: number;
  transport?: string;
  decision: 'stop' | 'retry';
  reason: string;
  refresh?: 'requested' | 'ready' | 'failed';
  waitMs: number;
  elapsedMs: number;
}

const providers = new AsyncLocalStorage<Set<ApiActions>>();
interface Phase { start: number; cleanup: boolean }
const phases = new WeakMap<TestInfo, Phase>();

/** Extend this base before adding any chargeable automatic fixtures. */
export function apiTest(baseURL: string, cookies?: 'omit', bearerTokenProvider?: ApiActionsOptions['bearerTokenProvider']) {
  return test.extend<{ apiClock: void; apiCleanup: void; apiActions: ApiActions }>({
    apiClock: [async ({}, use, info) => {
      phases.set(info, { start: performance.now(), cleanup: false });
      try { await use(); } finally { phases.delete(info); }
    }, { auto: true }],
    // Request only in the first afterEach. Nested hooks run before outer suite hooks.
    apiCleanup: async ({}, use, info) => {
      phases.set(info, { start: performance.now(), cleanup: true });
      try { await use(); } finally { phases.delete(info); }
    },
    apiActions: async ({ playwright, httpCredentials, contextOptions, extraHTTPHeaders }, use) => {
      const credentials = httpCredentials ?? contextOptions.httpCredentials;
      const defaults = extraHTTPHeaders ?? contextOptions.extraHTTPHeaders ?? {};
      const names = Object.keys(defaults).map(name => name.toLowerCase());
      if (names.includes('host')) throw new Error('Host overrides are not allowed in the API context');
      if (new Set(names).size !== names.length) throw new Error('Duplicate API context header');
      const contentType = Object.entries(defaults).find(([name]) => name.toLowerCase() === 'content-type')?.[1];
      if (bearerTokenProvider && names.includes('authorization')) throw new Error('Conflicting API authorization');
      const origin = new URL(baseURL).origin;
      if (credentials && (Array.isArray(credentials) || credentials.send !== 'always' ||
          credentials.origin !== origin || names.includes('authorization') || bearerTokenProvider)) {
        throw new Error('Require explicitly preemptive httpCredentials for this origin only');
      }
      const request = await playwright.request.newContext({ baseURL, httpCredentials: credentials, extraHTTPHeaders: defaults });
      try {
        await use(new ApiActions(request, { bearerTokenProvider, transport: {
          baseURL, cookies, contentType: contentType ?? 'application/json', httpCredentials: credentials ? { send: 'always', origin } : 'none',
        } }));
      } finally { await request.dispose(); }
    },
  });
}

/** Bound a waiter without cancelling a shared provider or replacing its result for other waiters. */
function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** One operation, one send budget. Only a verified repeatable endpoint can opt in to recovery. */
export class ApiActions {
  private current?: Generation;
  private readonly options: ApiActionsOptions;

  constructor(private readonly request: APIRequestContext, options: ApiActionsOptions = {}) {
    const transport = options.transport;
    this.options = { ...options, transport: transport && {
      baseURL: transport.baseURL,
      cookies: transport.cookies,
      contentType: transport.contentType,
      httpCredentials: transport.httpCredentials === 'none' ? 'none' : { ...transport.httpCredentials },
    } };
  }

  /** Send a GET. A method alone grants no replay permission. */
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

  /** A generation retains even its rejected replacement for late 401s. Fresh calls can acquire again. */
  private generation(timeout: number, signal: AbortSignal, expired?: Generation): Generation {
    if (!expired && this.current?.rejected) expired = this.current;
    // A failed acquisition still owns its waiters. Only a server-rejected token is superseded.
    while (expired?.replacement?.rejected) expired = expired.replacement;
    if (expired?.replacement) return expired.replacement;
    if (this.current && this.current !== expired && !this.current.rejected) return this.current;
    const stack = new Set(providers.getStore()).add(this);
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return providers.run(stack, () => this.options.bearerTokenProvider!({ signal, timeout }));
    });
    const generation: Generation = {
      token: bounded(work, signal).catch(error => {
        if (this.current === generation) this.current = undefined;
        throw error;
      }),
    };
    this.current = generation;
    if (expired) expired.replacement = generation;
    return generation;
  }

  /** Decide once, snapshot before any async work and never repeat the operation if step reporting fails. */
  private async dispatch(method: string, url: string, options: FetchOptions = {}): Promise<APIResponse> {
    if (providers.getStore()?.has(this)) throw new Error('Recursive bearer token provider');
    const start = performance.now();
    const plan = prepare(this.options.transport, url, options, !!this.options.bearerTokenProvider);
    const info = this.currentTestInfo();
    const phase = info && phases.get(info);
    if (info?.timeout && !phase) throw new Error('Use apiTest before adding automatic fixtures');
    // Reserve runner overhead. Never extend an operation when the body gives way to cleanup.
    const end = start + plan.elapsedLimit;
    const remaining = () => {
      if (info && phase && (phases.get(info) !== phase ||
          (!phase.cleanup && (info.duration > 0 || info.status === 'timedOut' || info.status === 'interrupted')))) return 0;
      const phaseEnd = info?.timeout && phase ? phase.start + info.timeout - 250 : Infinity;
      return Math.floor(Math.min(end, phaseEnd) - performance.now());
    };
    // Native dispatch still needs time to transfer the prepared bytes to Playwright.
    const reserve = Math.max(50, Math.ceil(performance.now() - start));
    const check = (minimum = 1) => {
      plan.signal?.throwIfAborted();
      const ms = remaining();
      if (ms < minimum) throw new Error('API operation deadline exceeded');
      return ms;
    };
    const timeout = AbortSignal.timeout(check());
    const signal = plan.signal ? AbortSignal.any([plan.signal, timeout]) : timeout;
    const operationId = randomUUID();
    const label = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'FETCH';
    const attempts: Attempt[] = [];

    const run = async () => {
      let type: Attempt['type'] = 'initial';
      let refreshed = false;
      let transient = 0;
      let generation: Generation | undefined;
      let token: string | undefined;
      let outcome = 'provider-failed';
      try {
        if (plan.useProvider) {
          generation = this.generation(check(), timeout);
          token = await bounded(generation.token, signal);
        }
        for (;;) {
          const headers = { ...plan.headers };
          if (generation) headers.authorization = `Bearer ${token}`;
          const ms = check(attempts.length || plan.native.data !== undefined ? reserve : 1);
          const attempt: Attempt = {
            send: attempts.length + 1, type, decision: 'stop', reason: 'terminal', waitMs: 0, elapsedMs: 0,
          };
          attempts.push(attempt);
          let response: APIResponse | undefined;
          let failure: unknown;
          try {
            // An omitted native timeout inherits the context limit. The signal always enforces our earlier deadline.
            const request = this.request.fetch(plan.url, {
              ...plan.native, headers, method, signal, ...(plan.overrideTimeout ? { timeout: ms } : {}),
            });
            if (plan.native.multipart) {
              // Playwright can drain streams before its native timeout starts. Never retry a late upload.
              try { response = await bounded(request, signal); }
              catch (error) {
                if (signal.aborted) void request.then(late => late.dispose()).catch(() => undefined);
                throw error;
              }
            } else {
              response = await request;
            }
          } catch (error) {
            failure = error;
            attempt.transport = transportError(error) ?? 'unknown';
          }
          if (response) {
            try {
              const status = response.status();
              if (Number.isInteger(status) && status >= 100 && status <= 599) attempt.status = status;
            } catch { /* Unreadable metadata cannot justify another send. */ }
          }
          const status = attempt.status;
          const auth = status === 401 && generation && plan.refreshOn401 && !refreshed;
          const retry = status !== undefined ? plan.statuses.has(status) : plan.errors.has(attempt.transport ?? '');
          attempt.elapsedMs = Math.floor(performance.now() - start);
          const success = status !== undefined && status >= 200 && status < 300;
          outcome = !response ? 'uncertain' : success && attempt.send > 1 ? 'recovered' : 'returned';
          let delay = 0;
          if (signal.aborted) attempt.reason = 'cancelled-or-expired';
          else if (success) attempt.reason = 'success';
          else if (!plan.eligible) attempt.reason = 'no-replay';
          else if (attempt.send >= plan.maxAttempts) attempt.reason = 'attempt-limit';
          else if (!auth && !retry) attempt.reason = status === 401 ? 'auth-stopped' : 'terminal';
          else {
            delay = retryDelay(plan, response, auth ? -1 : transient);
            if (delay > plan.maxDelayMs || delay + reserve >= remaining()) attempt.reason = 'delay-limit';
            else attempt.decision = 'retry';
          }
          if (attempt.decision === 'stop') {
            // An unsafe operation stays single-send. The next independent call can acquire a fresh token.
            if (status === 401 && generation && this.current === generation && plan.refreshOn401 && !signal.aborted) {
              generation.rejected = true;
            }
            if (response) return response;
            throw failure;
          }

          type = auth ? 'auth' : 'transient';
          attempt.reason = auth ? 'refresh' : 'transient';
          try {
            if (response) {
              try { await bounded(response.dispose(), signal); } catch { /* Cleanup is best effort. */ }
            }
            check();
            if (delay) {
              const before = performance.now();
              try {
                for (let left = delay; left > 0; left = Math.ceil(before + delay - performance.now())) {
                  check();
                  await sleep(left, undefined, { signal });
                }
              }
              finally { attempt.waitMs = Math.round(performance.now() - before); }
            }
            if (auth) {
              refreshed = true;
              attempt.refresh = 'requested';
              generation = this.generation(check(), timeout, generation);
              token = await bounded(generation.token, signal);
              attempt.refresh = 'ready';
            } else {
              transient++;
            }
            check(reserve);
          } catch (error) {
            attempt.decision = 'stop';
            if (attempt.refresh === 'requested') attempt.refresh = 'failed';
            attempt.reason = signal.aborted || remaining() < reserve ? 'cancelled-or-expired' : 'refresh-failed';
            if (response) outcome = attempt.reason;
            if (!response) throw failure;
            throw plan.signal?.aborted ? plan.signal.reason : error;
          }
        }
      } finally {
        await this.report(info, signal, {
          operationId, method: label, safety: plan.safety, eligible: plan.eligible, attempts, outcome,
          elapsedMs: Math.floor(performance.now() - start),
        });
      }
    };

    if (!info) return run();
    let work: Promise<APIResponse> | undefined;
    try {
      await test.step(`${label} API ${operationId}`, async () => {
        work ??= run();
        try { await work; }
        catch { throw new Error('API operation failed'); } // Keep raw errors out of the authored step.
      });
    } catch { /* Step creation or completion failed. Reuse any operation already started. */ }
    return work ??= run();
  }

  /** Allowlisted metadata only. Do not read bodies, errors, URLs, keys or arbitrary headers for evidence. */
  private async report(info: TestInfo | undefined, timeout: AbortSignal, entry: {
    operationId: string; method: string; safety: string; eligible: boolean; attempts: Attempt[]; outcome: string; elapsedMs: number;
  }): Promise<void> {
    try {
      const last = entry.attempts[entry.attempts.length - 1];
      const target = `${entry.method} API ${entry.operationId}`;
      if (last?.status === undefined || last.refresh === 'failed') {
        Logger.error('API', `${target} ${entry.outcome} ${last?.transport ?? 'unknown'} (${entry.elapsedMs} ms)`);
      } else if (this.shouldConsoleLog()) {
        Logger.info('API', `${target} ${entry.outcome} HTTP ${last.status} (${entry.elapsedMs} ms)`);
      }
      if (entry.attempts.length > 1) Logger.warn('API', `${target} used ${entry.attempts.length} sends`);
    } catch { /* Console failure cannot suppress other evidence. */ }
    try {
      if (info) await bounded(info.attach('API attempts', {
        body: JSON.stringify(entry), contentType: 'application/json',
      }), timeout);
    } catch {
      try { Logger.warn('API', 'Could not attach API attempts'); } catch { /* Best effort. */ }
    }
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
