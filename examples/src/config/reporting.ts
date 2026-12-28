import * as os from 'node:os';

export interface ScreenshotSettings {
  mode: 'only-on-failure' | 'on-expect' | 'always-on';
  area: 'viewport' | 'full-page';
  annotated: boolean;
}

export const screenshotDefaults: ScreenshotSettings = {mode: 'only-on-failure', area: 'viewport', annotated: true};

/** Call after dotenv loads, before passing the settings to Playwright. */
export function resolveScreenshots(env = process.env, defaults = screenshotDefaults): ScreenshotSettings {
  const mode = env.SCREENSHOT_MODE || defaults.mode;
  const area = env.SCREENSHOT_AREA || defaults.area;
  const annotated = env.SCREENSHOT_ANNOTATED || String(defaults.annotated);
  if (mode !== 'only-on-failure' && mode !== 'on-expect' && mode !== 'always-on')
    throw new Error('SCREENSHOT_MODE must be only-on-failure, on-expect, or always-on.');
  if (area !== 'viewport' && area !== 'full-page') throw new Error('SCREENSHOT_AREA must be viewport or full-page.');
  if (annotated !== 'true' && annotated !== 'false') throw new Error('SCREENSHOT_ANNOTATED must be true or false.');
  return {mode, area, annotated: annotated === 'true'};
}

/**
 * Single source for the Allure report plumbing — consumed by `playwright.config.ts`
 * (reporter wiring), `global-setup.ts` and `utils/AllureReport.ts` (after flush).
 *
 * Report output contract (design-conventions): the human-readable copies of these
 * paths — the runbook's report table and the CI artifact steps — cannot read this
 * file; update them in lockstep with any change here.
 */
export const allureConfig = {
  /** Raw results dir, explicitly passed through allure-playwright's resultsDir option. */
  resultsDir: 'reports/allure-results',
  /** Explicit Allure 3 config; no Java, remote publishing or verdict overrides. */
  generatorConfig: 'allurerc.json',
  /** Published current HTML; older HTML files alone live under historyDir. */
  historyDir: 'reports/allure-history',
  /** Include video in Allure only when explicitly enabled; Playwright recording is independent. */
  attachVideo: process.env.ALLURE_ATTACH_VIDEO === 'true',
} as const;

/**
 * Environment table shown in the Allure report's Environment widget.
 *
 * allure-playwright writes these pairs during onEnd. AllureReport generates the
 * HTML during onExit, after that flush, without duplicating environment files.
 */
export const allureEnvironmentInfo: Record<string, string> = {
  os_platform: os.platform(),
  os_release: os.release(),
  os_version: os.version(),
  node_version: process.version,
};

/** Global reporting policy. Off exposes eligible data and requires explicit adoption. */
export const reportingDefaults = {dataSensitivity: 'moderate'} as const;
