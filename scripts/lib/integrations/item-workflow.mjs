import {fingerprint, keys, requireThat} from '../execution-core/data.mjs';
import {validateNativeFields} from './native-fields.mjs';
import {reviewedText} from './existing-item.mjs';

export const revisionTest = revision => ({op: 'test', path: '/rev', value: revision});
const patch = fields => Object.entries(fields).map(([name, value]) => ({op: 'add', path: '/fields/' + name, value}));
const identifier = value => /^[1-9]\d{0,19}$/.test(String(value));
const permitted = (choice, intent) => ['resolve', 'close'].includes(intent) ? choice.complete : choice.active;
function choose(choices, selection, problems) {
  const matches = choices.filter(c => permitted(c, selection.intent) && (!selection.id || c.id === selection.id));
  if (matches.length !== 1) problems.push('Select one applicable available transition by ID or exact Azure destination state.');
  return matches.length === 1 ? matches[0] : null;
}
function validateSelection(selection) {
  keys(selection, ['intent', 'id', 'fields', 'resolution'], 'transition');
  requireThat(['resolve', 'close', 'reopen', 'reactivate'].includes(selection.intent), 'Select a supported lifecycle action.');
  if (selection.id !== undefined) reviewedText(selection.id, 150);
  for (const [name, value] of Object.entries(selection.fields ?? {})) {
    requireThat(/^(?:resolution|customfield_[1-9]\d*|System\.Reason|Microsoft\.VSTS\.Common\.ResolvedReason|Custom\.[a-zA-Z0-9_.]+)$/.test(name), 'Only transition-specific fields are supported.');
    if (typeof value === 'string') reviewedText(value);
    else requireThat(value === null || typeof value === 'boolean' || Number.isFinite(value) || value && Object.keys(value).length === 1 && identifier(value.id), 'Use bounded scalar choices or native option IDs.');
  }
}
async function jiraWorkflow(client, item, selection, problems) {
  const {target, status} = item, route = `issue/${target.key}/transitions`;
  const {transitions} = await client.read(route + '?expand=transitions.fields');
  requireThat(Array.isArray(transitions) && transitions.length <= 100, 'Jira transition list unavailable.');
  const choices = transitions.filter(t => t.isAvailable !== false && t.to?.id !== status.id).map(t => {
    requireThat(identifier(t.id) && identifier(t.to.id) && t.fields && typeof t.fields === 'object', 'Missing Jira transition fields.');
    const category = t.to.statusCategory?.key;
    const fields = Object.entries(t.fields).map(([fieldId, field]) => {
      requireThat(/^[a-zA-Z][a-zA-Z0-9_]{0,150}$/.test(fieldId), 'Invalid transition field.');
      return {fieldId, required: Boolean(field.required), editable: field.operations?.includes('set') === true,
        choices: (field.allowedValues ?? []).slice(0, 100).filter(v => identifier(v.id)).map(v => ({id: String(v.id), label: reviewedText(v.value ?? v.name ?? String(v.id), 160)}))};
    });
    return {id: String(t.id), name: reviewedText(t.name, 150), state: reviewedText(t.to.name, 150), stateId: String(t.to.id), fields,
      complete: category === 'done' && ['new', 'indeterminate'].includes(status.category),
      active: ['new', 'indeterminate'].includes(category) && status.category === 'done'};
  });
  const selected = choose(choices, selection, problems);
  if (!selected) return {choices};
  const native = transitions.find(t => String(t.id) === selected.id), fields = selection.fields ?? {};
  try {
    validateNativeFields(Object.entries(native.fields).map(([fieldId, metadata]) => ({...metadata, fieldId})), fields, {creating: false, label: 'Transition'});
  } catch (error) {
    problems.push(...(error.fieldProblems?.map(p => p.field + ' ' + p.code) ?? ['Incomplete transition metadata']));
  }
  const resolution = selection.resolution ?? fields.resolution?.id ?? null;
  if (selected.complete && !identifier(resolution) || selected.active && resolution !== null ||
      Object.hasOwn(fields, 'resolution') && (fields.resolution?.id ?? null) !== resolution) problems.push('Specify the exact resulting resolution ID for closure or null for reactivation.');
  if (native.fields.resolution && selected.complete && !fields.resolution?.id) problems.push('Supply the resolution field on this transition.');
  if (resolution && native.fields.resolution?.allowedValues && !native.fields.resolution.allowedValues.some(v => String(v.id) === resolution)) problems.push('Resolution unavailable on this transition.');
  if (resolution && !native.fields.resolution?.allowedValues) {
    if (!identifier(resolution) || String((await client.read('resolution/' + resolution)).id) !== resolution) problems.push('Unknown resolution.');
  }
  return {choices, rules: fingerprint(native), selected, resolution, request: {operation: 'transition-item', route, method: 'POST', body: {transition: {id: selected.id}, fields}}};
}
async function adoWorkflow(client, item, selection, problems) {
  const {target, status, revision} = item, type = `wit/workitemtypes/${encodeURIComponent(target.type)}`;
  const meta = await client.read(type + '?api-version=7.1'), states = (await client.read(type + '/states?api-version=7.1')).value;
  const transitions = meta.transitions?.[status.state];
  requireThat(meta.name === target.type && !meta.isDisabled && Array.isArray(transitions) && transitions.length <= 100 && Array.isArray(states), 'Azure transition mappings unavailable.');
  const category = name => states.find(s => s.name === name)?.category;
  const active = name => ['Proposed', 'InProgress'].includes(category(name)), done = name => ['Completed', 'Resolved'].includes(category(name));
  const choices = transitions.filter(t => t.to !== status.state).map(t => ({id: reviewedText(t.to, 150), state: t.to,
    complete: (active(status.state) || category(status.state) === 'Resolved') && category(t.to) === (selection.intent === 'close' ? 'Completed' : 'Resolved'),
    active: done(status.state) && active(t.to)}));
  const selected = choose(choices, selection, problems);
  if (!selected) return {choices};
  const metadata = (await client.read(type + '/fields?$expand=All&api-version=7.1')).value;
  requireThat(Array.isArray(metadata) && metadata.length <= 1000, 'Azure transition fields unavailable.');
  const fields = {'System.State': selected.state, ...selection.fields};
  const options = metadata.filter(field => field.referenceName === 'System.Reason' || field.alwaysRequired && field.referenceName?.startsWith('Custom.') || Object.hasOwn(fields, field.referenceName))
    .map(field => ({name: reviewedText(field.referenceName, 200), required: Boolean(field.alwaysRequired), readOnly: Boolean(field.readOnly),
      choices: (field.allowedValues ?? []).slice(0, 100).map(value => reviewedText(String(value), 200))}));
  for (const [name, value] of Object.entries(fields)) {
    const spec = options.find(o => o.name === name);
    if (!spec || spec.readOnly || !['string', 'boolean', 'number'].includes(typeof value) || spec.choices.length && !spec.choices.includes(String(value))) problems.push(name + ' unavailable or invalid');
  }
  const body = [revisionTest(revision), ...patch(fields)];
  let reason = null;
  if (!problems.length) {
    const checked = await client.validateWorkItemUpdate(target.id, body);
    requireThat(checked.id === target.id && Object.entries(fields).every(([name, value]) => checked.fields?.[name] === value), 'Azure validation changed requested values.');
    reason = reviewedText(checked.fields['System.Reason'], 256);
  }
  return {choices, selected, options, reason, rules: fingerprint({transitions, states, options}),
    request: {operation: 'transition-item', route: `wit/workitems/${target.id}?api-version=7.1`, method: 'PATCH', body}};
}

export async function preflightItem(client, item, {comment, attachments, transition}) {
  const problems = [], jira = item.target.provider === 'jira';
  const permissions = [comment && 'ADD_COMMENTS', attachments.length && 'CREATE_ATTACHMENTS', transition && 'TRANSITION_ISSUES'].filter(Boolean);
  try {
    if (jira) {
      const result = await client.read(`mypermissions?issueKey=${item.target.key}&permissions=${permissions.join(',')}`);
      for (const name of permissions) if (result.permissions?.[name]?.havePermission !== true) problems.push('Missing ' + name);
      if (attachments.length) {
        const meta = await client.read('attachment/meta');
        if (!meta.enabled || attachments.some(a => !(a.bytes <= meta.uploadLimit))) problems.push('Attachments unavailable or too large.');
      }
    } else if (!transition || comment || attachments.length) {
      const check = await client.validateWorkItemUpdate(item.target.id, [revisionTest(item.revision)]);
      if (check.id !== item.target.id) problems.push('Item edit validation unavailable.');
    }
  } catch {problems.push('Permission or validate-only check failed.');}
  let workflow = null;
  if (transition) {
    validateSelection(transition);
    try {workflow = await (jira ? jiraWorkflow : adoWorkflow)(client, item, transition, problems);}
    catch {problems.push('Workflow metadata or native transition validation failed.');}
  }
  return {workflow, problems};
}
