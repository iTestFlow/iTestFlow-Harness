import {test, expect} from '@playwright/test';
import {step} from 'allure-js-commons';
import {expectToHaveMatchingCount, expectToHaveText} from './src/utils/Expects';
import {UiActions} from './src/utils/UiActions';

const ui = new UiActions();

test('passing action and two checks', async ({page}) => {
  await page.setContent('<main style="height:800px"><input aria-label="Order number"><button>Ready</button></main>');
  const button = page.getByRole('button');
  const value = await step('Open order', async () => {
    await ui.fill(page.getByRole('textbox'), 'ORD-100');
    await ui.click(button);
    return 17;
  });
  expect(value).toBe(17);
  await step('Verify order', async () => {
    await expectToHaveText('the button', button, 'Ready');
    await expectToHaveMatchingCount('the buttons', button, page.locator('button'));
  });
});

test('collection mismatch', async ({page}) => {
  await page.setContent('<style>*{margin:0}main{height:800px}iframe{position:absolute;top:420px;left:22px;width:270px;height:75px;border:0;padding:4px}</style><main></main><iframe></iframe>');
  const frame = page.frames()[1];
  await frame.setContent('<style>*{margin:0}i{position:absolute;top:65px;width:14px;height:24px;background:blue}</style>' +
    Array.from({length: 12}, (_, i) => '<i style="left:' + (5 + i * 20) + 'px"></i>').join(''));
  await page.evaluate(() => scrollTo(0, 380));
  await test.info().attach('manual PNG', {body: await page.screenshot(), contentType: 'image/png'});
  await step('Verify collection', () => expectToHaveMatchingCount('the items', frame.locator('i'), frame.locator('b'), 'item', {timeout: 400}));
});

test('action fails before validation', async ({page}) => {
  await page.setContent('<main style="height:800px"><button disabled style="position:absolute;left:25px;top:25px">Open</button></main>');
  const button = page.getByRole('button');
  await step('Manage orders', () => step('Open pending order', () =>
    ui.retryUntilSucceeded(() => ui.click(button, {timeout: 200}), async () => false),
  ));
});

test('passing retry callbacks', async ({page}) => {
  await page.setContent('<main style="height:800px"><button>Ready</button></main>');
  const button = page.getByRole('button');
  let probes = 0;
  await step('Open after retry', () => ui.retryUntilSucceeded(() => ui.click(button), async () => ++probes === 2));
  expect(probes).toBe(2);
});
