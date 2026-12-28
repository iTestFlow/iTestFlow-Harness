import { types } from 'node:util';
import { Stream } from 'node:stream';
import type { TestInfo } from '@playwright/test';
import { reportingDefaults } from '../config/reporting.js';

type Level = 'off' | 'moderate' | 'high';

export function sensitivity(env = process.env.DATA_SENSITIVITY, configured: string = reportingDefaults.dataSensitivity): Level {
  const selected = env ?? configured;
  if (selected === 'off' || selected === 'moderate' || selected === 'high') return selected;
  try { console.warn('Invalid data sensitivity. Using protected reporting.'); } catch { /* optional */ }
  return configured === 'high' ? 'high' : 'moderate';
}

const credentials = new Set([
  'authorization','proxyauthorization','cookie','setcookie','cookies','xapikey','apikey','xauthtoken',
  'password','passwd','pwd','token','accesstoken','refreshtoken','idtoken','identitytoken','clientsecret',
  'secret','otp','onetimepassword','onetimecode','cardnumber','creditcardnumber','pan','cvv','cvc',
  'securitycode','cardsecuritycode','nationalid','nationalidentitynumber','nationalidnumber','ssn',
]);
const personal = new Set([
  'email','emailaddress','phone','phonenumber','mobile','mobilenumber','firstname','lastname','fullname',
  'givenname','familyname','name','address','streetaddress','billingaddress','shippingaddress','customerid',
  'customername','dateofbirth','birthdate','dob',
]);

export function sensitive(key: string, level = sensitivity()): boolean {
  if (level === 'off') return false;
  // Recognize form collections such as password[primary] and user[password].
  if (key.length > 4096) return true;
  return key.toLowerCase().split(/[\[\].]/).concat(key.toLowerCase()).some(part => {
    const name = part.replace(/[-_ .]/g, '');
    return credentials.has(name) || (level === 'high' && personal.has(name));
  });
}

// A processing ceiling before parsing, separate from the consumer's presentation limit.
export const inputLimit = 512 * 1024;
// Compare before decimal conversion. A single integer cannot consume the whole text budget.
const integerLimit = 10n ** 4096n;
const omitted = '<omitted: evidence limit>';

export function safeText(text: string, level = sensitivity(), known: string[] = [], context?: 'sql'): string {
  try {
    if (text.length > inputLimit) return omitted;
    if (level === 'off') return text;
    const secrets = known.length > 1 ? [...known].sort((a, b) => b.length - a.length) : known;
    // A line-oriented field or header mask would split a known multiline echo.
    // Leave ordinary echoes until after key recognition to preserve e.g. "token".
    for (const secret of secrets) {
      if (secret.length >= 2 && /[\r\n]/.test(secret)) {
        text = text.replaceAll(secret, '***').replaceAll(JSON.stringify(secret).slice(1, -1), '***');
      }
    }
    const protectEchoes = (value: string) => {
      if (value === '***') return value;
      for (const secret of secrets)
        if (secret.length >= 4 && !/^\d+$/.test(secret)) value = value.replaceAll(secret, '***');
        else if (secret.length >= 2 && secret !== '**') value = value.replaceAll(secret, (match, index) =>
          /\w/.test(value[index - 1] ?? '') || /\w/.test(value[index + match.length] ?? '') ? match : '***');
      return value;
    };
    if (!/[:=/@%]/.test(text) && !/\b(?:Bearer|Basic)\s/i.test(text)) return protectEchoes(text);
    const clean = text
      .replace(/([?&])([^?&=#\s]{1,256})=([^&#\s]+)/g, (part, sep, key) =>
        sensitive(decodeURIComponent(key.replace(/\+/g, ' ')), level) ? sep + key + '=***' : part)
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1***@')
      .replace(/\b(Bearer|Basic)\s+[\w+./~=-]+/gi, '$1 ***')
      .replace(/\b(authorization|proxy-authorization|cookie|set-cookie):[ \t]*\S[^\r\n]*/gi, '$1: ***')
      .replace(/(\/)([^/?#\s]+)/g, (part, _, value, offset, source) => {
        const previous = source.slice(Math.max(0, offset - 128), offset).split(/[\/\s:="'(]/).pop();
        const decoded = decodeURIComponent(value);
        return sensitive(decodeURIComponent(previous), level) || (level === 'high' && decoded.includes('@')) ? '/***' : part;
      });
    // Match keys before values so a harmless "Error:" prefix cannot hide a credential.
    let result = '', last = 0;
    const scalar = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^"'\r\n][^\r\n]*/y;
    for (const field of clean.matchAll(/(?<![\w.%_-])([\w.%_\[\]-]{1,80})["']?\s*[:=]\s*/g)) {
      if (field.index! < last) continue;
      const key = decodeURIComponent(field[1]);
      const prefix = clean.slice(Math.max(0, field.index! - 64), field.index).match(/(?:[a-z]+ ){1,3}$/i)?.[0] ?? '';
      if (!sensitive(key, level) && !prefix.trim().split(' ').some((_, i, words) => sensitive(words.slice(i).join('') + key, level))) continue;
      const start = field.index! + field[0].length;
      // Preserve parameter references in protected SQL, including a following WHERE clause.
      if (context === 'sql' && clean[start] === '@' &&
          /^@[a-z_]\w*(?=\s|,|;|\)|$)/i.test(clean.slice(start, start + 130))) continue;
      if (clean[start] === '[' || clean[start] === '{') return '<omitted: embedded sensitive collection>';
      if (clean.startsWith('***&', start) && /[?&]/.test(clean[field.index! - 1])) continue;
      scalar.lastIndex = start;
      const value = scalar.exec(clean)?.[0];
      if (!value && /["']/.test(clean[start])) return '<omitted: incomplete sensitive text>';
      if (!value || ['""',"''",'null'].includes(value)) continue;
      result += clean.slice(last, start) + '***';
      last = start + value.length;
    }
    result += clean.slice(last);
    return protectEchoes(level === 'high' ? result.replace(/(?<![\w.+%-])[\w.+%-]+(?:@|%40)[\w.-]{1,255}\.[a-z]{2,}/gi, '***') : result);
  } catch { return '<unavailable: unsafe text>'; }
}

export function own(value: unknown, key: string): unknown {
  if (!value || types.isProxy(value)) return;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

// Even instanceof and inherited enumeration can execute a proxy prototype.
export function inspectable(value: object): boolean {
  let depth = 0;
  for (let current: object | null = value; current; current = Object.getPrototypeOf(current)) {
    if (++depth > 17 || types.isProxy(current)) return false;
  }
  return true;
}

// Remember bounded, operation-local credential echoes only. No persistent state.
export function rememberSecret(secret: string, known: string[]): void {
  if (secret.length >= 2 && secret.length <= 4096 &&
      known.length < 32 && !known.includes(secret)) known.push(secret);
}

/** Copy data descriptors only. Ancestors, unlike shared siblings, are circular. */
export function reportValue(input: unknown, level = sensitivity(), known: string[] = [], mask = false): unknown {
  let remaining = 4096, chars = inputLimit;
  const ancestors = new WeakSet<object>();
  function visit(value: unknown, depth: number, mask: boolean): unknown {
    if (value == null || value === '') return value;
    if (depth > 16 || --remaining < 0) return omitted;
    if (typeof value !== 'object') {
      if (mask) {
        rememberSecret(typeof value === 'string' ? value : Number.isFinite(value) ? String(value) : '', known);
        return '***';
      }
      if (typeof value === 'string') return (chars -= value.length) < 0 ? omitted : value;
      if (typeof value === 'bigint') {
        if (chars <= 0 || value >= integerLimit || value <= -integerLimit) return omitted;
        const decimal = String(value);
        return (chars -= decimal.length) < 0 ? omitted : decimal;
      }
      if (typeof value === 'number' && !Number.isFinite(value)) return '<non-finite>';
      return ['number','boolean'].includes(typeof value) ? value : '<unsupported>';
    }
    if (!inspectable(value)) return '<unsupported proxy or prototype>';
    if (types.isRegExp(value)) {
      if (mask) return '***';
      // Native toString reads source and flags through the instance.
      if (Object.getPrototypeOf(value) !== RegExp.prototype || Object.getOwnPropertyNames(value).some(key => key !== 'lastIndex'))
        return '<custom regex>';
      const pattern = RegExp.prototype.toString.call(value);
      return (chars -= pattern.length) < 0 ? omitted : pattern;
    }
    if (types.isDate(value)) return mask ? '***' : Number.isNaN(Date.prototype.getTime.call(value)) ? null : Date.prototype.toISOString.call(value);
    if (Buffer.isBuffer(value)) return mask ? '***' : '<Buffer ' + Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength')!.get!.call(value) + ' bytes>';
    if (ArrayBuffer.isView(value)) return '<binary data omitted>';
    if (value instanceof Stream || value instanceof ReadableStream) return '<stream omitted>';
    if (value instanceof Blob) return '<file>';
    if (ancestors.has(value)) return '<circular>';
    ancestors.add(value);
    const copy = Array.isArray(value) ? [] : Object.create(null);
    if (value instanceof FormData || value instanceof URLSearchParams) {
      const entries = value instanceof FormData ? FormData.prototype.entries.call(value) : URLSearchParams.prototype.entries.call(value);
      for (const [key, item] of entries) {
        if (--remaining < 0 || (chars -= key.length) < 0) { copy['…'] = omitted; break; }
        const entry = visit(item, depth + 1, mask || sensitive(key, level));
        if (!(key in copy)) copy[key] = entry;
        else if (Array.isArray(copy[key])) copy[key].push(entry);
        else copy[key] = [copy[key], entry];
      }
    } else {
      for (const key in value) {
        if (--remaining < 0 || (chars -= key.length) < 0) {
          if (Array.isArray(copy)) copy.push(omitted);
          else copy['…'] = omitted;
          break;
        }
        const field = Object.getOwnPropertyDescriptor(value, key);
        if (!field || !('value' in field) || (Array.isArray(copy) && !/^\d+$/.test(key))) continue;
        if (Array.isArray(copy) && Number(key) !== copy.length) { copy.push(omitted); break; }
        copy[key] = visit(field.value, depth + 1, mask || sensitive(key, level));
      }
    }
    ancestors.delete(value);
    return copy;
  }
  // Format the bounded copy after discovering sibling credentials, regardless of field order.
  function format(value: unknown): unknown {
    if (typeof value === 'string') return safeText(value, level, known);
    if (typeof value === 'number' && known.includes(String(value))) return '***';
    if (value && typeof value === 'object') {
      const copy = value as Record<string, unknown>;
      for (const key of Object.keys(copy)) copy[key] = format(copy[key]);
    }
    return value;
  }
  try {
    const copy = visit(input, 0, mask);
    return level === 'off' ? copy : format(copy);
  } catch { return '<unsupported evidence>'; }
}

export function budget(info: TestInfo): number {
  try {
    if (info.timeout === 0) return 5000;
    if (!Number.isFinite(info.timeout) || info.timeout < 0) return 0;
    const start = (info as TestInfo & {_startWallTime?: number})._startWallTime;
    // Playwright assigns duration when the body ends, before the separate afterEach budget.
    // Exclude only elapsed body time. Never extend the deadline of the running body.
    const elapsedBody = info.duration ?? 0;
    return Math.min(5000, (start ?? 0) + elapsedBody + info.timeout - Date.now() - 250);
  } catch { return 0; }
}

export function eligible(info: TestInfo): boolean {
  return budget(info) > 0;
}

export async function attach(info: TestInfo, name: string, value: unknown, limit: number, warn?: () => void): Promise<void> {
  try {
    if (!eligible(info)) return;
    const text = JSON.stringify(value, null, 2);
    const truncated = text.length > limit;
    const body = truncated ? text.slice(0, Math.max(0, limit)).replace(/[\uD800-\uDBFF]$/, '') +
      '\n…[truncated ' + (text.length - limit) + ' of ' + text.length + ' chars]' : text;
    // Playwright associates a body attachment synchronously and completes it in a
    // microtask. There is no cancellation API. Never detach an admitted write.
    if (eligible(info)) await info.attach(name, {body, contentType: truncated ? 'text/plain' : 'application/json'});
  } catch { warn?.(); }
}
