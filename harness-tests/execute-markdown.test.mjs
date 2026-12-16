import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {executeApi, executionFixture} from './fixtures/execute.mjs';
import {executeMain} from '../scripts/execute-test.mjs';
import {readFrozen} from '../scripts/lib/execute/storage.mjs';
import {renderDesign} from '../scripts/lib/test-case-design/review.mjs';
import {reviewRunFailures} from '../scripts/lib/bug-report/failures.mjs';

function table(id, results = ['Status is 200'], prerequisites = 'Local fixture running') {
  const row = {id, title: 'Observe ' + id, prerequisites, testData: 'Use env:FIXTURE_REF', testType: 'Functional', scenarioType: 'Positive',
    coverageReferences: [{requirementId: 'rule', label: 'Observation rule'}], steps: results.map(expected => ({action: 'Read observation', expected}))};
  return renderDesign({cases: [row], mappings: [{caseId: id, checks: [{step: 1}]}]}).details[0];
}

function bindApi(step, value) {
  const expectation = step.expectations[0];
  Object.assign(expectation.conditions[0], {predicate: 'equals', expected: {source: 'source-text', value}});
  Object.assign(step, {family: 'api', target: 'api', capability: 'reads', readOnlyContract: {reason: 'Fixture read'},
    operation: {request: {method: 'GET', path: '/status'}, checks: [{id: 'status', select: {from: 'status', path: []}, equals: value}], effects: {readOnlyContract: 'fixture-read'}},
    checkProvenance: [{check: 'status', key: expectation.key, condition: 1}]});
}

for (const format of ['md', 'json']) test(format + ' refresh reuses only compatible refinements and frozen replay needs no source or tracker', async t => {
  const f = await executionFixture(t), path = 'suite.' + format, file = join(f.projectRoot, path);
  const never = () => assert.fail('Unexpected tracker call');
  const run = (...args) => executeMain(f.roots, args, {fetchImpl: never});
  const prepare = (...args) => run('prepare', 'local', path, ...args);
  const item = (id, expected = 'Status is 200', prerequisites = 'Local fixture running') => format === 'md'
    ? table(id, [expected], prerequisites)
    : {id, title: 'Observe ' + id, steps: [
      {action: 'Preparation\nPrerequisites: ' + prerequisites + '\nTest data: Use env:FIXTURE_REF', expected: []},
      {action: 'Read observation', expected: [expected]}]};
  const write = (...scenarios) => writeFileSync(file, format === 'md' ? scenarios.join('\n\n')
    : JSON.stringify({version: 1, id: 'suite', title: 'Synthetic', scenarios}));
  writeFileSync(join(f.projectRoot, '.harness/integrations.json'), 'Invalid tracker configuration');
  const pass = item('A'), fail = item('B', 'Status is 201');
  write(pass, fail, item('C'));
  const first = await prepare('--environment', 'qa');
  assert.deepEqual(first.changes.added, ['A', 'B', 'C']);
  const draft = JSON.parse(readFileSync(first.refinement));
  for (const scenario of draft.scenarios) {
    const step = scenario.steps[1];
    step.sourceSteps = [1, 2];
    bindApi(step, scenario.id === 'B-r1' ? 201 : 200);
    scenario.steps = [step];
  }
  writeFileSync(first.refinement, JSON.stringify(draft));
  await run('freeze', first.executionId);
  const frozen = readFrozen(f.roots, first.executionId);
  for (const [scenarioIndex, expected] of ['PASS', 'FAIL'].entries()) {
    const execution = await executeApi({...f, executionId: first.executionId}, {scenarioIndex});
    assert.equal(execution.result.status, expected);
  }
  const report = await run('report', first.executionId);
  assert.equal(report.status, 'WRITTEN');
  assert.equal(report.defects, 1);
  assert.match(readFileSync(join(f.projectRoot, report.html), 'utf8'), /Observe B/);
  const failures = await reviewRunFailures(f.roots, {workflow: 'execute-test', executionId: first.executionId});
  assert(failures.findings.some(item => item.caseId === 'B' && item.evidence.length));
  await assert.rejects(run('publish-results', first.executionId), /no tracker destination/);
  write(item('D'), pass, item('B', 'Status is 201', 'Changed setup'));
  const refreshed = await prepare();
  assert.deepEqual(refreshed.changes, {added: ['D'], updated: ['B'], removed: ['C'], reused: 1});
  assert.deepEqual(refreshed.reusedRefinement, ['A-r1']);
  assert.deepEqual(JSON.parse(readFileSync(refreshed.refinement)).scenarios[1], draft.scenarios[0]);
  unlinkSync(file);
  await assert.rejects(prepare('--from-snapshot', first.executionId, '--selected', 'A'), /selection/);
  await assert.rejects(prepare('--from-snapshot', first.executionId, '--environment', 'other'), /environment/);
  const replay = await prepare('--from-snapshot', first.executionId);
  assert.notEqual(replay.executionId, first.executionId);
  assert.equal(replay.parentExecutionId, first.executionId);
  assert.deepEqual(readFrozen(f.roots, replay.executionId).freeze, frozen.freeze);
  assert.deepEqual(readFrozen(f.roots, replay.executionId).source.cases.map(row => row.id), ['A', 'B', 'C']);
  assert.equal((await executeApi({...f, executionId: replay.executionId})).result.status, 'PASS');
  assert.equal((await run('report', replay.executionId)).defects, 0);
  assert.equal((await run('report', first.executionId)).defects, 1);
  write(item('D'), pass, fail);
  const third = await prepare();
  assert.equal(third.parentExecutionId, refreshed.executionId);
  assert.deepEqual(third.changes, {added: [], updated: ['B'], removed: [], reused: 2});
  assert.deepEqual(third.reusedRefinement, ['A-r1']);
  assert.deepEqual(f.requests.map(r => r.path), ['/status', '/status', '/status']);
});

test('browser, database and mixed Markdown refinements freeze the same ordered source and every check', async t => {
  const f = await executionFixture(t, {browser: true});
  const project = f.read('.harness/project.json'), targets = f.read('.harness/targets.json');
  project.environments.qa.databaseTargets.push('db');
  targets.databases.db = {engine: 'sqlserver', connectionRef: 'env:FIXTURE_DATABASE', schema: 'dbo'};
  f.put('.harness/project.json', project); f.put('.harness/targets.json', targets);
  const browser = 'Heading is visible', db = 'One row returns 42', api = 'Status is 200';
  writeFileSync(join(f.projectRoot, 'mixed.md'), [table('UI', [browser]), table('DB', [db]), table('Mixed', [browser, api, db])].join('\n\n'));
  const prepared = await executeMain(f.roots, ['prepare', 'local', 'mixed.md']);
  const draft = JSON.parse(readFileSync(prepared.refinement));
  for (const scenario of draft.scenarios) {
    scenario.steps.shift();
    scenario.steps[0].sourceSteps.unshift(1);
    for (const step of scenario.steps) {
      const expectation = step.expectations[0], condition = expectation.conditions[0];
      step.capability = 'reads'; step.readOnlyContract = {reason: 'Local observation only'};
      if (condition.text === api) bindApi(step, 200);
      if (condition.text === db) {
        step.family = 'database'; step.target = 'db';
        Object.assign(condition, {predicate: 'equals', expected: {source: 'source-text', value: 42}});
        step.operation = {sql: 'SELECT 42 AS Observed', checks: [{id: 'value', select: {from: 'rows', path: [0, 'Observed']}, equals: 42}]};
        step.checkProvenance = [{check: 'value', key: expectation.key, condition: 1}];
      }
    }
  }
  writeFileSync(prepared.refinement, JSON.stringify(draft));
  const freeze = await executeMain(f.roots, ['freeze', prepared.executionId]);
  assert.deepEqual(freeze.readiness.missing, ['FIXTURE_DATABASE']);
  const frozen = readFrozen(f.roots, prepared.executionId).freeze;
  assert.deepEqual(frozen.scenarios.map(row => row.steps.map(step => step.family)), [['browser'], ['database'], ['browser', 'api', 'database']]);
  assert.deepEqual(frozen.scenarios[2].expectations.map(item => item.description), [browser, api, db]);
});
