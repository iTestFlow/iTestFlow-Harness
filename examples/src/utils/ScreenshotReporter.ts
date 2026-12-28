import { sensitivity } from './Evidence.js';
import { statSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { annotateScreenshot } from './ScreenshotImage.js';
import type { FullConfig } from '@playwright/test';

/** Playwright forwards onTestEnd synchronously to the next reporter. */
export default class ScreenshotReporter implements Reporter {
  private config!: FullConfig;

  onBegin(config: FullConfig): void { this.config = config; }

  onTestEnd(test: TestCase, result: TestResult): void {
    const settings = test.parent.project()?.metadata.screenshots ?? this.config.metadata.screenshots;
    if (!settings?.annotated || sensitivity() !== 'off') return;
    for (const image of result.attachments) {
      if (image.name !== 'screenshot' || image.contentType !== 'image/png' || !image.path ||
          !/^test-failed-\d+\.png$/.test(basename(image.path))) continue;
      try {
        if (statSync(image.path).size > 16_000_000) continue;
        const original = readFileSync(image.path);
        const annotated = annotateScreenshot(original, 'End of test · Test failed', this.config.configFile);
        if (annotated === original) continue;
        const path = image.path.replace(/\.png$/, '-caption.png');
        writeFileSync(path, annotated, {flag: 'wx'});
        result.attachments.push({ ...image, name: 'End of test · annotated derivative', path });
      } catch { /* Keep the native attachment if rendering or writing fails. */ }
    }
  }
}
