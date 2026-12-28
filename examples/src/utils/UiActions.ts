import { errors, expect, type Locator, type Page } from '@playwright/test';
import { ACTION_DEFAULT_MS } from '../config/timeouts.js';
import { infoEnabled, loggingDefaults } from '../config/logging.js';
import { Logger } from './Logger.js';
import { captureOwner, captureUi } from './UiScreenshot.js';

/** Performs Playwright UI actions and records their outcomes and screenshots. */
export class UiActions {
  /** Clicks a locator with the optional Playwright click settings. */
  click(locator: Locator, ...args: Parameters<Locator['click']>): ReturnType<Locator['click']> {
    return this.perform('Click', () => locator.click(...args), locator);
  }

  /** Fills a locator and keeps the field value out of the action log. */
  fill(locator: Locator, ...args: Parameters<Locator['fill']>): ReturnType<Locator['fill']> {
    return this.perform('Fill', () => locator.fill(...args), locator);
  }

  /** Types text as individual key events and keeps the text out of the action log. */
  pressSequentially(locator: Locator, ...args: Parameters<Locator['pressSequentially']>): ReturnType<Locator['pressSequentially']> {
    return this.perform('Press sequentially', () => locator.pressSequentially(...args), locator);
  }

  /** Sends a key or key combination to a locator. */
  press(locator: Locator, ...args: Parameters<Locator['press']>): ReturnType<Locator['press']> {
    return this.perform('Press', () => locator.press(...args), locator);
  }

  /** Checks a checkbox or radio button using Playwright's check behavior. */
  check(locator: Locator, ...args: Parameters<Locator['check']>): ReturnType<Locator['check']> {
    return this.perform('Check', () => locator.check(...args), locator);
  }

  /** Selects options in a native select element and returns their values. */
  selectOption(locator: Locator, ...args: Parameters<Locator['selectOption']>): ReturnType<Locator['selectOption']> {
    return this.perform('Select option', () => locator.selectOption(...args), locator);
  }

  /** Returns at DOMContentLoaded by default. Application readiness belongs to the page object. */
  goto(page: Page, url: string, options?: Parameters<Page['goto']>[1]): ReturnType<Page['goto']> {
    return this.perform('Navigate', () => page.goto(url, {
      ...options, waitUntil: options?.waitUntil ?? 'domcontentloaded',
    }), page);
  }

  /** Waits for a locator with Playwright's options. */
  waitFor(locator: Locator, ...args: Parameters<Locator['waitFor']>): ReturnType<Locator['waitFor']> {
    return this.perform('Wait for element', () => locator.waitFor(...args), locator);
  }

  /** Establish an initialized disclosure for setup only. Never skip a transition under test. */
  ensureExpanded(toggle: Locator, panel: Locator): Promise<void> {
    return this.perform('Ensure expanded', async () => {
      const deadline = performance.now() + ACTION_DEFAULT_MS;
      const remaining = () => {
        const timeout = Math.ceil(deadline - performance.now());
        if (timeout <= 0) throw new errors.TimeoutError('Expansion exceeded the action budget');
        return timeout;
      };
      const state = await toggle.getAttribute('aria-expanded', { timeout: remaining() });
      if (state !== 'true' && state !== 'false')
        throw new Error('Expected an initialized toggle with aria-expanded="true" or "false"');
      // isVisible checks strictness without waiting for a collapsed panel to exist.
      let visible = await panel.isVisible();
      if (state === 'false') {
        await toggle.click({ timeout: remaining() });
        visible = false; // Discard any pre-click observation.
      }
      // Confirm the toggle after visibility, even on setup that needed no click.
      do {
        if (!visible) await panel.waitFor({ timeout: remaining() });
        await expect(toggle, 'Probe disclosure expansion').toHaveAttribute('aria-expanded', 'true', { timeout: remaining() });
        visible = await panel.isVisible(); // The panel may have been replaced.
      } while (!visible);
    }, toggle);
  }

  /** Click once. Supply a unique URL predicate if the opener can create competing windows. */
  clickAndWaitForPopup(trigger: Locator, options: {
    matchesURL?: (url: URL) => boolean;
    timeout?: number;
    signal?: AbortSignal;
  } = {}): Promise<Page> {
    let clickStart: number | undefined;
    return this.perform('Click and wait for popup', async () => {
      const { matchesURL, timeout = ACTION_DEFAULT_MS } = options;
      if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647)
        throw new RangeError('Popup timeout must be a positive finite timer interval in milliseconds');
      const opener = trigger.page();
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      signal.throwIfAborted();
      let matchCount = 0;
      // Dispatch on the next microtask so the opener listener is armed first.
      const click = Promise.resolve().then(() => {
        signal.throwIfAborted();
        clickStart = performance.now();
        return trigger.click({ signal, timeout });
      });
      const popup = opener.waitForEvent('popup', {
        timeout, signal,
        predicate: async candidate => {
          if (candidate.isClosed()) return false;
          if (matchesURL) {
            try {
              // Competing windows may still be blank. The outer event owns the deadline.
              const matches = () => candidate.url() !== 'about:blank' && matchesURL(new URL(candidate.url()));
              if (!matches()) {
                // A failed navigation in an unrelated tab must not reject the whole operation.
                await candidate.waitForEvent('framenavigated', {
                  predicate: frame => frame === candidate.mainFrame() && matches(),
                  timeout: 0, signal,
                });
              }
              if (candidate.isClosed()) return false;
            } catch (error) {
              if (candidate.isClosed() || signal.aborted) return false;
              throw error;
            }
          }
          // Keep observing candidates through click completion, without a grace delay.
          matchCount++;
          // Only the action branch should propagate a click failure.
          return click.then(() => true, () => false);
        },
      });
      try {
        const [opened] = await Promise.all([popup, click]);
        if (matchCount > 1) throw new Error('Ambiguous popup: multiple matching windows observed');
        if (opened.isClosed()) throw new Error('Popup closed before the click completed');
        return opened;
      } catch (error) {
        // The event timer starts first. Preserve a stalled trigger's own bounded
        // actionability failure and call log when both deadlines coincide.
        if (error instanceof errors.TimeoutError) await click;
        throw error;
      } finally {
        controller.abort();
        await Promise.allSettled([popup, click]);
      }
    }, trigger, () => clickStart);
  }

  /** Capture once under the caller's step, preserving the native outcome. */
  private async perform<T>(action: string, run: () => Promise<T>, evidence: Locator | Page, popupClickStart?: () => number | undefined): Promise<T> {
    const owner = captureOwner();
    let result: T;
    try {
      result = await run();
    } catch (error) {
      if (owner && owner !== captureOwner()) throw error;
      const popupStart = popupClickStart?.();
      const detail = popupStart === undefined ? ''
        : ` after ${Math.round(performance.now() - popupStart)} ms. The click may have taken effect. Reconcile before retrying.`;
      Logger.error('UI', `${action} failed${detail}`);
      if (owner) await captureUi('Action', action, evidence, true);
      throw error;
    }
    if (owner && owner !== captureOwner()) return result;
    if (infoEnabled(process.env.UI_CONSOLE_LOGS, loggingDefaults.ui)) Logger.info('UI', `${action} succeeded`);
    if (owner) await captureUi('Action', action, evidence, false);
    return result;
  }
}
