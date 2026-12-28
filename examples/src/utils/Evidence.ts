import { types } from 'node:util';
import { ReadStream } from 'node:fs';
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
  const name = key.toLowerCase().replace(/[-_ .]/g, '');
  return level !== 'off' && (credentials.has(name) || (level === 'high' && personal.has(name)));
}

// A processing ceiling before parsing, separate from the consumer's presentation limit.
export const inputLimit = 512 * 1024;
const omitted = '<omitted: evidence limit>';

export function safeText(text: string, level = sensitivity(), known: string[] = []): string {
  try {
    if (text.length > inputLimit) return omitted;
    if (level === 'off') return text;
    for (const secret of known) if (secret && secret.length >= 4) text = text.replaceAll(secret, '***');
    if (!/[:=/@]/.test(text) && !/\b(?:Bearer|Basic)\s/i.test(text)) return text;
    const clean = text
      .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1***@')
      .replace(/\b(Bearer|Basic)\s+[\w+./~=-]+/gi, '$1 ***')
      .replace(/\b(authorization|proxy-authorization|cookie|set-cookie):[ \t]*[^\r\n]+/gi, '$1: ***')
      .replace(/(\/)([^/?#\s]+)/g, (part, _, value, offset, source) => {
        const previous = source.slice(Math.max(0, offset - 80), offset).split('/').pop();
        return sensitive(decodeURIComponent(previous), level) ? '/***' : part;
      })
      .replace(/([?&])([\w.%_-]{1,80})=([^&#\s"'<>]+)/g, (part, delimiter, key) =>
        sensitive(decodeURIComponent(key), level) ? delimiter + key + '=***' : part)
      .replace(/([\w.%_-]{1,80}["']?[ \t]*[:=][ \t]*)("[^"\n]*"|'[^'\n]*'|[^\s&,;<>?]+)/g, (part, prefix, value) =>
        sensitive(decodeURIComponent(prefix.split(/["'\s:=]/)[0]), level) && !['""',"''",'null'].includes(value) ? prefix + '***' : part);
    return level === 'high' ? clean.replace(/[\w.+%-]{1,128}@[\w.-]{1,255}\.[a-z]{2,}/gi, '***') : clean;
  } catch { return '<unavailable: unsafe text>'; }
}

export function own(value: unknown, key: string): unknown {
  if (!value || types.isProxy(value)) return;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

/** Copy data descriptors only. Ancestors, unlike shared siblings, are circular. */
export function reportValue(input: unknown, level = sensitivity(), known: string[] = []): unknown {
  let remaining = 4096, chars = inputLimit;
  const ancestors = new WeakSet<object>();
  function visit(value: unknown, depth: number, mask: boolean): unknown {
    if (value == null || value === '') return value;
    if (depth > 16 || --remaining < 0) return omitted;
    if (typeof value !== 'object') {
      if (mask) return '***';
      if (typeof value === 'string') return (chars -= value.length) < 0 ? omitted : safeText(value, level, known);
      if (typeof value === 'bigint') return String(value);
      if (typeof value === 'number' && !Number.isFinite(value)) return '<non-finite>';
      return ['number','boolean'].includes(typeof value) ? value : '<unsupported>';
    }
    if (types.isProxy(value)) return '<unsupported proxy>';
    if (types.isDate(value)) return mask ? '***' : Number.isNaN(Date.prototype.getTime.call(value)) ? null : Date.prototype.toISOString.call(value);
    if (Buffer.isBuffer(value)) return mask ? '***' : '<Buffer ' + value.length + ' bytes>';
    if (ArrayBuffer.isView(value)) return '<binary data omitted>';
    if (value instanceof ReadStream) return '<file stream>';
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
        if (Array.isArray(copy) && Number(key) > 4096) { copy.push(omitted); break; }
        copy[key] = visit(field.value, depth + 1, mask || sensitive(key, level));
      }
    }
    ancestors.delete(value);
    return copy;
  }
  try { return visit(input, 0, false); } catch { return '<unsupported evidence>'; }
}

export function budget(info: TestInfo): number {
  try {
    if (!info.timeout) return 5000;
    const start = (info as TestInfo & {_startWallTime?: number})._startWallTime;
    return Math.min(5000, (start ?? 0) + info.timeout - Date.now() - 250);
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
    if (eligible(info)) await info.attach(name, { body, contentType: truncated ? 'text/plain' : 'application/json' });
  } catch { warn?.(); }
}
