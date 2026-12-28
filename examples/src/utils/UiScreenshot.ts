import { budget as remainingBudget, safeText, sensitivity } from './Evidence.js';
import { test, type Locator, type Page } from '@playwright/test';
import type { ScreenshotSettings } from '../config/reporting.js';
import { annotateScreenshot, type Box } from './ScreenshotImage.js';

const credentials = ['input[type=password]', '[autocomplete~=current-password]', '[autocomplete~=new-password]',
  '[autocomplete~=one-time-code]', '[autocomplete~=cc-number]', '[autocomplete~=cc-csc]',
  '[autocomplete~=cc-exp]', '[autocomplete~=cc-exp-month]', '[autocomplete~=cc-exp-year]',
  'input[name=card_number i]', 'input[name=cvc i]', 'input[name=otp i]', 'input[name=cvv i]', 'input[name=cardNumber i]', 'input[name=password i]'].join(',');
const personal = [credentials, 'input[type=email]', 'input[type=tel]', '[autocomplete~=email]',
  '[autocomplete~=cc-given-name]', '[autocomplete~=cc-additional-name]', '[autocomplete~=cc-family-name]',
  '[autocomplete~=tel-country-code]', '[autocomplete~=tel-area-code]', '[autocomplete~=tel-local-prefix]',
  '[autocomplete~=tel-local-suffix]', '[autocomplete~=tel-extension]', '[autocomplete~=tel]', '[autocomplete~=tel-national]', '[autocomplete~=tel-local]',
  '[autocomplete~=additional-name]', '[autocomplete~=cc-name]', '[autocomplete~=name]', '[autocomplete~=given-name]', '[autocomplete~=family-name]',
  '[autocomplete~=street-address]', '[autocomplete~=address-line1]', '[autocomplete~=address-line2]',
  '[autocomplete~=address-line3]', '[autocomplete~=postal-code]', '[autocomplete~=bday-day]',
  '[autocomplete~=bday-month]', '[autocomplete~=bday-year]', '[autocomplete~=bday]', 'input[name=email i]', 'input[name=phone i]', 'input[name=customerId i]'].join(',');

type Targets = {boxes: Box[]; visible: number};

/** Intersection rectangles account for scroll containers and frame clipping. Use only stable, visible boxes. */
async function visibleTargets(locator: Locator, fullPage: boolean, collection: boolean): Promise<Targets | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      locator.evaluateAll(async (elements, options) => {
        if (!elements.length) return {boxes: [], visible: 0};
        if (!options.collection && elements.length !== 1) return undefined;
        let frame: Window = window;
        let x = 0, y = 0;
        while (frame !== frame.top) {
          const host = frame.frameElement as HTMLElement | null;
          if (!host) return undefined;
          const rect = host.getBoundingClientRect();
          const style = frame.parent.getComputedStyle(host);
          // Scaled or rotated frames require a transform we cannot infer from the bounding rectangle.
          if (rect.width !== host.offsetWidth || rect.height !== host.offsetHeight ||
              style.transform !== 'none') return undefined;
          x += rect.left + host.clientLeft + parseFloat(style.paddingLeft);
          y += rect.top + host.clientTop + parseFloat(style.paddingTop);
          frame = frame.parent;
        }
        if (options.fullPage) { x += frame.scrollX; y += frame.scrollY; }
        return new Promise<Targets | undefined>(done => {
          const observer = new IntersectionObserver(entries => {
            clearTimeout(timeout);
            observer.disconnect();
            const boxes: Box[] = [];
            let visible = 0;
            for (const entry of entries) {
              const r = entry.intersectionRect;
              if (!r.width || !r.height || !entry.target.checkVisibility({opacityProperty: true, visibilityProperty: true})) continue;
              visible++;
              if (boxes.length < 10) boxes.push({x: r.x + x, y: r.y + y, width: r.width, height: r.height});
            }
            done({boxes, visible});
          });
          const timeout = setTimeout(() => { observer.disconnect(); done(undefined); }, 250);
          for (const element of elements) observer.observe(element);
        });
      }, {fullPage, collection}),
      new Promise<undefined>(done => { timer = setTimeout(() => done(undefined), 350); }),
    ]);
  } catch { return undefined; }
  finally { clearTimeout(timer); }
}

export function captureOwner() {
  try { return test.info(); } catch { return undefined; }
}

export async function captureUi(kind: 'Action' | 'Assertion', title: string, receiver: Page | Locator,
  failed: boolean, target?: Locator, collection = false): Promise<void> {
  try {
    title = safeText(title);
    const info = test.info();
    const settings: ScreenshotSettings | undefined = info.project.metadata.screenshots ?? info.config.metadata.screenshots;
    if (!settings || (!failed && (settings.mode === 'only-on-failure' || (kind === 'Action' && settings.mode === 'on-expect')))) return;
    const isLocator = 'page' in receiver;
    const page = isLocator ? receiver.page() : receiver;
    if (page.isClosed()) return;
    const affected = target ?? (kind === 'Action' && isLocator ? receiver : undefined);
    // TestInfo exposes the configured timeout but only its pinned runner exposes the start time.
    // Reserve time to return the action result or rethrow its original error.
    const budget = remainingBudget(info);
    if (budget <= 0) return;
    const deadline = performance.now() + budget;
    // Bound only preparation of in-memory pixels. An expired read has no persistence path.
    const capture = async () => {
      const fullPage = settings.area === 'full-page';
      const highlight = failed && settings.annotated && affected;
      const before = highlight ? await visibleTargets(highlight, fullPage, collection) : undefined;
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) return;
      const level = sensitivity();
      const selectors = level === 'high' ? personal : credentials;
      const mask = level === 'off' ? [] : page.frames().map(frame => frame.locator(selectors));
      let bytes = await page.screenshot({fullPage, scale: 'css', timeout: remaining, mask});
      if (bytes.length > 16_000_000 || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 16_000_000) return;
      if (performance.now() >= deadline) return;
      if (failed && settings.annotated) {
        const after = before?.boxes.length && highlight ? await visibleTargets(highlight, fullPage, collection) : undefined;
        if (performance.now() >= deadline) return;
        const stable = after && JSON.stringify(before) === JSON.stringify(after) ? after : undefined;
        const label = kind === 'Action' ? 'Action failed' : 'Check failed';
        let detail = '';
        if (!stable?.boxes.length) detail = affected ? 'Target could not be reliably highlighted. ' : 'No specific element to highlight. ';
        else if (stable.visible > 10) detail = 'Showing 10 of ' + stable.visible + ' visible matches. ';
        const caption = label + ' · ' + detail + title;
        try { bytes = annotateScreenshot(bytes, caption, info.config.configFile, stable?.boxes, label); }
        catch { /* Attach the original PNG. */ }
      }
      return bytes;
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bytes = await Promise.race([
      capture(),
      new Promise<undefined>(done => { timer = setTimeout(() => done(undefined), budget); }),
    ]).finally(() => clearTimeout(timer));
    if (bytes && info === captureOwner() && performance.now() < deadline && remainingBudget(info) > 0)
      await info.attach(kind + (failed ? ' failed' : ' passed') + ' — ' + title, {body: bytes, contentType: 'image/png'});
  } catch { /* Evidence is best effort, including after a page closes. */ }
}
