import { attach, budget, eligible, inputLimit, inspectable, own, rememberSecret, reportValue, safeText, sensitive, sensitivity } from './Evidence.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { STATUS_CODES } from 'node:http';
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
  /** Maximum characters per serialized attachment before truncation. Default 50000. */
  maxBodyLength?: number;
  /** Replace the response body with *** without reading it. */
  redactResponseBody?: boolean;
}

const providers = new AsyncLocalStorage<Set<ApiActions>>();

/** One operation with bounded bearer recovery. The caller owns the context, response and verdict. */
export class ApiActions {
  private token?: Promise<string>;
  private tokenOrigin?: string;
  // Associate before awaiting so late 401s share even a refresh that just failed.
  private readonly refreshByGeneration = new WeakMap<Promise<string>, Promise<string>>();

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
    const info = this.currentTestInfo();
    const activeOwner = () => !info || info === this.currentTestInfo();
    const reportWarning = () => {
      if (!activeOwner()) return;
      try { Logger.warn('API', 'Could not attach API operation'); } catch { /* Best effort. */ }
    };
    const label = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method) ? method : 'FETCH';
    let operationId = 'unavailable';
    try { operationId = randomUUID(); } catch { /* Reporting is optional. */ }
    // A rejected destination must never reach request-detail collection.
    const rejectPreparation = async (error: unknown): Promise<never> => {
      if (!activeOwner()) throw error;
      try { Logger.error('API', label + ' API ' + operationId); } catch { /* Still attach. */ }
      try {
        if (info && eligible(info)) await attach(info, 'Request error', {
          operationId, attempt: 1, message: safeText(failureMessage(error) ?? ''), diagnostic: 'The business request was not sent.',
        }, this.options.maxBodyLength ?? 50_000, reportWarning);
      } catch { reportWarning(); }
      throw error;
    };
    let options: FetchOptions & { headers: Record<string, string> };
    try {
      const { headers, ...rest } = input;
      // Match Playwright's inherited enumerable headers, reading each value only once.
      const entries: [string, string][] = [];
      for (const name in headers) entries.push([name, headers[name]]);
      options = { ...rest, headers: Object.fromEntries(entries) };
    } catch (error) { return rejectPreparation(error); }
    // Playwright can apply a descriptor's URL after the positional URL.
    if ('url' in options && options.url !== url) return rejectPreparation(new Error('Conflicting options.url and positional URL'));
    const names = Object.keys(options.headers).map(name => name.toLowerCase());
    const explicit = names.includes('authorization');
    const provider = !explicit && !!this.options.bearerTokenProvider;
    let customParams = false;
    if (provider) {
      if (names.includes('host')) return rejectPreparation(new Error('Provider auth requires no Host override'));
      let origin: string;
      try { origin = providerOrigin(url); } catch (error) { return rejectPreparation(error); }
      // Leave custom serializers to Playwright. Their entries may differ from the wire.
      try {
        if (types.isProxy(options.params)) customParams = true;
        else if (options.params instanceof URLSearchParams) {
          // Native serialization can remove its own toString override.
          customParams = !standardParams(options.params);
          if (!customParams) options.params = new URLSearchParams(options.params);
        } else if (options.params && typeof options.params === 'object') options.params = { ...options.params };
      } catch (error) { return rejectPreparation(error); }
      this.tokenOrigin ??= origin;
      if (origin !== this.tokenOrigin) return rejectPreparation(new Error('Use a separate bearer provider instance per origin'));
    }

    let rejected: Promise<string> | undefined;
    const path = endpoint(url);
    const attempt = async (number: 1 | 2) => {
      const known: string[] = [];
      const level = sensitivity();
      let querySecrets = 0, bodySecrets = 0;
      let submitted: unknown, timestamp: string | undefined, query: unknown;
      const order: string[] = [];
      try {
        // Reuse the dispatch snapshot. Never acquire a token just to label a step.
        for (const key in options.headers) {
          if (known.length >= 32) break;
          const value = options.headers[key];
          if (typeof value === 'string' && value.length <= 4096 && sensitive(key, level))
            known.push(value.replace(/^(Bearer|Basic) /i, ''));
        }
        if (info && activeOwner() && eligible(info)) {
          timestamp = new Date().toISOString();
          if (!customParams) query = requestQuery(url, options.params, known, order);
          querySecrets = known.length;
          submitted = requestBody(options, level !== 'off', known);
          bodySecrets = known.length;
        }
      } catch { reportWarning(); }
      const title = label + ' ' + safeText(path, level, known) + (number === 2 ? ' (401 recovery)' : '');
      const run = async () => {
        let started: number | undefined;
        try { started = performance.now(); } catch { /* Timing is optional. */ }
        let status: number | undefined;
        let dispatched = false;
        let failure: unknown;
        let authentication: string | undefined;
        let response: APIResponse | undefined;
        try {
          options.signal?.throwIfAborted();
          const generation = provider ? (rejected && this.refreshByGeneration.get(rejected)) ?? this.acquire() : undefined;
          if (generation) {
            if (rejected) this.refreshByGeneration.set(rejected, generation);
            const token = await generation;
            if (rejected) this.refreshByGeneration.delete(rejected);
            options.headers = { ...options.headers, authorization: 'Bearer ' + token };
            if (typeof token === 'string' && token.length <= 4096) known.unshift(token);
          }
          options.signal?.throwIfAborted();
          // Native serialization can replace or delete a getter on its first read.
          let multipartReason: string | undefined;
          if (generation && number === 1 && options.multipart) {
            try {
              if (nonRepeatableMultipart(options.multipart))
                multipartReason = 'A multipart stream or accessor cannot be safely repeated.';
            } catch { multipartReason = 'Multipart repeatability could not be verified.'; }
          }
          dispatched = true;
          response = await this.request.fetch(url, { ...options, method });
          try {
            const code = response.status();
            if (Number.isInteger(code) && code >= 100 && code <= 599) status = code;
          } catch { /* An unreadable status cannot change the native result. */ }
          if (status === 401 && generation) {
            const destination = recoveryDestination(url, options, response, customParams);
            const current = this.token === generation;
            if (current && destination !== 'different') this.token = undefined;
            if (destination === 'different') {
              authentication = 'Bearer recovery skipped. Returned destination differs from submitted URL.';
            } else if (destination === 'unknown') {
              authentication = 'Bearer recovery skipped. Original destination could not be verified. ' +
                (current ? 'The matching token was invalidated for subsequent requests.' : 'The token was no longer current.');
            } else if (multipartReason) {
              authentication = 'Bearer recovery skipped. ' + multipartReason;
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
          if (activeOwner()) {
            try {
              const durationMs = started === undefined ? undefined : Math.floor(performance.now() - started);
              const message = response ? undefined : failureMessage(failure);
              let category: string | undefined;
              try { if (!response) category = failureCategory(failure, message); } catch { /* Optional error properties may throw. */ }
              try {
                const logTitle = safeText(title, level, known);
                if (!response) Logger.error('API', logTitle + (category ? ' ' + category : '') + ' (' + durationMs + ' ms)');
                else if (this.shouldConsoleLog()) Logger.info('API', logTitle + (status ? ' HTTP ' + status : '') + ' (' + durationMs + ' ms)');
              } catch { /* Still attempt the attachment. */ }
              if (info && eligible(info)) {
                const auth = provider ? 'provider bearer' : explicit ? 'caller authorization' : 'context';
                const limit = this.options.maxBodyLength ?? 50_000;
                await attach(info, 'Request details', { operationId, attempt: number, timestamp, method: label,
                  endpoint: safeText(path, level, known),
                  // These are already bounded copies. Reapply masking only after learning a new secret.
                  query: known.length === querySecrets ? query : reportValue(query, level, known), queryOrder: order.length ? order : undefined, auth,
                  headers: reportHeaders(options.headers, known),
                  body: known.length === bodySecrets ? submitted :
                    typeof options.data === 'string' ? requestBody(options, level !== 'off', known) :
                    reportValue(submitted, level, known) }, limit, reportWarning);
                const result = { operationId, attempt: number, status, durationMs, authentication };
                const active = activeOwner() && eligible(info);
                if (active && response) {
                  let headers = {}, returnedEndpoint;
                  try {
                    headers = response.headers();
                    returnedEndpoint = safeText(endpoint(response.url()), level, known);
                  } catch { /* Partial native metadata. */ }
                  const statusText = status && STATUS_CODES[status];
                  await attach(info, 'Response details', { ...result, statusText, returnedEndpoint,
                    headers: reportHeaders(headers, known) }, limit, reportWarning);
                  if (activeOwner()) {
                    const body = await responseBody(response, headers, this.options, info, known);
                    if (activeOwner()) await attach(info, 'Response body', body, limit, reportWarning);
                  }
                } else if (active) {
                  const diagnostic = dispatched ? undefined : number === 1
                    ? 'The business request was not sent.' : 'This attempt was not sent.';
                  await attach(info, 'Request error', { ...result, category, message: message && safeText(message, level, known), diagnostic }, limit, reportWarning);
                }
              }
            } catch {
              reportWarning();
            }
          }
        }
      };

      if (!info || !activeOwner()) return run();
      // Reuse the same promise even if the step fails before, during or after its callback.
      let work: Promise<APIResponse> | undefined;
      const once = () => work ??= run();
      try {
        await test.step(title, async () => { await once(); });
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

// Playwright reads own enumerable fields. Reading them again can open another file.
function nonRepeatableMultipart(fields: NonNullable<FetchOptions['multipart']>): boolean {
  if (fields instanceof FormData) return false;
  return Object.keys(fields).some(key => {
    const field = Object.getOwnPropertyDescriptor(fields, key);
    if (!field || !('value' in field) || field.value instanceof ReadStream) return true;
    const file = field.value;
    if (!file || typeof file !== 'object') return false;
    return ['name', 'mimeType', 'buffer'].some(key => {
      const part = Object.getOwnPropertyDescriptor(file, key);
      return !part || !('value' in part);
    });
  });
}

function standardParams(params: URLSearchParams): boolean {
  return Object.getPrototypeOf(params) === URLSearchParams.prototype &&
    !Object.prototype.hasOwnProperty.call(params, 'toString') &&
    !Object.prototype.hasOwnProperty.call(params, Symbol.iterator);
}

/** Compare only observable endpoints. Playwright exposes no context base URL or redirect chain. */
function recoveryDestination(url: string, options: FetchOptions, response: APIResponse, customParams: boolean) {
  if (options.maxRedirects === 0) return 'verified';
  if (customParams) return 'unknown';
  try {
    const submitted = submittedUrl(url, options.params);
    if (!submitted) return 'unknown';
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

// AbortSignal uses DOMException. Read its native slots without invoking custom getters.
function errorField(error: unknown, key: 'message' | 'name'): unknown {
  const value = own(error, key);
  if (value !== undefined || !types.isNativeError(error)) return value;
  try { return Object.getOwnPropertyDescriptor(DOMException.prototype, key)?.get?.call(error); }
  catch { return undefined; }
}

// Keep native call logs in the attachment only. Never serialize the thrown object.
function failureMessage(error: unknown): string | undefined {
  try {
    const message = typeof error === 'string' ? error : errorField(error, 'message');
    return typeof message === 'string' ? message : undefined;
  } catch { return undefined; }
}

function failureCategory(error: unknown, message?: string): string | undefined {
  if (!types.isNativeError(error)) return undefined;
  const name = errorField(error, 'name');
  if (name === 'AbortError' || name === 'TimeoutError') return name;
  const code = own(error, 'code');
  if (typeof code === 'string' && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)) return code;
  if (typeof message !== 'string') return undefined;
  if (message.startsWith('apiRequestContext.fetch: socket hang up')) return 'ECONNRESET';
  return /^apiRequestContext\.fetch: (?:connect )?(ECONNREFUSED|ECONNRESET|ETIMEDOUT|Timeout)\b/.exec(message)?.[1];
}

/** Mirror Playwright 1.66.1 for comparison and evidence only. Never rewrite the request. */
function submittedUrl(url: string, params: FetchOptions['params'], base?: string) {
  try {
    if (typeof url !== 'string' || types.isProxy(params)) return;
    const submitted = new URL(url, base);
    if (typeof params === 'string' || params instanceof URLSearchParams) {
      if (typeof params !== 'string' && !standardParams(params)) return;
      // Encoded params keep the original escapes. searchParams.append would re-encode them.
      const encoded = (typeof params === 'string' ? params : URLSearchParams.prototype.toString.call(params)).replace(/^\?/, '');
      if (encoded) submitted.search = submitted.search ? submitted.search + '&' + encoded : encoded;
    } else if (params) {
      for (const key of Object.keys(params)) {
        const field = Object.getOwnPropertyDescriptor(params, key);
        if (!field || !('value' in field)) return;
        if (field.value === undefined) continue;
        if (!['string', 'boolean', 'number'].includes(typeof field.value)) return;
        submitted.searchParams.append(key, String(field.value));
      }
    }
    return submitted;
  } catch { /* Unverifiable destination or query. */ }
}

function requestQuery(url: string, params: FetchOptions['params'], known: string[], order: string[]) {
  // Empty and fragment-only references inherit the context's unobservable base query.
  if (typeof url !== 'string' || /^[\x00-\x20]*(?:#|$)/.test(url)) return;
  if (url.length > inputLimit || (typeof params === 'string' && params.length > inputLimit)) return '<query omitted>';
  if (params && typeof params === 'object') {
    if (!inspectable(params)) return;
    if (params instanceof URLSearchParams) {
      if (!standardParams(params)) return;
      let remaining = inputLimit - url.length, count = 0;
      for (const [key, value] of URLSearchParams.prototype.entries.call(params)) {
        remaining -= key.length + value.length;
        if (++count > 4096 || remaining < 0) return '<query omitted>';
      }
    } else {
      let remaining = inputLimit - url.length, count = 0;
      for (const key in params) {
        const value = own(params, key);
        remaining -= key.length + (typeof value === 'string' ? value.length : 16);
        if (++count > 4096 || remaining < 0) return '<query omitted>';
      }
    }
  }
  const submitted = submittedUrl(url, params, 'https://example.invalid');
  if (submitted?.search) {
    // Keep the established grouped query shape. Record ordering only if grouping or integer keys could change it.
    const seen = new Set<string>();
    let needsOrder = false;
    for (const key of submitted.searchParams.keys()) {
      if (order.length >= 4096) { order.length = 0; return '<query omitted>'; }
      if (/^\d+$/.test(key) || (seen.has(key) && order[order.length - 1] !== key)) needsOrder = true;
      seen.add(key);
      order.push(key);
    }
    if (!needsOrder) order.length = 0;
    return reportValue(submitted.searchParams, sensitivity(), known);
  }
}

function endpoint(url: string): string {
  if (typeof url !== 'string') return '(invalid URL)';
  try { return url.length > inputLimit ? '<endpoint omitted>' : safeText(new URL(url, 'https://example.invalid').pathname); }
  catch { return '(invalid URL)'; }
}

// Keep navigation paths and relation names, never the original target or its query.
function reportLinks(value: string): string {
  const links = [];
  for (const [, target, params] of value.matchAll(/<([^<>]*)>([^<>]*)/g)) {
    const rel = /;\s*rel\s*=\s*(?:"([\w. -]+)"|([\w.-]+))/i.exec(params);
    links.push('<' + endpoint(target) + '>' + (rel ? '; rel="' + (rel[1] ?? rel[2]) + '"' : ''));
  }
  return links.join(', ') || '<link omitted>';
}

function reportHeaders(headers: Record<string, string>, known: string[]) {
  const copy = reportValue(headers, sensitivity(), known) as Record<string, string>;
  if (!copy || typeof copy !== 'object') return '<headers unavailable>';
  for (const [key, value] of Object.entries(copy)) {
    if (typeof value !== 'string') continue;
    if (key.toLowerCase() === 'link') {
      // Parse the bounded original before query masking can consume the Link delimiters.
      const link = own(headers, key);
      copy[key] = typeof link === 'string' && link.length <= inputLimit
        ? safeText(reportLinks(link), sensitivity(), known) : '<link omitted>';
    }
    else if (/^(location|content-location|referer)$/i.test(key)) copy[key] = endpoint(value);
  }
  return copy;
}

// Protect simple XML leaves. Do not guess at mixed content or parse arbitrary markup.
function xmlEvidence(text: string, known: string[]) {
  const level = sensitivity();
  let previous = 0, copy = '';
  for (const opening of text.matchAll(/<([a-z_][\w.:-]*)(?:\s[^<>]*)?>/gi)) {
    const name = opening[1];
    if (!sensitive(name.split(':').pop()!, level)) continue;
    if (!/^\s*\/?>$/.test(opening[0].slice(name.length + 1))) return '<XML omitted: complex sensitive field>';
    if (opening[0].endsWith('/>')) continue;
    const start = opening.index! + opening[0].length;
    const end = text.indexOf('<', start);
    if (end < 0 || !text.startsWith('</' + name + '>', end)) return '<XML omitted: complex sensitive field>';
    rememberSecret(text.slice(start, end), known);
    copy += text.slice(previous, start) + (end === start ? '' : '***');
    previous = end;
  }
  return safeText(copy + text.slice(previous), level, known);
}

function structured(text: string, redact: boolean, known: string[] = []): unknown {
  if (redact && /^\s*</.test(text)) return xmlEvidence(text, known);
  try { return reportValue(JSON.parse(text), sensitivity(), known); }
  catch {
    return redact && /^\s*[\[{]/.test(text) ? '<malformed body omitted>' : safeText(text, sensitivity(), known);
  }
}

// Simple header CSV only. Quoting, ambiguous rows and excessive cells need a real parser.
function csvEvidence(text: string, known: string[]): string {
  const unavailable = '<CSV omitted: unsupported structure or evidence limit>';
  if (text.includes('"') || /\r(?!\n)/.test(text)) return unavailable;
  const lines = text.split(/\r?\n/, 4097);
  if (lines.length > 4096) return unavailable;
  const columns = lines[0].split(',', 4097);
  if (columns.length > 4096 || columns.some(key => !/^[a-z_][\w. -]*$/i.test(key.trim()))) return unavailable;
  const level = sensitivity();
  const mask = columns.map(key => sensitive(key.trim(), level));
  const rows: string[][] = [];
  let cells = columns.length;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) { rows.push([]); continue; }
    const row = lines[i].split(',', columns.length + 1);
    if (row.length !== columns.length || (cells += row.length) > 4096) return unavailable;
    rows.push(row);
    row.forEach((value, j) => { if (mask[j]) rememberSecret(value, known); });
  }
  // Collect echoes across rows first, then keep free-text masks inside each cell.
  rows.forEach((row, i) => {
    lines[i + 1] = row.map((value, j) => mask[j] && value ? '***' : safeText(value, level, known)).join(',');
  });
  return lines.join(text.includes('\r\n') ? '\r\n' : '\n');
}

function requestBody(options: FetchOptions, redact: boolean, known: string[]) {
  try {
    const data = options.data ?? options.form ?? options.multipart;
    if (typeof data === 'string' && data.length > inputLimit) return '<body omitted: evidence limit>';
    if (typeof data === 'string' && redact) {
      const type = Object.entries(options.headers ?? {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1]?.split(';', 1)[0].trim().toLowerCase();
      if (type === 'text/csv' || type === 'application/csv') return csvEvidence(data, known);
      if (/^\s*[\[{<]/.test(data)) return structured(data, redact, known);
      const encoded = type === 'application/x-www-form-urlencoded';
      if (encoded || (!type && data.includes('='))) {
        const fields = new URLSearchParams(data);
        if (encoded || Array.from(fields.keys()).some(key => sensitive(key))) return reportValue(fields, sensitivity(), known);
      }
    }
    if (!redact && typeof data === 'string' && /^\s*[\[{<]/.test(data)) return structured(data, false, known);
    return reportValue(data, sensitivity(), known);
  } catch { return '<request body unavailable>'; }
}

const textual = /json|text|xml|html|x-www-form-urlencoded|csv|javascript/i;

async function responseBody(response: APIResponse, headers: Record<string, string>, options: ApiActionsOptions, info: TestInfo, known: string[]) {
  if (options.redactResponseBody) return '***';
  if (!eligible(info)) return;
  if (!headers['content-encoding'] && !headers['transfer-encoding'] && Number(headers['content-length']) > inputLimit)
    return '<body omitted: declared size exceeds evidence limit>';
  const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (type && !textual.test(type)) return '<binary body omitted>';
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bytes = await Promise.race([
      response.body(),
      new Promise<undefined>(done => { timer = setTimeout(() => done(undefined), budget(info)); }),
    ]).finally(() => clearTimeout(timer));
    if (!bytes) return '<body omitted: time limit>';
    if (bytes.length > inputLimit) return '<body omitted: ' + bytes.length + ' bytes exceeds evidence limit>';
    if (!eligible(info)) return;
    if (!type && bytes.includes(0)) return '<binary body omitted>';
    const text = bytes.toString('utf8');
    if ((type === 'text/csv' || type === 'application/csv') && sensitivity() !== 'off') return csvEvidence(text, known);
    if (type === 'application/x-www-form-urlencoded' && sensitivity() !== 'off' && !/^\s*[\[{]/.test(text)) {
      return reportValue(new URLSearchParams(text), sensitivity(), known);
    }
    return structured(text, sensitivity() !== 'off', known);
  } catch { return '<response body unavailable>'; }
}
