import { once } from 'node:events';
import assert from 'node:assert/strict';
import { test, expect, type Locator } from '@playwright/test';
import { UiActions } from './src/utils/UiActions';
import { expectToHaveText } from './src/utils/Expects';
import { ACTION_DEFAULT_MS, TEST_DEFAULT_MS } from './src/config/timeouts';

const ui = new UiActions();
test('starter public facade and ordinary native delegation', async ({page}) => {
  expect(Object.getOwnPropertyNames(UiActions.prototype).filter(key => !['constructor', 'perform'].includes(key)).sort())
    .toEqual(['check', 'click', 'clickAndWaitForPopup', 'ensureExpanded', 'fill', 'goto', 'press', 'pressSequentially', 'selectOption', 'waitFor']);
  const field = page.locator('input');
  const calls: string[] = [];
  field.waitFor = async () => { throw new Error('unexpected readiness gate'); };
  field.click = async () => { calls.push('click'); };
  field.fill = async () => { calls.push('fill'); };
  field.check = async () => { calls.push('check'); };
  field.selectOption = async () => { calls.push('select'); return ['ok']; };
  await ui.click(field);
  await ui.fill(field, 'draft');
  await ui.check(field);
  expect(await ui.selectOption(field, 'ok')).toEqual(['ok']);
  expect(calls).toEqual(['click', 'fill', 'check', 'select']);
});

const origin = 'https://checkout.test';

test('navigation does not wait for a tracker or confuse DOM readiness with hydration', async ({page}) => {
  const release = new AbortController();
  const tracker = page.waitForRequest(origin + '/pixel');
  await page.route(origin + '/pixel', async route => {
    if (!release.signal.aborted) await once(release.signal, 'abort');
    await route.fulfill({status: 204});
  });
  await page.route(origin + '/', route => route.fulfill({contentType: 'text/html', body:
    '<button onclick="this.textContent=Number(this.textContent)+1">0</button><img src="/pixel"><i hidden>initialized</i>'}));
  const referer = origin + '/entry';
  const response = await ui.goto(page, origin, {waitUntil: undefined, referer});
  await tracker;
  expect(response?.request().headers().referer).toBe(referer);
  expect(await page.evaluate(() => document.readyState)).toBe('interactive');
  const button = page.locator('button');
  const pay = async (timeout: number) => {
    await ui.waitFor(page.locator('i'), {timeout});
    await ui.click(button);
  };
  await assert.rejects(pay(150), /Timeout/);
  expect(await button.textContent()).toBe('0');
  await page.locator('i').evaluate(el => el.removeAttribute('hidden'));
  await pay(3000);
  expect(await button.textContent()).toBe('1');
  release.abort();
  await page.waitForLoadState('load');
  expect(await ui.goto(page, origin + '/#receipt')).toBeNull();
  expect((await ui.goto(page, origin, {waitUntil: 'commit'}))?.status()).toBe(200);
  await ui.goto(page, origin, {waitUntil: 'load'});
  expect(await page.evaluate(() => document.readyState)).toBe('complete');
});

test('native options, errors, return values and strictness survive delegation', async ({page}) => {
  await page.setContent('<input><input hidden><select><option>A</option></select><input type="checkbox">');
  await assert.rejects(ui.fill(page.locator('input'), 'x'), /strict mode violation/);
  await ui.check(page.getByRole('checkbox'), {trial: true});
  expect(await page.getByRole('checkbox').isChecked()).toBe(false);
  expect(await ui.selectOption(page.locator('select'), 'A')).toEqual(['A']);
  const original = new Error('navigation');
  const options = {signal: new AbortController().signal, timeout: 123, waitUntil: 'networkidle' as const};
  page.goto = async (_, actual) => {
    assert.deepEqual(actual, options);
    throw original;
  };
  await assert.rejects(ui.goto(page, origin, options), e => e === original);
});

test('a payment or Enter dispatch has one effect even with missing or stale confirmation', async ({page}) => {
  for (const method of ['click', 'Enter']) for (const result of ['delayed', 'missing', 'stale']) {
    await page.setContent('<form onsubmit="event.preventDefault();document.querySelector(\'b\').textContent++">' +
      '<input><button>Pay</button></form><b>0</b><output>' + (result === 'stale' ? 'previous' : '') + '</output>');
    if (method === 'click') await ui.click(page.locator('button'));
    else await ui.press(page.locator('input'), 'Enter');
    const receipt = page.locator('output');
    const verify = expectToHaveText('current receipt (payment may already have succeeded)', receipt, 'current',
      {timeout: result === 'delayed' ? 3000 : 200});
    if (result === 'delayed') {
      await receipt.evaluate(el => el.textContent = 'current');
      await verify;
    } else await assert.rejects(verify, /current receipt/);
    expect(await page.locator('b').textContent()).toBe('1');
  }
});

test('disclosure setup is state-based while explicit interactions always dispatch', async ({page}) => {
  await page.setContent(`<button aria-expanded="true" onclick="this.textContent++;this.setAttribute('aria-expanded',String(this.getAttribute('aria-expanded')!=='true'))">0</button>
    <section>Details</section>`);
  const toggle = page.locator('button');
  const panel = page.locator('section');
  await ui.ensureExpanded(toggle, panel);
  expect(await toggle.textContent()).toBe('0');
  await ui.click(toggle);
  expect(await toggle.getAttribute('aria-expanded')).toBe('false');
  await ui.ensureExpanded(toggle, panel);
  expect(await toggle.textContent()).toBe('2');
});

test('delayed panel and delayed state resolve on their own signals', async ({page}) => {
  for (const initial of ['true', 'false']) {
    await page.setContent(`<button aria-expanded="${initial}" onclick="this.textContent++">0</button><section hidden>Details</section>`);
    const toggle = page.locator('button');
    const panel = page.locator('section');
    const wait = panel.waitFor.bind(panel);
    let observations = 0;
    panel.waitFor = async options => {
      observations++;
      await Promise.all([wait(options), panel.evaluate(el => el.removeAttribute('hidden'))]);
      await toggle.evaluate(el => el.setAttribute('aria-expanded', 'true'));
    };
    await ui.ensureExpanded(toggle, panel);
    expect(observations).toBe(1);
    expect(await toggle.textContent()).toBe(initial === 'true' ? '0' : '1');
  }
});

test('panel re-render during expansion resumes observation without another click', async ({page}) => {
  await page.setContent('<button aria-expanded="false" onclick="this.textContent++">0</button><section>Details</section>');
  const toggle = page.locator('button');
  const panel = page.locator('section');
  const wait = panel.waitFor.bind(panel);
  let observations = 0;
  panel.waitFor = async options => {
    if (++observations === 1) {
      await wait(options);
      await page.evaluate(() => {
        document.querySelector('section')?.setAttribute('hidden', '');
        document.querySelector('button')?.setAttribute('aria-expanded', 'true');
      });
    } else {
      await Promise.all([wait(options), panel.evaluate(el => el.removeAttribute('hidden'))]);
    }
  };
  await ui.ensureExpanded(toggle, panel);
  expect(await toggle.textContent()).toBe('1');
  expect(await panel.isVisible()).toBe(true);
});

test('invalid and ambiguous disclosure inputs fail before dispatch', async ({page}) => {
  await page.setContent('<button onclick="this.textContent++">0</button><button aria-expanded="true">Other</button><section></section><section></section>');
  const toggle = page.locator('button[onclick]');
  const panel = page.locator('section');
  await assert.rejects(ui.ensureExpanded(toggle, panel), /initialized toggle/);
  await toggle.evaluate(el => el.setAttribute('aria-expanded', 'pending'));
  await assert.rejects(ui.ensureExpanded(toggle, panel), /initialized toggle/);
  await assert.rejects(ui.ensureExpanded(page.locator('button'), panel), /strict mode violation/);
  await toggle.evaluate(el => el.setAttribute('aria-expanded', 'false'));
  await assert.rejects(ui.ensureExpanded(toggle, panel), /strict mode violation/);
  expect(await toggle.textContent()).toBe('0');
});

test('missing panel and unconfirmed toggle cannot borrow unrelated state or replay', async ({page}) => {
  test.setTimeout(TEST_DEFAULT_MS);
  await page.setContent(`<button id="open" aria-expanded="true" onclick="this.textContent++">0</button>
    <button id="closed" aria-expanded="false" onclick="this.textContent++">0</button>
    <button id="stale" aria-expanded="true" onclick="this.textContent++">0</button>
    <section>Visible</section><section id="missing" hidden>Missing</section><section id="late" hidden>Late</section>`);
  const open = page.locator('#open');
  const closed = page.locator('#closed');
  const stale = page.locator('#stale');
  const late = page.locator('#late');
  const visible = late.isVisible.bind(late);
  late.isVisible = async () => {
    // The initial expanded state and the visible panel never overlap.
    await stale.evaluate(el => el.setAttribute('aria-expanded', 'false'));
    await late.evaluate(el => el.removeAttribute('hidden'));
    return visible();
  };
  await Promise.all([
    assert.rejects(ui.ensureExpanded(stale, late), /Probe disclosure expansion|action budget/),
    assert.rejects(ui.ensureExpanded(open, page.locator('#missing')), /Timeout/),
    assert.rejects(ui.ensureExpanded(closed, page.getByText('Visible')), /Probe disclosure expansion|action budget/),
  ]);
  expect(await stale.textContent()).toBe('0');
  expect(await open.textContent()).toBe('0');
  expect(await closed.textContent()).toBe('1');
});

test('expansion shares one budget and preserves a terminal native failure', async ({page}) => {
  await page.setContent('<button aria-expanded="false">Open</button><section hidden></section>');
  const toggle = page.locator('button');
  const panel = page.locator('section');
  const original = new Error('terminal click failure');
  let calls = 0;
  toggle.click = async () => { calls++; throw original; };
  await assert.rejects(ui.ensureExpanded(toggle, panel), e => e === original);
  expect(calls).toBe(1);
  const actual = page.locator('button');
  let clickBudget = 0;
  actual.click = async options => {
    clickBudget = options?.timeout ?? 0;
    await toggle.evaluate(el => new Promise<void>(resolve => requestAnimationFrame(() => {
      el.setAttribute('aria-expanded', 'true');
      resolve();
    })));
  };
  panel.waitFor = async options => {
    assert(clickBudget > 0 && clickBudget <= ACTION_DEFAULT_MS);
    assert(options?.timeout && options.timeout <= clickBudget && options.timeout < ACTION_DEFAULT_MS);
    throw original;
  };
  await assert.rejects(ui.ensureExpanded(actual, panel), e => e === original);
});

test('selection requires committed control value', async ({page}) => {
  await page.setContent('<div>Paris</div><section><input><span role="option">Paris</span><output>Rome</output></section>');
  const city = page.locator('section');
  await ui.fill(city.locator('input'), 'Paris');
  await ui.click(city.getByRole('option'));
  await assert.rejects(expectToHaveText('committed city', city.locator('output'), 'Paris', {timeout: 150}), /committed city/);
  await city.locator('output').evaluate(el => el.textContent = 'Paris');
  await expectToHaveText('committed city', city.locator('output'), 'Paris');
});

test('styled radio, formatted input, one SMS and one auto-submission', async ({page}) => {
  await page.setContent(`<label><input type="radio" hidden>SMS</label>
    <input id="phone" value="+1 " oninput="if(this.value.length===6)this.value+='-'">
    <button onclick="this.textContent++;document.querySelector('#otp').disabled=false">0</button>
    <input id="otp" disabled oninput="if(this.value.length===4)document.querySelector('output').textContent++"><output>0</output>`);
  await ui.click(page.locator('label'));
  expect(await page.locator('input[type=radio]').isChecked()).toBe(true);
  const phone = page.locator('#phone');
  await ui.press(phone, 'End');
  await ui.pressSequentially(phone, '12345');
  expect(await phone.inputValue()).toBe('+1 123-45');
  await ui.click(page.locator('button'));
  await ui.waitFor(page.locator('#otp:enabled'));
  await ui.pressSequentially(page.locator('#otp'), '1234');
  expect(await page.locator('button').textContent()).toBe('1');
  expect(await page.locator('output').textContent()).toBe('1');
});

test('only a proven local reset permits a second fill within the original budget', async ({page}) => {
  async function setDraft(field: Locator, budget: number) {
    const deadline = performance.now() + budget;
    const remaining = () => {
      const timeout = Math.ceil(deadline - performance.now());
      if (timeout <= 0) throw new Error('Draft budget expired');
      return timeout;
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await ui.fill(field, 'draft', {timeout: remaining()});
      const value = await field.inputValue({timeout: remaining()});
      if (value === 'draft') return;
      if (value !== '') throw new Error('Unexpected draft mutation');
    }
    throw new Error('Draft reset twice');
  }
  const field = page.locator('input');
  for (const resets of [1, 2]) {
    await page.setContent(`<input oninput="if(++this.dataset.calls<=${resets})this.value=''" data-calls="0">`);
    if (resets === 1) await setDraft(field, 3000);
    else await assert.rejects(setDraft(field, 3000), /Draft reset twice/);
    expect(await field.getAttribute('data-calls')).toBe('2');
    await assert.rejects(setDraft(field, 0), /budget expired/);
    expect(await field.getAttribute('data-calls')).toBe('2');
  }
});

test('popup from one click, then competing opener windows and delayed identity', async ({page, context}) => {
  await context.route(origin + '/**', route => route.fulfill({body: 'invoice'}));
  await page.setContent('<button onclick="this.textContent++;window.open()">0</button>');
  const button = page.locator('button');
  const first = await ui.clickAndWaitForPopup(button);
  expect(await first.opener()).toBe(page);
  expect(await button.textContent()).toBe('1');
  const opened = page.waitForEvent('popup');
  const result = ui.clickAndWaitForPopup(button, {matchesURL: url => url.pathname === '/invoice/42'});
  const other = await opened;
  await other.route(origin + '/advert', route => route.abort());
  await assert.rejects(other.goto(origin + '/advert'));
  const tab = await context.newPage();
  await tab.goto(origin + '/invoice/42');
  const next = page.waitForEvent('popup');
  await page.evaluate(() => { window.open(); });
  const expected = await next;
  expect(expected.url()).toBe('about:blank');
  await expected.goto(origin + '/invoice/42');
  assert.equal(await result, expected);
  expect(await button.textContent()).toBe('2');
  expect(other.isClosed()).toBe(false);
  expect(tab.isClosed()).toBe(false);
});

test('two matching popups observed during the click fail without another dispatch', async ({page, context}) => {
  await context.route(origin + '/**', route => route.fulfill({body: 'invoice'}));
  await page.setContent('<button onclick="this.textContent++;window.open()">0</button>');
  const trigger = page.locator('button');
  const click = trigger.click.bind(trigger);
  trigger.click = async options => {
    const first = page.waitForEvent('popup');
    await click(options);
    await (await first).goto(origin + '/invoice');
    const second = page.waitForEvent('popup');
    await page.evaluate(() => { window.open(); });
    await (await second).goto(origin + '/invoice');
  };
  await assert.rejects(ui.clickAndWaitForPopup(trigger, {
    matchesURL: url => url.pathname === '/invoice',
  }), /ambiguous popup/i);
  expect(await trigger.textContent()).toBe('1');
  expect(context.pages()).toHaveLength(3);
});

test('popup failure, timeout, cancellation and close settle only owned waits', async ({page}) => {
  await page.setContent('<button onclick="this.textContent++">0</button>');
  const button = page.locator('button');
  const sentinel = () => {};
  page.on('popup', sentinel);
  const listeners = () => {
    assert('listeners' in page && typeof page.listeners === 'function');
    return page.listeners('popup');
  };
  const initial = listeners();
  const broken = page.locator('#broken');
  const original = new Error('original click');
  broken.click = () => { throw original; };
  await assert.rejects(ui.clickAndWaitForPopup(broken), e => e === original);
  assert.deepEqual(listeners(), initial);
  await assert.rejects(ui.clickAndWaitForPopup(button, {timeout: 500}), /Timeout/);
  expect(await button.textContent()).toBe('1');
  assert.deepEqual(listeners(), initial);
  await button.evaluate(el => el.setAttribute('disabled', ''));
  await assert.rejects(ui.clickAndWaitForPopup(button, {timeout: 500}), /locator.click[\s\S]*enabled/);
  await button.evaluate(el => el.removeAttribute('disabled'));
  assert.deepEqual(listeners(), initial);
  const cancelled = AbortSignal.abort(original);
  const errors: string[] = [];
  const report = console.error;
  try {
    console.error = message => errors.push(String(message));
    await assert.rejects(ui.clickAndWaitForPopup(button, {signal: cancelled}), e => e === original);
    await assert.rejects(ui.clickAndWaitForPopup(button, {timeout: 0}), RangeError);
  } finally {
    console.error = report;
  }
  expect(await button.textContent()).toBe('1');
  expect(errors).toHaveLength(2);
  expect(errors.join(' ')).not.toContain('may have taken effect');
  const controller = new AbortController();
  const pending = assert.rejects(ui.clickAndWaitForPopup(page.locator('#missing'), {signal: controller.signal}));
  controller.abort();
  await pending;
  assert.deepEqual(listeners(), initial);
  const popup = page.waitForEvent('popup');
  await button.evaluate(el => el.setAttribute('onclick', 'window.open()'));
  const stop = new AbortController();
  let matches = 0;
  const waiting = assert.rejects(ui.clickAndWaitForPopup(button, {
    matchesURL: () => { matches++; return false; }, signal: stop.signal,
  }));
  const candidate = await popup;
  stop.abort();
  await waiting;
  await candidate.goto('data:text/html,late');
  expect(matches).toBe(0);
  assert.deepEqual(listeners(), initial);
  const closing = assert.rejects(ui.clickAndWaitForPopup(page.locator('#missing')), /closed/i);
  await page.close();
  await closing;
});

test('native response, URL, download and genuine context page coordination', async ({page, context}) => {
  await page.route(origin + '/**', route => route.fulfill({contentType: 'text/html', body:
    '<a href="#done" onclick="fetch(\'/receipt\')">Next</a><a download="invoice.txt" href="data:text/plain,ok">Download</a>'}));
  await ui.goto(page, origin);
  const [receipt] = await Promise.all([page.waitForResponse(origin + '/receipt'), page.waitForURL('**/#done'),
    ui.click(page.getByText('Next'))]);
  expect(receipt.status()).toBe(200);
  const [file] = await Promise.all([page.waitForEvent('download'), ui.click(page.getByText('Download'))]);
  expect(file.suggestedFilename()).toBe('invoice.txt');
  const [created, tab] = await Promise.all([context.waitForEvent('page'), context.newPage()]);
  assert.equal(created, tab);
});
