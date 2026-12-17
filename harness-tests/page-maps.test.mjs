import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture} from './fixtures/sequential.mjs';
import {fakeNative} from './fixtures/fake-native.mjs';
import {createRun, defineOperation} from '../scripts/lib/execution-core/index.mjs';
import {runBrowserScenario} from '../scripts/lib/browser/index.mjs';
import {pageMapRowCells} from '../scripts/lib/page-map-markdown.mjs';
import {beginGeneration, createGenerationHandoff, generationStatus, recordGenerationReview, registerCandidate, sourceExpectations} from '../scripts/lib/generation/index.mjs';
import {verifyGeneration} from '../scripts/lib/generation/verify.mjs';
import {plannedRepair} from './fixtures/generation-report.mjs';
import {linkExampleDependencies} from './fixtures/example-dependencies.mjs';

const operation = defineOperation({id: 'orders', family: 'browser', target: 'ui', capability: 'browserReads',
  source: {kind: 'inline', reference: 'orders-fixture', version: '1'}, definition: {intent: 'Read the Orders heading'}});
const locator = selector => ({page: 'orders', kind: 'locator', name: 'Orders heading', selector, strategy: 'id'});
const mapPath = '.harness/knowledge/ui/orders.md';
const put = (root, path, content) => {
  const file = join(root, path);
  mkdirSync(dirname(file), {recursive: true});
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

function additionalRun(f, id, scenarioId = 'case') {
  return {...f, run: createRun({...f.run.inputs, id, scenarios: [{...f.run.inputs.scenarios[0], id: scenarioId}]}),
    roots: {...f.roots, runRoot: join(f.roots.projectRoot, '.harness/runs', id)}};
}

async function observe(f, pageMap, extra = [], pageMapRepair) {
  let evidenceId;
  const result = await runBrowserScenario(f.run, f.roots, {target: 'ui', nativeSession: fakeNative().factory}, browser =>
    browser.attempt({operation, invocationId: 'orders'}, async context => {
      await context.native(['tab-list']);
      context.rememberSensitive('synthetic-private-selector-value');
      assert.throws(() => context.evidence('observation', {pageMap: locator('#synthetic-private-selector-value')}), /Sensitive content/);
      evidenceId = await context.evidence('observation', {...(pageMapRepair ? {pageMapRepair} : {}), pageMap});
      for (const other of extra) await context.evidence('observation', {...(pageMapRepair ? {pageMapRepair} : {}), pageMap: other});
      context.assertion({id: 'visible', status: 'PASS', reliable: true, evidenceIds: [evidenceId]});
    }));
  assert.equal(result.status, 'PASS');
  const runRoot = relative(f.roots.projectRoot, f.roots.runRoot).replaceAll('\\', '/');
  const snapshot = runRoot + '/inputs.json';
  put(f.roots.projectRoot, snapshot, f.run);
  return {execution: {snapshot, runRoot}, evidenceId};
}

function command(f, action, ...args) {
  const result = spawnSync(process.execPath, [join(f.roots.packageRoot, 'scripts/generate-tests.mjs'), action, '--project-root', f.roots.projectRoot, ...args], {encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function prepare(f, id, execution, accepted) {
  const source = {version: 1, id, title: 'Orders', scenarios: [{id: 'case', title: 'Orders', steps: [{action: 'Open orders', expected: ['Orders heading is visible']}]}]};
  const key = sourceExpectations(source)[0].key;
  put(f.roots.projectRoot, 'source.json', source);
  put(f.roots.projectRoot, '.harness/state/prepare.json', {executions: [execution], source: 'source.json', author: 'automation-agent',
    bindings: [{key, runId: f.run.id, scenarioId: 'case', expectationId: 'visible'}], uiReview: {accepted}});
  const prepared = command(f, 'prepare', '--input', '.harness/state/prepare.json');
  return {prepared, key};
}

function stageResult(f, execution) {
  put(f.roots.projectRoot, '.harness/state/exploration.json', {executions: [execution]});
  return command(f, 'ui-candidates', '--input', '.harness/state/exploration.json');
}

const stage = (f, execution) => stageResult(f, execution).candidates;

test('scoped role and exact label survive review and reuse alongside all five historic strategies', async t => {
  const f = await fixture(t, [{operation, phase: 'EXERCISE', checks: [{id: 'visible'}]}], {browser: true});
  const root = f.roots.projectRoot;
  const legacy = [
    ['Orders heading', '#orders-heading', 'id'],
    ['Order number', '[name="order"]', 'name'],
    ['Country', '[data-qa="country"]', 'test attribute'],
    ['Summary', './/section[@class="summary"]/output', 'relative XPath'],
    ['Invoice', 'a[href="/invoice"]', 'relative CSS']
  ];
  const previous = legacy.map(row => '| ' + row.join(' | ') + ' | 2026-09-01 |').join('\n');
  put(root, mapPath, '# Page: orders\n\n## Elements\n| Element | Selector | Strategy | Verified |\n|---|---|---|---|\n' + previous + '\n');
  const rows = [...legacy,
    ['Dialog save (en)', "page.getByRole('dialog', {name: 'Edit order', exact: true}).getByRole('button', {name: 'Save', exact: true})", 'role'],
    ['Delivery address (fr)', "page.locator('#delivery').getByLabel('Adresse', {exact: true})", 'label']
  ];
  const facts = rows.map(([name, selector, strategy]) => ({...locator(selector), name, strategy}));
  const page = () => readFileSync(join(root, mapPath), 'utf8');
  const first = await observe(f, facts[0], [...facts.slice(1), {...facts[0], strategy: 'unknown'}]);
  const {candidates, rejected} = stageResult(f, first.execution);
  assert.equal(rejected, 1);
  assert.deepEqual(candidates.map(row => row.fact), facts);
  assert(!page().includes('getByRole'));
  prepare(f, 'orders-scoped', first.execution, candidates.map(row => row.id));
  const reviewed = page();
  assert(reviewed.includes(previous));
  const saved = reviewed.split(/\r?\n/).map(pageMapRowCells).filter(row => row.length === 4 && row[3].match(/^\d{4}-/));
  assert.deepEqual(saved.map(row => row.slice(0, 3)), rows);
  const next = additionalRun(f, 'orders-reuse');
  const reused = saved.map(([name, selector, strategy]) => ({...locator(selector), name, strategy}));
  const second = await observe(next, reused[0], reused.slice(1));
  const accepted = stage(next, second.execution).map(row => row.id);
  assert.equal(accepted.length, rows.length);
  assert.deepEqual(prepare(next, 'orders-again', second.execution, accepted).prepared.pageMaps, [mapPath]);
  assert.equal(page(), reviewed);
});

test('exploration stages browser evidence, prepare promotes reviewed facts, and a second suite can reuse the map', async t => {
  const f = await fixture(t, [{operation, phase: 'EXERCISE', checks: [{id: 'visible'}]}], {browser: true});
  const root = f.roots.projectRoot;
  const {execution} = await observe(f, locator('#orders-heading'), [{page: 'orders', kind: 'search', name: 'Order number', value: 'Exact search across accessible pages'},
    {page: 'orders', kind: 'text', name: 'Account banner', value: 'customer@example.com'},
    ...Array.from({length: 49}, (_, index) => ({page: 'ignored', kind: 'note', name: 'Unreviewed finding ' + index, value: 'Do not promote'}))]);
  const {candidates: staged, rejected} = stageResult(f, execution);
  assert.equal(staged.length, 51);
  assert.equal(rejected, 1);
  assert.match(staged[0].path, /^\.harness\/knowledge-candidates\/ui\//);
  assert(!existsSync(join(root, mapPath)));
  const first = prepare(f, 'orders-first', execution, staged.filter(row => row.fact.page === 'orders').map(row => row.id));
  assert.deepEqual(first.prepared.pageMaps, [mapPath]);
  const prior = readFileSync(join(root, mapPath), 'utf8');
  const selector = /\| Orders heading \| ([^|]+?) \| id/.exec(prior)[1];
  assert.match(prior, /Exact search across accessible pages/);
  const secondRun = additionalRun(f, 'orders-second-exploration');
  const second = await observe(secondRun, locator(selector),
    [{page: 'orders', kind: 'entry', name: 'Orders route', value: '/orders'}]);
  const secondPrepared = prepare(secondRun, 'orders-second', second.execution, stage(secondRun, second.execution).map(row => row.id));
  assert.deepEqual(secondPrepared.prepared.pageMaps, [mapPath]);
  const merged = readFileSync(join(root, mapPath), 'utf8');
  assert.equal(merged.match(/#orders-heading/g).length, 1);
  assert.match(merged, /Orders route \| \/orders/);
  assert(!existsSync(join(root, '.harness/knowledge/ui/ignored.md')));
});

test('overlapping suites preserve reviewed facts on the same page', async t => {
  const f = await fixture(t, [{operation, phase: 'EXERCISE', checks: [{id: 'visible'}]}], {browser: true});
  const root = f.roots.projectRoot;
  const secondFact = {page: 'orders', kind: 'entry', name: 'Orders route', value: '/orders'};
  const {execution} = await observe(f, locator('#orders-heading'), [secondFact]);
  const assessed = {run: f.run, roots: f.roots, observations: JSON.parse(readFileSync(join(f.roots.runRoot, 'observations.json'), 'utf8'))};
  const candidates = stage(f, execution);
  await Promise.all(candidates.map(({id}, index) => {
    const source = {version: 1, id: 'overlap-' + index, title: 'Orders', scenarios: [{id: 'case', title: 'Orders', steps: [{action: 'Open orders', expected: ['Orders heading is visible']}]}]};
    const bindings = [{key: sourceExpectations(source)[0].key, runId: f.run.id, scenarioId: 'case', expectationId: 'visible'}];
    return beginGeneration(f.roots, createGenerationHandoff(source, [assessed], bindings), 'fixture-author', undefined,
      {uiReview: {accepted: [id]}, executions: [assessed]});
  }));
  const merged = readFileSync(join(root, mapPath), 'utf8');
  assert.match(merged, /#orders-heading/);
  assert.match(merged, /Orders route \| \/orders/);
});

test('only a reviewed repair with two native greens publishes drift, with replay and exact snapshot checks', {timeout: 90000}, async t => {
  const f = await fixture(t, [{operation, phase: 'EXERCISE', checks: [{id: 'visible'}]}], {browser: true});
  const root = f.roots.projectRoot, id = 'orders-repair', spec = 'tests/OrdersTests.spec.ts';
  const name = 'Element [heading] | title';
  const initial = await observe(f, {...locator('#orders-heading'), name});
  const accepted = stage(f, initial.execution).map(row => row.id);
  const first = prepare(f, 'orders-failed-repair', initial.execution, accepted);
  const page = () => readFileSync(join(root, mapPath), 'utf8');
  put(root, mapPath, page() + '\n## Consumer notes\n\nPreserve this.\n');
  const before = page();
  linkExampleDependencies(root, f.roots.packageRoot, ['@playwright/test', 'playwright', 'playwright-core']);
  put(root, 'package.json', {type: 'module'});
  put(root, 'playwright.config.mjs', "export default {testDir: './tests', projects: [{name: 'native'}]};");
  const writeSpec = (selector, expected) => put(root, spec, `import {test, expect} from '@playwright/test';
    test('reads orders', async () => {
      const headingBySelector = {${JSON.stringify(selector)}: 'Orders'};
      await expect(headingBySelector[${JSON.stringify(selector)}]).toBe(${JSON.stringify(expected)});
    });`);
  const candidateInput = key => ({config: 'playwright.config.mjs', tests: [{scenarioId: 'case', spec, project: 'native', titlePath: ['reads orders'],
    mapping: [{step: 1, actions: [], expectations: [{key, validations: ['OrdersPage.verifyHeading']}]}]}]});
  const review = async (id, candidate) => {
    put(root, '.harness/state/review.md', 'Synthetic review of the locator and its scoped assertion.');
    await recordGenerationReview(f.roots, id, {revision: candidate.revision, reviewer: 'fixture-reviewer',
      verdict: 'APPROVE', findings: [], artifact: '.harness/state/review.md'});
  };
  const failedId = 'orders-failed-repair', failedInput = candidateInput(first.key);
  writeSpec('#orders-heading', 'Orders');
  await registerCandidate(f.roots, failedId, failedInput);
  const replacement = additionalRun(f, 'replacement');
  const change = {oldSelector: '#orders-heading', cause: 'The heading ID changed.'};
  const observed = await observe(replacement, {...locator('#orders-title'), name}, [], change);
  const repair = await plannedRepair(f.roots, failedId,
    {...failedInput, repair: 'script-defect', uiRepairs: [{sourceScenarioId: 'case', ...observed}]}, {cases: ['case']});
  const unsafe = structuredClone(repair);
  unsafe.uiRepairs[0].cause = 'synthetic-private-selector-value';
  await assert.rejects(registerCandidate(f.roots, failedId, unsafe), /sanitized browser evidence/);
  const otherCase = additionalRun(f, 'different-case-run', 'different-case');
  const unrelated = await observe(otherCase, {...locator('#orders-title'), name}, [], change);
  await assert.rejects(registerCandidate(f.roots, failedId, {...repair, uiRepairs: [{...repair.uiRepairs[0], ...unrelated}]}), /sanitized browser evidence/);
  writeSpec('#orders-title', 'Wrong text');
  await review(failedId, await registerCandidate(f.roots, failedId, repair));
  assert.equal((await verifyGeneration(f.roots, failedId)).status, 'FAIL');
  assert.equal(page(), before);
  const input = candidateInput(prepare(f, id, initial.execution, accepted).key);
  writeSpec('#orders-heading', 'Orders');
  await registerCandidate(f.roots, id, input);
  let lastPreimage;
  const selectors = ['#orders-heading', '#orders-title', '#orders-label', '#orders-name'];
  for (let step = 1; step < selectors.length; step++) {
    // Older consumer maps may use a literal display name instead of entities.
    if (step === 3) put(root, mapPath, page().replace(/^## Drift ledger(?=\r?$)/m, '## Drift  ledger <!-- Keep this heading -->  ')
      .replaceAll('Element &#91;heading&#93; &#124; title', name.replace('|', '\\|')));
    lastPreimage = page();
    const successor = additionalRun(f, 'verified-repair-' + step);
    const change = {oldSelector: selectors[step - 1], cause: 'The heading ID changed.'};
    const extra = step === 1 ? [{...locator('#orders-secondary'), name: 'Secondary heading'}] : [];
    const evidence = await observe(successor, {...locator(selectors[step]), name}, extra, change);
    const artifacts = JSON.parse(readFileSync(join(successor.roots.runRoot, 'observations.json'), 'utf8')).evidence;
    const artifact = artifacts.find(row => row.id === evidence.evidenceId);
    const uiRepairs = artifacts.filter(row => row.kind === 'observation' && JSON.parse(readFileSync(join(successor.roots.runRoot, row.path), 'utf8')).pageMapRepair)
      .map((row, index) => ({sourceScenarioId: 'case', evidenceId: row.id,
        execution: index && process.platform === 'win32'
          ? {snapshot: evidence.execution.snapshot.toUpperCase(), runRoot: evidence.execution.runRoot.toUpperCase()} : evidence.execution}));
    assert.equal(uiRepairs.length, 1 + extra.length);
    const path = join(successor.roots.runRoot, artifact.path), original = readFileSync(path);
    writeSpec(selectors[step], 'Orders');
    const candidate = await registerCandidate(f.roots, id,
      await plannedRepair(f.roots, id, {...input, repair: 'script-defect', uiRepairs}, {cases: ['case']}));
    if (step === 1) {
      writeFileSync(path, 'altered evidence');
      await assert.rejects(review(id, candidate), /integrity mismatch/);
      writeFileSync(path, original);
    }
    await review(id, candidate);
    const firstGreen = await verifyGeneration(f.roots, id);
    assert.equal(firstGreen.status, 'PASS', JSON.stringify(firstGreen));
    assert.equal(page(), lastPreimage);
    const secondGreen = await verifyGeneration(f.roots, id);
    assert.equal(secondGreen.status, 'PASS', JSON.stringify(secondGreen));
    assert.deepEqual(secondGreen.pageMaps, {status: 'SAVED', paths: [mapPath]});
  }
  assert.match(page(), /Element &#91;heading&#93; &#124; title \| #orders-name \| id/);
  assert.match(page(), /#orders-label \| #orders-name \| The heading ID changed/);
  assert.match(page(), /Secondary heading \| #orders-heading \| #orders-secondary/);
  assert.equal(page().match(/^## Drift[ \t]+ledger(?:[ \t]+<!--.*?-->)?[ \t]*\r?$/gm).length, 1);
  assert.match(page(), /<!-- Keep this heading -->/);
  assert.match(page(), /Preserve this/);
  const finalMap = page();
  assert.deepEqual(command(f, 'page-maps', '--id', id), {status: 'SAVED', paths: [mapPath]});
  assert.equal(page(), finalMap);
  // Replay from the exact preimage also models a stop before publication.
  put(root, mapPath, lastPreimage);
  assert.equal((await generationStatus(f.roots, id)).status, 'PAGE_MAPS_PENDING');
  const storage = pathToFileURL(join(f.roots.packageRoot, 'scripts/lib/generation/storage.mjs')).href;
  const stopped = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import {transaction} from ${JSON.stringify(storage)};
    await transaction(JSON.parse(process.argv[1]), process.argv[2], () => process.exit(72));
  `, JSON.stringify(f.roots), id]);
  assert.equal(stopped.status, 72);
  const lock = join(root, '.harness/state/generation', id, 'write.lock');
  const abandoned = readFileSync(lock, 'utf8');
  const pending = await generationStatus(f.roots, id);
  assert.equal(readFileSync(lock, 'utf8'), abandoned);
  assert.equal(pending.status, 'PAGE_MAPS_PENDING');
  assert.equal(pending.greens, 2);
  const {transaction} = await import(storage);
  await transaction(f.roots, id, () => assert.rejects(generationStatus(f.roots, id), {code: 'EEXIST'}));
  assert.deepEqual(command(f, 'page-maps', '--id', id), {status: 'SAVED', paths: [mapPath]});
  assert.equal(page(), finalMap);
  const status = await generationStatus(f.roots, id);
  assert.equal(status.status, 'READY');
  assert.equal(status.rounds, 3);
  const metrics = spawnSync(process.execPath, [join(f.roots.packageRoot, 'scripts/harness-metrics.mjs'), '--project-root', root, '--json'], {encoding: 'utf8'});
  assert.deepEqual(JSON.parse(metrics.stdout).drift.flagged, [{page: 'orders', element: name, entries: 3}]);
  put(root, '.harness/knowledge/prerequisites.md', 'An unrelated edit.');
  assert.equal((await generationStatus(f.roots, id)).status, 'NEEDS_REVIEW');
});
