import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {deflateSync} from 'node:zlib';
import {fixture} from './fixtures/execution-core.mjs';
import {adoFixture} from './fixtures/ado.mjs';
import {executionFixture, executeApi} from './fixtures/execute.mjs';
import {adoRequestFingerprint, createAdoClient} from '../scripts/lib/integrations/ado-client.mjs';
import {fingerprint} from '../scripts/lib/execution-core/data.mjs';
import {ownedFile, writeJson} from '../scripts/lib/execute/storage.mjs';
import {prepareBugReport, readBugReport, editBugReport, discoverBugReport, previewBugReport, compactBugPreview, approveBugReport, fileBugReport, reconcileBugReport, annotateBugReport, reviewBugAnnotation, bugReportFromExecution} from '../scripts/lib/bug-report/index.mjs';
import {collectExecution, deliverableDefects} from '../scripts/lib/execute/report.mjs';

const input = () => ({version: 1, description: 'The status API returned 500 for an existing record.', source: {content: 'Existing records must return status 200.', expected: 'Status 200'},
  draft: {title: 'Existing record status request returns 500', description: 'The reported request fails.', prerequisites: ['An existing record'], steps: ['Request the record status'], expected: 'Status 200', actual: 'Status 500', fields: {}},
  confirmation: {user: 'confirmed', agent: 'not-run'}, evidence: []});
const writes = ado => ado.state.requests.filter(r => r.method !== 'GET' && !['wit/wiql', 'wit/workitemsbatch'].includes(r.path) && !r.query.includes('validateOnly=true'));
const deps = (ado, roots) => ({client: createAdoClient({configuration: ado.config, roots, resolveCredential: () => ado.credential, fetchImpl: ado.fetchImpl}), inventory: async () => [{pid: process.pid, identity: '1'}]});
function image(width, height) {
  const crc = bytes => {let value = 0xffffffff; for (const byte of bytes) {value ^= byte; for (let bit = 0; bit < 8; bit++) value = value >>> 1 ^ (value & 1 ? 0xedb88320 : 0);} return (value ^ 0xffffffff) >>> 0;};
  const chunk = (kind, bytes) => {const name = Buffer.from(kind), out = Buffer.alloc(bytes.length + 12); out.writeUInt32BE(bytes.length); name.copy(out, 4); bytes.copy(out, 8); out.writeUInt32BE(crc(Buffer.concat([name, bytes])), bytes.length + 8); return out;};
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.alloc((width * 3 + 1) * height))), chunk('IEND', Buffer.alloc(0))]);
}

test('reported issue starts without a run or credentials, keeps intake immutable and preserves revisions', t => {
  const {roots} = fixture(t), state = prepareBugReport(roots, 'bug-one', input());
  assert.equal(state.confirmation.agent, 'not-run'); assert.equal(state.intake.description, input().description);
  const edited = editBugReport(roots, 'bug-one', {head: state.head, draft: {actual: 'Status 500 and an empty response'}});
  assert.equal(edited.intake.description, state.intake.description); assert.equal(edited.draft.actual, 'Status 500 and an empty response'); assert.notEqual(edited.head, state.head);
  assert.throws(() => editBugReport(roots, 'bug-one', {head: state.head, draft: {title: 'Stale edit'}}), /changed|stale/i);
  assert.throws(() => editBugReport(roots, 'bug-one', {head: edited.head, intake: {description: 'rewrite evidence'}}), /unsupported|editable|input/i);
});
test('missing story/expectations leaves a useful provisional draft with explicit gaps', async t => {
  const {roots} = fixture(t), state = prepareBugReport(roots, 'bug-gap', {version: 1, description: 'Something failed'});
  assert.equal(state.confirmation.agent, 'not-run'); assert(readBugReport(roots, 'bug-gap').draft.title);
  const preview = await previewBugReport(roots, 'bug-gap'); assert.equal(preview.ready, false); assert(preview.problems.length); assert.equal(preview.destination, null);
});
test('exact approval files an API-only issue once and a lost ID requires a validated user mapping', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots);
  prepareBugReport(roots, 'bug-api', input()); const preview = await previewBugReport(roots, 'bug-api', dependencies);
  assert.equal(preview.ready, true); assert.equal(writes(ado).length, 0); assert.equal(preview.bugs[0].attachments.length, 0);
  approveBugReport(roots, 'bug-api', preview.hash);
  ado.state.afterBugCreate = ({res}) => res.destroy();
  const lost = (await fileBugReport(roots, 'bug-api', preview.hash, dependencies)).bugs[0]; assert.equal(lost.state, 'UNCERTAIN'); assert.equal(lost.id, null);
  ado.state.afterBugCreate = null;
  assert.equal((await fileBugReport(roots, 'bug-api', preview.hash, dependencies)).bugs[0].state, 'UNCERTAIN');
  ado.state.fault = ({path, send}) => {if (path === 'wit/wiql') {send({workItems: [{id: 800}]}); return true;}};
  const unresolved = await reconcileBugReport(roots, 'bug-api', undefined, dependencies);
  assert.equal(unresolved.bugs[0].state, 'UNCERTAIN'); assert.equal(unresolved.candidateSearch.candidates[0].id, 800);
  const {fingerprint, requestFingerprint} = lost;
  const wrong = await reconcileBugReport(roots, 'bug-api', {fingerprint, requestFingerprint, adoId: 200}, dependencies);
  assert.equal(wrong.bugs[0].state, 'UNCERTAIN'); assert.equal(wrong.bugs[0].id, null);
  const matched = await reconcileBugReport(roots, 'bug-api', {fingerprint, requestFingerprint, adoId: 800}, dependencies);
  assert.deepEqual(matched.bugs[0].confirmation, {source: 'user', adoId: 800, requestFingerprint});
  assert.equal(writes(ado).length, 1, 'Reconciliation itself performs no remote writes.');
  const done = await fileBugReport(roots, 'bug-api', preview.hash, dependencies); assert.equal(done.bugs[0].state, 'COMPLETED');
  await fileBugReport(roots, 'bug-api', preview.hash, dependencies); assert.equal(writes(ado).filter(r => r.path === 'wit/workitems/$bug').length, 1);
  assert.equal(readBugReport(roots, 'bug-api').confirmation.agent, 'not-run');
});
test('editing the reviewed draft invalidates approval before any external write', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), state = prepareBugReport(roots, 'bug-edit', input());
  const preview = await previewBugReport(roots, 'bug-edit', dependencies); approveBugReport(roots, 'bug-edit', preview.hash);
  editBugReport(roots, 'bug-edit', {head: state.head, draft: {title: 'A corrected report title'}});
  await assert.rejects(fileBugReport(roots, 'bug-edit', preview.hash, dependencies), /approv|preview|changed/i); assert.equal(writes(ado).length, 0);
});
test('eligible logs retain original bytes and hash; changed artifacts cannot be filed', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), raw = input();
  writeFileSync(join(roots.projectRoot, 'selected-log.txt'), 'sanitized status=500');
  raw.evidence = [{path: 'selected-log.txt', kind: 'log', sanitized: true, verification: {privacy: true, relevance: true}, origin: 'user', context: 'Status request on synthetic QA build'}];
  prepareBugReport(roots, 'bug-log', raw); const preview = await previewBugReport(roots, 'bug-log', dependencies); assert(preview.ready); approveBugReport(roots, 'bug-log', preview.hash);
  const record = readBugReport(roots, 'bug-log').evidence[0]; assert.equal(readFileSync(join(roots.projectRoot, record.path), 'utf8'), 'sanitized status=500');
  writeFileSync(join(roots.projectRoot, record.path), 'changed');
  await assert.rejects(fileBugReport(roots, 'bug-log', preview.hash, dependencies), /evidence|artifact|changed/i); assert.equal(writes(ado).length, 0);
});
test('a missing custom mandatory field appears in the review table and cannot be guessed', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots);
  ado.state.fault = ({path, send}) => {if (path === 'wit/workitemtypes/bug/fields') {send({value: [{referenceName: 'System.Title', type: 'string'}, {referenceName: 'System.Tags', type: 'string'}, {referenceName: 'System.Description', type: 'html'}, {referenceName: 'Custom.Component', name: 'Affected component', type: 'string', alwaysRequired: true, allowedValues: ['API', 'Portal']}]}); return true;}};
  const state = prepareBugReport(roots, 'bug-custom', input()), missing = await previewBugReport(roots, 'bug-custom', dependencies);
  assert.equal(missing.ready, false); assert(missing.fieldReview.some(item => item.field === 'Custom.Component' && item.required)); assert.equal(writes(ado).length, 0);
  editBugReport(roots, 'bug-custom', {head: state.head, draft: {fields: {'Custom.Component': 'API'}}});
  const ready = await previewBugReport(roots, 'bug-custom', dependencies); assert.equal(ready.ready, true); assert.equal(ready.bugs[0].fields['Custom.Component'], 'API'); assert(!Object.hasOwn(ready.bugs[0].fields, 'Microsoft.VSTS.Common.Severity'));
});
test('changed project rules invalidate the approved plan before writes', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots); prepareBugReport(roots, 'bug-schema', input());
  const preview = await previewBugReport(roots, 'bug-schema', dependencies); approveBugReport(roots, 'bug-schema', preview.hash);
  ado.config.bugs = {tags: ['changed-project-default']};
  await assert.rejects(fileBugReport(roots, 'bug-schema', preview.hash, deps(ado, roots)), /preview changed/i); assert.equal(writes(ado).length, 0);
});
test('explicit assignee overrides defaults and an optional default can be omitted', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), raw = input(); ado.config.bugs = {assignedTo: 'configured@example.test', fields: {'Microsoft.VSTS.Common.Priority': 3}};
  raw.draft.fields = {'System.AssignedTo': 'selected@example.test'}; raw.draft.omitFields = ['Microsoft.VSTS.Common.Priority']; prepareBugReport(roots, 'bug-defaults', raw);
  const preview = await previewBugReport(roots, 'bug-defaults', deps(ado, roots)); assert(preview.ready); assert.equal(preview.bugs[0].fields['System.AssignedTo'], 'selected@example.test'); assert(!Object.hasOwn(preview.bugs[0].fields, 'Microsoft.VSTS.Common.Priority'));
});
test('untagged bug discovery reads summaries first and only an explicit approved reference skips creation', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots);
  ado.state.items.set(701, {id: 701, rev: 1, fields: {'System.TeamProject': 'demo', 'System.WorkItemType': 'Bug', 'System.Title': 'Read endpoint unavailable', 'System.State': 'Closed', 'Microsoft.VSTS.TCM.ReproSteps': '<p>The record status API returns 500.</p>'}, relations: []});
  ado.state.fault = ({path, body, url, send}) => {
    if (path !== 'wit/wiql') return;
    assert.match(body.query, /\[Microsoft\.VSTS\.TCM\.ReproSteps\] CONTAINS WORDS 'status API'/);
    assert.equal(url.searchParams.get('$top'), '13'); send({workItems: [{id: 701}]}); return true;
  };
  const state = prepareBugReport(roots, 'bug-reference', input());
  const found = await discoverBugReport(roots, 'bug-reference', {queries: [['status API']]}, dependencies);
  assert.deepEqual(found.candidates, [{id: 701, title: 'Read endpoint unavailable', state: 'Closed'}]);
  assert(!ado.state.requests.findLast(row => row.path === 'wit/workitemsbatch').body.fields.includes('Microsoft.VSTS.TCM.ReproSteps'));
  assert(!ado.state.requests.some(row => row.path.startsWith('wit/fields/') || row.path.endsWith('/states')));
  const details = await discoverBugReport(roots, 'bug-reference', {ids: [701]}, dependencies);
  assert.equal(details.candidates[0].content['Microsoft.VSTS.TCM.ReproSteps'], 'The record status API returns 500.');
  assert.equal(writes(ado).length, 0);
  editBugReport(roots, 'bug-reference', {head: state.head, referenceId: 701});
  const preview = await previewBugReport(roots, 'bug-reference', dependencies); approveBugReport(roots, 'bug-reference', preview.hash);
  assert.equal((await fileBugReport(roots, 'bug-reference', preview.hash, dependencies)).bugs[0].state, 'REFERENCED');
  assert.equal(writes(ado).length, 0);
  for (const reportId of ['bug-original', 'bug-second']) {
    prepareBugReport(roots, reportId, input()); const next = await previewBugReport(roots, reportId, dependencies); approveBugReport(roots, reportId, next.hash);
    const compact = compactBugPreview(next), saved = JSON.parse(readFileSync(compact.previewFile, 'utf8'));
    assert.equal(compact.hash, saved.hash); assert.equal(compact.bugs[0].request, undefined); assert(saved.bugs[0].request.body.length > 0);
    assert.equal((await fileBugReport(roots, reportId, next.hash, dependencies)).bugs[0].state, 'COMPLETED');
  }
  assert.equal(writes(ado).filter(item => item.path === 'wit/workitems/$bug').length, 2, 'An approved new bug is never automatically replaced by an exact match.');
});
test('server readback mismatch cannot become a completed bug delivery', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots); prepareBugReport(roots, 'bug-readback', input()); const preview = await previewBugReport(roots, 'bug-readback', dependencies); approveBugReport(roots, 'bug-readback', preview.hash);
  ado.state.afterBugCreate = ({item}) => {item.fields['System.Title'] = 'Unexpectedly transformed title';};
  await assert.rejects(fileBugReport(roots, 'bug-readback', preview.hash, dependencies), /approved value at readback/i); assert.equal(ado.state.items.get(800).id, 800);
});
test('bug filing verifies insignificant paragraph spacing without filing twice', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), report = 'bug-paragraph';
  prepareBugReport(roots, report, input());
  const preview = await previewBugReport(roots, report, dependencies);
  approveBugReport(roots, report, preview.hash);
  ado.state.afterBugCreate = ({item}) => {
    const field = 'Microsoft.VSTS.TCM.ReproSteps';
    item.fields[field] = item.fields[field].replace(/(<p>User confirmation: [^<]*)<\/p>/, '$1 </p>');
  };
  const result = await fileBugReport(roots, report, preview.hash, dependencies);
  assert.equal(result.bugs[0].state, 'COMPLETED');
  assert.equal((await fileBugReport(roots, report, preview.hash, dependencies)).bugs[0].state, 'COMPLETED');
  assert.equal(writes(ado).filter(item => item.path === 'wit/workitems/$bug').length, 1);
});
test('an older approved bug resumes its attachment using the retained creation receipt', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), raw = input(), reportId = 'bug-legacy-receipt';
  writeFileSync(join(roots.projectRoot, 'proof.log'), 'Synthetic status failure.');
  raw.evidence = [{path: 'proof.log', kind: 'log', origin: 'user', sanitized: true, verification: {privacy: true, relevance: true}, context: 'Approved status response'}];
  const state = prepareBugReport(roots, reportId, raw);
  const {previewFile, hash: ignored, ...preview} = await previewBugReport(roots, reportId, dependencies);
  const {request, ...bug} = preview.bugs[0];
  const legacy = {...bug, fields: {...bug.fields, 'System.Tags': `${bug.fingerprint}; harness-filing-abcd1234`}, duplicates: {open: [], closed: []}};
  legacy.review = legacy.review.map(field => field.field === 'System.Tags' ? {...field, value: legacy.fields['System.Tags']} : field);
  const body = Object.entries(legacy.fields).map(([name, value]) => ({op: 'add', path: `/fields/${name}`, value}));
  const {executionId, revisions, skipped, destination} = preview;
  const bugs = [legacy], old = {...preview, bugs, planHash: fingerprint({executionId, revisions, skipped, bugs, destination})};
  const hash = fingerprint(old);
  writeJson(previewFile, {...old, hash});
  approveBugReport(roots, reportId, hash);
  const delivery = dependencies.client.delivery('bugs', true, state.intakeFingerprint);
  const created = await delivery.write('create-bug', request.route, body, {method: request.method, patch: true});
  writeJson(ownedFile(roots, reportId, 'delivery/bugs.json'), {version: 1, entries: [{fingerprint: bug.fingerprint, state: 'ATTACHMENTS_PENDING', planHash: fingerprint(legacy), bodyFingerprint: fingerprint(body), requestFingerprint: adoRequestFingerprint(request.route, request.method, body), receipt: delivery.receipt}]});
  delete ado.state.items.get(created.id).fields['System.Tags'];
  const recovered = (await reconcileBugReport(roots, reportId, undefined, dependencies)).bugs[0];
  assert.equal(recovered.id, created.id); assert.equal(recovered.writes[0].status, 'confirmed');
  assert.equal((await fileBugReport(roots, reportId, hash, dependencies)).bugs[0].state, 'COMPLETED');
  assert.equal(writes(ado).filter(item => item.path === 'wit/workitems/$bug').length, 1);
  assert.equal(ado.state.attachments.size, 1);
});
test('a changed selected story revision blocks approval dispatch', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), raw = input(); raw.source.storyId = 200; raw.source.revision = 1;
  prepareBugReport(roots, 'bug-story', raw); const preview = await previewBugReport(roots, 'bug-story', dependencies); assert(preview.ready); approveBugReport(roots, 'bug-story', preview.hash);
  ado.state.items.get(200).rev = 2; await assert.rejects(fileBugReport(roots, 'bug-story', preview.hash, dependencies), /story revision changed/i); assert.equal(writes(ado).length, 0);
});
test('selected story preserves configured story paths and the approved story relation', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), raw = input(); raw.source.storyId = 200; raw.source.revision = 1; ado.config.bugs = {pathsFrom: 'story', storyLink: true}; const dependencies = deps(ado, roots);
  prepareBugReport(roots, 'bug-story-link', raw); const preview = await previewBugReport(roots, 'bug-story-link', dependencies); assert.equal(preview.ready, true); approveBugReport(roots, 'bug-story-link', preview.hash);
  await fileBugReport(roots, 'bug-story-link', preview.hash, dependencies); assert(ado.state.items.get(800).relations.some(item => item.rel === 'System.LinkTypes.Related' && item.url.endsWith('/200')));
});
test('invalid first evidence intake can be corrected without losing the report identity', t => {
  const {roots} = fixture(t), raw = input(); raw.evidence = [{path: 'missing.png', kind: 'screenshot', origin: 'user'}];
  assert.throws(() => prepareBugReport(roots, 'bug-recover', raw)); raw.evidence = [];
  assert.equal(prepareBugReport(roots, 'bug-recover', raw).reportId, 'bug-recover');
});
test('corrupt raw-only screenshots never become eligible merely through reviewed flags', t => {
  const {roots} = fixture(t), raw = input(), bytes = Buffer.alloc(40); Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes); writeFileSync(join(roots.projectRoot, 'corrupt.png'), bytes);
  raw.evidence = [{path: 'corrupt.png', kind: 'screenshot', origin: 'user', sanitized: true, verification: {privacy: true, relevance: true}, context: 'Claims to show the bug'}];
  assert.throws(() => prepareBugReport(roots, 'bug-corrupt', raw), /PNG|image/i);
});
test('filing owns the same draft lock as edits throughout metadata reads and dispatch', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), state = prepareBugReport(roots, 'bug-race', input());
  const preview = await previewBugReport(roots, 'bug-race', dependencies); approveBugReport(roots, 'bug-race', preview.hash);
  let attempted = false; ado.state.fault = ({path}) => {if (!attempted && path.includes('workitemtypecategories')) {attempted = true; assert.throws(() => editBugReport(roots, 'bug-race', {head: state.head, draft: {title: 'Concurrent edit'}}), /BUSY/);}};
  await fileBugReport(roots, 'bug-race', preview.hash, dependencies); assert(attempted); assert.equal(ado.state.items.get(800).fields['System.Title'], input().draft.title);
});
test('a completed report cannot silently claim a newly edited draft was delivered', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), state = prepareBugReport(roots, 'bug-complete', input());
  const initial = await previewBugReport(roots, 'bug-complete', dependencies); approveBugReport(roots, 'bug-complete', initial.hash); await fileBugReport(roots, 'bug-complete', initial.hash, dependencies);
  editBugReport(roots, 'bug-complete', {head: state.head, draft: {title: 'New reviewed wording'}}); const edited = await previewBugReport(roots, 'bug-complete', dependencies); approveBugReport(roots, 'bug-complete', edited.hash);
  await assert.rejects(fileBugReport(roots, 'bug-complete', edited.hash, dependencies), /dispatched bug (content|plan) changed/i); assert.equal(ado.state.items.get(800).fields['System.Title'], input().draft.title); assert.equal(writes(ado).filter(item => item.path === 'wit/workitems/$bug').length, 1);
});
test('changing reviewed screenshots requires review of their numbered references', async t => {
  const {roots} = fixture(t), raw = input();
  writeFileSync(join(roots.projectRoot, 'first.png'), image(120, 80));
  writeFileSync(join(roots.projectRoot, 'second.png'), image(120, 90));
  raw.evidence = ['first.png', 'second.png'].map(path => ({path, kind: 'screenshot', origin: 'user', sanitized: true, verification: {privacy: true, relevance: true}, context: 'Reviewed status value'}));
  raw.draft.actual = 'Status 500 (image 1).';
  const state = prepareBugReport(roots, 'reorder', raw);
  const patch = {head: state.head, evidence: [...raw.evidence].reverse()};
  assert.throws(() => editBugReport(roots, 'reorder', patch), /resubmit draft\.actual/);
  const edited = editBugReport(roots, 'reorder', {...patch, draft: {actual: 'Status 500 (image 2).'}});
  assert.equal(edited.evidence[1].sha256, state.evidence[0].sha256);
  assert.equal(edited.draft.actual, 'Status 500 (image 2).');
  const annotated = await annotateBugReport(roots, 'reorder', {
    source: edited.evidence[1].path, output: '.harness/runs/reorder/annotated.png', summary: 'Wrong status',
    expected: edited.draft.expected, actual: edited.draft.actual, verification: {privacy: true, relevance: true},
    boxes: [{kind: 'defect', x: 0.1, y: 0.1, width: 0.5, height: 0.5}]
  }, {inventory: async () => [{pid: process.pid, identity: '1'}], render: async () => {throw Object.assign(new Error('Unavailable'), {code: 'RENDERER_UNAVAILABLE'});}});
  assert.equal(annotated.annotations.length, 1);
  const removed = editBugReport(roots, 'reorder', {head: annotated.head, evidence: [], draft: {actual: 'Status 500.'}});
  assert.deepEqual(removed.evidence, []);
  assert.deepEqual(removed.annotations, []);
  assert(removed.history.includes(annotated.head));
});

test('reviewed raw and annotated pair uses one bug and recovers a lost second attachment-link acknowledgement', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), raw = input(); writeFileSync(join(roots.projectRoot, 'raw.png'), image(120, 80));
  raw.draft.description = 'Invoice INV-42 shows a total $10 above the approved template.';
  raw.draft.steps = ['Open INV-42 in Invoice details — the Total row is visible.', 'Open the approved invoice template — the example Total row is visible.', 'Compare the two Total rows (image 1).'];
  raw.draft.expected = 'Invoice INV-42 shows $100.\nSource: #200, Invoice totals';
  raw.draft.actual = 'Invoice INV-42 shows the wrong total.\n- Invoice details shows $110 (image 1).\nThe displayed total is $10 above the approved template.';
  raw.draft.notes = '**Side-by-side comparison**\n\n| Record | Screen | API | Database |\n| --- | --- | --- | --- |\n| INV-42 | $110 | $110 | $100 |';
  raw.evidence = [{path: 'raw.png', kind: 'screenshot', origin: 'user', sanitized: true, verification: {privacy: true, relevance: true}, context: 'Synthetic comparison evidence reviewed against the reported total', caption: 'Approved template (left), Invoice details (right)'}];
  const initial = prepareBugReport(roots, 'bug-pair', raw), source = initial.evidence[0].path;
  const annotated = await annotateBugReport(roots, 'bug-pair', {source, output: '.harness/runs/bug-pair/annotated.png', summary: 'Wrong status', expected: raw.draft.expected, actual: raw.draft.actual, boxes: [{kind: 'defect', x: 0.1, y: 0.1, width: 0.5, height: 0.5}], verification: {privacy: true, relevance: true}}, {inventory: dependencies.inventory, render: async () => ({bytes: image(120, 160), sourceDimensions: {width: 120, height: 80}, dimensions: {width: 120, height: 160}, transform: {displayWidth: 120, displayHeight: 80, offsetX: 0, offsetY: 80}})});
  const pending = await previewBugReport(roots, 'bug-pair', dependencies); assert.equal(pending.ready, false);
  const record = annotated.annotations[0].record; reviewBugAnnotation(roots, 'bug-pair', {sourceSha256: record.sourceSha256, specificationFingerprint: record.specificationFingerprint, outputSha256: record.sha256, relevance: true, placement: true, privacy: true});
  const preview = await previewBugReport(roots, 'bug-pair', dependencies); assert(preview.ready); assert.equal(preview.bugs[0].attachments.length, 2); approveBugReport(roots, 'bug-pair', preview.hash);
  const fields = preview.bugs[0].fields, html = fields['System.Description'] ?? fields['Microsoft.VSTS.TCM.ReproSteps'];
  assert.match(html, /\(image 1\).*<h3>Pictures<\/h3>.*Image 1 – Approved template \(left\), Invoice details \(right\).*annotated-.*<h3>Technical details<\/h3>/s);
  assert.equal(html.match(/Image 1 –/g).length, 1);
  assert.match(html, /<tr><td>INV-42<\/td><td>\$110<\/td><td>\$110<\/td><td>\$100<\/td><\/tr>/);
  let links = 0; ado.state.fault = ({req, res, path, body}) => {if (req.method === 'PATCH' && path === 'wit/workitems/800' && ++links === 2) {const item = ado.state.items.get(800); item.relations.push(body[1].value); item.rev++; res.destroy(); return true;}};
  await assert.rejects(fileBugReport(roots, 'bug-pair', preview.hash, dependencies)); ado.state.fault = null;
  const done = await fileBugReport(roots, 'bug-pair', preview.hash, dependencies); assert.equal(done.bugs[0].state, 'COMPLETED'); assert.equal(ado.state.attachments.size, 2); assert.equal(ado.state.items.get(800).relations.filter(item => item.rel === 'AttachedFile').length, 2);
  const filed = ado.state.items.get(800).fields;
  assert.equal(filed['System.Description'] ?? filed['Microsoft.VSTS.TCM.ReproSteps'], html);
  assert.equal(writes(ado).filter(item => item.path === 'wit/workitems/$bug').length, 1);
});
test('a reviewed raw screenshot can be delivered directly and resumes a missing bug link without uploading twice', async t => {
  const ado = await adoFixture(t), {roots} = fixture(t), dependencies = deps(ado, roots), raw = input(); writeFileSync(join(roots.projectRoot, 'fallback.png'), image(120, 80));
  raw.evidence = [{path: 'fallback.png', kind: 'screenshot', origin: 'user', sanitized: true, verification: {privacy: true, relevance: true}, context: 'Synthetic image reviewed against this report'}];
  prepareBugReport(roots, 'bug-fallback', raw);
  const preview = await previewBugReport(roots, 'bug-fallback', dependencies); assert(preview.ready); assert.equal(preview.bugs[0].attachments.length, 1);
  approveBugReport(roots, 'bug-fallback', preview.hash);
  ado.state.fault = ({path, req, send}) => {if (req.method === 'PATCH' && path === 'wit/workitems/800') {send({}, 403); return true;}};
  await assert.rejects(fileBugReport(roots, 'bug-fallback', preview.hash, dependencies));
  ado.state.fault = undefined;
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await fileBugReport(roots, 'bug-fallback', preview.hash, dependencies)).bugs[0].state, 'COMPLETED');
  assert.equal(ado.state.attachments.size, 1);
  assert.equal(writes(ado).filter(row => row.path === 'wit/workitems/$bug').length, 1);
  assert.equal(ado.state.items.get(800).relations.filter(row => row.rel === 'AttachedFile').length, 1);
});
test('execution handoff retains its story for discovery, verified observations and case-path configuration', async t => {
  const ado = await adoFixture(t), execution = await executionFixture(t, {organizationUrl: ado.config.organizationUrl, storyId: 200, handler: (req, res) => {res.writeHead(500); res.end('{}');}}); execution.apiStep(); execution.freeze(); await executeApi(execution);
  const defect = deliverableDefects(collectExecution(execution.roots, execution.executionId)).defects[0]; ado.config.bugs = {pathsFrom: 'case'};
  const state = bugReportFromExecution(execution.roots, 'bug-execution', execution.executionId, defect.fingerprint), dependencies = deps(ado, execution.roots); assert.equal(state.intake.source.caseId, 101); assert.equal(state.confirmation.agent, 'reproduced');
  ado.state.items.get(200).fields['System.AreaPath'] = 'demo\\API';
  const discovery = await discoverBugReport(execution.roots, 'bug-execution', {queries: [['status']]}, dependencies);
  assert.equal(discovery.scope.areaPath, 'demo\\API');
  assert.equal(ado.state.requests.filter(request => request.path === 'wit/workitems/200').length, 1);
  const preview = await previewBugReport(execution.roots, 'bug-execution', dependencies); assert.equal(preview.ready, true); assert.equal(preview.bugs[0].fingerprint, defect.fingerprint);
  ado.state.items.get(101).rev = 2; const stale = await previewBugReport(execution.roots, 'bug-execution', dependencies); assert.equal(stale.ready, false); assert.match(stale.problems[0].message, /case revision changed/i); assert.equal(writes(ado).length, 0);
});
