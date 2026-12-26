import { errors, type Locator, type Page } from '@playwright/test';
import { ACTION_DEFAULT_MS } from '../config/timeouts.js';
import { infoEnabled, loggingDefaults } from '../config/logging.js';
import { Logger } from './Logger.js';
import { captureUi } from './UiScreenshot.js';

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

  /** Click once. Supply a unique URL predicate if the opener can create competing windows. */
  clickAndWaitForPopup(trigger: Locator, options: {
    matchesURL?: (url: URL) => boolean;
    timeout?: number;
    signal?: AbortSignal;
  } = {}): Promise<Page> {
    const start = performance.now();
    return this.perform('Click and wait for popup', async () => {
      const { matchesURL, timeout = ACTION_DEFAULT_MS } = options;
      if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647)
        throw new RangeError('Popup timeout must be a positive finite timer interval in milliseconds');
      const opener = trigger.page();
      const controller = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
      signal.throwIfAborted();
      const popup = opener.waitForEvent('popup', {
        timeout, signal,
        predicate: async candidate => {
          if (candidate.isClosed()) return false;
          if (!matchesURL) return true;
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
            return !candidate.isClosed();
          } catch (error) {
            if (candidate.isClosed() || signal.aborted) return false;
            throw error;
          }
        },
      });
      const click = Promise.resolve().then(() => trigger.click({ signal, timeout }));
      try {
        const [opened] = await Promise.all([popup, click]);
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
    }, trigger, start);
  }

  /** Capture once under the caller's step, preserving the native outcome. */
  private async perform<T>(action: string, run: () => Promise<T>, evidence: Locator | Page, popupStart?: number): Promise<T> {
    let result: T;
    try {
      result = await run();
    } catch (error) {
      const detail = popupStart === undefined ? ''
        : ` after ${Math.round(performance.now() - popupStart)} ms. The click may have taken effect. Reconcile before retrying.`;
      Logger.error('UI', `${action} failed${detail}`);
      await captureUi('Action', action, evidence, true);
      throw error;
    }
    if (infoEnabled(process.env.UI_CONSOLE_LOGS, loggingDefaults.ui)) Logger.info('UI', `${action} succeeded`);
    await captureUi('Action', action, evidence, false);
    return result;
  }
}
