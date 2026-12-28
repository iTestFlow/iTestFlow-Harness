// Example skeleton — adapt to your project (ships with the harness package).
import { defineConfig, devices } from '@playwright/test';
import * as path from 'path';
import * as dotenv from 'dotenv';
import { allureConfig, allureEnvironmentInfo, resolveScreenshots } from './src/config/reporting';
import { TEST_DEFAULT_MS, EXPECT_DEFAULT_MS, ACTION_DEFAULT_MS, NAVIGATION_DEFAULT_MS } from './src/config/timeouts';
/**
 * Read environment variables (secrets like DB credentials) from the gitignored
 * .env at the repo root — copy .env.example to .env and fill in the values.
 * https://github.com/motdotla/dotenv
 */
dotenv.config({ path: path.resolve(__dirname, '.env') });
const screenshots = resolveScreenshots();
const destination = process.env.HARNESS_ALLURE_DELIVERY;
const delivery = destination && /^reports\/delivery-[a-f0-9-]{36}$/.test(destination) ? destination : undefined;

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  metadata: {screenshots},
  ...(delivery ? {outputDir: delivery + '-results'} : {}),
  testDir: './tests',
  /* Default testMatch already recurses into subfolders — a one-folder-deep spec
   * layout (tests/<Suite Folder>/<Feature>Tests.spec.ts, design-conventions.md
   * spec-folder ruling) needs no extra config. */
  /* Multi-step wizard journeys (page load + step transitions) exceed the 30s default. */
  timeout: TEST_DEFAULT_MS,
  /* Assertion budget for slow environments — the de-facto 30s tier (2026-09-08 timeout
   * ruling). An inline { timeout } on an assertion now means: this spot deviates
   * deliberately (hotspots above it). */
  expect: { timeout: EXPECT_DEFAULT_MS },
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on CI. */
  workers: process.env.CI ? 1 : 3,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [
    ['./src/utils/ScreenshotReporter.ts'],
    ['list'],
    // Finish Allure before the HTML viewer's onExit can keep an interactive run open.
    // Paths and environmentInfo are shared with setup and the post-flush report job.
    ['./src/utils/AllureReport.ts', { // conventions-ok: illustrative IDs have no destination; remove this exemption when configuring real links.
      resultsDir: allureConfig.resultsDir,
      environmentInfo: allureEnvironmentInfo,
      // Configure literal links.tms / links.issue templates when linking is requested (harness-setup).
    }],
    ['html', { open: 'always', outputFolder: delivery ? delivery + '-html' : 'reports/playwright-report' }],
    ['json', { outputFile: delivery ? delivery + '-json/test-results.json' : 'reports/json-report/test-results.json' }],
    // consumed by Azure Pipelines' PublishTestResults task — feeds the run's Tests tab
    ['junit', { outputFile: delivery ? delivery + '-junit/results.xml' : 'reports/junit/results.xml' }],
    ['playwright-ctrf-json-reporter', delivery ? {outputDir: delivery + '-ctrf'} : {}]
  ],
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* No baseURL — every journey navigates to an absolute URL from src/config (e.g. the partner portal quote URL). */
    ignoreHTTPSErrors: true,
    /* A hung click/fill/waitFor fails as itself after 30s, never as an opaque "test timed out". */
    actionTimeout: ACTION_DEFAULT_MS,
    /* Sized to measured slow-environment page loads. */
    navigationTimeout: NAVIGATION_DEFAULT_MS,
    /* Native traces, screenshots, videos and report details may contain credentials; restrict artifact access and retention. */
    trace: 'on-first-retry',
    headless: true,
    // viewport: { width: 1920, height: 1080 },
    screenshot: {mode: 'only-on-failure', fullPage: screenshots.area === 'full-page'},
    video: 'retain-on-failure'
  },

  globalSetup: require.resolve('./global-setup.ts'),

  /* Configure projects for major browsers */
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 } },
    },

    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'], viewport: { width: 1920, height: 1080 } },
    // },

    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'], viewport: { width: 1920, height: 1080 } },
    // },
  ],

});
