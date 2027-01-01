import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestManagement} from '../scripts/lib/integrations/test-management.mjs';
import {createPluginClient, PluginError} from '../scripts/lib/integrations/plugin-client.mjs';
import {desiredCase} from '../scripts/lib/integrations/test-management-common.mjs';
import {xrayStepSettings, xrayIssueType, xrayMetadataList, xrayEditMetadata, zephyrRiskSchema} from './fixtures/native-case-fields.mjs';

const siteUrl = 'https://example.atlassian.net';
function jira(provider = 'xray') {
  return {configuration: {siteUrl, project: 'DEMO', timeoutMs: 1000, maxResponseBytes: 200000, testManagement: {provider, region: 'eu', ...(provider === 'zephyr-scale' ? {caseFieldSchema: zephyrRiskSchema(), caseFields: {Risk: 'High'}} : {})}},
    projectIdentity: async () => ({id: '10001', key: 'DEMO', name: 'Demo'}),
    list: async route => xrayMetadataList(route),
    issue: async key => ({id: key === 'DEMO-1' ? '10002' : '10003', key, fields: {project: {id: '10001', key: 'DEMO'}, issuetype: xrayIssueType, summary: 'Buy', labels: ['team'], updated: '2026-10-28T01:02:03.000Z'}})};
}
const nativeJira = key => ({key, project: {id: '10001', key: 'DEMO', self: siteUrl + '/rest/api/2/project/10001'}, issuetype: xrayIssueType});
const manual = {issueId: '10003', projectId: '10001', jira: nativeJira('DEMO-2'), lastModified: '2026-10-28T01:02:03.000Z', testType: {name: 'Manual'}, steps: [{id: 'step-a', action: 'Buy', data: 'quantity 2', result: 'Order created', attachments: [], customFields: []}], dataset: null, preconditions: {total: 0, results: []}};
const zproject = {id: 37, jiraProjectId: 10001, key: 'DEMO', enabled: true};
const zcase = {id: 25, key: 'DEMO-T25', name: 'Buy', objective: 'Business goal', precondition: 'Signed in', project: {id: 37}, priority: {id: 2}, status: {id: 1}, labels: ['team'], customFields: {Risk: 'High'}};
const zsteps = [{id: 10, inline: {description: 'Buy', testData: 'quantity 2', expectedResult: 'Order created', customFields: {}}, attachments: []}];

test('reviewed classification replacement removes only explicitly selected owned labels', () => {
  const desired = desiredCase({before: {labels: ['team', 'Functional', 'Negative']}, title: 'Buy', steps: [{action: 'Buy', expected: 'Order'}],
    marker: 'pom-harness-0123456789abcdef', removeLabels: ['Functional', 'Negative'], labels: ['Accessibility', 'Positive']});
  assert.deepEqual(desired.labels, ['team', 'Accessibility', 'Positive', 'pom-harness-0123456789abcdef']);
});

test('no-plugin mode advertises local cases and never resolves plugin secrets', () => {
  const adapter = createTestManagement({jira: jira('none'), resolveCredentials() {throw new Error('must stay lazy');}});
  assert.equal(adapter.provider, 'none'); assert.equal(adapter.capabilities.remoteCases, false); assert.equal(adapter.capabilities.remoteResults, false);
});

test('Xray reads preserve native IDs, separate data, ordered expectations and site-qualified identity', async () => {
  const adapter = createTestManagement({jira: jira(), transport: {query: async () => ({getTest: manual})}});
  const item = await adapter.readCase('DEMO-2');
  assert.equal(item.id, 'DEMO-2'); assert.equal(item.nativeId, '10003'); assert.equal(item.siteUrl, siteUrl);
  assert.deepEqual(item.steps, [{id: 'step-a', action: 'Buy', data: 'quantity 2', expected: 'Order created'}]);
  assert.deepEqual(item.externalReferences, [{system: 'xray', id: `${siteUrl}/browse/DEMO-2`}]);
  assert.match(item.fingerprint, /^[a-f0-9]{64}$/); assert.equal(item.revision, manual.lastModified);
});

test('Xray refuses the same numeric issue/project IDs from another native Jira site before reads or creation', async () => {
  const foreign = key => ({...nativeJira(key), project: {...nativeJira(key).project, self: 'https://example-other.atlassian.net/rest/api/2/project/10001'}});
  const client = jira(); client.read = async () => ({issueLinkTypes: [{id: '1', outward: 'tests', inward: 'is tested by'}]});
  const adapter = createTestManagement({jira: client, transport: {query: async query => query.includes('getTests(')
    ? {getTests: {start: 0, total: 1, results: [{issueId: '10003', jira: foreign('DEMO-2')}]}}
    : query.includes('getCoverableIssue')
    ? {getCoverableIssue: {issueId: '10002', jira: foreign('DEMO-1')}}
    : query.includes('getTestSet') ? {getTestSet: {issueId: '10003', jira: foreign('DEMO-2'), tests: {start: 0, total: 0, results: []}}}
      : {getTest: {...manual, jira: foreign('DEMO-2')}}}});
  await assert.rejects(adapter.readCase('DEMO-2'), /another Jira site/);
  await assert.rejects(adapter.groupCases({kind: 'test-set', id: 'DEMO-2'}), /another Jira site/);
  await assert.rejects(adapter.prepareCase({title: 'Buy', steps: [{action: 'Buy', expected: 'Order'}], storyKey: 'DEMO-1', marker: 'pom-harness-0123456789abcdef'}), /another Jira site/);
  await assert.rejects(adapter.prepareCase({title: 'Buy', steps: [{action: 'Buy', expected: 'Order'}], marker: 'pom-harness-0123456789abcdef'}), /selected source story/);
});

test('Xray rejects called tests or datasets instead of flattening their meaning', async () => {
  for (const raw of [{...manual, dataset: {id: 'dataset-1'}}, {...manual, steps: [{...manual.steps[0], callTestIssueId: '10009'}]}]) {
    const adapter = createTestManagement({jira: jira(), transport: {query: async () => ({getTest: raw})}});
    await assert.rejects(adapter.readCase('DEMO-2'), /unsupported|dataset|called/i);
  }
});

test('Xray does not treat omitted preconditions as an empty collection', async () => {
  const raw = {...manual}; delete raw.preconditions;
  await assert.rejects(createTestManagement({jira: jira(), transport: {query: async () => ({getTest: raw})}}).readCase('DEMO-2'), /preconditions are incomplete/);
});

test('Zephyr discovers an interrupted empty creation and proposes only its original missing steps/link', async () => {
  const marker = 'pom-harness-0123456789abcdef', current = {...zcase, labels: [marker]}, steps = [], links = [];
  const transport = {read: async route => route.endsWith('/attachments') ? {attachments: []} : route.startsWith('projects/') ? zproject : route.endsWith('/links') ? {issues: links} : current,
    list: async route => route.startsWith('testcases?') ? [current] : steps};
  const adapter = createTestManagement({jira: jira('zephyr-scale'), transport}), plan = await adapter.prepareCase({title: 'Buy', steps: [{action: 'Buy', expected: 'Order created'}], storyKey: 'DEMO-1', marker});
  assert.equal((await adapter.findCase(marker)).id, 'DEMO-T25');
  await assert.rejects(adapter.readCase('DEMO-T25'), /no executable/);
  const missing = await adapter.caseCompletion(plan, 'DEMO-T25');
  assert.deepEqual(missing.requests.map(item => item.operation), ['write-case-steps', 'link-case-story']);
  assert.equal(missing.requests[0].body.mode, 'OVERWRITE');
  steps.push({id: 1, inline: {description: null, testData: null, expectedResult: null}});
  assert.deepEqual(await adapter.caseCompletion(plan, 'DEMO-T25'), missing);
  steps[0].inline.testData = 'preserve';
  await assert.rejects(adapter.caseCompletion(plan, 'DEMO-T25'), /content|prefix/);
  steps.length = 0;
  steps.push({id: 10, inline: {description: 'Buy', testData: '', expectedResult: 'Order created'}});
  assert.deepEqual((await adapter.caseCompletion(plan, 'DEMO-T25')).requests.map(item => item.operation), ['link-case-story']);
  links.push({issueId: 10002}); assert.equal((await adapter.caseCompletion(plan, 'DEMO-T25')).complete, true);
  links.length = 0;
  const update = await adapter.prepareCase({before: await adapter.readCase('DEMO-T25'), title: 'Buy', steps: [{action: 'Buy', expected: 'Order created'}], storyKey: 'DEMO-1', marker});
  assert.deepEqual((await adapter.caseCompletion(update, 'DEMO-T25')).requests.map(item => item.operation), ['link-case-story']);
  steps[0].inline.expectedResult = 'Changed'; await assert.rejects(adapter.caseCompletion(plan, 'DEMO-T25'), /approved ordered prefix/);
});

test('Xray creation completion only proposes an absent approved story link', async () => {
  const marker = 'pom-harness-0123456789abcdef', client = jira(), item = await client.issue('DEMO-2');
  item.fields.labels = [marker]; item.fields.issuelinks = [];
  client.issue = async key => key === 'DEMO-1' ? {id: '10002', key, fields: {project: {id: '10001', key: 'DEMO'}}} : item;
  client.read = async route => route.endsWith('/editmeta') ? xrayEditMetadata() : route.startsWith('mypermissions?') ? {permissions: {LINK_ISSUES: {havePermission: true}, CREATE_ISSUES: {havePermission: true}, EDIT_ISSUES: {havePermission: true}}} : {issueLinkTypes: [{id: 'link-type', outward: 'tests', inward: 'is tested by'}]};
  client.search = async () => [{key: 'DEMO-2'}];
  const adapter = createTestManagement({jira: client, transport: {query: async query => query.includes('getProjectSettings') ? xrayStepSettings() : query.includes('getTests(') ? {getTests: {total: 1, start: 0, results: [{issueId: '10003', jira: nativeJira('DEMO-2')}]}} : query.includes('getCoverableIssue') ? {getCoverableIssue: {issueId: '10002', jira: nativeJira('DEMO-1')}} : {getTest: manual}}});
  const plan = await adapter.prepareCase({title: 'Buy', steps: [{action: 'Buy', data: 'quantity 2', expected: 'Order created'}], storyKey: 'DEMO-1', marker});
  assert.equal((await adapter.findCase(marker)).id, 'DEMO-2');
  assert.equal((await adapter.caseCompletion(plan, 'DEMO-2')).requests[0].operation, 'link-case-story');
  item.fields.issuelinks.push({id: '1', type: {id: 'link-type'}, outwardIssue: {key: 'DEMO-1'}});
  assert.equal((await adapter.caseCompletion(plan, 'DEMO-2')).complete, true);
  item.fields.issuelinks = [];
  const update = await adapter.prepareCase({before: await adapter.readCase('DEMO-2'), title: 'Buy', steps: [{action: 'Buy', data: 'quantity 2', expected: 'Order created'}], storyKey: 'DEMO-1', marker});
  assert.equal((await adapter.caseCompletion(update, 'DEMO-2')).requests[0].operation, 'link-case-story');
});

test('Zephyr update preserves metadata and custom fields while replacing ordered ordinary steps', async () => {
  const transport = {read: async route => route.endsWith('/attachments') ? {attachments: []} : route.startsWith('projects/') ? zproject : zcase,
    list: async route => zsteps};
  const adapter = createTestManagement({jira: jira('zephyr-scale'), transport});
  const before = await adapter.readCase('DEMO-T25');
  const plan = await adapter.prepareCase({before, title: 'Buy twice', steps: [{action: 'Buy again', expected: 'Two orders'}], marker: 'pom-harness-0123456789abcdef'});
  const metadata = plan.requests.find(request => request.route === 'testcases/DEMO-T25');
  assert.equal(metadata.method, 'PUT'); assert.equal(metadata.body.objective, 'Business goal'); assert.equal(metadata.body.precondition, 'Signed in');
  assert.deepEqual(metadata.body.customFields, {Risk: 'High'}); assert.deepEqual(metadata.body.priority, {id: 2}); assert.deepEqual(metadata.body.status, {id: 1});
  assert.deepEqual(plan.requests.find(request => request.route.endsWith('/teststeps')).body, {mode: 'OVERWRITE', items: [{inline: {description: 'Buy again', testData: '', expectedResult: 'Two orders'}}]});
});

test('Zephyr refuses step overwrites that would erase attachments or called tests', async () => {
  const adapter = createTestManagement({jira: jira('zephyr-scale'), transport: {read: async route => route.endsWith('/attachments') ? {attachments: []} : route.startsWith('projects/') ? zproject : zcase, list: async () => [{...zsteps[0], attachments: [{id: 1}]}]}});
  await assert.rejects(adapter.readCase('DEMO-T25'), /unsupported|attachment/i);
});

test('Zephyr metadata readback must preserve unrelated custom fields after a case edit', async () => {
  let current = structuredClone(zcase), currentSteps = structuredClone(zsteps);
  const transport = {read: async route => route.endsWith('/attachments') ? {attachments: []} : route.startsWith('projects/') ? zproject : structuredClone(current), list: async route => structuredClone(currentSteps)};
  const adapter = createTestManagement({jira: jira('zephyr-scale'), transport}), before = await adapter.readCase('DEMO-T25');
  const plan = await adapter.prepareCase({before, title: 'Buy twice', steps: [{action: 'Buy again', expected: 'Two orders'}], marker: 'pom-harness-0123456789abcdef'});
  current.name = 'Buy twice'; current.labels = plan.desired.labels;
  currentSteps = [{id: 22, inline: {description: 'Buy again', testData: '', expectedResult: 'Two orders', customFields: {}}}];
  await adapter.verifyCase(plan, 'DEMO-T25');
  current.customFields = {}; await assert.rejects(adapter.verifyCase(plan, 'DEMO-T25'), /metadata|custom|preserv/i);
});

test('plugin pagination follows server offsets and rejects an incomplete or repeated page', async () => {
  const offsets = [], responses = [];
  const transport = createPluginClient({jira: jira('zephyr-scale'), resolveCredentials: () => ({token: '<synthetic>'}), fetchImpl: async url => {
    const query = new URL(url).searchParams; offsets.push([query.get('startAt'), query.get('maxResults')]);
    return Response.json(responses.shift());
  }});
  const first = {startAt: 0, maxResults: 1, total: 2, isLast: false, values: [{id: 1}]};
  const second = {startAt: 1, maxResults: 1, total: 2, isLast: true, values: [{id: 2}]};
  const list = () => transport.list('testcases?projectKey=DEMO');
  responses.push(first, second);
  assert.deepEqual(await list(), [{id: 1}, {id: 2}]); assert.deepEqual(offsets, [['0', '100'], ['1', '1']]);
  responses.push({startAt: 0, maxResults: 1, next: null, values: []}); assert.deepEqual(await list(), []);
  for (const pages of [[{...first, isLast: true}], [{...first, total: 1}], [{...first, total: 3}, second],
    [first, {...second, values: [{id: 1, name: 'changed'}]}], [first, {...second, startAt: 2}]]) {
    responses.push(...pages); await assert.rejects(list(), /contradicts|total|duplicate|offset/);
  }
});

test('Zephyr native project identity cannot be mistaken for Jira project identity', async () => {
  const adapter = createTestManagement({jira: jira('zephyr-scale'), transport: {read: async () => ({id: 10001, jiraProjectId: 99, key: 'DEMO', enabled: true})}});
  await assert.rejects(adapter.readCase('DEMO-T25'), /project identity/);
});

test('plugin transport keeps tokens separate, rejects GraphQL errors, and never retries an uncertain create', async () => {
  let calls = 0; const addresses = [];
  const transport = createPluginClient({jira: jira(), resolveCredentials: () => ({clientId: '<synthetic>', clientSecret: '<synthetic>'}), fetchImpl: async (url, options) => {
    addresses.push(url); calls++;
    if (url.endsWith('/authenticate')) {
      assert.equal(options.headers.Authorization, undefined);
      assert.deepEqual(JSON.parse(options.body), {client_id: '<synthetic>', client_secret: '<synthetic>'});
      return Response.json('<synthetic-access>');
    }
    assert.equal(options.headers.Authorization, 'Bearer <synthetic-access>');
    if (options.body.includes('mutation')) throw new Error('response lost');
    return new Response(JSON.stringify({errors: [{message: 'secret must never escape'}], data: null}));
  }});
  await assert.rejects(transport.query('query { getTest(issueId:"10003") { issueId } }'), error => error instanceof PluginError && !error.message.includes('secret'));
  await assert.rejects(transport.request('graphql', {method: 'POST', execute: true, body: {query: 'mutation { createTest(jira:{}) { test { issueId } } }'}}), /transport-failure/);
  assert.equal(calls, 3); assert.ok(addresses.every(url => url.startsWith('https://xray.cloud.getxray.app/api/v2/')));
});

test('plugin transport refuses escaped destinations before resolving credentials', async () => {
  const transport = createPluginClient({jira: jira('zephyr-scale'), resolveCredentials() {throw new Error('must not resolve');}});
  await assert.rejects(transport.read('https://other.test/token'), /route|destination/i);
  await assert.rejects(transport.read('testcases/%2e%2e/%2e%2e/secrets'), /route|destination/i);
});

test('read-only Xray GraphQL honors bounded Retry-After while mutation rejection is never retried', async () => {
  let reads = 0, writes = 0;
  const transport = createPluginClient({jira: jira(), resolveCredentials: () => ({clientId: '<synthetic>', clientSecret: '<synthetic>'}), fetchImpl: async (url, options) => {
    if (url.endsWith('/authenticate')) return new Response(JSON.stringify('<synthetic-access>'));
    if (JSON.parse(options.body).query.startsWith('mutation')) {writes++; return new Response('{}', {status: 429, headers: {'retry-after': '0'}});}
    if (++reads === 1) return new Response('{}', {status: 429, headers: {'retry-after': '0'}});
    return new Response(JSON.stringify({data: {getTest: {issueId: '10003'}}}));
  }});
  assert.equal((await transport.query('query { getTest(issueId:"10003") { issueId } }')).getTest.issueId, '10003'); assert.equal(reads, 2);
  await assert.rejects(transport.request('graphql', {method: 'POST', execute: true, body: {query: 'mutation { createTest(jira:{}) { warnings } }'}}), /rate-limited/); assert.equal(writes, 1);
});

test('Zephyr Cloud uses embedded plan links, paged steps and unpaged attachment metadata before a case PUT', async () => {
  const client = jira('zephyr-scale'), current = structuredClone(zcase), requests = [];
  let failure, retries = 0;
  const transport = createPluginClient({jira: client, resolveCredentials: () => ({token: '<synthetic>'}), fetchImpl: async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer <synthetic>');
    const base = 'https://eu.api.zephyrscale.smartbear.com/v2/';
    assert.ok(url.startsWith(base)); const route = url.slice(base.length);
    requests.push([options.method, route]);
    if (route === 'projects/DEMO') return Response.json(zproject);
    if (route === 'testplans/DEMO-P1') return Response.json({id: 7, key: 'DEMO-P1', project: {id: 37}, links: {testCycles: [{testCycleId: 19}]}});
    if (route === 'testcycles/19') return Response.json({id: 19, key: 'DEMO-R1', project: {id: 37}});
    if (route === 'testexecutions?projectKey=DEMO&testCycle=DEMO-R1&onlyLastExecutions=true&startAt=0&maxResults=100') {
      return Response.json({startAt: 0, maxResults: 100, total: 1, values: [{id: 8, project: {id: 37}, testCycle: {id: 19}, testCase: {self: base + 'testcases/DEMO-T25/versions/1'}}]});
    }
    if (route === 'testcases/DEMO-T25') {
      if (options.method === 'GET') return Response.json(current);
      assert.equal(options.method, 'PUT'); Object.assign(current, JSON.parse(options.body)); return new Response(null, {status: 200});
    }
    if (route === 'testcases/DEMO-T25/teststeps?startAt=0&maxResults=100') return Response.json({startAt: 0, maxResults: 100, total: 1, values: zsteps});
    assert.equal(route, 'testcases/DEMO-T25/teststeps/10/attachments');
    if (!retries++) return new Response(null, {status: 429, headers: {'Retry-After': '0'}});
    return failure ?? Response.json({errorCode: 404, message: 'No attachment metadata was found for the given test case step.'}, {status: 404});
  }});
  const adapter = createTestManagement({jira: client, transport});
  const [before] = await adapter.groupCases({kind: 'plan', id: 'DEMO-P1'});
  assert.equal(before.id, zcase.key); assert.equal(retries, 2);
  const plan = await adapter.prepareCase({before, title: 'Revised', steps: before.steps, marker: 'pom-harness-0123456789abcdef'});
  assert.deepEqual(plan.requests.map(req => req.operation), ['update-case']);
  await adapter.writeCase(plan, {write: (op, route, body, options) => transport.request(route.slice('plugin/'.length), {...options, body, execute: true})});
  assert.equal((await adapter.verifyCase(plan, before.id)).title, 'Revised');
  for (const [status, body, error] of [[200, {attachments: [{id: 1, name: 'keep'}]}, /attachments/], [200, {values: []}, /attachments/],
    [404, {errorCode: 404, message: 'Step not found'}, /request-rejected/], [403, {}, /permission-denied/]]) {
    failure = Response.json(body, {status}); await assert.rejects(adapter.readCase(before.id), error);
  }
  assert.deepEqual(requests.filter(([method]) => method !== 'GET'), [['PUT', 'testcases/DEMO-T25']]);
});

test('plugin permission failures remain distinct and a throttled Zephyr write is never repeated', async () => {
  for (const provider of ['xray', 'zephyr-scale']) for (const status of [401, 403, 429]) {
    let attempts = 0;
    const transport = createPluginClient({jira: jira(provider), resolveCredentials: () => ({clientId: '<synthetic>', clientSecret: '<synthetic>', token: '<synthetic>'}), fetchImpl: async url => {
      if (url.endsWith('/authenticate')) return Response.json('<synthetic>');
      attempts++; return Response.json({message: 'sensitive'}, {status, headers: {'Retry-After': '0'}});
    }});
    const request = provider === 'xray' ? transport.query('query { getStatuses { name } }') : transport.request('testcases', {method: 'POST', execute: true, body: {projectKey: 'DEMO', name: 'Buy'}});
    await assert.rejects(request, e => e.status === status && !e.message.includes('sensitive'));
    assert.equal(attempts, provider === 'xray' && status === 429 ? 3 : 1);
  }
});

test('Xray pages bind each issue key to its original native ID and reject partial selection', async () => {
  const row = {issueId: '10003', jira: {key: 'DEMO-2'}}, first = {start: 0, total: 2, results: [row]};
  const select = (...pages) => createTestManagement({jira: jira(), transport: {query: async (query, variables) => {
    if (query.includes('getTest(')) return {getTest: manual};
    const tests = pages.shift(); assert.equal(variables.start, tests.start); assert.match(query, /warnings/);
    return {getCoverableIssue: {issueId: '10002', jira: nativeJira('DEMO-1'), tests}};
  }}}).storyCases('DEMO-1');
  assert.equal((await select({...first, total: 1}))[0].nativeId, '10003');
  await assert.rejects(select({...first, total: 1, warnings: ['partial']}), /incomplete/);
  await assert.rejects(select({...first, total: 1, results: [{...row, issueId: '999'}]}), /identity changed/);
  await assert.rejects(select(first, {start: 1, total: 1, results: []}), /incomplete/);
  await assert.rejects(select(first, {start: 1, total: 2, results: [{...row, jira: {key: 'DEMO-3'}}]}), /duplicate/);
});

test('Xray mutation acknowledgements require the selected field without warnings', async () => {
  let data;
  const transport = createPluginClient({jira: jira(), resolveCredentials: () => ({clientId: '<synthetic>', clientSecret: '<synthetic>'}),
    fetchImpl: async url => url.endsWith('/authenticate') ? Response.json('<synthetic>') : Response.json({data})});
  const write = () => transport.request('graphql', {method: 'POST', execute: true, body: {
    query: 'mutation { updateTestRunStep(testRunId:"run",stepId:"step",updateData:{status:"PASSED"}) { warnings } }'}});
  for (const partial of [{}, {updateTestRunStep: null}, {updateTestRunStep: {warnings: ['partial']}}]) {
    data = partial; await assert.rejects(write(), {code: 'graphql-incomplete'});
  }
  data = {updateTestRunStep: {warnings: []}}; assert.deepEqual(await write(), data);
});

test('tracker-ops reuses selected Xray and Zephyr readers without exposing raw case records',async () => {
  const {trackerOps} = await import('../scripts/lib/integrations/tracker-ops.mjs');
  for (const provider of ['xray','zephyr-scale']) {
    const client = jira(provider), id = provider === 'xray' ? 'DEMO-2' : 'DEMO-T25';
    const transport = {query:async () => ({getTest:manual}),list:async () => zsteps,
      read:async route => route.endsWith('/attachments') ? {attachments:[]} : route.startsWith('projects/') ? zproject : zcase};
    const management = createTestManagement({jira:client,transport});
    const result = await trackerOps({},'cases',{items:[id],steps:true},{client,management});
    assert.equal(result.provider,provider);
    assert.equal(result.rows[0].steps[0].expected,'Order created');
    assert.equal(result.rows[0].raw,undefined);
  }
});
