import {createHash, randomUUID} from 'node:crypto';
import {assessRun} from '../execution-core/index.mjs';
import {adoGuid, adoId, requireValue} from './config.mjs';
import {prepareExecutionRows, prepareLegacyRows, automationEligible} from './publication.mjs';
import {editAdoCases} from './ado-case-edits.mjs';
import {adoRequestFingerprint} from './ado-client.mjs';

const publications = new WeakMap();
const outcomes = Object.freeze({PASS: 'Passed', FAIL: 'Failed', BLOCKED: 'Blocked', SKIPPED: 'NotExecuted', NEEDS_REVIEW: 'Blocked'});
const unique = values => new Set(values).size === values.length;
const createBody = (name, planId, pointIds, buildId) => ({name, plan: {id: String(planId)}, pointIds, automated: false, ...(buildId ? {build: {id: String(buildId)}} : {})});
async function requireCiPublisher(client, buildId, environment) {
  const {SYSTEM_JOBID: jobId, SYSTEM_TIMELINEID: timelineId, BUILD_BUILDID: activeBuild, SYSTEM_TEAMPROJECTID: projectId} = environment;
  const project = await client.projectIdentity();
  requireValue(String(buildId) === activeBuild && adoGuid(jobId) && adoGuid(timelineId) && project.id.toLowerCase() === projectId?.toLowerCase(),
    'CI Test Plans publication requires the active Azure Pipelines job for the selected build and project.');
  const timeline = await client.read(`build/builds/${buildId}/timeline/${timelineId}?api-version=7.1`);
  requireValue(timeline.id?.toLowerCase() === timelineId.toLowerCase() && Array.isArray(timeline.records), 'Azure did not return the active build timeline.');
  const active = timeline.records.filter(record => record.type?.toLowerCase() === 'job' && record.state?.toLowerCase() === 'inprogress');
  requireValue(active.length === 1 && active[0].id?.toLowerCase() === jobId.toLowerCase(), 'Run the Test Plans publish step in a single Azure Pipelines job after parallel jobs finish.');
}
function seal(rows, provenance) {
  requireValue(rows.length > 0 && rows.length <= 500 && unique(rows.map(row => row.caseId)), 'Publication needs unique, nonempty bounded case scope.');
  const publication = Object.freeze(rows.map(row => Object.freeze({...row, outcome: outcomes[row.status], comment: row.comment ?? `Harness status=${row.status}; stability=${row.stability}; classification=${row.classification}`})));
  publications.set(publication, createHash('sha256').update(JSON.stringify(provenance)).digest('hex')); return publication;
}
/** The execution core validates evidence and decides verdicts; the adapter only maps them. */
export function prepareRunPublication(run, roots, observations, mapping) {
  const result = assessRun(run, roots, observations);
  requireValue(mapping && Object.keys(mapping).length === result.scenarios.length && result.scenarios.every(scenario => Object.hasOwn(mapping, scenario.id)), 'Publication mapping must cover exactly the validated scenario scope.');
  return seal(result.scenarios.map(scenario => ({caseId: adoId(mapping[scenario.id]), status: scenario.status, stability: scenario.stability, classification: 'validated-execution'})), {kind: 'execution-core', result, mapping});
}
/** Manual execution keeps iteration scope and every earlier validated FAIL. */
export function prepareExecutionPublication(results, scope, comments = {}) {
  const rows = prepareExecutionRows(results, scope.map(item => ({...item, caseId: adoId(item.caseId)})), comments);
  return seal(rows, {kind: 'manual-execution', results, scope, comments});
}
/** Compatibility input is explicitly a legacy verification record, not M5 evidence proof. */
export function prepareLegacyPublication(manifest, state) {
  return seal(prepareLegacyRows(manifest, state, adoId), {kind: 'legacy-verification', manifest, state});
}
/** CI uses this build's observed CTRF verdicts and an explicit case/test/point mapping. */
export function prepareCiPublication(report, mapping) {
  requireValue(Array.isArray(report?.results?.tests) && mapping && typeof mapping === 'object' && !Array.isArray(mapping), 'CI publishing needs CTRF results and a case-to-test/point map.');
  const tests = report.results.tests, rows = [], pointIds = {};
  requireValue(tests.length <= 10000 && Object.keys(mapping).length <= 500, 'CI publication scope exceeds its limits.');
  for (const [id, expected] of Object.entries(mapping)) {
    const caseId = adoId(id);
    requireValue(expected && Object.keys(expected).length === 2 && typeof expected.test === 'string' && expected.test.trim(), 'Every mapped CI case needs an exact CTRF test name and point ID.');
    const matches = tests.filter(test => test.name === expected.test);
    requireValue(matches.length === 1, `Missing or ambiguous CTRF test for Azure case ${caseId}.`);
    const status = {passed: 'PASS', failed: 'FAIL', skipped: 'SKIPPED', pending: 'SKIPPED', other: 'NEEDS_REVIEW'}[matches[0].status];
    requireValue(status && Object.hasOwn(outcomes, status), `Unsupported CTRF result for Azure case ${caseId}.`);
    pointIds[caseId] = adoId(expected.pointId);
    rows.push({caseId, status, stability: 'build', classification: 'ci-result'});
  }
  return {publication: seal(rows, {kind: 'ci', rows, pointIds}), pointIds};
}

export function createAdoTestManagement(client) {
  async function workItem(id) {
    const item = await client.read(`wit/workitems/${adoId(id)}?$expand=relations&api-version=7.1`);
    requireValue(adoId(item.id) === adoId(id) && Number.isInteger(item.rev) && item.rev > 0 && item.fields, 'ADO work item identity/revision is incomplete.');
    await client.requireWorkItemProject(item);
    return item;
  }
  async function patchItem(delivery, item, ops, verify) {
    const id = adoId(item.id);
    delivery.identified({workItemId: id});
    await delivery.write('update-work-item', `wit/workitems/${id}?api-version=7.1`, [{op: 'test', path: '/rev', value: item.rev}, ...ops], {patch: true});
    const after = await workItem(id); requireValue(after.rev > item.rev && verify(after), 'Work-item readback did not verify the requested update.');
    delivery.verified({workItemId: id});
  }
  async function updateItems(kind, ids, execute, prepare) {
    ids = ids.map(adoId); requireValue(ids.length > 0 && ids.length <= 500 && unique(ids), 'Work item scope must be nonempty, unique and bounded.');
    const updates = [];
    // All preparatory reads happen before the first write; revision tests protect the gap.
    for (const id of ids) { const item = await workItem(id); updates.push({item, ...await prepare(item)}); }
    const summary = {mode: 'dry-run', selected: ids.length, changes: updates.filter(row => row.ops.length).length,
      items: updates.map(row => ({id: row.item.id, revision: row.item.rev, status: row.ops.length ? 'pending' : 'satisfied', changes: row.ops}))};
    if (!execute || !summary.changes) return {...summary, mode: execute ? 'no-op' : 'dry-run'};
    let delivery, receipt;
    for (const [index, update] of updates.entries()) if (update.ops.length) {
      delivery ??= client.delivery(kind, execute);
      receipt = delivery.receipt;
      const row = summary.items[index];
      try {
        await patchItem(delivery, update.item, update.ops, update.verify);
        row.status = 'completed';
      } catch (error) {
        row.status = error.delivery?.effect === 'not-executed' ? 'rejected' : 'uncertain';
        row.reason = error.delivery?.diagnostic ?? error.message;
        delivery.incomplete();
        delivery = undefined;
      }
    }
    delivery?.finish();
    return {...summary, mode: summary.items.some(row => ['rejected', 'uncertain'].includes(row.status)) ? 'incomplete' : 'execute', receipt};
  }
  async function publish({publication, planId, suiteId, pointIds = {}, execute = false, name, resumeRunId, onIdentity, onReceipt, onApproved, points: providedPoints, buildId, runKey, environment = process.env}) {
      requireValue(publications.has(publication), 'Use a validated publication input.'); planId = adoId(planId); suiteId = adoId(suiteId);
      if (buildId !== undefined) {
        buildId = adoId(buildId);
        if (execute) await requireCiPublisher(client, buildId, environment);
      }
      if (runKey !== undefined) requireValue(!buildId && typeof runKey === 'string' && /^[a-z0-9][a-z0-9.-]{0,63}$/i.test(runKey), 'Supply a stable run key for a separate non-CI run.');
      requireValue(Object.keys(pointIds).every(id => publication.some(row => row.caseId === adoId(id))), 'Point selections contain cases outside publication scope.');
      const points = providedPoints ?? await client.list(`test/Plans/${planId}/Suites/${suiteId}/points?api-version=7.1`, 'offset');
      const scope = [planId, suiteId, buildId ? `build-${buildId}` : runKey ?? null];
      let prior;
      if (!execute && name === undefined) {
        prior = await client.savedDelivery('outcomes', scope);
        if (prior) {
          requireValue(publication.length === Object.keys(prior.selection).length && publication.every(row => Object.hasOwn(prior.selection, row.caseId))
            && Object.entries(pointIds).every(([id, point]) => adoId(point) === prior.selection[id]), 'Test point scope changed. Use a new run key for a different scope.');
          pointIds = prior.selection;
        }
      }
      if (execute && name === undefined && resumeRunId === undefined) {
        return client.resume('outcomes', scope, async (saved, save) => {
          requireValue(!saved || publication.length === Object.keys(saved.selection).length && publication.every(row => Object.hasOwn(saved.selection, row.caseId))
            && Object.entries(pointIds).every(([id, point]) => adoId(point) === saved.selection[id]), 'Test point scope changed. Use a new run key for a different scope.');
          const selection = saved?.selection ?? Object.fromEntries((await publish({publication, planId, suiteId, pointIds, points, name: 'Preview'})).cases.map(row => [row.caseId, row.pointId]));
          const createRoute = 'test/runs?api-version=7.1';
          const requestFor = name => adoRequestFingerprint(createRoute, 'POST', createBody(name, planId, publication.map(item => selection[item.caseId]), buildId));
          const legacy = !saved && !buildId && !runKey && client.previousReceipt('outcomes', events => events[0].sourceFingerprint === publications.get(publication)
            && events.some(event => event.event === 'identified' && event.identity?.planId === planId && event.identity?.suiteId === suiteId)
            && events.some(event => event.operation === 'create-run' && event.requestFingerprint === requestFor(`Harness delivery ${events[0].deliveryId}`)));
          const row = saved ?? {name: buildId ? `Harness Test Plans build ${buildId} plan ${planId} suite ${suiteId}` : `Harness delivery ${legacy ? legacy.events[0].deliveryId : randomUUID()}`, selection,
            ...(legacy ? {receipt: legacy.receipt} : {})};
          const request = requestFor(row.name);
          const receipt = row.receipt ? client.receiptEvents(row.receipt) : [];
          const events = receipt.filter(event => event.requestFingerprint === request);
          const acknowledged = events.findLast(event => event.event === 'acknowledged')?.identity?.runId;
          if (!row.runId && acknowledged) row.runId = adoId(acknowledged);
          const lastCreate = receipt.findLast(event => event.operation === 'create-run' && ['acknowledged', 'dispatching', 'incomplete'].includes(event.event));
          const uncertain = Boolean(row.receipt && receipt[0]?.event !== 'authorized')
            || Boolean(lastCreate && lastCreate.effect !== 'not-executed');
          if (!row.runId && (buildId || uncertain)) {
            const build = buildId ? `&buildUri=${encodeURIComponent(`vstfs:///Build/Build/${buildId}`)}` : '';
            const runs = await client.list(`test/runs?planId=${planId}&includeRunDetails=true&api-version=7.1${build}`, 'offset');
            const matches = runs.filter(run => run.name === row.name && adoId(run.plan?.id) === planId && (!buildId || String(run.build?.id) === String(buildId)));
            requireValue(matches.length <= 1 && (matches.length === 1 || !uncertain), 'Test run creation is uncertain. Reconcile the original run before retrying.');
            if (matches.length) row.runId = adoId(matches[0].id);
          }
          const approved = publication.map(({caseId, outcome, comment}) => ({caseId, outcome, comment}));
          if (!row.runId && !row.approved) row.approved = approved;
          save(row);
          return publish({publication, planId, suiteId, pointIds: row.selection, points, execute, name: row.name, resumeRunId: row.runId, buildId, environment,
            onReceipt(receipt) {if (!row.runId) {row.receipt = receipt; save(row);}},
            onIdentity({runId}) {row.runId = runId; save(row);},
            onApproved() {row.approved = approved; save(row);}});
        });
      }
      requireValue(unique(points.map(point => adoId(point.id))), 'ADO returned duplicate points.');
      const rows = publication.map(row => {
        const candidates = points.filter(point => adoId(point.testCase?.id) === row.caseId);
        const selected = Object.hasOwn(pointIds, row.caseId) ? candidates.filter(point => adoId(point.id) === adoId(pointIds[row.caseId])) : candidates;
        requireValue(selected.length === 1, 'Missing or ambiguous ADO test point; configure an explicit point ID per case.');
        return {...row, pointId: adoId(selected[0].id), configuration: selected[0].configuration ?? null};
      });
      requireValue(name === undefined || typeof name === 'string' && name.trim() && name.length <= 256 && !/[\r\n\0]/.test(name), 'Invalid ADO run name.');
      if (!execute) return {mode: 'dry-run', planId, suiteId, cases: rows.map(({caseId, pointId, outcome, configuration, comment}) => ({caseId, pointId, outcome, configuration, comment})),
        ...(prior?.approved ? {approvalRequired: rows.filter(row => !prior.approved.some(old => old.caseId === row.caseId && old.outcome === row.outcome && old.comment === row.comment)).map(row => row.caseId)} : {}),
        omitted: points.filter(point => !rows.some(row => row.caseId === adoId(point.testCase.id))).map(point => ({caseId: adoId(point.testCase.id), pointId: adoId(point.id), reason: 'outside-publication'}))};
      const delivery = client.delivery('outcomes', execute, publications.get(publication)); let runId, adoptedCompleted = false;
      await onReceipt?.(delivery.receipt);
      delivery.identified({planId, suiteId});
      async function results() {
        const values = await client.list(`test/runs/${runId}/results?api-version=7.1`, 'offset');
        requireValue(values.length === rows.length && unique(values.map(value => adoId(value.id))) && unique(values.map(value => adoId(value.testPoint?.id))), 'ADO result scope is incomplete or duplicated.');
        requireValue(rows.every(row => values.some(value => adoId(value.testPoint?.id) === row.pointId)), 'ADO result-to-point association mismatch.');
        requireValue(values.every(value => value.testRun === undefined || adoId(value.testRun.id) === runId), 'ADO result belongs to another run.');
        requireValue(values.every(value => value.testCase === undefined || rows.some(row => row.pointId === adoId(value.testPoint.id) && row.caseId === adoId(value.testCase.id))), 'ADO result belongs to another case.');
        return values;
      }
      const runName = name ?? `Harness delivery ${delivery.id}`;
      async function verifyRun() {
        const saved = await client.read(`test/runs/${runId}?api-version=7.1`);
        requireValue(adoId(saved.id) === runId && adoId(saved.plan?.id) === planId && saved.name === runName
          && (!buildId || String(saved.build?.id) === String(buildId)) && saved.isAutomated !== true && saved.automated !== true,
        'ADO run does not match the approved run identity.');
        return saved;
      }
      try {
        if (resumeRunId !== undefined) {
          runId = adoId(resumeRunId);
        } else {
          const run = await delivery.write('create-run', 'test/runs?api-version=7.1', createBody(runName, planId, rows.map(row => row.pointId), buildId), {method: 'POST', onIdentity});
          runId = adoId(run.id);
        }
        adoptedCompleted = (await verifyRun()).state === 'Completed';
        delivery.identified({runId}); await onIdentity?.({runId});
        const before = await results();
        const body = rows.map(row => ({id: adoId(before.find(value => adoId(value.testPoint.id) === row.pointId).id), outcome: row.outcome, state: 'Completed', comment: row.comment}));
        const pointByResult = new Map(before.map(value => [adoId(value.id), adoId(value.testPoint.id)]));
        const matches = (expected, actual) => adoId(actual.id) === expected.id && adoId(actual.testPoint.id) === pointByResult.get(expected.id)
          && actual.outcome === expected.outcome && actual.state === expected.state && actual.comment === expected.comment;
        function verifyResults(after) {
          requireValue(body.every(expected => after.some(actual => matches(expected, actual))), 'Published result readback or identity association mismatch.');
        }
        if (adoptedCompleted) {verifyResults(before); await onApproved?.(); delivery.verified({runId, resultCount: body.length}); return {...delivery.finish(), runId, count: rows.length};}
        const pending = body.filter(expected => !before.some(actual => matches(expected, actual)));
        if (resumeRunId !== undefined) requireValue(pending.every(expected => !before.some(actual => adoId(actual.id) === expected.id && actual.state === 'Completed')),
          'The saved run already contains a different completed result. Review the affected outcome before changing it.');
        await onApproved?.();
        if (pending.length) {await delivery.write('update-results', `test/runs/${runId}/results?api-version=7.1`, pending); verifyResults(await results());}
        delivery.verified({runId, resultCount: body.length});
        await delivery.write('complete-run', `test/runs/${runId}?api-version=7.1`, {state: 'Completed'});
        requireValue((await verifyRun()).state === 'Completed', 'ADO run completion did not verify.');
        verifyResults(await results());
        delivery.verified({runId}); return {...delivery.finish(), runId, count: rows.length};
      } catch (error) {throw delivery.incomplete(error, runId ? {runId} : undefined);}
  }
  return Object.freeze({
    editCases: input => editAdoCases(client, workItem, input),
    publish,
    async tag({ids, tag, execute = false}) {
      requireValue(typeof tag === 'string' && tag.trim() === tag && tag.length > 0 && tag.length <= 100 && !/[;\r\n]/.test(tag), 'Supply one nonempty bounded tag.');
      return updateItems('tags', ids, execute, item => {
        const tags = String(item.fields['System.Tags'] ?? '').split(';').map(value => value.trim()).filter(Boolean);
        const contains = (values, expected) => values.some(value => value.toLowerCase() === expected.toLowerCase());
        return {ops: contains(tags, tag) ? [] : [{op: 'add', path: '/fields/System.Tags', value: [...tags, tag].join('; ')}],
          verify: after => [...tags, tag].every(value => contains(String(after.fields['System.Tags'] ?? '').split(';').map(part => part.trim()), value))};
      });
    },
    async relink({ids, storyId, execute = false}) {
      storyId = adoId(storyId); const story = await workItem(storyId);
      const project = await client.projectIdentity();
      const allowed = [`${client.configuration.organizationUrl}/_apis/wit/workitems/${storyId}`, ...[project.id, project.name].map(value => `${client.configuration.organizationUrl}/${encodeURIComponent(value)}/_apis/wit/workitems/${storyId}`)].map(value => value.toLowerCase());
      const matches = relation => typeof relation.url === 'string' && allowed.includes(relation.url.replace(/\/$/, '').toLowerCase());
      requireValue(story.id === storyId, 'ADO story scope mismatch.');
      return updateItems('relations', ids, execute, item => {
        const relations = item.relations ?? [], parents = relations.map((relation, index) => ({relation, index})).filter(({relation}) => matches(relation) && relation.rel === 'System.LinkTypes.Hierarchy-Reverse');
        const related = relations.some(relation => matches(relation) && relation.rel === 'System.LinkTypes.Related');
        requireValue(parents.length || related, 'No matching story relation in the configured collection.');
        const ops = parents.reverse().map(({index}) => ({op: 'remove', path: `/relations/${index}`}));
        if (!related) ops.push({op: 'add', path: '/relations/-', value: {rel: 'System.LinkTypes.Related', url: `${client.configuration.organizationUrl}/_apis/wit/workitems/${storyId}`}});
        const untouched = relations.filter(relation => !(matches(relation) && relation.rel === 'System.LinkTypes.Hierarchy-Reverse'));
        return {ops, verify: after => (after.relations ?? []).some(relation => matches(relation) && relation.rel === 'System.LinkTypes.Related')
          && !(after.relations ?? []).some(relation => matches(relation) && relation.rel === 'System.LinkTypes.Hierarchy-Reverse')
          && untouched.every(relation => (after.relations ?? []).some(value => value.rel === relation.rel && value.url === relation.url))};
      });
    },
    async markAutomation({publication, tests, value = 'Automated', execute = false}) {
      requireValue(publications.has(publication) && ['Automated', 'Not Automated'].includes(value), 'Automation marking requires validated input and a supported value.');
      const eligible = automationEligible(publication, value);
      const byId = new Map(eligible.map(row => [row.caseId, tests?.[row.caseId]]));
      return updateItems('automation', eligible.map(row => row.caseId), execute, item => {
        const gen = byId.get(item.id), prefix = 'Microsoft.VSTS.TCM.';
        if (value === 'Automated') requireValue(gen && typeof gen.title === 'string' && gen.title.trim() && typeof gen.file === 'string' && gen.file.length <= 1024 && gen.file.endsWith('.spec.ts') && !/[\\\x00-\x1f]/.test(gen.file) && !/^[A-Za-z]:/.test(gen.file) && gen.file.split('/').every(part => part && !['.', '..'].includes(part)), 'Automation marking needs an unambiguous generated test pointer.');
        const hash = value === 'Automated' ? createHash('sha1').update(`${gen.file}::${gen.title}`).digest('hex') : '';
        const testId = hash ? [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-') : '';
        const fields = {[`${prefix}AutomationStatus`]: value, [`${prefix}AutomatedTestName`]: gen && value === 'Automated' ? gen.title : '', [`${prefix}AutomatedTestStorage`]: gen && value === 'Automated' ? gen.file : '', [`${prefix}AutomatedTestId`]: testId, [`${prefix}AutomatedTestType`]: value === 'Automated' ? 'Playwright' : ''};
        if (client.configuration.automationField) fields[client.configuration.automationField] = value;
        return {ops: Object.entries(fields).filter(([key, expected]) => item.fields[key] !== expected).map(([key, expected]) => ({op: 'add', path: `/fields/${key}`, value: expected})), verify: after => Object.entries(fields).every(([key, expected]) => after.fields[key] === expected)};
      });
    }
  });
}
