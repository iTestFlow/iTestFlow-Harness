import { own, safeText, reportValue, sensitive } from './Evidence.js';
import { types } from 'node:util';
import { expect, type Locator, type Page } from '@playwright/test';
import { infoEnabled, loggingDefaults } from '../config/logging.js';
import { captureOwner, captureUi } from './UiScreenshot.js';
import { Logger } from './Logger.js';

/**
 * Assertion-message facade (2026-09-08 "Assertion-message facade" ruling — the one
 * sanctioned `expect` home in utils; utility-classes playbook §18).
 *
 * The custom-message argument of expect controls the authored assertion title.
 * Native assertion data, errors and attachments may still contain expected/actual
 * values. Value-free secret variants protect titles only; traces, screenshots,
 * videos and Allure artifacts require appropriate access and retention.
 * Custom messages replace default not/soft markers, so negation is stated here.
 *
 * These generic wrappers implement the canonical grammar ONCE:
 * `Expect <subject> to <verb phrase> <formatted expected>`. Business layers pass a
 * business subject phrase ("the quote response status") and the same values the
 * matcher receives — the facade knows verbs, never domain nouns (practice 1 litmus).
 * Direct locator wrappers end the message with " →"; AllureReport appends the public
 * Playwright locator parameter, yielding `<business clause> → <selector tail>`.
 * Polling comparisons include both locator strings themselves. Value/page receivers
 * get no locator tail, hence no delimiter.
 * Callers must keep secrets out of subjects/titles and use secret variants as needed;
 * expected values
 * arrive as the caller's parameters, so a message can never smuggle a literal the
 * matcher doesn't assert (iron law 5).
 *
 * Contract (playbook §18): no extra `test.step` — the message-titled expect step IS
 * the step, so nesting is identical to a bare expect; locator/page wrappers delegate
 * the `Locator`/`Page` straight to native `expect` (web-first auto-retry and options
 * untouched; AllureReport appends Playwright's locator metadata after the message);
 * one wrapper per matcher actually used in the repo — extend by need (iron law 11).
 * Which call sites MUST use these wrappers is validation-methods §13's territory.
 */

/** Renders an expected value for a step title: strings quoted, arrays compact ("[] (empty)" when empty), regexes verbatim, objects as clipped single-line JSON. Never throws. */
function fmt(value: unknown, subject = ''): string {
  try {
    const words = subject.trim().replace(/\s+(?:field|input|value|textbox)$/i, '').split(/\s+/).slice(-4);
    const mask = words.some((_, i) => sensitive(words.slice(i).join(' ')));
    return formatCopy(reportValue(value, undefined, [], mask), value);
  } catch { return '<unavailable>'; }
}

function formatCopy(value: unknown, original: unknown): string {
  if (typeof value === 'string' && types.isRegExp(original)) return value;
  if (typeof value === 'string') return `"${value}"`;
  if (Array.isArray(value)) {
    if (value.length === 0) return '[] (empty)';
    return `[${value.map((entry, i) => formatCopy(entry, own(original, String(i)))).join(', ')}]`;
  }
  if (value !== null && typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      return json.length > 120 ? `${json.slice(0, 120)}…` : json;
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** Options accepted by the auto-retrying locator/page wrappers (passed through to the native matcher). */
interface RetryOptions {
  timeout?: number;
}

/** Options accepted by the text wrappers (passed through to the native matcher). */
interface TextOptions extends RetryOptions {
  useInnerText?: boolean;
  ignoreCase?: boolean;
}

/** Logs one assertion outcome. The trailing " →" only leads into Playwright's matcher message, so the console line drops it. */
function logAssertion(title: string, passed: boolean): void {
  const text = title.replace(/ →$/, '');
  if (!passed) Logger.error('Expect', `Failed: ${text}`);
  else if (infoEnabled(process.env.EXPECT_CONSOLE_LOGS, loggingDefaults.expects)) Logger.info('Expect', `Passed: ${text}`);
}

function runAssertion(title: string, check: (title: string) => void): void {
  try {
    check(safeText(title));
  } catch (error) {
    logAssertion(title, false);
    throw error;
  }
  logAssertion(title, true);
}

async function runAsyncAssertion(receiver: Locator | Page, title: string, check: (title: string) => Promise<void>, collection = false): Promise<void> {
  title = safeText(title);
  const owner = captureOwner();
  const target = 'page' in receiver ? receiver : undefined;
  const subject = target ? title.split(' →')[0] : 'Check the page URL';
  try {
    await check(title);
  } catch (error) {
    if (owner && owner === captureOwner()) await captureUi('Assertion', subject, receiver, true, target, collection);
    if (!owner || owner === captureOwner()) logAssertion(title, false);
    throw error;
  }
  if (owner && owner !== captureOwner()) return;
  logAssertion(title, true);
  if (owner) await captureUi('Assertion', subject, receiver, false);
}

///// Value assertions (synchronous — subject is an already-resolved value)

/** Asserts strict equality, titling the Allure step `Expect <subject> to be <expected>`. */
export function expectToBe<T>(subject: string, actual: T, expected: T): void {
  runAssertion(`Expect ${subject} to be ${fmt(expected, subject)}`, title => expect(actual, title).toBe(expected));
}

/** Asserts strict inequality, titling the step `Expect <subject> not to be <unexpected>`. */
export function expectNotToBe<T>(subject: string, actual: T, unexpected: T): void {
  runAssertion(`Expect ${subject} not to be ${fmt(unexpected, subject)}`, title => expect(actual, title).not.toBe(unexpected));
}

/** Asserts deep equality, titling the step `Expect <subject> to equal <expected>`. */
export function expectToEqual<T>(subject: string, actual: T, expected: T): void {
  // cast: Playwright's conditional matcher types can't resolve toEqual on an unconstrained generic receiver
  runAssertion(`Expect ${subject} to equal ${fmt(expected, subject)}`, title => expect(actual as unknown, title).toEqual(expected));
}

/** Asserts the collection holds an entry deep-equal to the expected one — `Expect <subject> to contain an entry equal to <expected>`. */
export function expectToContainEqual<T>(subject: string, actual: readonly T[], expectedEntry: T): void {
  runAssertion(`Expect ${subject} to contain an entry equal to ${fmt(expectedEntry, subject)}`, title => expect(actual, title).toContainEqual(expectedEntry));
}

/** Asserts truthiness, titling the step `Expect <subject> to be present`. */
export function expectToBeTruthy(subject: string, actual: unknown): void {
  runAssertion(`Expect ${subject} to be present`, title => expect(actual, title).toBeTruthy());
}

/** Asserts the value is not undefined — `Expect <subject> to be defined`. */
export function expectToBeDefined(subject: string, actual: unknown): void {
  runAssertion(`Expect ${subject} to be defined`, title => expect(actual, title).toBeDefined());
}

/** Asserts the value is null — `Expect <subject> to be null`. */
export function expectToBeNull(subject: string, actual: unknown): void {
  runAssertion(`Expect ${subject} to be null`, title => expect(actual, title).toBeNull());
}

/** Asserts the value is not null — `Expect <subject> not to be null` (negation stated here: the message discards Playwright's `not` marker). */
export function expectNotToBeNull(subject: string, actual: unknown): void {
  runAssertion(`Expect ${subject} not to be null`, title => expect(actual, title).not.toBeNull());
}

/** Asserts actual > threshold — `Expect <subject> to be greater than <threshold>`. */
export function expectToBeGreaterThan(subject: string, actual: number, threshold: number): void {
  runAssertion(`Expect ${subject} to be greater than ${fmt(threshold, subject)}`, title => expect(actual, title).toBeGreaterThan(threshold));
}

/** Asserts actual >= min — `Expect <subject> to be at least <min>`. */
export function expectToBeAtLeast(subject: string, actual: number, min: number): void {
  runAssertion(`Expect ${subject} to be at least ${fmt(min, subject)}`, title => expect(actual, title).toBeGreaterThanOrEqual(min));
}

/** Asserts actual <= max — `Expect <subject> to be at most <max>`. */
export function expectToBeAtMost(subject: string, actual: number, max: number): void {
  runAssertion(`Expect ${subject} to be at most ${fmt(max, subject)}`, title => expect(actual, title).toBeLessThanOrEqual(max));
}

/** Asserts numeric closeness — `Expect <subject> to be close to <expected>`; `numDigits` passes through to the matcher. */
export function expectToBeCloseTo(subject: string, actual: number, expected: number, numDigits?: number): void {
  runAssertion(`Expect ${subject} to be close to ${fmt(expected, subject)}`, title => expect(actual, title).toBeCloseTo(expected, numDigits));
}

/** Asserts membership (array element or substring) — `Expect <subject> to contain <expected>`. */
export function expectToContain<T>(subject: string, actual: string | readonly T[], expected: T): void {
  runAssertion(`Expect ${subject} to contain ${fmt(expected, subject)}`, title => expect(actual, title).toContain(expected));
}

/** Asserts non-membership — `Expect <subject> not to contain <unexpected>`. */
export function expectNotToContain<T>(subject: string, actual: string | readonly T[], unexpected: T): void {
  runAssertion(`Expect ${subject} not to contain ${fmt(unexpected, subject)}`, title => expect(actual, title).not.toContain(unexpected));
}

/** Inverted membership — the element is the business subject, the allowed set the oracle: `Expect <subject> to be one of <allowed>`. */
export function expectToBeOneOf<T>(subject: string, element: T, allowed: readonly T[]): void {
  runAssertion(`Expect ${subject} to be one of ${fmt(allowed, subject)}`, title => expect(allowed, title).toContain(element));
}

/** Asserts collection/string length — `Expect <subject> to have <expected> <unit>(s)`; `unit` defaults to "item" (DB validations pass "row"). */
export function expectToHaveLength(subject: string, actual: string | readonly unknown[], expected: number, unit: string = 'item'): void {
  runAssertion(`Expect ${subject} to have ${expected} ${unit}(s)`, title => expect(actual, title).toHaveLength(expected));
}

///// Web-first assertions (auto-retrying — subject is a live Locator/Page, passed straight through)

/** Auto-retrying exact-text assertion — `Expect <subject> to have text <expected> → …`. */
export async function expectToHaveText(
  subject: string,
  locator: Locator,
  expected: string | RegExp | (string | RegExp)[],
  options?: TextOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to have text ${fmt(expected, subject)} →`, title => expect(locator, title).toHaveText(expected, options), Array.isArray(expected));
}

/** Auto-retrying contains-text assertion (composite elements only — validation-methods §5) — `Expect <subject> to contain text <expected> → …`. */
export async function expectToContainText(
  subject: string,
  locator: Locator,
  expected: string | RegExp | (string | RegExp)[],
  options?: TextOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to contain text ${fmt(expected, subject)} →`, title => expect(locator, title).toContainText(expected, options), Array.isArray(expected));
}

/** Auto-retrying input-value assertion — `Expect <subject> to have value <expected> → …`. */
export async function expectToHaveValue(
  subject: string,
  locator: Locator,
  expected: string | RegExp,
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to have value ${fmt(expected, subject)} →`, title => expect(locator, title).toHaveValue(expected, options));
}

/** Auto-retrying count assertion — `Expect <subject> to show <expected> <unit>(s) → …`; `unit` defaults to "item". */
export async function expectToHaveCount(
  subject: string,
  locator: Locator,
  expected: number,
  unit: string = 'item',
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to show ${expected} ${unit}(s) →`, title => expect(locator, title).toHaveCount(expected, options), true);
}

/**
 * Auto-retrying count-equality assertion against a second, independently-changing
 * locator — `Expect <subject> to show as many <unit>(s) as the reference set → …`.
 * Both counts are re-read together on every retry (unlike a plain `.count()` snapshot
 * compared against a fixed number), so it settles correctly even when the reference
 * locator itself is still catching up to an async reload.
 */
export async function expectToHaveMatchingCount(
  subject: string,
  locator: Locator,
  referenceLocator: Locator,
  unit: string = 'item',
  options?: RetryOptions,
): Promise<void> {
  const title = `Expect ${subject} to show as many ${unit}(s) as the reference set → ${locator.toString()} (reference: ${referenceLocator.toString()})`;
  await runAsyncAssertion(locator, title, message => expect.poll(
    async () => {
      const [actual, expected] = await Promise.all([locator.count(), referenceLocator.count()]);
      return actual === expected ? true : `${actual} of ${expected}`;
    },
    { message, ...options },
  ).toBe(true), true);
}

/** Auto-retrying negated count assertion — `Expect <subject> not to show <unexpected> <unit>(s) → …`. */
export async function expectNotToHaveCount(
  subject: string,
  locator: Locator,
  unexpected: number,
  unit: string = 'item',
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} not to show ${unexpected} ${unit}(s) →`, title => expect(locator, title).not.toHaveCount(unexpected, options), true);
}

/** Auto-retrying attribute assertion — `Expect <subject> to have <name> = <value> → …`. */
export async function expectToHaveAttribute(
  subject: string,
  locator: Locator,
  name: string,
  value: string | RegExp,
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to have ${name} = ${fmt(value, subject)} →`, title => expect(locator, title).toHaveAttribute(name, value, options));
}

/** Auto-retrying CSS-property assertion — `Expect <subject> to have css <property> = <value> → …`. */
export async function expectToHaveCSS(
  subject: string,
  locator: Locator,
  property: string,
  value: string | RegExp,
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to have css ${property} = ${fmt(value, subject)} →`, title => expect(locator, title).toHaveCSS(property, value, options));
}

/** Auto-retrying visibility assertion — `Expect <subject> to be visible → …`. */
export async function expectToBeVisible(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to be visible →`, title => expect(locator, title).toBeVisible(options));
}

/** Auto-retrying hidden-state assertion — `Expect <subject> to be hidden → …`. */
export async function expectToBeHidden(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to be hidden →`, title => expect(locator, title).toBeHidden(options));
}

/** Auto-retrying enabled-state assertion — `Expect <subject> to be enabled → …`. */
export async function expectToBeEnabled(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to be enabled →`, title => expect(locator, title).toBeEnabled(options));
}

/** Auto-retrying disabled-state assertion — `Expect <subject> to be disabled → …`. */
export async function expectToBeDisabled(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to be disabled →`, title => expect(locator, title).toBeDisabled(options));
}

/** Auto-retrying negated checked-state assertion — `Expect <subject> not to be checked → …` (negation stated here: the message discards Playwright's `not` marker). */
export async function expectNotToBeChecked(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} not to be checked →`, title => expect(locator, title).not.toBeChecked(options));
}

/** Auto-retrying negated editable-state assertion — `Expect <subject> not to be editable → …` (negation stated here: the message discards Playwright's `not` marker). Fails for either a `disabled` or a `readonly` element, so it proves "read-only/non-editable" without assuming which attribute the app uses. */
export async function expectNotToBeEditable(subject: string, locator: Locator, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} not to be editable →`, title => expect(locator, title).not.toBeEditable(options));
}

///// Secret-valued assertions (the expected value is a credential — asserted for real, never rendered in any title; iron law 7)

/** Auto-retrying contains-text assertion whose expected value is confidential — titled `Expect <subject> to contain the confidential expected text → …`; the matcher still receives and asserts the real value. */
export async function expectToContainSecretText(
  subject: string,
  locator: Locator,
  secretValue: string | RegExp,
  options?: TextOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to contain the confidential expected text →`, title => expect(locator, title).toContainText(secretValue, options));
}

/** Auto-retrying input-value assertion whose expected value is confidential — titled `Expect <subject> to have the confidential expected value → …`; the matcher still receives and asserts the real value. */
export async function expectToHaveSecretValue(
  subject: string,
  locator: Locator,
  secretValue: string | RegExp,
  options?: RetryOptions,
): Promise<void> {
  await runAsyncAssertion(locator, `Expect ${subject} to have the confidential expected value →`, title => expect(locator, title).toHaveValue(secretValue, options));
}

/** Auto-retrying page-URL assertion (arrival checks pass the page class's own `url` field) — `Expect the page URL to be <expected>`. */
export async function expectToHaveURL(page: Page, expected: string | RegExp, options?: RetryOptions): Promise<void> {
  await runAsyncAssertion(page, `Expect the page URL to be ${fmt(expected)}`, title => expect(page, title).toHaveURL(expected, options));
}
