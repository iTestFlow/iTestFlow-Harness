import { safeText } from './Evidence.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import type { TestCase, TestResult, TestStep, Suite } from '@playwright/test/reporter';
import AllureReporter from 'allure-playwright';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { allureConfig } from '../config/reporting';
import { Logger } from './Logger.js';

/** Records locator-bearing Allure steps and generates HTML after every reporter has flushed. */
export default class AllureReport extends AllureReporter {
  private readonly stepViews = new WeakMap<TestStep, TestStep>();
  private readonly attempts = new Map<string, {duration: number; record?: unknown}>();
  private readonly pending = new Set<Promise<void>>();
  private unavailable = false;
  private reportJob?: Promise<void>;
  private readonly attachVideo: boolean;

  /** Allure attachment selection does not mutate Playwright's results or recording policy. */
  constructor(options: ConstructorParameters<typeof AllureReporter>[0] & { attachVideo?: boolean; scoped?: boolean } = {}) {
    const { attachVideo, scoped, ...nativeOptions } = options;
    // Scoped jobs already own an exclusive raw directory. Never clear shared staging.
    if (!scoped) nativeOptions.resultsDir = path.join(nativeOptions.resultsDir ?? allureConfig.resultsDir, randomUUID());
    // Keep the official producer's metadata until the post-flush comparison.
    // Scoped capture supplies its own listener, including for unmodified reporters.
    if (!scoped) nativeOptions.listeners = [...(nativeOptions.listeners ?? []), {
      beforeTestResultWrite: record => {
        const attempt = this.attempts.get(record.uuid);
        if (!attempt || attempt.record) this.unavailable = true;
        else attempt.record = record;
      },
    }];
    super(nativeOptions);
    this.attachVideo = attachVideo ?? (process.env.ALLURE_ATTACH_VIDEO === undefined
      ? allureConfig.attachVideo : process.env.ALLURE_ATTACH_VIDEO === 'true');
  }

  /** Keep every non-video attachment and preserve the original attachment array. */
  private reportAttachments(attachments: TestResult['attachments']): TestResult['attachments'] {
    return this.attachVideo || !attachments.some(attachment => attachment.contentType.startsWith('video/'))
      ? attachments : attachments.filter(attachment => !attachment.contentType.startsWith('video/'));
  }

  /** A reporter exception can fail the runner. Latch faults and withhold incomplete output. */
  private forward(action: () => void): void {
    if (this.unavailable) return;
    try { action(); } catch { this.unavailable = true; }
  }

  onBegin(suite: Suite): void { this.forward(() => super.onBegin(suite)); }

  onTestBegin(test: TestCase): void { this.forward(() => super.onTestBegin(test)); }

  /** The runner does not await onTestEnd. Drain the official reporter before generation. */
  onTestEnd(test: TestCase, result: TestResult): Promise<void> {
    const job = (async () => {
      if (this.unavailable) return;
      try {
        // Pinned allure-playwright 3.13.0 assigns an independent UUID per attempt.
        // Withhold delivery if the reporter cannot provide that association.
        const uuid = Reflect.get(this, 'allureResultsUuids')?.get(test.id);
        if (!uuid || this.attempts.has(uuid)) throw new Error('Missing Allure attempt.');
        this.attempts.set(uuid, {duration: result.duration});
        await super.onTestEnd(test, { ...result, attachments: this.reportAttachments(result.attachments) });
      }
      catch { this.unavailable = true; }
    })();
    this.pending.add(job);
    return job.finally(() => this.pending.delete(job));
  }

  async onEnd(): Promise<void> {
    await Promise.all(this.pending);
    if (!this.unavailable) {
      try { await super.onEnd(); } catch { this.unavailable = true; }
    }
    if (this.unavailable) Logger.warn('Allure', 'Report delivery unavailable. Native test outcomes are unchanged.');
  }

  /** Keeps stable step identities and parents for Allure without changing native events. */
  private allureStep(step: TestStep): TestStep {
    let view = this.stepViews.get(step);
    if (!view) {
      view = { ...step };
      this.stepViews.set(step, view);
    }
    const locator = step.params?.locator;
    const appendLocator = ['pw:api', 'expect'].includes(step.category)
      && typeof locator === 'string' && locator.length > 0 && !step.title.endsWith(` ${locator}`);
    Object.assign(view, step, {
      title: safeText(appendLocator ? `${step.title} ${locator}` : step.title),
      parent: step.parent ? this.allureStep(step.parent) : undefined,
      ...(step.attachments ? { attachments: this.reportAttachments(step.attachments) } : {}),
    });
    return view;
  }

  /** Preserves native events while supplying locator-bearing titles to the official reporter. */
  onStepBegin(test: TestCase, result: TestResult, step: TestStep): void {
    this.forward(() => super.onStepBegin(test, result, this.allureStep(step)));
  }

  /** Refreshes completed metadata on the same Allure view, including errors and attachments. */
  onStepEnd(test: TestCase, result: TestResult, step: TestStep): void {
    this.forward(() => super.onStepEnd(test, result, this.allureStep(step)));
  }

  /** Native onExit runs after all onEnd hooks, including Allure's environment output. */
  async onExit(): Promise<void> {
    if (this.unavailable) return;
    this.reportJob ??= this.finishReport();
    await this.reportJob;
  }

  /** Preserve evidence and publish completed HTML; reporting errors never replace native test outcomes. */
  private async finishReport(): Promise<void> {
    try {
      await super.onExit();
      const helper = await import(pathToFileURL(require.resolve('playwright-pom-harness/scripts/lib/reporting/allure.mjs')).href);
      if (helper.verifiesAllureAttempts !== true) throw new Error('Update the installed Harness before reporting.');
      const roots = {projectRoot: process.cwd()};
      const results = this.options.resultsDir!;
      const run = helper.reserveAllureReport(roots, {historyRoot: process.env.HARNESS_ALLURE_HISTORY ?? allureConfig.historyDir});
      helper.captureAllureResults(roots, run.directory, results, this.attempts);
      const receipt = await helper.generateAllure(roots, run.directory, {configuration: allureConfig.generatorConfig});
      if (receipt.status !== 'GENERATED') throw new Error('Allure report generation failed.');
      const artifact = receipt.artifact;
      if (artifact.path !== run.directory + '/index.html') throw new Error('Report ownership mismatch.');
      // CI receives only a complete, verified copy from this invocation.
      const delivery = process.env.HARNESS_ALLURE_DELIVERY;
      if (delivery && /^reports\/delivery-[a-f0-9-]{36}$/.test(delivery)) {
        mkdirSync(delivery, {mode: 0o700});
        const temporary = path.join(delivery, '.pending');
        writeFileSync(temporary, readFileSync(artifact.path), {flag: 'wx', mode: 0o600});
        const html = readFileSync(temporary);
        if (html.length !== artifact.bytes || createHash('sha256').update(html).digest('hex') !== artifact.sha256)
          throw new Error('Report integrity mismatch.');
        renameSync(temporary, path.join(delivery, 'index.html'));
      }
      if (receipt.latest?.status === 'FAILED') Logger.warn('Allure', receipt.latest.reason);
      if (process.env.AUTO_ALLURE_OPEN !== 'false' && !process.env.CI) {
        const command = process.platform === 'win32' ? 'rundll32.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
        const reportFile = path.resolve(roots.projectRoot, receipt.artifact.path);
        const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', pathToFileURL(reportFile).href] : [reportFile];
        execFileSync(command, args, { stdio: 'ignore', windowsHide: true, timeout: 15000 });
      }
    } catch {
      Logger.warn('Allure', 'Report generation or opening failed; test outcomes are unchanged.');
    }
  }
}
