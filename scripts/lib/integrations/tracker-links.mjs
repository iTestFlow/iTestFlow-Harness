import {fingerprint, unique} from '../execution-core/data.mjs';
import {adoTestCaseType} from './ado-source.mjs';
import {revisionTest} from './item-workflow.mjs';
import {check, jira, numeric, readSelected, related} from './tracker-read.mjs';
import {defect, fieldPlan, permission} from './tracker-fields.mjs';
import {reviewedText} from './existing-item.mjs';

// The complete native category list distinguishes absent specialist categories from
// inaccessible metadata. Basic projects need not define Bug or Test Case categories.
export async function adoTaskRoles(client) {
  const result = await client.read('wit/workitemtypecategories?api-version=7.1');
  const all = result.value;
  check(Array.isArray(all) && all.length > 0 && all.length <= 100 && result.count === all.length,'task-categories-unavailable');
  const categories = new Map();
  for (const category of all) {
    const name = category.referenceName?.toLowerCase();
    check(typeof name === 'string' && name && !categories.has(name) && Array.isArray(category.workItemTypes) &&
      category.workItemTypes.length <= 100,'task-categories-unavailable');
    const types = category.workItemTypes.map(t => {
      check(typeof t.name === 'string' && t.name.trim(),'task-categories-unavailable');
      return t.name.toLowerCase();
    });
    unique(types,'task category types');
    categories.set(name,new Set(types));
  }
  const member = (category,type) => typeof type === 'string' && categories.get('microsoft.' + category.toLowerCase() + 'category')?.has(type.toLowerCase()) === true;
  const configuredDefect = client.configuration.bugs?.workItemType;
  return type => {
    const task = member('task',type), requirement = member('requirement',type),
      defect = member('bug',type) || typeof configuredDefect === 'string' && typeof type === 'string' && configuredDefect.toLowerCase() === type.toLowerCase(),
      testCase = member('testcase',type);
    return {task,requirement,defect,testCase};
  };
}

export async function jiraTypeHierarchy(client,type) {
  check(type && numeric(type.id) && typeof type.name === 'string' && typeof type.subtask === 'boolean','type-metadata-unavailable');
  if (type.hierarchyLevel !== undefined) return type;
  const detail = await client.read('issuetype/' + type.id);
  check(detail.id === type.id && detail.name === type.name && detail.subtask === type.subtask,'type-changed');
  return detail;
}

export async function taskTypeFor(client,row,current,project,roles) {
  const existing = current?.item.target;
  const id = row.type ?? existing?.typeId;
  check(row.type !== null && (!existing || id === existing.typeId),'task-type-mismatch');
  if (!jira(client)) {
    const role = (roles ?? await adoTaskRoles(client))(id);
    check(role.task && !role.defect && !role.testCase && !role.requirement && typeof id === 'string' && !/[\\/?#]/.test(id),'select-native-task-category');
    return {id:reviewedText(id,150),level:0};
  }
  check(typeof id === 'string' && numeric(id),'select-native-type-id');
  let type = current?.fields.issuetype;
  if (!type) {
    const types = await client.list('issue/createmeta/' + project.key + '/issuetypes',{itemsKey:'issueTypes',maxItems:200});
    const selected = types.filter(t => t.id === id);
    check(selected.length === 1,'type-not-creatable');
    type = selected[0];
  }
  type = await jiraTypeHierarchy(client,type);
  const {issueTypes = {},testManagement} = client.configuration;
  // Native level zero is shared. A reviewed mapping cannot override a clear
  // conflicting native role; names only veto a mapping, never establish one.
  const name = reviewedText(type.name,150);
  const excluded = /^(?:story|user[ -]?story|pbi|product[ -]?backlog[ -]?item|requirement|epic|feature|bug|defect|case|test(?:[- ]?(?:case|plan|set|execution|precondition))?|precondition)$/i;
  check(type.id === id && !excluded.test(name.trim()) && ![name,id].includes(issueTypes.bug ?? 'Bug') &&
    ![issueTypes.requirement,testManagement?.testIssueTypeId].includes(id) &&
    (type.subtask === true && type.hierarchyLevel === -1 && id !== issueTypes.task ||
    type.subtask === false && type.hierarchyLevel === 0 && id === issueTypes.task),'unsupported-or-unmapped-task-type');
  return {id,name,level:type.hierarchyLevel};
}

export async function requirement(client,current,selection) {
  const {target} = current.item;
  if (jira(client)) {
    const type = current.fields.issuetype;
    const configured = client.configuration.issueTypes?.requirement;
    // Tasks and requirements share level zero. Names can veto a mapping, never establish one.
    check(configured && configured === target.typeId && (selection === undefined || selection === configured),
      'verify-jira-requirement-mapping');
    const excluded = /^(?:task|sub[- ]?task|epic|feature|bug|defect|case|test(?:[- ]?(?:case|plan|set|execution|precondition))?|precondition)$/i;
    check(type.hierarchyLevel === 0 && type.subtask === false && !excluded.test(target.type.trim()) &&
      target.typeId !== client.configuration.testManagement?.testIssueTypeId && !await defect(client,current),
      'ambiguous-or-excluded-jira-requirement');
  } else {
    const category = await client.read('wit/workitemtypecategories/Microsoft.RequirementCategory?api-version=7.1');
    check(category.referenceName === 'Microsoft.RequirementCategory' && Array.isArray(category.workItemTypes) &&
      category.workItemTypes.filter(t => t.name === target.type).length === 1 && !await defect(client,current),'select-requirement-category');
  }
}

export async function testingPlan(client,current,input) {
  await requirement(client,current,input.requirementType);
  const fields = input.fields === undefined ? {} : input.fields;
  check(fields && typeof fields === 'object' && !Array.isArray(fields) &&
    Object.keys(fields).every(id => client.configuration.testingFields?.includes(id)), 'unmapped-testing-field');
  const values = {...fields};
  if (input.tags !== undefined) values[jira(client) ? 'labels' : 'System.Tags'] = input.tags;
  check(Object.keys(values).length,'select-testing-metadata');
  return fieldPlan(client,current,values);
}

async function relation(client,kind,id) {
  const coverage = kind === 'case-requirement';
  if (!jira(client)) {
    const type = coverage ? 'Microsoft.VSTS.Common.TestedBy-Reverse' : 'System.LinkTypes.Related';
    const result = await client.relationTypes();
    const entries = result.value.filter(t => t.referenceName === type);
    const attrs = entries[0]?.attributes;
    check(entries.length === 1 && attrs?.enabled === true && attrs.usage === 'workItemLink' &&
      (coverage ? attrs.directional === true && attrs.isForward === false : attrs.directional === false && attrs.topology === 'network'),
    'unsupported-relation');
    return {type,rules:fingerprint(entries[0])};
  }
  const {issueLinkTypes} = await client.read('issueLinkType');
  check(Array.isArray(issueLinkTypes) && issueLinkTypes.length <= 500, 'missing-link-definitions');
  const matches = issueLinkTypes.filter(t => (!id || String(t.id) === id) && (coverage ?
    t.outward?.toLowerCase() === 'tests' && ['tested by','is tested by'].includes(t.inward?.toLowerCase()) :
    t.outward?.toLowerCase() === 'relates to' && t.inward?.toLowerCase() === 'relates to'));
  check(matches.length === 1 && numeric(matches[0].id), 'ambiguous-link-type-or-direction');
  const {outward,inward} = matches[0];
  return {type:String(matches[0].id),outward,inward,rules:fingerprint(matches[0])};
}

function edges(current) {
  if (current.item.target.provider === 'jira') check(Array.isArray(current.fields.issuelinks) &&
    current.fields.issuelinks.every(link => numeric(link.type?.id) && !!link.inwardIssue !== !!link.outwardIssue),'incomplete-links');
  const links = related(current);
  check(links.length <= 500 && links.every(l => l.key && l.type),'unverified-link-destination');
  return links;
}

export async function linkPlan(client,current,input,management) {
  const j = jira(client), {target,revision} = current.item;
  const to = await readSelected(client,input.to,[],true), other = to.item.target;
  check(target.id !== other.id,'self-link');
  const coverage = input.kind === 'case-requirement';
  let caseRevision = null;
  if (coverage) {
    if (j) {
      check(management?.provider === 'xray','native-case-required');
      const test = await management.readCase(target.key);
      check(String((await management.nativeStory(other.key)).id) === String(other.id),'unverified-coverage-endpoint');
      caseRevision = test.fingerprint;
      check(test.nativeId === String(target.id),'case-identity-mismatch');
    } else check((await adoTestCaseType(client))(target.type),'native-case-required');
  } else if (input.kind === 'task-requirement') await taskTypeFor(client,{},current,current.project);
  else check(await defect(client,current),'configured-defects-only');
  if (input.kind === 'related-defects') check(await defect(client,to),'expected-defect');
  else await requirement(client,to,input.requirementType);
  await permission(client,target.key,'LINK_ISSUES');
  await permission(client,other.key,'LINK_ISSUES');
  const {rules,...definition} = await relation(client,input.kind,input.linkType);
  const existing = edges(current), destination = edges(to);
  function relevant(links,key) {
    return links.filter(link => {
      if (link.key !== key) return false;
      check(!['parent','child'].includes(link.type) && !String(link.type).startsWith('System.LinkTypes.Hierarchy-'),
        'conflicting-hierarchy');
      return String(link.type) === definition.type || !j && coverage && String(link.type).startsWith('Microsoft.VSTS.Common.TestedBy-');
    });
  }
  const pair = relevant(existing,other.key), reverse = relevant(destination,target.key);
  check(pair.length === reverse.length && pair.length <= 1 && pair.every(l => String(l.type) === definition.type &&
    (!j || !coverage || l.direction === 'outward')) && reverse.every(l => String(l.type) ===
    (!j && coverage ? 'Microsoft.VSTS.Common.TestedBy-Forward' : definition.type) && (!j || !coverage || l.direction === 'inward')),
  'conflicting-or-incomplete-relationship');
  const after = {from:target.key,to:other.key,...definition};
  const result = {endpoint:other,caseRevision,before:pair.length ? after : null,after,changes:['link'],rules,
    preserved:existing.map(link => fingerprint(link)), preservedTarget:destination.filter(l => l.key === target.key).map(l => fingerprint(l))};
  if (pair.length) return {...result,skip:'already-linked'};
  const request = j ? {route:'issueLink',method:'POST',body:{type:{id:definition.type},inwardIssue:{key:target.key},outwardIssue:{key:other.key}}}
    : {route:`wit/workitems/${target.key}?api-version=7.1`,method:'PATCH',body:[revisionTest(revision),{op:'add',path:'/relations/-',
      value:{rel:definition.type,url:`${target.site}/_apis/wit/workitems/${other.key}`}}]};
  if (!j) {
    const validated = await client.validateWorkItemUpdate(target.key,request.body);
    check(validated.id === target.id,'link-validation-mismatch');
  }
  return {...result, request:{operation:'link-items',...request}};
}

export async function zephyrLink(client,management,key,input) {
  check(management.provider === 'zephyr-scale' && !input.linkType,'unsupported-link-type');
  const test = await management.readCase(key), to = await readSelected(client,input.to);
  await requirement(client,to,input.requirementType);
  const endpoint = to.item.target;
  await permission(client,endpoint.key,'LINK_ISSUES');
  check(Number.isSafeInteger(Number(endpoint.id)) && test.id === key,'case-identity-mismatch');
  const links = await management.issueLinks(key);
  unique(links,'Zephyr links');
  const after = {from:key,to:endpoint.key,type:'zephyr-issue'}, linked = links.includes(String(endpoint.id));
  return {item:{key,id:test.nativeId,revision:test.fingerprint,provider:management.provider},endpoint,before:linked ? after : null,after,
    preserved:links.map(id => fingerprint(id)),changes:['link'],...(linked ? {skip:'already-linked'} : {}),
    request:{operation:'link-case-story',route:`plugin/testcases/${key}/links/issues`,method:'POST',body:{issueId:Number(endpoint.id)}}};
}

export async function verifyLink(client,management,input,plan) {
  const native = management?.provider === 'zephyr-scale';
  const source = native ? null : await readSelected(client,plan.key,[],true);
  if (source) check(fingerprint(source.item.target) === fingerprint(plan.item.target),'link-source-changed');
  const fresh = native ? await zephyrLink(client,management,plan.key,input) :
    await linkPlan(client,source,input,management);
  check(fresh.skip && fingerprint(fresh.endpoint) === fingerprint(plan.endpoint) && fingerprint(fresh.after) === fingerprint(plan.after) &&
    (plan.preservedTarget ?? []).every(hash => fresh.preservedTarget.includes(hash)) && plan.preserved.every(hash => fresh.preserved.includes(hash)) && (!native || fresh.item.id === plan.item.id),'link-readback-mismatch');
  return {workItemId:plan.endpoint.id,sourceId:native ? plan.item.id : plan.item.target.id};
}
