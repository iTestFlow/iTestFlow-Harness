import {retainAssessment} from './fixtures/design-review.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fingerprint} from '../scripts/lib/execution-core/data.mjs';
import {adoDesignFixture} from './fixtures/test-case-design.mjs';
import {previewDesign, publishDesign, reconcileDesign} from '../scripts/lib/test-case-design/delivery.mjs';
import {readDesign, prepareDesign, saveDesign, assessDesign, compactDesignResult} from '../scripts/lib/test-case-design/index.mjs';
import {discoverDesignCases} from '../scripts/lib/test-case-design/sources.mjs';
import {parseStepsXml} from '../scripts/lib/integrations/ado-steps.mjs';

const fieldChoices = (caseId, fields) => ({version: 1, cases: [{caseId, fields}]});
const confirmation = (approval, adoId = 800) => ({approval, caseId: 'NEW-01', adoId});
const extraField = (f, referenceName, type = 'string', options = {}) => f.control.fields.push({referenceName, name: referenceName, type, readOnly: false, ...options});

test('Azure formatting changes preserve one batch approval, recovery and one coverage paragraph', async t => {
  const surrounding = '<pre><span title="literal </pre>"></span><p>Coverage reference: Story 200 — Keep this example. </p></pre>'
    + '<svg><![CDATA[</svg><p>Coverage reference: Story 200 — Keep this literal. </p>]]></svg><p>Keep this description.</p>';
  const otherCoverage = '<p>Coverage reference: Story 201 — Keep other coverage.</p>';
  const f = await adoDesignFixture(t, {}, {existingFields: {
    'System.Description': surrounding + '<p>Coverage reference: Story 200 — Outdated coverage. </p>' + otherCoverage
  }});
  f.control.normalizations['System.Description'] = html => html
    .replace(/<!-- \/?pom-harness:coverage:story-\d+ -->/g, '')
    .replace(/(<p>Coverage reference: Story 200 — [^<]*\.)<\/p>/g, '$1 </p>');
  f.control.normalizations['Microsoft.VSTS.TCM.Steps'] = xml => xml.replaceAll('<description/>', '<description />');
  const options = {client: f.client}, preview = await previewDesign(f.roots, 'login', options);
  assert.equal(f.control.writes, 0);
  assert.equal(preview.operations[1].fields['System.Description'].slice(surrounding.length).match(/Coverage reference: Story 200/g).length, 1);

  // The update is applied, but its acknowledgement is lost.
  f.control.loseUpdate = true;
  const approved = {...options, approval: preview.fingerprint};
  const delivered = await publishDesign(f.roots, 'login', approved);
  assert.deepEqual(delivered.outcomes.map(row => row.status), ['applied', 'uncertain']);
  const recovered = await reconcileDesign(f.roots, 'login', options);
  assert.deepEqual(recovered.outcomes.map(row => row.status), ['applied', 'applied']);
  assert.equal((await publishDesign(f.roots, 'login', approved)).mode, 'completed');
  assert.equal(f.control.writes, 2);
  assert.equal(f.state.items.get(101).fields['System.Description'],
    surrounding + '<p>Coverage reference: Story 200 — AC-1: Successful sign-in. </p>' + otherCoverage);
});

test('markerless coverage updates preserve quoted descriptions and resume after self-closing foreign tags', async t => {
  const quote = '<blockquote><div><p>Coverage reference: Story 200 — Keep this quotation.</p></div></blockquote>';
  const foreign = '<svg data-path=/images/><foreignObject><p>Coverage reference: Story 200 — Keep this embedded text.</p></foreignObject></svg>';
  const old = '<p>Coverage reference: Story 200 — Outdated coverage. </p>';
  const updated = '<p>Coverage reference: Story 200 — AC-1: Successful sign-in.</p>';
  for (const [name, surrounding, previous] of [
    ['quote without prior coverage', quote, ''],
    ['quote with prior coverage', quote, old],
    ['prior coverage after SVG and MathML', '<svg width="1"/><math />', old],
    ['prior coverage after SVG with an unquoted attribute ending in a slash', foreign, old]
  ]) {
    await t.test(name, async t => {
      const f = await adoDesignFixture(t, {}, {existingFields: {'System.Description': surrounding + previous}});
      f.control.normalizations['System.Description'] = html => html.replace(/<!-- \/?pom-harness:coverage:story-\d+ -->/g, '');
      const options = {client: f.client, selected: ['101']};
      const preview = await previewDesign(f.roots, 'login', options);
      const published = await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
      assert.equal(published.mode, 'completed');
      assert.equal(f.control.writes, 1);
      assert.equal(f.state.items.get(101).fields['System.Description'], surrounding + updated);
    });
  }
});

test('required managed metadata reaches validate-only and existing custom fields retain false zero and allowed empty', async t => {
  const f = await adoDesignFixture(t);
  extraField(f, 'Custom.Required', 'string', {alwaysRequired: true}); extraField(f, 'Custom.Enabled', 'boolean'); extraField(f, 'Custom.Count', 'integer'); extraField(f, 'Custom.Empty', 'string', {alwaysRequired: true, allowedValues: ['']});
  extraField(f, 'Custom.Calculated', 'integer', {alwaysRequired: true, readOnly: true});
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']}), /Custom.Required.*required|Required.*Custom.Required/i);
  const fields = {'Custom.Required': 'retail', 'Custom.Enabled': false, 'Custom.Count': 0, 'Custom.Empty': '', 'System.AreaPath': 'demo\\Catalog'};
  const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01'], fields: fieldChoices('NEW-01', fields)});
  assert.equal(f.control.writes, 0); assert(f.control.validations.length > 0);
  for (const [name, value] of Object.entries(fields)) assert.equal(preview.operations[0].fields[name], value);
  assert.deepEqual(Object.fromEntries(preview.fieldPreview[0].fields.filter(row => row.source !== 'server-default').map(row => [row.referenceName, row.value])), fields);
  assert(!preview.operations[0].request.body.some(row => ['/fields/System.AreaId', '/fields/System.IterationId'].includes(row.path)));
  const delivered = await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint});
  assert.equal(delivered.mode, 'completed'); for (const [name, value] of Object.entries(fields)) assert.equal(f.state.items.get(800).fields[name], value);
});

test('create defaults yield to reviewed per-case choices and do not overwrite existing update values', async t => {
  const f = await adoDesignFixture(t, {testCases: {fields: {'Custom.Team': 'default'}}}, {existingFields: {'Custom.Team': 'existing'}}); extraField(f, 'Custom.Team');
  const preview = await previewDesign(f.roots, 'login', {client: f.client, fields: fieldChoices('NEW-01', {'Custom.Team': 'override'})});
  assert.equal(preview.operations[0].fields['Custom.Team'], 'override');
  assert(!Object.hasOwn(preview.operations[1].fields, 'Custom.Team'));
  await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint});
  assert.equal(f.state.items.get(800).fields['Custom.Team'], 'override'); assert.equal(f.state.items.get(101).fields['Custom.Team'], 'existing');
  const defaults = await adoDesignFixture(t, {testCases: {fields: {'Custom.Team': 'default'}}}); extraField(defaults, 'Custom.Team');
  assert.equal((await previewDesign(defaults.roots, 'login', {client: defaults.client, selected: ['NEW-01']})).operations[0].fields['Custom.Team'], 'default');
});

test('readonly assignment, invalid field values and invalid selection fail before publication', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Score', 'integer', {allowedValues: [0, 1]});
  for (const fields of [{'System.AreaId': 1}, {'Custom.Score': 'wrong'}, {'Custom.Score': 3}, {'System.AreaPath': 'other\\Catalog'}]) await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01'], fields: fieldChoices('NEW-01', fields)}), /read.only|type|allowed|path|project/i);
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01'], fields: fieldChoices('101', {'Custom.Score': 0})}), /selected|selection/i);
  assert.equal(f.control.writes, 0);
});

test('changed custom schema invalidates pending approval while normalized lost creation reconciles without replay', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Number', 'integer'); f.control.normalizations['Custom.Number'] = Number;
  extraField(f, 'Custom.When', 'dateTime'); extraField(f, 'Custom.Owner', 'string', {isIdentity: true}); extraField(f, 'Custom.Key', 'guid');
  f.control.normalizations['Custom.When'] = value => new Date(value).toISOString(); f.control.normalizations['Custom.Owner'] = value => ({uniqueName: value, displayName: 'Synthetic owner'}); f.control.normalizations['Custom.Key'] = value => value.toLowerCase();
  const options = {client: f.client, selected: ['NEW-01'], fields: fieldChoices('NEW-01', {'Custom.Number': '2', 'Custom.When': '2026-10-30T10:00:00+02:00', 'Custom.Owner': 'owner@example.test', 'Custom.Key': 'A6D016C4-22AA-4193-8401-43477C226411'})};
  const preview = await previewDesign(f.roots, 'login', options);
  const spec = f.control.fields.find(row => row.referenceName === 'Custom.Number'); spec.allowedValues = [1];
  await assert.rejects(publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint})); assert.equal(f.control.writes, 0);
  delete spec.allowedValues; f.control.loseCreate = true;
  const lost = await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint}); assert.equal(lost.outcomes[0].status, 'uncertain');
  const recovered = await reconcileDesign(f.roots, 'login', {client: f.client, confirmation: confirmation(preview.fingerprint)}); assert.equal(recovered.mode, 'completed'); assert.equal(f.control.writes, 1);
  assert.equal((await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint})).mode, 'completed'); assert.equal(f.control.writes, 1);
});

test('a marker-free preview without newer field metadata still reconciles with its original approval', async t => {
  const f = await adoDesignFixture(t), preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']});
  const {fingerprint: current, fieldPreview, ...legacy} = structuredClone(preview);
  for (const operation of legacy.operations) delete operation.publicationFields;
  legacy.fingerprint = fingerprint(legacy);
  const path = join(f.roots.projectRoot, '.harness/state/test-case-design/login/previews', `${legacy.fingerprint}.json`), bytes = JSON.stringify(legacy); writeFileSync(path, bytes);
  f.control.loseCreate = true;
  assert.equal((await publishDesign(f.roots, 'login', {client: f.client, approval: legacy.fingerprint})).mode, 'reconciliation-required');
  f.control.denyField = 'System.Description';
  assert.equal((await reconcileDesign(f.roots, 'login', {client: f.client, confirmation: confirmation(legacy.fingerprint)})).mode, 'completed');
  assert.equal(readFileSync(path, 'utf8'), bytes); assert.equal(f.control.writes, 1);
});

test('pending legacy marker writes require a fresh preview without rewriting the old plan', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client, selected: ['NEW-01']}, current = await previewDesign(f.roots, 'login', options);
  const {fingerprint: previous, presentation, ...legacy} = structuredClone(current), operation = legacy.operations[0];
  operation.fields['System.History'] = `[pom-harness:test-case-design:${operation.identity}]`;
  operation.request.body.push({op: 'add', path: '/fields/System.History', value: operation.fields['System.History']});
  legacy.fingerprint = fingerprint(legacy);
  const path = join(f.roots.projectRoot, '.harness/state/test-case-design/login/previews', `${legacy.fingerprint}.json`), bytes = JSON.stringify(legacy); writeFileSync(path, bytes);
  await assert.rejects(publishDesign(f.roots, 'login', {...options, approval: legacy.fingerprint}), /approve a new preview/);
  assert.equal(f.control.writes, 0); assert.equal(readFileSync(path, 'utf8'), bytes);
  assert.equal((await publishDesign(f.roots, 'login', {...options, approval: current.fingerprint})).mode, 'completed');
});

test('mandatory choices are bundled across cases and server-only path rejection is identified separately', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.A', 'string', {alwaysRequired: true}); extraField(f, 'Custom.B', 'string', {alwaysRequired: true});
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client}), error => /NEW-01/.test(error.message) && /101/.test(error.message) && /Custom.A/.test(error.message) && /Custom.B/.test(error.message));
  for (const spec of f.control.fields.filter(row => row.referenceName.startsWith('Custom.'))) spec.alwaysRequired = false;
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01'], fields: fieldChoices('NEW-01', {'System.AreaPath': 'demo\\Missing'})}), /ADO server validation rejected.*paths/);
  assert.equal(f.control.writes, 0);
});

test('explicit update field changes are previewed and changed create defaults require renewed approval', async t => {
  const f = await adoDesignFixture(t, {testCases: {fields: {'Custom.Team': 'first'}}}, {existingFields: {'Custom.Team': 'old'}}); extraField(f, 'Custom.Team');
  const update = await previewDesign(f.roots, 'login', {client: f.client, selected: ['101'], fields: fieldChoices('101', {'Custom.Team': 'reviewed'})});
  assert.deepEqual(update.fieldPreview[0].fields, [{referenceName: 'Custom.Team', label: 'Custom.Team', value: 'reviewed', before: 'old'}]);
  await publishDesign(f.roots, 'login', {client: f.client, approval: update.fingerprint}); assert.equal(f.state.items.get(101).fields['Custom.Team'], 'reviewed');
  const create = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']});
  f.client.configuration.testCases.fields['Custom.Team'] = 'second';
  await assert.rejects(publishDesign(f.roots, 'login', {client: f.client, approval: create.fingerprint}), /Native request changed/); assert.equal(f.control.writes, 1);
});

test('CLI preview consumes the consumer fields file and exposes exact field values without writes', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Team');
  writeFileSync(join(f.roots.projectRoot, '.harness/integrations.json'), JSON.stringify({version: 1, ado: f.config}));
  writeFileSync(join(f.roots.projectRoot, 'case-fields.json'), JSON.stringify(fieldChoices('NEW-01', {'Custom.Team': 'Retail'})));
  const argv = process.argv, originalFetch = globalThis.fetch, originalLog = console.log, originalError = console.error, priorCredential = process.env[f.config.credentialRef], priorCode = process.exitCode, output = [], errors = [];
  try {
    process.argv = [process.execPath, join(f.roots.packageRoot, 'scripts/test-case-design.mjs'), '--project-root', f.roots.projectRoot, 'preview', '--id', 'login', '--selected', 'NEW-01', '--fields', 'case-fields.json'];
    process.env[f.config.credentialRef] = f.credential;
    globalThis.fetch = (url, init) => new URL(url).hostname === 'ado.example.test' ? f.fetchImpl(url, init) : originalFetch(url, init);
    console.log = value => output.push(value); console.error = value => errors.push(value);
    await import(pathToFileURL(join(f.roots.packageRoot, 'scripts/test-case-design.mjs')).href + '?publication-fields-test');
  } finally {
    process.argv = argv; globalThis.fetch = originalFetch; console.log = originalLog; console.error = originalError; process.exitCode = priorCode;
    if (priorCredential === undefined) delete process.env[f.config.credentialRef]; else process.env[f.config.credentialRef] = priorCredential;
  }
  assert.deepEqual(errors, []); const preview = JSON.parse(output[0]);
  assert.equal(preview.fieldPreview[0].fields[0].value, 'Retail'); assert.equal(preview.operations[0].request.body.find(row => row.path === '/fields/Custom.Team').value, 'Retail'); assert.equal(f.control.writes, 0);
});

test('required server-only defaults resolve through validate-only without premature missing-value questions', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Channel', 'string', {alwaysRequired: true}); f.control.serverDefaults['Custom.Channel'] = 'Web';
  const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']});
  assert(f.control.validations.length > 0); assert.equal(f.control.writes, 0);
  assert.deepEqual(preview.fieldPreview[0].fields.find(field => field.referenceName === 'Custom.Channel'), {referenceName: 'Custom.Channel', label: 'Custom.Channel', value: 'Web', source: 'server-default'});
  assert(!preview.operations[0].request.body.some(row => row.path === '/fields/Custom.Channel'));
  assert.equal((await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint})).mode, 'completed'); assert.equal(f.state.items.get(800).fields['Custom.Channel'], 'Web');
});

test('optional metadata and hidden server defaults are visible and invalidate affected approval when changed', async t => {
  for (const hidden of [false, true]) {
    const f = await adoDesignFixture(t); extraField(f, 'Custom.Channel', 'string', hidden ? {} : {defaultValue: 'Web'});
    if (hidden) f.control.serverDefaults['Custom.Channel'] = 'Web';
    const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']});
    assert.equal(preview.fieldPreview[0].fields.find(field => field.referenceName === 'Custom.Channel').value, 'Web');
    if (hidden) f.control.serverDefaults['Custom.Channel'] = 'Mobile'; else f.control.fields.find(field => field.referenceName === 'Custom.Channel').defaultValue = 'Mobile';
    await assert.rejects(publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint}), /Native request changed/); assert.equal(f.control.writes, 0);
  }
});

test('server defaults reconcile from stored approval and divergent default readback remains uncertain without replay', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Count', 'integer'); f.control.serverDefaults['Custom.Count'] = '2'; f.control.normalizations['Custom.Count'] = Number;
  const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01']});
  assert.equal(preview.fieldPreview[0].fields.find(field => field.referenceName === 'Custom.Count').value, 2);
  f.control.loseCreate = true; assert.equal((await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint})).mode, 'reconciliation-required');
  f.control.serverDefaults['Custom.Count'] = 3; f.control.denyField = 'System.Description';
  assert.equal((await reconcileDesign(f.roots, 'login', {client: f.client, confirmation: confirmation(preview.fingerprint)})).mode, 'completed'); assert.equal(f.control.writes, 1);
  const changed = await adoDesignFixture(t); extraField(changed, 'Custom.Channel', 'string'); changed.control.serverDefaults['Custom.Channel'] = 'Web';
  const approved = await previewDesign(changed.roots, 'login', {client: changed.client, selected: ['NEW-01']});
  changed.control.beforeWrite = () => {changed.control.serverDefaults['Custom.Channel'] = 'Mobile';};
  assert.equal((await publishDesign(changed.roots, 'login', {client: changed.client, approval: approved.fingerprint})).mode, 'reconciliation-required');
  assert.equal((await reconcileDesign(changed.roots, 'login', {client: changed.client})).mode, 'reconciliation-required');
  assert.equal((await publishDesign(changed.roots, 'login', {client: changed.client, approval: approved.fingerprint})).mode, 'reconciliation-required'); assert.equal(changed.control.writes, 1);
});

test('server rules that materially rewrite a requested field stop the preview before dispatch', async t => {
  const f = await adoDesignFixture(t); extraField(f, 'Custom.Channel'); f.control.normalizations['Custom.Channel'] = () => 'Mobile';
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['NEW-01'], fields: fieldChoices('NEW-01', {'Custom.Channel': 'Web'})}), /server validation changed requested field Custom.Channel/i);
  assert.equal(f.control.writes, 0);
});

test('unchanged existing large HTML remains preserved without relaxing bounds for new field input', async t => {
  const notes = 'x'.repeat(32769), f = await adoDesignFixture(t, {}, {existingFields: {'Custom.Notes': notes}}); extraField(f, 'Custom.Notes', 'html');
  const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['101']});
  assert.deepEqual(preview.operations[0].publicationFields.preserved, ['Custom.Notes', 'System.Tags']);
  assert(!preview.operations[0].request.body.some(row => row.path === '/fields/Custom.Notes'));
  assert(!JSON.stringify(preview.operations[0].publicationFields).includes(notes));
  await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['101'], fields: fieldChoices('101', {'Custom.Notes': notes})}), /bounded scalar/);
  assert.equal((await publishDesign(f.roots, 'login', {client: f.client, approval: preview.fingerprint})).mode, 'completed'); assert.equal(f.state.items.get(101).fields['Custom.Notes'], notes);
});

test('validation cannot silently clear or remove an unrequested existing writable field', async t => {
  for (const value of [null, undefined]) {
    const f = await adoDesignFixture(t, {}, {existingFields: {'Custom.Team': 'existing'}}); extraField(f, 'Custom.Team');
    f.control.normalizations['Custom.Team'] = () => value;
    await assert.rejects(previewDesign(f.roots, 'login', {client: f.client, selected: ['101']}), /changed preserved field Custom.Team/);
    assert.equal(f.control.writes, 0);
  }
});

test('a dispatch-only rewrite of a preserved field remains uncertain through reconciliation without replay', async t => {
  const f = await adoDesignFixture(t, {}, {existingFields: {'Custom.Team': 'existing'}}); extraField(f, 'Custom.Team');
  const preview = await previewDesign(f.roots, 'login', {client: f.client, selected: ['101']});
  f.control.beforeWrite = () => {f.control.normalizations['Custom.Team'] = () => 'rewritten';};
  const options = {client: f.client, approval: preview.fingerprint};
  assert.equal((await publishDesign(f.roots, 'login', options)).mode, 'reconciliation-required');
  assert.equal((await reconcileDesign(f.roots, 'login', {client: f.client})).mode, 'reconciliation-required');
  assert.equal((await publishDesign(f.roots, 'login', options)).mode, 'reconciliation-required'); assert.equal(f.control.writes, 1);
});

test('mixed native publication preserves unrelated content/tags and prepares once with atomic story link', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client};
  f.control.denyTags = true;
  const preview = await previewDesign(f.roots, 'login', options); assert.equal(f.control.writes, 0);
  assert.equal(preview.operations.length, 2);
  assert(preview.operations.every(operation => !operation.request.body.some(row => ['/fields/System.Tags', '/fields/System.History'].includes(row.path))));
  await assert.rejects(publishDesign(f.roots, 'login', {...options, approval: 'yes'}), /approval/);
  const result = await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
  assert.equal(result.mode, 'completed'); assert.equal(f.control.writes, 2);
  for (const outcome of result.outcomes) {
    assert.equal(outcome.status, 'applied'); const item = f.state.items.get(outcome.adoId), steps = parseStepsXml(item.fields['Microsoft.VSTS.TCM.Steps']);
    assert.equal(steps.length, 2); assert(steps[0].action.includes('Preparation')); assert(steps[0].action.includes('Prerequisites:')); assert(steps[0].action.includes('Test data:'));
    assert.equal(steps[1].expected, f.proposal.cases[0].steps[0].expected);
    assert(item.fields['System.Description'].includes('Story 200')); assert(!item.fields['System.Description'].includes('TEST_PASSWORD'));
    assert.equal(item.fields['System.History'], undefined);
  }
  assert(f.state.items.get(101).fields['System.Description'].startsWith('<p>Keep unrelated content.</p>'));
  assert.equal(f.state.items.get(800).fields['System.Tags'], undefined);
  assert.equal(f.state.items.get(101).fields['System.Tags'], 'team-owned; Functional; Positive');
  assert(!f.state.requests.some(request => request.path === 'wit/tags'));
  const created = f.state.items.get(result.outcomes[0].adoId); assert.equal(created.relations[0].rel, 'Microsoft.VSTS.Common.TestedBy-Reverse');
  assert.equal((await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint})).mode, 'completed'); assert.equal(f.control.writes, 2);
});

test('lost case ID needs a user mapping even with one linked candidate and never duplicates creation', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client, selected: ['NEW-01']}, preview = await previewDesign(f.roots, 'login', options); f.control.loseCreate = true;
  const uncertain = await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint}); assert.equal(uncertain.outcomes[0].status, 'uncertain'); assert.equal(f.control.writes, 1);
  assert.equal((await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint})).mode, 'reconciliation-required'); assert.equal(f.control.writes, 1);
  const candidates = await reconcileDesign(f.roots, 'login', options);
  assert.equal(candidates.outcomes[0].status, 'uncertain'); assert.equal(candidates.outcomes[0].adoId, null);
  assert.deepEqual(candidates.candidateSearch.candidates.map(row => row.id), [800]);
  const compact = compactDesignResult(candidates).outcomes[0];
  assert.equal(compact.action, 'Create'); assert.equal(compact.status, 'uncertain'); assert.equal(compact.receipt, undefined);
  const wrong = await reconcileDesign(f.roots, 'login', {...options, confirmation: confirmation(preview.fingerprint, 200)});
  assert.equal(wrong.outcomes[0].status, 'uncertain'); assert.equal(wrong.outcomes[0].adoId, null);
  const recovered = await reconcileDesign(f.roots, 'login', {...options, confirmation: confirmation(preview.fingerprint)}); assert.equal(recovered.outcomes[0].status, 'applied'); assert.equal(recovered.outcomes[0].adoId, 800); assert.equal(f.control.writes, 1);
  assert.deepEqual(recovered.outcomes[0].confirmation, {source: 'user', adoId: 800});
  assert.equal(readDesign(f.roots, 'login').delivery.outcomes[0].adoId, 800);
});

test('changed sources, cases, fields and discussion block affected publication before writes', async t => {
  for (const kind of ['story', 'case', 'field', 'discussion']) {
    const f = await adoDesignFixture(t), options = {client: f.client}, preview = await previewDesign(f.roots, 'login', options);
    if (kind === 'story') f.state.items.get(200).rev++;
    if (kind === 'case') f.state.items.get(101).rev++;
    if (kind === 'field') f.control.denyField = 'System.Description';
    if (kind === 'discussion') f.control.discussion.push({id: 1, version: 1, text: 'Changed expectation.'});
    await assert.rejects(publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint})); assert.equal(f.control.writes, 0, kind);
  }
});

test('design discovery reuses captured cases and fetches full steps only for chosen unlinked IDs', async t => {
  const f = await adoDesignFixture(t), fault = f.state.fault, manual = structuredClone(f.state.items.get(101));
  manual.id = 701; manual.fields['System.Title'] = 'A customer enters the portal'; delete manual.fields['System.Tags'];
  f.state.items.set(701, manual);
  f.state.fault = context => {
    if (context.path === 'wit/wiql') {
      assert.match(context.body.query, /\[Microsoft\.VSTS\.TCM\.Steps\] CONTAINS WORDS '(?:sign-in|dashboard)'/);
      context.send({workItems: [{id: 701}]}); return true;
    }
    return fault(context);
  };
  const list = await discoverDesignCases(f.roots, f.design, {queries: [['sign-in'], ['dashboard']]}, {client: f.client});
  assert.deepEqual(list.candidates.map(row => row.id), [101, 701]);
  assert.equal(f.state.requests.filter(request => request.path === 'wit/wiql').length, 2);
  const batch = f.state.requests.findLast(request => request.path === 'wit/workitemsbatch');
  assert.deepEqual(batch.body.ids, [701]); assert(!batch.body.fields.includes('Microsoft.VSTS.TCM.Steps'));
  const selected = await discoverDesignCases(f.roots, f.design, {ids: [701]}, {client: f.client});
  assert.match(selected.candidates[0].content['Microsoft.VSTS.TCM.Steps'], /Open sign-in\nExpected: Sign-in is visible\./);
  assert.equal(f.control.writes, 0);
});

test('partial acknowledgement keeps completed operation and resumes only remaining authorized work', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client}, preview = await previewDesign(f.roots, 'login', options);
  f.control.loseUpdate = true;
  const result = await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint}); assert.deepEqual(result.outcomes.map(row => row.status), ['applied', 'uncertain']);
  const recovered = await reconcileDesign(f.roots, 'login', options); assert.deepEqual(recovered.outcomes.map(row => row.status), ['applied', 'applied']); assert.equal(f.control.writes, 2);
});

function reviewEditedCases(f, proposal) {
  const current = readDesign(f.roots, 'login');
  const state = saveDesign(f.roots, 'login', {...proposal, head: current.head});
  const {requirements} = f.design.review, ids = proposal.cases.map(row => row.id);
  return assessDesign(f.roots, 'login', retainAssessment(f.roots, state, {version: 1, proposal: state.proposal, reviewer: 'independent',
    cases: ids.map(id => ({id, verdict: 'pass', reason: 'Verifies the accepted account outcome.'})),
    requirements: requirements.map(row => ({...row, caseIds: row.verdict === 'covered' ? ids : []}))}));
}

test('generated timestamps recover one saved case and carry approval for five unchanged pending cases', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client};
  const proposal = {...f.proposal, cases: [], preparations: [], mappings: []};
  for (let n = 1; n <= 7; n++) {
    const id = `NEW-0${n}`;
    proposal.cases.push({...f.proposal.cases[0], id, title: `Verify sign-in for account ${n}`, prerequisites: `Dedicated account ${n} exists.`});
    proposal.mappings.push({...f.proposal.mappings[0], caseId: id});
    proposal.preparations.push({...f.proposal.preparations[0], caseId: id});
  }
  reviewEditedCases(f, proposal);
  for (const field of ['Custom.FirstDate', 'Custom.SecondDate']) {extraField(f, field, 'dateTime'); f.control.serverDefaults[field] = '0001-01-01T00:00:00Z';}
  const preview = await previewDesign(f.roots, 'login', options), approved = {...options, approval: preview.fingerprint};
  f.control.beforeWrite = () => {
    Object.assign(f.control.serverDefaults, {'System.CreatedDate': '2026-12-04T12:00:00Z', 'Custom.FirstDate': '2026-12-04T12:00:00Z', 'Custom.SecondDate': '2026-12-04T12:00:00Z'});
    f.control.loseCreate = true;
  };
  const first = await publishDesign(f.roots, 'login', approved);
  assert.equal(first.outcomes[0].status, 'uncertain'); assert.equal(f.control.writes, 1);
  unlinkSync(join(f.roots.projectRoot, first.outcomes[0].receipt));
  f.control.loseCreate = false; f.control.beforeWrite = null;
  const reconciled = await reconcileDesign(f.roots, 'login', {...options, confirmation: confirmation(preview.fingerprint)});
  assert.equal(reconciled.outcomes[0].adoId, 800);
  const revised = {...proposal, cases: proposal.cases.slice(1).map(row => row.id === 'NEW-07' ? {...row, title: 'Approved revised title'} : row),
    preparations: proposal.preparations.slice(1), mappings: proposal.mappings.slice(1)};
  reviewEditedCases(f, revised);
  const next = await previewDesign(f.roots, 'login', options);
  assert.deepEqual(next.approvalRequired, ['NEW-07']);
  assert.deepEqual(next.carried.map(row => row.caseId), ['NEW-02', 'NEW-03', 'NEW-04', 'NEW-05', 'NEW-06']);
  const resumed = await publishDesign(f.roots, 'login', {...options, selected: next.carried.map(row => row.caseId)});
  assert.equal(resumed.mode, 'completed'); assert.equal(f.control.writes, 6);
  await publishDesign(f.roots, 'login', {...options, approval: next.fingerprint});
  await publishDesign(f.roots, 'login', {...options, approval: next.fingerprint});
  assert.equal(f.control.writes, 7);
  assert.equal(f.state.items.get(806).fields['System.Title'], 'Approved revised title');
  assert.equal(f.state.items.get(200).relations.length, 7);
});

test('link existing case publishes only the missing Tested By relation', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client, selected: ['101']};
  reviewEditedCases(f, {...f.proposal, cases: f.proposal.cases.map(row => row.id === '101' ? {...row, proposedAction: 'Link existing case'} : row)});
  const preview = await previewDesign(f.roots, 'login', options);
  assert.deepEqual(preview.operations[0].request.body.map(row => row.path), ['/rev', '/relations/-']);
  await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
  await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
  assert.equal(f.control.writes, 1);
  assert.equal(f.state.items.get(101).fields['System.Title'], 'Synthetic case 101');
  assert.equal(f.state.items.get(101).relations.length, 1);
});

test('reuse verifies native content and repeated update reconciles existing preparation without loss', async t => {
  const f = await adoDesignFixture(t, {}, {existingFields: {'Custom.Team': 'existing'}}); extraField(f, 'Custom.Team');
  const options = {client: f.client, selected: ['101']}, preview = await previewDesign(f.roots, 'login', options);
  await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
  let state = await prepareDesign(f.roots, 'login', {version: 1, analysisId: 'login', caseIds: [101]}, {client: f.client});
  const row = structuredClone(f.proposal.cases[1]); row.proposedAction = 'Reuse unchanged';
  const proposal = {...f.proposal, source: state.source, cases: [row], mappings: f.proposal.mappings.filter(row => row.caseId === '101'), preparations: f.proposal.preparations.filter(row => row.caseId === '101')};
  state = saveDesign(f.roots, 'login', proposal);
  const assessment = {version: 1, proposal: state.proposal, reviewer: 'fresh-reviewer', cases: [{id: '101', verdict: 'pass', reason: 'Actual native content matches the accepted story.'}], requirements: [{id: row.coverageReferences[0].requirementId, verdict: 'covered', reason: 'Exact observable outcome verifies the accepted rule.', caseIds: ['101']}]};
  assessDesign(f.roots, 'login', retainAssessment(f.roots, state, assessment));
  await assert.rejects(previewDesign(f.roots, 'login', {...options, fields: fieldChoices('101', {'Custom.Team': 'different'})}), /reviewed Update/);
  await assert.rejects(previewDesign(f.roots, 'login', {...options, fields: fieldChoices('101', {'System.AreaId': 1})}), /read.only/);
  const unchanged = await previewDesign(f.roots, 'login', options); assert.equal(unchanged.operations[0].request, null);
  const reused = await publishDesign(f.roots, 'login', {...options, approval: unchanged.fingerprint}); assert.equal(reused.outcomes[0].status, 'unchanged'); assert.equal(f.control.writes, 1);
  state = await prepareDesign(f.roots, 'second-edit', {version: 1, analysisId: 'login', caseIds: [101]}, {client: f.client});
  row.proposedAction = 'Update'; row.title = 'Sign in with the correct identity';
  state = saveDesign(f.roots, 'second-edit', {...proposal, source: state.source, cases: [row]}); assessDesign(f.roots, 'second-edit', retainAssessment(f.roots, state, {...assessment, proposal: state.proposal}));
  const changed = await previewDesign(f.roots, 'second-edit', options); await publishDesign(f.roots, 'second-edit', {...options, approval: changed.fingerprint});
  assert.equal(parseStepsXml(f.state.items.get(101).fields['Microsoft.VSTS.TCM.Steps']).filter(step => step.action.startsWith('Preparation')).length, 1); assert.equal(f.control.writes, 2);
});

test('concurrent requirement change after a creation blocks remaining updates despite the owned story link', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client}, preview = await previewDesign(f.roots, 'login', options);
  f.control.afterWrite = item => {if (item.id === 800) f.state.items.get(200).fields['Microsoft.VSTS.Common.AcceptanceCriteria'] = 'A different accepted rule.';};
  const result = await publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint});
  assert.deepEqual(result.outcomes.map(row => row.status), ['applied', 'failed']); assert.equal(f.control.writes, 1);
});

test('rewriting a saved preview with a self-consistent new hash cannot reuse the old approval', async t => {
  const f = await adoDesignFixture(t), options = {client: f.client}, preview = await previewDesign(f.roots, 'login', options);
  const path = join(f.roots.projectRoot, '.harness/state/test-case-design/login/previews', `${preview.fingerprint}.json`), saved = JSON.parse(readFileSync(path));
  delete saved.fingerprint; saved.selected = ['NEW-01']; saved.operations = saved.operations.slice(0, 1); saved.fingerprint = fingerprint(saved); writeFileSync(path, JSON.stringify(saved));
  await assert.rejects(publishDesign(f.roots, 'login', {...options, approval: preview.fingerprint}), /approved identity/); assert.equal(f.control.writes, 0);
});
