import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {cpSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures/execution-core.mjs';
import {linkExampleDependencies} from './fixtures/example-dependencies.mjs';

test('a missing renderer, closed page or failed attachment preserves the action error', t => {
  const {roots} = fixture(t), root = roots.projectRoot, examples = join(roots.packageRoot, 'examples');
  linkExampleDependencies(root, roots.packageRoot, ['@playwright', 'playwright', 'playwright-core', 'allure-js-commons']);
  cpSync(join(examples, 'src'), join(root, 'src'), {recursive: true});
  writeFileSync(join(root, 'playwright.config.ts'), `export default {
    metadata:{screenshots:{mode:'only-on-failure',area:'viewport',annotated:true}},
    use:{screenshot:'only-on-failure'}, reporter:[['./src/utils/ScreenshotReporter.ts'],['json',{outputFile:'result.json'}]]
  };`);
  writeFileSync(join(root, 'fallback.spec.ts'), `import {test,expect} from '@playwright/test';
    import {UiActions} from './src/utils/UiActions';
    import {expectToHaveMatchingCount} from './src/utils/Expects';
    const ui=new UiActions();
    function failClick(page,error) {
      const locator=page.locator('button');
      locator.click=async()=>{throw error};
      return ui.click(locator);
    }
    test('fallback',async({page})=>{
      const original=new Error('original action error');
      const fail=()=>failClick(page,original);
      const bytes=await page.screenshot();
      await expect(fail()).rejects.toBe(original);
      expect(test.info().attachments.find(a=>a.name.startsWith('Action failed')).body).toEqual(bytes);
      const info=test.info(), attach=info.attach;
      try {info.attach=async()=>{throw Error('attachment failed')}; await expect(fail()).rejects.toBe(original);}
      finally {info.attach=attach}
      await page.close();
      await expect(fail()).rejects.toBe(original);
      throw original;
    });
    for (const scenario of ['poll reaches the test deadline','short matcher timeout','action failure']) test(scenario,async({page})=>{
      test.setTimeout(2000);
      const screenshot=page.screenshot.bind(page);
      page.screenshot=async options=>{
        if(options?.scale==='css') await new Promise(done=>setTimeout(done,2500));
        return screenshot(options);
      };
      if (scenario==='action failure') await failClick(page,Error('original action error'));
      else await expectToHaveMatchingCount('the pending rows',page.locator('body'),page.locator('li'),'item',
        {timeout:scenario==='short matcher timeout' ? 300 : 10000});
    });`);
  const run = spawnSync(process.execPath, [join(examples, 'node_modules/@playwright/test/cli.js'), 'test'], {cwd: root, encoding: 'utf8', timeout: 45000, env: {...process.env, NODE_PATH:'', DATA_SENSITIVITY:'off'}});
  assert.equal(run.status, 1, run.stderr);
  const specs = JSON.parse(readFileSync(join(root, 'result.json'))).suites[0].specs;
  const attempt = specs[0].tests[0].results[0];
  assert.match(attempt.error.message, /^Error: original action error/);
  const stepImages = attempt.attachments.filter(a => a.name.startsWith('Action failed'));
  assert.equal(stepImages.length, 1);
  for (const spec of specs.slice(1)) {
    const result = spec.tests[0].results[0];
    assert.equal(result.status, 'failed', spec.title);
    assert.match(result.error.message, spec.title === 'action failure' ? /original action error/ : /Expect the pending rows/);
  }
});

test('UI screenshots reach the matching report step and the native failure reporter in all 12 configurations', {timeout: 180000}, t => {
  const {roots} = fixture(t), root = roots.projectRoot, examples = join(roots.packageRoot, 'examples');
  linkExampleDependencies(root, roots.packageRoot);
  cpSync(join(examples, 'src'), join(root, 'src'), {recursive: true});
  cpSync(join(roots.packageRoot, 'harness-tests/fixtures/ui-screenshots.spec.ts'), join(root, 'screenshots.spec.ts'));
  const {PNG} = createRequire(join(examples, 'package.json'))('pngjs');
  const projects = [];
  for (const mode of ['only-on-failure', 'on-expect', 'always-on']) {
    for (const area of ['viewport', 'full-page']) for (const annotated of [true, false]) {
      projects.push({name: [mode, area, annotated].join('-'), metadata: {screenshots: {mode, area, annotated}},
        use: {screenshot: {mode: 'only-on-failure', fullPage: area === 'full-page'}}});
    }
  }
  writeFileSync(join(root, 'playwright.config.ts'), 'export default ' + JSON.stringify({
    testMatch: 'screenshots.spec.ts', workers: 2, retries: 0, projects, use: {viewport: {width: 320, height: 180}, deviceScaleFactor: 2},
    reporter: [['./src/utils/ScreenshotReporter.ts'], ['./src/utils/AllureReport.ts', {resultsDir: 'allure-results'}], ['html', {open: 'never', outputFolder: 'html'}]],
  }));
  const run = spawnSync(process.execPath, [join(examples, 'node_modules/@playwright/test/cli.js'), 'test'], {
    cwd: root, encoding: 'utf8', timeout: 165000, windowsHide: true, env: {...process.env, DATA_SENSITIVITY: 'moderate', CI: '1', AUTO_ALLURE_OPEN: 'false'},
  });
  assert.equal(run.status, 1, String(run.error ?? '') + run.stdout + run.stderr);
  const staging = join(root, 'allure-results');
  const directory = join(staging, readdirSync(staging)[0]);
  const results = readdirSync(directory).filter(path => path.endsWith('-result.json')).map(path => JSON.parse(readFileSync(join(directory, path))));
  const names = ['passing action and two checks', 'collection mismatch', 'action fails before validation', 'passing distinct actions'];
  assert.equal(results.length, projects.length * names.length);
  for (const project of projects) for (const name of names) {
    const result = results.find(r => r.name === name && r.labels.some(l => l.name === 'parentSuite' && l.value === project.name));
    assert.ok(result, project.name + ' ' + name);
    const passing = name.startsWith('passing'), collection = name === 'collection mismatch';
    assert.equal(result.status, passing ? 'passed' : 'failed', result.statusDetails.message);
    if (!passing) assert.match(result.statusDetails.message, collection ? /Expect the items/ : /Timeout.*200ms/);
    const images = [];
    function visit(step, parents) {
      for (const a of step.attachments) if (a.type === 'image/png') images.push({...a, parents});
      for (const child of step.steps) visit(child, [...parents, child.name]);
    }
    visit(result, []);
    const {mode, area, annotated} = project.metadata.screenshots;
    const stepImages = images.filter(i => /^(Action|Assertion) (passed|failed)/.test(i.name));
    const distinct = name === 'passing distinct actions';
    const expected = distinct ? (mode === 'always-on' ? 2 : 0) : passing ? {'only-on-failure': 0, 'on-expect': 2, 'always-on': 5}[mode] : 1;
    const actionCount = stepImages.filter(image => image.name.startsWith('Action ')).length;
    // Fixed synthetic scenario and bounded counts only, never attachment names or pixels.
    assert.equal(stepImages.length, expected, `Screenshot fixture ${mode} ${area} ${annotated} case ${names.indexOf(name) + 1}: expected ${expected}; action ${actionCount}; assertion ${stepImages.length - actionCount}`);
    assert.equal(images.filter(i => i.name === 'screenshot').length, passing ? 0 : 1);
    assert.equal(images.length, expected + Number(!passing) + Number(collection));
    for (const image of images) {
      const bytes = readFileSync(join(directory, image.source));
      const sha = createHash('sha1').update(bytes).digest('hex');
      assert.deepEqual(readFileSync(join(root, 'html/data', sha + '.png')), bytes);
      const png = PNG.sync.read(bytes);
      const manual = image.name === 'manual PNG', native = image.name === 'screenshot';
      const scale = manual || native ? 2 : 1;
      const baseHeight = (!manual && area === 'full-page' ? (collection ? 800 : 816) : 180) * scale;
      assert.equal(png.width, 320 * scale);
      if (annotated && !passing && !manual && !native) assert.ok(png.height > baseHeight);
      else assert.equal(png.height, baseHeight);
      if (image.name.startsWith('Assertion')) assert.ok(image.parents.includes(collection ? 'Verify collection' : 'Verify order'));
      if (image.name.startsWith('Action')) {
        const parents = image.parents.at(-1) === image.name ? image.parents.slice(0, -1) : image.parents;
        const businessSteps = distinct ? ['Edit order'] : passing ? ['Open order'] : ['Manage orders', 'Open pending order'];
        assert.deepEqual(parents, businessSteps);
      }
      if (annotated && image.name.startsWith('Action failed')) {
        const offset = (png.width * 35 + 25) * 4;
        assert.deepEqual([...png.data.subarray(offset, offset + 3)], [197, 22, 36], 'the failed click outlines its button');
      }
      if (annotated && collection && image.name.startsWith('Assertion')) {
        const y = (area === 'full-page' ? 420 : 40) + 4 + 65;
        const pixel = (x, y) => [...png.data.subarray((png.width * y + x) * 4, (png.width * y + x) * 4 + 3)];
        for (let i = 0; i < 10; i++) assert.deepEqual(pixel(36 + i * 20, y + 9), [197, 22, 36], 'outline ends at the frame clip');
        assert.deepEqual(pixel(236, y + 9), [0, 0, 255], 'eleventh visible item has no outline');
      }
    }
  }
});

test('Off annotates an independent derivative without overwriting the native failure image', t => {
  const {roots} = fixture(t), root = roots.projectRoot, examples = join(roots.packageRoot, 'examples');
  linkExampleDependencies(root, roots.packageRoot);
  cpSync(join(examples, 'src'), join(root, 'src'), {recursive:true});
  writeFileSync(join(root,'before.cjs'), `const fs=require('node:fs');
    module.exports=class {
      onTestEnd(_,result) {
        const image=result.attachments.find(a=>a.name==='screenshot');
        fs.copyFileSync(image.path,'original.png');
      }
    };`);
  writeFileSync(join(root,'playwright.config.ts'), `export default {
    retries:0,workers:1,metadata:{screenshots:{mode:'only-on-failure',area:'viewport',annotated:true}},
    use:{screenshot:'only-on-failure',viewport:{width:400,height:200}},
    reporter:[['./before.cjs'],['./src/utils/ScreenshotReporter.ts'],['json',{outputFile:'result.json'}]]
  };`);
  writeFileSync(join(root,'native.spec.ts'), `import {test,expect} from '@playwright/test';
    test('expected native failure',async({page})=>{
      await page.setContent('<button>Order 127</button>');
      expect(2).toBe(3);
    });`);
  const run = spawnSync(process.execPath,[join(examples,'node_modules/@playwright/test/cli.js'),'test'], {
    cwd:root,encoding:'utf8',timeout:45000,env:{...process.env,DATA_SENSITIVITY:'off'}
  });
  assert.equal(run.status,1,run.stderr);
  const result = JSON.parse(readFileSync(join(root,'result.json'))).suites[0].specs[0].tests[0].results[0];
  assert.equal(result.status,'failed');
  const native=result.attachments.find(a=>a.name==='screenshot');
  const derivative=result.attachments.find(a=>a.name==='End of test · annotated derivative');
  assert.equal(derivative.path,native.path.replace(/\.png$/,'-caption.png'));
  const original=readFileSync(native.path), copy=readFileSync(derivative.path);
  assert.deepEqual(original,readFileSync(join(root,'original.png')));
  assert.ok(copy.readUInt32BE(20)>original.readUInt32BE(20));
  const {PNG}=createRequire(join(examples,'package.json'))('pngjs');
  const pixels=PNG.sync.read(original).data;
  assert.deepEqual(PNG.sync.read(copy).data.subarray(0,pixels.length),pixels);
});
