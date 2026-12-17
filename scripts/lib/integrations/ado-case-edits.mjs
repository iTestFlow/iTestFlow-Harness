import {createHash} from 'node:crypto';
import {keys} from '../project-config.mjs';
import {adoId, requireValue} from './config.mjs';
import {adoTestCaseType} from './ado-source.mjs';
import {editStepsXml, editableSteps, sameStepsXml} from './ado-step-edit.mjs';
import {parameterizedText} from './ado-steps.mjs';
import {AdoError} from './ado-client.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fieldNames = {title: 'System.Title', stepsXml: 'Microsoft.VSTS.TCM.Steps'};
const problem = error => error instanceof AdoError ? error.message : error.delivery ? 'ADO update was not verified; reconcile the receipt and refetch before retrying.' : error.code ? 'Local receipt or IO failed.' : error.message;
function validate(input) {
  keys(input, ['version', 'cases'], 'case-edit proposal');
  requireValue(input.version === 1 && Array.isArray(input.cases) && input.cases.length > 0 && input.cases.length <= 100 && Buffer.byteLength(JSON.stringify(input)) <= 2 * 1024 * 1024, 'Case edits need version 1, 1–100 selected cases and at most 2 MiB.');
  for (const row of input.cases) {
    keys(row, ['id', 'revision', 'title', 'steps', 'removeStepIds'], 'case edit'); adoId(row.id);
    requireValue(Number.isSafeInteger(row.revision) && row.revision > 0 && row.revision <= 2147483647, 'Every case edit needs a positive expected revision.');
    requireValue(row.title !== undefined || row.steps !== undefined, 'Supply a title or ordered steps for each selected case.');
    requireValue(row.removeStepIds === undefined || row.steps !== undefined, 'Step removals require a complete ordered steps list.');
    if (row.title !== undefined) requireValue(typeof row.title === 'string' && row.title.trim() && row.title.length <= 255 && !/[\x00-\x1f\ufffe\uffff]/.test(row.title), 'Case title must be nonempty, at most 255 characters and contain no control characters.');
  }
  requireValue(new Set(input.cases.map(row => adoId(row.id))).size === input.cases.length, 'Selected case IDs must be unique.');
}
function view(values) {
  const result = {...values};
  if (values.stepsXml !== undefined) result.steps = editableSteps(values.stepsXml, {}, {preserveOpaque: true}).rows.map(row => row.opaque
    ? {id: row.id, type: row.node.name === 'compref' ? 'Shared steps' : 'Parameterized step', preserved: true}
    : {id: row.id, type: row.node.attrs.type, action: parameterizedText(values.stepsXml.slice(row.action.openEnd, row.action.closeStart), row.action.attrs.isformatted !== 'false'), expected: parameterizedText(values.stepsXml.slice(row.expected.openEnd, row.expected.closeStart), row.expected.attrs.isformatted !== 'false')});
  return result;
}

/** Explicit content editing only. No execution, generation or source history is touched. */
export async function editAdoCases(client, workItem, {input, execute = false, approval, selected} = {}) {
  validate(input);
  requireValue(typeof execute === 'boolean', 'Case edit execution must be boolean.');
  requireValue(!execute || typeof approval === 'string' && /^[a-f0-9]{64}$/.test(approval), 'Execution requires --approval with the reviewed preview fingerprint.');
  if (selected) requireValue(execute && selected.length && new Set(selected).size === selected.length && selected.every(id => input.cases.some(row => adoId(row.id) === id)), 'Select only cases in the approved edit proposal.');
  if (execute) return client.resume('case-edits', approval, (saved, save) => editApproved(client, workItem, input, approval, saved, save, selected));
  const plan = await prepare(client, workItem, input);
  const fingerprint = digest(plan);
  await client.resume('case-edits', fingerprint, (saved, save) => {if (!saved) save({plan, outcomes: {}});});
  return {mode: 'dry-run', ...plan, fingerprint};
}

async function prepare(client, workItem, input) {
  const project = await client.projectIdentity(), isCase = await adoTestCaseType(client);
  const destination = {organizationUrl: client.configuration.organizationUrl, project: project.name, projectId: project.id};
  const cases = [], failures = [];
  for (const change of input.cases) {
    try {
      const item = await workItem(change.id);
      requireValue(isCase(item.fields['System.WorkItemType']), 'Selected work item is not in the configured test-case category.');
      requireValue(item.rev === change.revision, 'Stale case revision; refetch and obtain a fresh preview before editing.');
      const before = {}, after = {};
      if (change.title !== undefined) {
        before.title = item.fields[fieldNames.title];
        requireValue(typeof before.title === 'string', 'Source case title is missing.');
        after.title = change.title;
      }
      if (change.steps !== undefined) {
        before.stepsXml = item.fields[fieldNames.stepsXml];
        after.stepsXml = editStepsXml(before.stepsXml, item.fields, change.steps, change.removeStepIds, {preserveOpaque: true});
      }
      const ops = casePatch(item.rev, before, after);
      requireValue(Buffer.byteLength(JSON.stringify(ops)) <= client.configuration.maxResponseBytes, 'Case edit request exceeds the configured ADO body bound.');
      cases.push({id: adoId(item.id), revision: item.rev, before: view(before), after: view(after), changedFields: ops.slice(1).map(op => op.path.slice(8))});
    } catch (error) {failures.push({id: adoId(change.id), reason: `case ${change.id}: ${problem(error)}`});}
  }
  if (failures.length) throw Object.assign(new Error(`Case-edit preview refused: ${failures.map(row => row.reason).join(' ')}`), {caseFailures: failures});
  return {version: 1, destination, inputFingerprint: digest(input), cases};
}

function casePatch(revision, before, after) {
  return [{op: 'test', path: '/rev', value: revision}, ...Object.keys(fieldNames).filter(key => Object.hasOwn(after, key) && before[key] !== after[key])
    .map(key => ({op: 'add', path: `/fields/${fieldNames[key]}`, value: after[key]}))];
}

const matches = (item, values) => Object.entries(fieldNames).every(([name, field]) => !Object.hasOwn(values, name)
  || (name === 'stepsXml' ? sameStepsXml(values[name], item.fields[field]) : values[name] === item.fields[field]));

async function editApproved(client, workItem, input, approval, saved, save, selected) {
  const outcomes = input.cases.map(row => ({id: adoId(row.id), revision: row.revision, status: 'not-executed'}));
  let plan;
  try {
    plan = saved?.plan ?? await prepare(client, workItem, input);
    const project = await client.projectIdentity();
    requireValue(digest(plan) === approval && plan.inputFingerprint === digest(input) && plan.destination.projectId === project.id
      && plan.destination.organizationUrl === client.configuration.organizationUrl, 'Preview fingerprint changed; review and authorize the affected edit.');
  } catch (error) {
    const delivery = client.delivery('case-edits', true, approval);
    delivery.incomplete();
    return {mode: 'incomplete', receipt: delivery.receipt, cases: outcomes.map(row => {
      const failure = error.caseFailures?.find(item => item.id === row.id);
      return failure ? {...row, status: 'failed', reason: failure.reason} : {...row, reason: problem(error)};
    })};
  }
  const recorded = saved?.outcomes ?? {};
  save({plan, outcomes: recorded});
  const isCase = await adoTestCaseType(client);
  let delivery, receipt;
  for (const [index, change] of plan.cases.entries()) {
    const result = outcomes[index], previous = recorded[change.id];
    if (selected && !selected.includes(change.id)) {if (previous) Object.assign(result, previous); continue;}
    const record = values => {Object.assign(result, values); recorded[change.id] = {...result}; save({plan, outcomes: recorded});};
    if (previous?.status === 'completed' || previous?.status === 'no-op') {Object.assign(result, previous); continue;}
    try {
      const item = await workItem(change.id);
      requireValue(isCase(item.fields['System.WorkItemType']), 'Selected work item is no longer a test case.');
      if (matches(item, change.after) && (change.changedFields.length === 0 || item.rev > change.revision)) {
        record({status: change.changedFields.length ? 'completed' : 'no-op', updatedRevision: item.rev});
        continue;
      }
      // A newer revision with different requested fields cannot prove the earlier write was absent.
      if (['dispatching', 'uncertain'].includes(previous?.status) && item.rev !== previous.attemptRevision) {
        record({status: 'uncertain', reason: 'The case advanced after dispatch and the requested edit did not verify.'});
        continue;
      }
      requireValue(matches(item, change.before), 'Approved preview fingerprint no longer matches the requested source fields.');
      delivery ??= client.delivery('case-edits', true, approval);
      receipt = delivery.receipt;
      delivery.identified({workItemId: change.id, revision: item.rev});
      record({status: 'dispatching', attemptRevision: item.rev, receipt});
      await delivery.write('edit-case', `wit/workitems/${change.id}?api-version=7.1`, casePatch(item.rev, change.before, change.after), {patch: true});
      const after = await workItem(change.id);
      requireValue(after.rev > item.rev && matches(after, change.after), 'Case edit readback did not verify the requested content and revision.');
      delivery.verified({workItemId: change.id, revision: after.rev});
      record({status: 'completed', updatedRevision: after.rev});
    } catch (error) {
      if (!delivery && error.code) throw error;
      const status = result.status === 'dispatching' && error.delivery?.effect !== 'not-executed' ? 'uncertain' : 'failed';
      record({status, reason: error.delivery?.diagnostic ?? problem(error)});
      if (delivery) delivery.incomplete();
      delivery = undefined;
    }
  }
  delivery?.finish();
  const mode = outcomes.some(row => ['not-executed', 'failed', 'uncertain'].includes(row.status)) ? 'incomplete'
    : outcomes.every(row => row.status === 'no-op') ? 'no-op' : 'execute';
  return {mode, ...(receipt ? {receipt} : {}), cases: outcomes};
}
