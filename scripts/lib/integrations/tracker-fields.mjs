import {data, fingerprint, keys} from '../execution-core/data.mjs';
import {escapeHtml} from '../requirements/review.mjs';
import {resolveTeamMentions} from '../requirements/mentions.mjs';
import {adoGuid} from './config.mjs';
import {allowedFieldValue, derivedClassificationField, bugWorkItemType, equivalentFieldValue, validFieldType, workItemField} from './bug-fields.mjs';
import {nativeFieldValues, sameFieldValue, validateFieldMetadata, validateNativeFields} from './native-fields.mjs';
import {createJiraContextSource} from './jira-context.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {reviewedText} from './existing-item.mjs';
import {check, fieldNames, jira, list, readSelected, selectedKey} from './tracker-read.mjs';

export async function permission(client, key, name) {
  if (!jira(client)) return;
  const scope = key === undefined ? 'projectKey=' + client.configuration.project : 'issueKey=' + selectedKey(client,key);
  const result = await client.read('mypermissions?' + scope + '&permissions=' + name);
  check(result.permissions?.[name]?.havePermission === true, 'permission-denied');
}

export async function defect(client, current) {
  const config = client.configuration, {target} = current.item;
  if (!jira(client)) return target.type === await bugWorkItemType(client.read, config.bugs ?? {});
  const type = current.fields.issuetype;
  return !type.subtask && (type.hierarchyLevel === undefined || type.hierarchyLevel === 0) &&
    [target.typeId,target.type].includes(config.issueTypes?.bug ?? 'Bug') && target.typeId !== config.testManagement?.testIssueTypeId;
}

export function jiraFields(metadata) {
  check(metadata && !Array.isArray(metadata) && typeof metadata === 'object', 'metadata-unavailable');
  return validateFieldMetadata(Object.entries(metadata).map(([fieldId, spec]) => {
    check(!spec.fieldId || spec.fieldId === fieldId, 'ambiguous-field');
    return {...spec, fieldId};
  }));
}

export async function metadata(client, current, selected) {
  const {key, type} = current.item.target;
  if (jira(client)) return jiraFields((await client.read(`issue/${key}/editmeta`)).fields);
  check(!/[\/\\?#]/.test(type));
  const result = await client.read(`wit/workitemtypes/${encodeURIComponent(type)}/fields?$expand=All&api-version=7.1`);
  const entries = list(result.value.map(field => field.referenceName), 1000);
  check(result.count === undefined || result.count === entries.length, 'incomplete-fields');
  const fields = [];
  let catalog;
  if (!selected) {
    const definitions = await client.list('wit/fields?api-version=7.1');
    catalog = new Map(definitions.map(f => [f.referenceName,f]));
    check(catalog.size === definitions.length,'ambiguous-field');
  }
  for (const entry of result.value) {
    const id = entry.referenceName;
    if (selected && !selected.includes(id) && !entry.alwaysRequired) continue;
    if (!selected && fields.length === 101) break;
    check(/^[A-Za-z][A-Za-z0-9_.]{0,199}$/.test(id));
    let detail = catalog?.get(id);
    if (catalog && !detail && !entry.alwaysRequired) {
      fields.push({fieldId:id,name:entry.name ?? id,metadataUnavailable:true,operations:[]});
      continue;
    }
    try {detail ??= await client.read(`wit/fields/${id}?api-version=7.1`);}
    catch (error) {
      if (error.status !== 404 || error.adoCode !== 'TF51535' || error.fieldReference !== id || !derivedClassificationField(id)) throw error;
      detail = {referenceName:id,readOnly:true};
      fields.push({...workItemField(entry,detail,{unavailable:true}),fieldId:id,operations:[]});
      continue;
    }
    check(detail.referenceName === id && typeof detail.readOnly === 'boolean' && typeof detail.type === 'string', 'metadata-unavailable');
    const field = workItemField(entry, detail);
    fields.push({...field, fieldId:id, required:field.alwaysRequired, operations:field.readOnly ? [] : ['set']});
  }
  return fields;
}

const restricted = /verdict|resolution|resolved|closed|retest|test.?result|automation|evidence|worklog|completed.?work|fix.?ver|password|credential|token|secret/i;
const adoStandard = ['System.Title','System.Description','System.Tags','System.AssignedTo','Microsoft.VSTS.TCM.ReproSteps',
  'Microsoft.VSTS.Common.Priority','Microsoft.VSTS.Common.Severity','Microsoft.VSTS.TCM.SystemInfo','Microsoft.VSTS.Build.FoundIn'];
const jiraStandard = ['summary','description','environment','priority','labels','assignee'];
function supported(client, field, task = false) {
  const id = field.fieldId, map = client.configuration.bugs?.fieldMap ?? {};
  if (task) {
    if (jira(client) && id === 'resolution') return !!task.transition && field.schema?.type === 'resolution';
    if (['Microsoft.VSTS.Common.Activity','Microsoft.VSTS.CMMI.TaskType',
      'Microsoft.VSTS.Scheduling.OriginalEstimate','Microsoft.VSTS.Scheduling.RemainingWork'].includes(id)) return true;
    if (/actual.?((work|effort)|hours|time)|time.?spent|work.?log|completed.?work|estimate|remaining.?work|time.?tracking/i.test(id + ' ' + field.name)
      || ['environment','Microsoft.VSTS.TCM.ReproSteps','Microsoft.VSTS.Common.Severity','Microsoft.VSTS.TCM.SystemInfo','Microsoft.VSTS.Build.FoundIn'].includes(id)) return false;
  }
  if (restricted.test(id + ' ' + field.name) || [map.fix,map.resolution].includes(id)) return false;
  return jira(client) ? jiraStandard.includes(id) || /^customfield_[1-9]\d*$/.test(id) && !['user','resolution','securitylevel','project','issuetype'].includes(field.schema?.items ?? field.schema?.type)
    : adoStandard.includes(id) || /^Custom\./.test(id) && !field.isIdentity && !/identity|history/i.test(field.type);
}

function option(value) {
  if (value === null || typeof value !== 'object') return typeof value === 'string' ? reviewedText(value) : value;
  if (Array.isArray(value)) return value.map(option);
  if (value.accountId) return {accountId:reviewedText(value.accountId)};
  const label = value.value ?? value.name ?? value.displayName;
  const id = value.id === undefined ? null : adoGuid(value.id) ? value.id : reviewedText(String(value.id),200);
  return {id, label:label ? reviewedText(String(label)) : null};
}
export function describe(client, field, task = false) {
  const id = reviewedText(field.fieldId,200);
  if (/password|secret|token|credential|cookie|apikey/i.test(id + field.name))
    return {id, supported:false, withheld:true};
  const values = field.allowedValues ?? [];
  const time = task && id === 'timetracking' && field.schema?.type === 'timetracking' && field.schema.system === id;
  return {id, name:reviewedText(field.name), type:field.type ?? field.schema?.type ?? 'unknown', required:field.required === true,
    readOnly:!(field.operations.includes('set') || time && field.operations.includes('edit')),
    supported:!!time || supported(client,field,task), identity:field.isIdentity || field.schema?.type === 'user',
    ...(field.defaultValue !== undefined ? {default:option(field.defaultValue)} : {hasDefault:!!field.hasDefaultValue}),
    ...(field.allowedValues ? {choices:values.slice(0, 30).map(option), more:values.length > 30} : {})};
}

export async function trackerFields(client, input) {
  keys(input, ['item','fields','task'], 'fields');
  check(input.task === undefined || typeof input.task === 'boolean','invalid-task-context');
  if (input.item === undefined) {
    check(!input.fields && !input.task, 'select-item-for-fields');
    const config = client.configuration;
    const types = jira(client) ? (await createJiraContextSource(client).metadata()).types :
      (await client.list('wit/workitemtypes?api-version=7.1')).map(t => ({id:t.referenceName ?? t.name,name:t.name}));
    list(types.map(t => t.id),200);
    return data({provider:jira(client) ? 'jira' : 'ado',site:config.siteUrl ?? config.organizationUrl,project:config.project,
      types:types.map(({id,name}) => ({id:reviewedText(id,200),name:reviewedText(name,200)})),complete:true});
  }
  const names = input.fields && fieldNames(client,input.fields);
  const current = await readSelected(client, input.item);
  // Explicit task context verifies native role before exposing task-only fields.
  // Ordinary field discovery retains the same requests and semantics.
  if (input.task) await (await import('./tracker-links.mjs')).taskTypeFor(client,{},current,current.project);
  const all = await metadata(client, current, names), config = input.task ? {} : client.configuration.bugs ?? {};
  const visible = all.filter(f => !names || names.includes(f.fieldId));
  const missing = (names ?? []).filter(name => !visible.some(f => f.fieldId === name));
  const configured = Object.fromEntries(visible.filter(f => supported(client,f,input.task) && Object.hasOwn(config.fields ?? {},f.fieldId))
    .map(f => [f.fieldId,option(config.fields[f.fieldId])]));
  return data({...current.item, fields:visible.slice(0,100).map(f => describe(client,f,input.task)), unavailable:missing, mappings:config.fieldMap ?? {},
    configuredDefaults:configured, complete:!missing.length && !visible.some(f => f.metadataUnavailable) && visible.length <= 100,
    limitations:['Defaults are for creation. Updates preserve unspecified values.', jira(client) ?
      'Edit metadata can omit managed fields and conditional rules. No atomic revision guard.' : 'Conditional rules require validateOnly.']});
}

export function adoPatch(item, changes) {
  return {operation:'update-item', method:'PATCH', route:`wit/workitems/${item.target.id}?api-version=7.1`,
    body:[{op:'test', path:'/rev', value:item.revision}, ...Object.entries(changes).map(([id,value]) => ({op:'add', path:'/fields/' + id, value}))]};
}

export function matches(client, spec, expected, actual) {
  if (expected === null) return actual == null;
  if (spec.fieldId === 'labels') return Array.isArray(actual) && expected.every(tag => actual.includes(tag));
  if (jira(client)) return sameFieldValue(actual, expected);
  if (spec.fieldId === 'System.AssignedTo') return expected === actual?.id;
  return equivalentFieldValue(spec,expected,actual);
}

async function assignment(client, key, value) {
  if (!jira(client)) {
    check(adoGuid(value), 'select-native-assignee');
    const [person] = await resolveTeamMentions(client, [value]);
    check(person.id === value.toLowerCase(), 'invalid-assignee');
    return person.id;
  }
  await permission(client,key,'ASSIGN_ISSUES');
  check(typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value), 'select-native-assignee');
  const scope = key === undefined ? 'project=' + client.configuration.project : 'issueKey=' + key;
  const people = await client.read('user/assignable/search?' + scope + '&accountId=' + encodeURIComponent(value) + '&startAt=0&maxResults=2');
  check(Array.isArray(people) && people.length === 1 && people[0].accountId === value && people[0].active === true, 'invalid-assignee');
  return {accountId:value};
}

export function reviewedValue(value) {
  if (typeof value === 'string' && value) reviewedText(value, 16000);
  else if (value && typeof value === 'object') for (const child of Object.values(value)) reviewedValue(child);
  return value;
}

export async function fieldPlan(client, current, values, {transition,task} = {}) {
  const {item, fields:existing} = current, {key} = item.target, j = jira(client);
  const names = fieldNames(client,Object.keys(nativeFieldValues(values)));
  if (!transition && !task?.creating) await permission(client,key,'EDIT_ISSUES');
  const specs = task?.specs ?? transition?.fields ?? await metadata(client,current,names);
  const missing = task?.creating ? [] : specs.filter(s => s.required && !s.readOnly && !Object.hasOwn(existing,s.fieldId) && !names.includes(s.fieldId)).map(s => s.fieldId);
  if (missing.length) {
    const extra = await readSelected(client,key,missing);
    check(extra.item.revision === item.revision && extra.item.target.id === item.target.id, 'stale-required-fields');
    for (const id of missing) existing[id] = extra.fields[id];
  }
  const changes = {}, before = {}, problems = [], types = [];
  for (const id of names) {
    const spec = specs.find(f => f.fieldId === id);
    if (!spec || !supported(client,spec,task) || !spec.operations.includes('set')) {
      problems.push({field:id, code:'restricted-or-unavailable'}); continue;
    }
    const old = existing[id] ?? null;
    let value = values[id];
    if (['System.AssignedTo','assignee'].includes(id)) {
      try {value = await assignment(client,key,value);}
      catch {problems.push({field:id,code:'not-assignable'}); continue;}
      before[id] = old ? option(old) : null;
    } else {
      reviewedValue(value);
      // Native option URLs and user profile properties are not approval content.
      before[id] = j && old && typeof old === 'object' && old.type !== 'doc' ? option(old) : reviewedValue(old);
      if (['summary','System.Title'].includes(id)) check(typeof value === 'string' && value.trim(), 'title-required');
      if (!task && (typeof old === 'string' || old?.type === 'doc')) check(!/pom-harness|itestflow|verdict|<img\b|<a\b|mediaSingle|"type":"(?:media|mention)"/i.test(JSON.stringify(old)), 'preserve-existing-evidence');
      if (id === 'labels' || id === 'System.Tags') {
        const tags = list(value,30);
        check(tags.every(tag => typeof tag === 'string' && (j ? /^[\w.-]{1,100}$/.test(tag) : tag.trim() === tag && /^[^;\r\n]{1,100}$/.test(tag))), 'invalid-testing-tag');
        const previous = j ? old ?? [] : (old ?? '').split(';').map(x => x.trim()).filter(Boolean);
        check(Array.isArray(previous) && previous.every(t => typeof t === 'string'));
        const merged = [...new Set([...previous,...tags])];
        value = j ? merged : merged.join('; ');
      } else if (value !== null && (['description','environment'].includes(id) || spec.schema?.custom?.endsWith(':textarea'))) {
        value = jiraTextDocument(reviewedText(value));
      } else if (value !== null && /^html$/i.test(spec.type)) value = '<p>' + escapeHtml(reviewedText(value)).replace(/\r?\n/g,'<br>') + '</p>';
    }
    if (!j && (value === null ? spec.required : !validFieldType(spec,value) || spec.allowedValues?.length && !allowedFieldValue(spec,value)))
      problems.push({field:id, code:'invalid-type-or-choice'});
    if (j && value !== null && ['option','priority','resolution'].includes(spec.schema?.type) &&
        (!Array.isArray(spec.allowedValues) || !spec.allowedValues.length || Object.keys(value).some(k => k !== 'id')))
      problems.push({field:id,code:'select-native-choice-id'});
    changes[id] = value;
    types.push({fieldId:id,type:spec.type ?? spec.schema?.type ?? 'unknown'});
  }
  if (!j) for (const spec of specs) {
    if (spec.required && !spec.readOnly && !Object.hasOwn(changes,spec.fieldId) && existing[spec.fieldId] == null &&
      !(task?.creating && (spec.defaultValue != null || ['System.State','System.Reason','System.AreaPath','System.IterationPath'].includes(spec.fieldId))))
      problems.push({field:spec.fieldId,code:'required'});
  }
  if (j) {
    try {validateNativeFields(specs, changes, {existing,creating:!!task?.creating});}
    catch (error) {if (!error.fieldProblems) throw error; problems.push(...error.fieldProblems);}
  }
  if (problems.length) return {problems, choices:specs.filter(s => problems.some(p => p.field === s.fieldId)).map(s => describe(client,s,task))};
  if (task) return {before,after:changes,types};
  const request = j ? {operation:'update-item', method:'PUT', route:'issue/' + key, body:{fields:changes}} : adoPatch(item,changes);
  if (j && changes.labels && specs.find(s => s.fieldId === 'labels').operations.includes('add')) {
    const {labels,...fields} = changes;
    const additions = labels.filter(label => !existing.labels?.includes(label));
    request.body = {fields,...(additions.length ? {update:{labels:additions.map(add => ({add}))}} : {})};
  }
  const result = {before, after:changes, types, rules:fingerprint(specs), request};
  if (transition) return result;
  if (types.every(spec => matches(client,spec,changes[spec.fieldId],existing[spec.fieldId]))) return {...result,skip:'already-set'};
  if (!j) {
    const checked = await client.validateWorkItemUpdate(key, request.body);
    check(checked.id === key && types.every(s => matches(client,s,changes[s.fieldId],checked.fields?.[s.fieldId])), 'validate-only-mismatch');
  }
  return result;
}
