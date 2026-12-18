import test from 'node:test';
import assert from 'node:assert/strict';
import {captureJiraExecution, jiraCasesToSource, checkJiraSourceRevisions} from '../scripts/lib/integrations/jira-source.mjs';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {executeMain} from '../scripts/execute-test.mjs';
import {readFrozen} from '../scripts/lib/execute/storage.mjs';
import {executeApi, executionFixture} from './fixtures/execute.mjs';

const client = {configuration: {siteUrl: 'https://example.atlassian.net', project: 'DEMO', testManagement: {provider: 'xray'}}, projectIdentity: async () => ({id: '10', key: 'DEMO', name: 'Demo'}), issue: async key => ({id: '1', key, fields: {summary: 'Save names', description: 'Names are preserved', updated: '2026-10-01T00:00:00Z', issuelinks: []}})};
const native = () => ({id: 'DEMO-42', nativeId: '1042', provider: 'xray', siteUrl: client.configuration.siteUrl, project: 'DEMO', title: 'Save a name', revision: '2026-10-01T00:00:00Z', fingerprint: 'a'.repeat(64), description: 'Names allow spaces.', preconditions: [{id: 'DEMO-12', text: 'An active account exists.'}], steps: [{id: 'step-a', action: 'Save the name', data: 'Full name: Sample User', expected: 'The name appears.'}], externalReferences: [{system: 'xray', id: 'https://example.atlassian.net/browse/DEMO-42'}]});
test('native Jira cases retain opaque identities, setup, data and expected results in the shared execution source', async () => {
  const management = {provider: 'xray', capabilities: {remoteCases: true}, storyCases: async () => [native()]};
  const source = await captureJiraExecution(client, management, {kind: 'story', id: 'DEMO-1'});
  assert.equal(source.scope.siteUrl, client.configuration.siteUrl); assert.equal(source.scope.selection.id, 'DEMO-1');
  assert.equal(source.cases[0].id, 'DEMO-42'); assert.equal(source.cases[0].revision, native().revision); assert.equal(source.cases[0].nativeFingerprint, native().fingerprint);
  assert(source.scenarios[0].steps.some(step => step.action.includes('active account'))); assert(source.scenarios[0].steps.some(step => step.action.includes('Full name')));
  assert.deepEqual(source.scenarios[0].steps.at(-1).expected, ['The name appears.']);
  assert.equal(source.scenarios[0].caseId, 'DEMO-42'); assert.equal(source.organizationUrl, undefined); assert.equal(source.cases[0].rev, undefined);
});
test('neutral source identities cannot collide between Jira sites or plugins', () => {
  const a = jiraCasesToSource([native()], {siteUrl: client.configuration.siteUrl, project: 'DEMO', testManagement: 'xray', selection: {kind: 'case', id: 'DEMO-42'}});
  const b = jiraCasesToSource([{...native(), siteUrl: 'https://example-other.atlassian.net'}], {siteUrl: 'https://example-other.atlassian.net', project: 'DEMO', testManagement: 'xray', selection: {kind: 'case', id: 'DEMO-42'}});
  assert.notEqual(a.id, b.id); assert.notEqual(a.scenarios[0].id, b.scenarios[0].id);
});
test('Jira freshness compares native content as well as updated revision; unavailable reads fail closed', async () => {
  const management = {provider: 'xray', capabilities: {remoteCases: true}, storyCases: async () => [native()], readCase: async () => native()};
  const source = await captureJiraExecution(client, management, {kind: 'story', id: 'DEMO-1'});
  assert.deepEqual(await checkJiraSourceRevisions(source, management, client), []);
  management.readCase = async () => ({...native(), fingerprint: 'b'.repeat(64)});
  assert.equal((await checkJiraSourceRevisions(source, management, client))[0].caseId, 'DEMO-42');
  management.readCase = async () => {throw Error('permission-denied');};
  await assert.rejects(checkJiraSourceRevisions(source, management, client), /permission-denied/);
});
test('no-plugin selection points to local case execution and never invokes a native test API', async () => {
  await assert.rejects(captureJiraExecution(client, {capabilities: {remoteCases: false}}, {kind: 'story', id: 'DEMO-1'}), /local/);
});

for (const provider of ['xray', 'zephyr-scale']) test(provider + ' refresh keeps only unchanged refinements and frozen replay never opens a tracker', async t => {
  const f = await executionFixture(t), group = provider === 'xray' ? 'DEMO-10' : 'DEMO-R10';
  const key = n => provider === 'xray' ? 'DEMO-' + n : 'DEMO-T' + n;
  const item = n => ({...native(), provider, nativeId: String(n), id: key(n), preconditions: [], title: 'Read status ' + n,
    description: '', steps: [{id: 'native-' + n, action: 'Read status', expected: 'Status is 200'}], externalReferences: []});
  let cases = [item(1), item(2), item(3)], reads = 0;
  const management = {provider, capabilities: {remoteCases: true}, groupCases: async selection => {
    assert.deepEqual(selection, {kind: provider === 'xray' ? 'test-set' : 'cycle', id: group});
    reads++; return structuredClone(cases);
  }};
  const sourceClient = {...client, configuration: {...client.configuration, testManagement: {provider}}};
  const prepare = () => executeMain(f.roots, ['prepare', 'suite', group, '--provider', 'jira'], {client: sourceClient, management});
  const first = await prepare();
  assert.deepEqual(first.changes.added, cases.map(row => row.id));
  const draft = JSON.parse(readFileSync(first.refinement));
  const configured = f.apiStep();
  for (const scenario of draft.scenarios) {
    const step = scenario.steps[0];
    for (const field of ['family', 'target', 'capability', 'readOnlyContract', 'operation']) step[field] = configured[field];
    step.expectations[0].conditions[0] = {...step.expectations[0].conditions[0], predicate: 'equals', expected: {source: 'source-text', value: 200}};
    step.checkProvenance = [{...configured.checkProvenance[0], key: step.expectations[0].key}];
  }
  writeFileSync(first.refinement, JSON.stringify(draft));
  await executeMain(f.roots, ['freeze', first.executionId]);
  cases = [item(4), item(1), {...item(2), revision: 'new'}];
  const next = await prepare();
  assert.deepEqual(next.changes, {added: [key(4)], updated: [key(2)], removed: [key(3)], reused: 1});
  assert.deepEqual(next.reusedRefinement, [draft.scenarios[0].id]);
  assert.deepEqual(JSON.parse(readFileSync(next.refinement)).scenarios[1], draft.scenarios[0]);
  writeFileSync(join(f.projectRoot, '.harness/integrations.json'), 'invalid and unused');
  const replay = (id, which = 'jira') => executeMain(f.roots, ['prepare', 'suite', id, '--provider', which, '--from-snapshot', first.executionId], {fetchImpl: () => assert.fail('unexpected tracker call')});
  await assert.rejects(replay('other'), /selection/);
  await assert.rejects(replay(group, 'ado'), /selection/);
  const frozen = await replay(group);
  assert.notEqual(frozen.executionId, first.executionId);
  assert.deepEqual(readFrozen(f.roots, frozen.executionId).source, readFrozen(f.roots, first.executionId).source);
  assert.equal((await executeApi({...f, executionId: frozen.executionId})).result.status, 'PASS');
  assert.equal((await executeMain(f.roots, ['report', frozen.executionId])).defects, 0);
  cases = [item(1), item(2), item(3)];
  const restored = await prepare();
  assert.equal(restored.parentExecutionId, next.executionId);
  assert.deepEqual(restored.reusedRefinement, [draft.scenarios[0].id]);
  assert.equal(reads, 3);
});

test('native capture rejects a different case, missing steps and duplicate step identities', async () => {
  const capture = value => captureJiraExecution(client, {provider: 'xray', capabilities: {remoteCases: true}, readCase: async () => value}, {kind: 'case', id: native().id});
  await assert.rejects(capture({...native(), id: 'DEMO-43'}), /selected ID/);
  await assert.rejects(capture({...native(), steps: []}));
  await assert.rejects(capture({...native(), steps: [...native().steps, ...native().steps]}), /duplicate native/);
});

test('approval freshness requires the captured project, plugin, membership and exact native identities', async () => {
  const management = {provider: 'xray', capabilities: {remoteCases: true}, groupCases: async () => [native()], readCase: async () => native()};
  const source = await captureJiraExecution(client, management, {kind: 'suite', id: 'DEMO-1'});
  await assert.rejects(checkJiraSourceRevisions(source, management, {...client, projectIdentity: async () => ({key: 'DEMO', id: '11'})}), /project/);
  await assert.rejects(checkJiraSourceRevisions(source, {...management, groupCases: async () => []}, client), /membership/);
  await assert.rejects(checkJiraSourceRevisions(source, {...management, readCase: async () => ({...native(), nativeId: '999'})}, client), /destination/);
  management.readCase = async () => {const item = native(); item.steps[0].id = 'other'; return item;};
  assert.equal((await checkJiraSourceRevisions(source, management, client)).length, 1);
});
