import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures/sequential.mjs';
import {fakeNative} from './fixtures/fake-native.mjs';
import {createRun, defineOperation} from '../scripts/lib/execution-core/index.mjs';
import {runBrowserScenario} from '../scripts/lib/browser/index.mjs';
import {beginGeneration, createGenerationHandoff, generationStatus, recordGenerationReview, registerCandidate, sourceExpectations} from '../scripts/lib/generation/index.mjs';
import {verifyGeneration} from '../scripts/lib/generation/verify.mjs';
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

async function observe(f, pageMap, extra = [], pageMapRepair) {
  let evidenceId;
  const result = await runBrowserScenario(f.run, f.roots, {target: 'ui', nativeSession: fakeNative().factory}, browser =>
    browser.attempt({operation, invocationId: 'orders'}, async context => {
      await context.native(['tab-list']);
      context.rememberSensitive('synthetic-private-selector-value');
      assert.throws(() => context.evidence('observation', {pageMap: locator('#synthetic-private-selector-value')}), /Sensitive content/);
      evidenceId = await context.evidence('observation', {...(pageMapRepair ? {pageMapRepair} : {}), pageMap});
      for (const other of extra) await context.evidence('observation', {pageMap: other});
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

function stage(f, execution) {
  put(f.roots.projectRoot, '.harness/state/exploration.json', {executions: [execution]});
  return command(f, 'ui-candidates', '--input', '.harness/state/exploration.json').candidates;
}

test('exploration stages browser evidence, prepare promotes reviewed facts, and a second suite can reuse the map', async t => {
  const f = await fixture(t, [{operation, phase: 'EXERCISE', checks: [{id: 'visible'}]}], {browser: true});
  const root = f.roots.projectRoot;
  const {execution} = await observe(f, locator('#orders-heading'), [{page: 'orders', kind: 'search', name: 'Order number', value: 'Exact search across accessible pages'},
    ...Array.from({length: 49}, (_, index) => ({page: 'ignored', kind: 'note', name: 'Unreviewed finding ' + index, value: 'Do not promote'}))]);
  const staged = stage(f, execution);
  assert.equal(staged.length, 51);
  assert.match(staged[0].path, /^\.harness\/knowledge-candidates\/ui\//);
  assert(!existsSync(join(root, mapPath)));
  for (const id of ['orders-first', 'orders-second']) {
    if (id === 'orders-second') {
      const prior = readFileSync(join(root, mapPath), 'utf8');
      assert.match(prior, /#orders-heading/);
      assert.match(prior, /Exact search across accessible pages/);
    }
    const {prepared} = prepare(f, id, execution, staged.filter(row => row.fact.page === 'orders').map(row => row.id));
    assert.deepEqual(prepared.pageMaps, [mapPath]);
  }
  assert.equal(readFileSync(join(root, mapPath), 'utf8').match(/#orders-heading/g).length, 1);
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
  const name = 'Orders [heading]';
  const initial = await observe(f, {...locator('#orders-heading'), name});
  const {key} = prepare(f, id, initial.execution, stage(f, initial.execution).map(row => row.id));
  const page = () => readFileSync(join(root, mapPath), 'utf8');
  const olderRows = `| 2026-01-01 | ${name} | #first | #second | First change |\n| 2026-01-02 | ${name} | #second | #orders-heading | Second change |`;
  put(root, mapPath, page().replace(/(\| Date \| Element[^\n]*\n[^\n]*\n)/, '$1' + olderRows + '\n') + '\n## Consumer notes\n\nPreserve this.\n');
  const before = page();
  linkExampleDependencies(root, f.roots.packageRoot, ['@playwright/test', 'playwright', 'playwright-core']);
  put(root, 'package.json', {type: 'module'});
  put(root, 'playwright.config.mjs', "export default {testDir: './tests', projects: [{name: 'native'}]};");
  const writeSpec = (selector, expected) => put(root, spec, `import {test, expect} from '@playwright/test';
    test('reads orders', async () => {
      const headingBySelector = {'#orders-title': 'Orders'};
      await expect(headingBySelector[${JSON.stringify(selector)}]).toBe(${JSON.stringify(expected)});
    });`);
  const input = {config: 'playwright.config.mjs', tests: [{scenarioId: 'case', spec, project: 'native', titlePath: ['reads orders'],
    mapping: [{step: 1, actions: [], expectations: [{key, validations: ['OrdersPage.verifyHeading']}]}]}]};
  const review = async candidate => {
    put(root, '.harness/state/review.md', 'Synthetic review of the locator and its scoped assertion.');
    await recordGenerationReview(f.roots, id, {revision: candidate.revision, reviewer: 'fixture-reviewer',
      verdict: 'APPROVE', findings: [], artifact: '.harness/state/review.md'});
  };
  writeSpec('#orders-heading', 'Orders');
  await registerCandidate(f.roots, id, input);
  const replacement = {...f, run: createRun({...f.run.inputs, id: 'replacement'}),
    roots: {...f.roots, runRoot: join(root, '.harness/runs/replacement')}};
  const change = {oldSelector: '#orders-heading', cause: 'The heading ID changed.'};
  const observed = await observe(replacement, {...locator('#orders-title'), name}, [], change);
  const repair = {...input, repair: 'script-defect', uiRepairs: [{sourceScenarioId: 'case', ...observed,
    ...change}]};
  const unsafe = structuredClone(repair);
  unsafe.uiRepairs[0].cause = 'synthetic-private-selector-value';
  await assert.rejects(registerCandidate(f.roots, id, unsafe), /sanitized browser evidence/);
  const otherCase = {...replacement, run: createRun({...f.run.inputs, id: 'different-case-run',
    scenarios: [{...f.run.inputs.scenarios[0], id: 'different-case'}]}),
    roots: {...f.roots, runRoot: join(root, '.harness/runs/different-case')}};
  const unrelated = await observe(otherCase, {...locator('#orders-title'), name}, [], change);
  await assert.rejects(registerCandidate(f.roots, id, {...repair, uiRepairs: [{...repair.uiRepairs[0], ...unrelated}]}), /sanitized browser evidence/);
  writeSpec('#orders-title', 'Wrong text');
  await review(await registerCandidate(f.roots, id, repair));
  assert.equal((await verifyGeneration(f.roots, id)).status, 'FAIL');
  assert.equal(page(), before);
  writeSpec('#orders-title', 'Orders');
  await review(await registerCandidate(f.roots, id, repair));
  const first = await verifyGeneration(f.roots, id);
  assert.equal(first.status, 'PASS', JSON.stringify(first) + (first.status !== 'PASS' && first.receipt ? readFileSync(join(root, first.receipt.path), 'utf8') : ''));
  assert.equal(page(), before);
  const second = await verifyGeneration(f.roots, id);
  assert.equal(second.status, 'PASS', JSON.stringify(second));
  assert.deepEqual(second.pageMaps, {status: 'SAVED', paths: [mapPath]});
  assert.match(page(), /Orders &#91;heading&#93; \| #orders-title \| id/);
  assert.match(page(), /#orders-heading \| #orders-title \| The heading ID changed/);
  assert.match(page(), /Preserve this/);
  const finalMap = page();
  assert.deepEqual(command(f, 'page-maps', '--id', id), {status: 'SAVED', paths: [mapPath]});
  assert.equal(page(), finalMap);
  // Replay from the exact preimage also models a stop before publication.
  put(root, mapPath, before);
  assert.equal((await generationStatus(f.roots, id)).status, 'PAGE_MAPS_PENDING');
  assert.deepEqual(command(f, 'page-maps', '--id', id), {status: 'SAVED', paths: [mapPath]});
  assert.equal(page(), finalMap);
  const status = await generationStatus(f.roots, id);
  assert.equal(status.status, 'READY');
  assert.equal(status.rounds, 2);
  const metrics = spawnSync(process.execPath, [join(f.roots.packageRoot, 'scripts/harness-metrics.mjs'), '--project-root', root, '--json'], {encoding: 'utf8'});
  assert.deepEqual(JSON.parse(metrics.stdout).drift.flagged, [{page: 'orders', element: name, entries: 3}]);
  put(root, '.harness/knowledge/prerequisites.md', 'An unrelated edit.');
  assert.equal((await generationStatus(f.roots, id)).status, 'NEEDS_REVIEW');
});
