import {data,fingerprint,keys,unique} from '../execution-core/data.mjs';
import {adoTaskRoles,taskTypeFor} from './tracker-links.mjs';
import {validateFieldMetadata,nativeFieldValues} from './native-fields.mjs';
import {check,fieldNames,jira,readSelected,related,selectedKey,problem,numeric} from './tracker-read.mjs';
import {adoPatch,describe,fieldPlan,matches,metadata,permission} from './tracker-fields.mjs';
import {available} from './tracker-workflow.mjs';
import {effort,estimates,estimateFields,seconds} from './task-estimates.mjs';
import {parentKey,parentPatch,taskParent} from './task-parent.mjs';

export async function taskBatch(client,project,input) {
  keys(input,['rows','requestId','estimates','azureUnit'],'task batch');
  check(Array.isArray(input.rows) && input.rows.length && input.rows.length <= 20,'select-1-to-20-task-rows');
  check(!jira(client) || input.azureUnit === undefined,'unexpected-azure-unit');
  const select = async value => jira(client) && numeric(value) ?
    (await readSelected(client,String(value))).item.target.key : selectedKey(client,value,project);
  const rows = [];
  for (const row of input.rows) {
    keys(row,['item','type','parent','fields','estimates','transition'],'task row');
    if (row.item !== undefined) row.item = await select(row.item);
    else check(row.transition === undefined,'create-at-initial-state');
    if (row.parent !== undefined) row.parent = await select(row.parent);
    const fields = nativeFieldValues(row.fields);
    row.fields = Object.fromEntries(Object.keys(fields).sort().map(id => [id,fields[id]]));
    rows.push(row);
  }
  unique(rows.filter(r => r.item !== undefined).map(r => r.item),'task updates');
  return {...input,verb:'task',rows,items:rows.map((_,i) => i+1)};
}

async function taskFields(client,current,taskType,choice,row,estimate,attach) {
  const j = jira(client), creating = !row.item, values = {...row.fields}, problems = [...estimate.problems];
  const title = j ? 'summary' : 'System.Title';
  if (creating && !values[title]) problems.push({field:title,code:'required'});
  if (!j) Object.assign(values,estimate.values);
  const names = fieldNames(client,Object.keys(values));
  const specs = j && creating ? validateFieldMetadata(await client.list('issue/createmeta/' + current.project.key +
    '/issuetypes/' + taskType.id,{itemsKey:'fields',maxItems:1000})) : choice?.fields ?? await metadata(client,current,names);
  const spec = id => specs.find(s => s.fieldId === id);
  const writable = id => spec(id)?.operations.includes('set');
  if (j && creating) {
    await permission(client,undefined,'CREATE_ISSUES');
    for (const [id,value] of [['project',current.project.id],['issuetype',taskType.id]]) {
      const field = spec(id);
      if (field && (!writable(id) || field.allowedValues && !field.allowedValues.some(v => v.id === value)))
        problems.push({field:id,code:'invalid-destination'});
    }
  }
  if (j && attach) {
    if (!writable('parent')) problems.push({field:'parent',code:'parent-not-writable'});
    if (spec('parent')?.allowedValues && !spec('parent').allowedValues.some(v => v.key === row.parent))
      problems.push({field:'parent',code:'parent-not-allowed'});
    if (!creating) await permission(client,row.item,'LINK_ISSUES');
  } else if (j && spec('parent')?.required && !current.fields.parent) problems.push({field:'parent',code:'required'});
  const editTime = j && !creating && spec('timetracking')?.operations.includes('edit');
  let tracking = estimate.values, remainingEstimatePreserved = false;
  // Jira can couple Original and Remaining before any work is logged. Avoid a
  // surprising second effect: preserve the exact known Remaining value in the
  // same documented edit, or hold if it cannot be represented safely.
  if (j && !creating && Object.hasOwn(tracking,'originalEstimate') && !Object.hasOwn(tracking,'remainingEstimate')) {
    const before = effort(true,current.fields);
    if (!(before.timeSpentSeconds > 0)) {
      const remaining = before.remainingEstimateSeconds;
      if (!editTime || remaining === null || remaining % 60 !== 0)
        problems.push({field:'remaining',code:'explicit-remaining-estimate-required'});
      else {
        tracking = {...tracking,remainingEstimate:remaining/60 + 'm'};
        remainingEstimatePreserved = true;
      }
    }
  }
  if (j && estimate.review) {
    const field = spec('timetracking');
    if (!(editTime || writable('timetracking')) || field.schema?.type !== 'timetracking' || field.schema.system !== 'timetracking')
      problems.push({field:'timetracking',code:'unsupported-estimates'});
    else await permission(client,row.item,'WORK_ON_ISSUES');
  }
  if (j && spec('timetracking')?.required && !estimate.review && current.fields.timetracking?.originalEstimateSeconds == null)
    problems.push({field:'timetracking',code:'required'});
  if (!j) for (const id of Object.keys(estimate.values)) if (spec(id)?.type?.toLowerCase() !== 'double')
    problems.push({field:id,code:'unsupported-estimate-field'});
  const ordinary = j ? specs.filter(s => !['parent','issuetype','project','timetracking'].includes(s.fieldId)) : specs;
  const result = await fieldPlan(client,current,values,{transition:choice,task:{creating,specs:ordinary,transition:!!choice}});
  if (result.problems || problems.length) return {problems:[...problems,...(result.problems ?? [])],choices:result.choices ?? []};
  if (j && estimate.review) {
    result.before.timetracking = effort(true,current.fields);
    result.after.timetracking = tracking;
    if (remainingEstimatePreserved) result.remainingEstimatePreserved = true;
    if (editTime) result.editTime = true;
  }
  if (j && !creating && values.labels && spec('labels')?.operations.includes('add')) result.addLabels = true;
  return {...result,rules:fingerprint([specs,choice?.rules ?? null])};
}

function requestFor(client,current,plan,creating) {
  const {taskType,attach,endpoint,transition,after} = plan, {item,project} = current;
  const operation = creating ? 'create-task' : transition ? 'transition-item' : 'update-item';
  if (jira(client)) {
    const fields = {...after};
    const update = {};
    if (plan.editTime) {
      update.timetracking = [{edit:fields.timetracking}];
      delete fields.timetracking;
    }
    if (plan.addLabels) {
      const labels = fields.labels.filter(tag => !current.fields.labels?.includes(tag));
      if (labels.length) update.labels = labels.map(add => ({add}));
      delete fields.labels;
    }
    if (attach) fields.parent = {key:endpoint.key};
    if (creating) Object.assign(fields,{project:{id:project.id},issuetype:{id:taskType.id}});
    const route = creating ? 'issue' : 'issue/' + item.target.key + (transition ? '/transitions' : '');
    return {operation,method:creating || transition ? 'POST' : 'PUT',route,
      body:{fields,...(Object.keys(update).length ? {update} : {}),...(transition ? {transition:{id:transition.id}} : {})}};
  }
  const patch = adoPatch(item,{...after,...(transition ? {'System.State':transition.to} : {})});
  if (attach) patch.body.push(parentPatch(endpoint));
  if (!creating) return {...patch,operation};
  return {operation,method:'POST',route:'wit/workitems/$' + encodeURIComponent(taskType.id) + '?api-version=7.1',body:patch.body.slice(1)};
}

function sameValues(client,plan,fields) {
  return plan.types.every(t => matches(client,t,plan.after[t.fieldId],fields[t.fieldId])) &&
    (!plan.after.timetracking || Object.entries(seconds(plan.after.timetracking)).every(([k,n]) => fields.timetracking?.[k] === n));
}

const standard = j => j ? ['summary','description','labels','assignee','priority'] :
  ['System.Title','System.Description','System.Tags','System.AssignedTo','Microsoft.VSTS.Common.Priority'];
function projection(j,names) {
  return [...new Set([...names,...standard(j),...estimateFields(j),...(j ? [] : ['Microsoft.VSTS.Scheduling.CompletedWork'])])];
}
function preserved(j,fields,plan) {
  const keep = effort(j,fields);
  for (const id of Object.keys(j ? seconds(plan.after.timetracking ?? {}) : plan.after)) delete keep[id];
  for (const id of standard(j)) if (!Object.hasOwn(plan.after,id)) keep[id] = fields[id] ?? null;
  if (j && !plan.transition) keep.status = fields.status.id;
  return fingerprint(keep);
}
function unchangedLinks(current) {
  return fingerprint(related(current).filter(l => !['parent','System.LinkTypes.Hierarchy-Reverse'].includes(l.type))
    .map(link => fingerprint(link)).sort());
}

export async function prepareTask(client,batch,key,binding,dispatch,prior,journal) {
  const row = batch.rows[key-1], j = jira(client), creating = row.item === undefined;
  try {
    const actor = fingerprint((await client.identity({fresh:true})).accountId), project = await client.projectIdentity();
    check(project.id === binding.projectId,'destination-changed');
    const names = fieldNames(client,Object.keys(row.fields));
    check(!names.some(id => estimateFields(j).includes(id) || ['parent','project','issuetype'].includes(id)),'use-task-inputs');
    const estimate = estimates(j,batch,row);
    const read = () => readSelected(client,row.item,projection(j,names),true);
    const current = creating ? {project,item:{target:{type:row.type}},fields:{}} : await read();
    const snapshot = dispatch && j && !creating ? fingerprint(current) : null;
    const roles = j ? undefined : await adoTaskRoles(client);
    const taskType = await taskTypeFor(client,row,creating ? null : current,project,roles);
    const previous = creating ? undefined : parentKey(current);
    check(!previous || row.parent === undefined || row.parent === previous,'parent-replacement-forbidden');
    const parent = row.parent ?? previous, attach = !!parent && !previous;
    check(!parent || parent !== row.item,'self-parent');
    check(taskType.level !== -1 || parent && (creating || previous),'subtask-needs-parent');
    const base = {key,actor,taskType,attach,estimates:estimate.review,problems:[],
      limitations:j ? ['Jira enforces conditional rules at dispatch. Fresh reads are not atomic.'] :
        attach ? ['Azure child creation or attachment has no conditional guard on the parent revision; parent freshness uses best-effort native reads.'] : [],
      ...(creating ? {} : {item:current.item})};
    let choice;
    if (row.transition !== undefined) {
      const choices = (await available(client,current,true)).filter(t => t.eligible);
      const selected = choices.filter(t => t.id === row.transition);
      if (selected.length !== 1) return data({...base,problems:['select-task-transition'],
        choices:choices.map(({rules,fields,...t}) => ({...t,fields:(fields ?? []).map(f => describe(client,f,{transition:true}))}))});
      choice = selected[0];
      const {rules,fields,...transition} = choice;
      base.transition = {...transition,from:current.item.state};
    }
    const result = await taskFields(client,current,taskType,choice,row,estimate,attach);
    if (result.problems) return data({...base,...result});
    const plan = {...base,...result,changes:[...Object.keys(result.after),...(attach ? ['parent'] : []),...(choice ? ['state'] : [])]};
    check(plan.changes.length,'select-task-change');
    if (!creating) {
      plan.content = fingerprint([current.fields.status ?? null,names.map(n => current.fields[n] ?? null),effort(j,current.fields)]);
      plan.preserved = preserved(j,current.fields,plan);
      plan.preservedTarget = unchangedLinks(current);
      if (!choice && !attach && sameValues(client,plan,current.fields)) plan.skip = 'already-set';
    }
    // Jira has no validate-only step. Read parent and verified siblings once,
    // after other fresh dispatch checks, rather than repeating identical reads.
    if (dispatch && j) {
      check(fingerprint((await client.identity({fresh:true})).accountId) === actor &&
        (await client.projectIdentity()).id === binding.projectId,'actor-or-project-changed');
      if (snapshot) check(fingerprint(await read()) === snapshot,'stale-content');
    }
    const parentOptions = {attach,child:creating ? undefined : current.item.target,roles};
    if (parent) Object.assign(plan,await taskParent(client,parent,taskType,actor,prior?.parent,journal,parentOptions));
    plan.request = requestFor(client,current,plan,creating);
    if (!j && !plan.skip) {
      const checked = creating ? await client.validateWorkItem(taskType.id,plan.request.body,{fresh:true}) :
        await client.validateWorkItemUpdate(row.item,plan.request.body);
      check((creating || checked.id === row.item && plan.preserved === preserved(false,checked.fields,plan)) &&
        sameValues(client,plan,checked.fields) && (!choice || checked.fields['System.State'] === choice.to),'validate-only-mismatch');
    }
    if (dispatch && !j) {
      check(fingerprint((await client.identity({fresh:true})).accountId) === actor &&
        (await client.projectIdentity()).id === binding.projectId,'actor-or-project-changed');
      // Keep the independent post-validation boundary; share only its own
      // fresh category evidence between task eligibility and parent checks.
      if (parent) {
        const freshRoles = attach ? await adoTaskRoles(client) : undefined;
        if (freshRoles) check(fingerprint(await taskTypeFor(client,row,creating ? null : current,project,freshRoles)) === fingerprint(taskType),'task-type-changed');
        check(fingerprint(await taskParent(client,parent,taskType,actor,prior?.parent,journal,{...parentOptions,roles:freshRoles})) ===
          fingerprint({endpoint:plan.endpoint,parent:plan.parent}),'stale-parent');
      }
    }
    return data(plan,256*1024);
  } catch (error) {return {key,problems:[problem(error)]};}
}

export async function verifyTask(client,plan,identity,uncertain,proveAzureEffect) {
  const j = jira(client), creating = plan.request.operation === 'create-task';
  check(fingerprint((await client.identity({fresh:true})).accountId) === plan.actor,'actor-changed');
  if (uncertain) {
    check(!creating && !j && !plan.transition,'no-native-attribution');
    await proveAzureEffect(client,plan);
  }
  if (creating) check(numeric(identity?.workItemId) && (!j || identity.issueKey),'missing-native-task-id');
  const key = creating ? selectedKey(client,j ? identity.issueKey : identity.workItemId) : plan.item.target.key;
  const names = projection(j,Object.keys(plan.after));
  const current = await readSelected(client,key,names,true), {item,fields} = current;
  check(String(item.target.id) === String(creating ? identity.workItemId : plan.item.target.id) &&
    fingerprint(await taskTypeFor(client,{item:key},current,current.project)) === fingerprint(plan.taskType),'task-identity-mismatch');
  check(parentKey(current) === plan.endpoint?.key && (!j || !plan.endpoint || fields.parent.id === plan.endpoint.id),'parent-readback-mismatch');
  if (!creating) {
    check(j ? Date.parse(item.revision) > Date.parse(plan.item.revision) : item.revision > plan.item.revision,'missing-new-revision');
    check(plan.preserved === preserved(j,fields,plan) && plan.preservedTarget === unchangedLinks(current) &&
      item.state === (plan.transition?.to ?? plan.item.state) &&
      (!j || !plan.transition || fields.status.id === plan.transition.statusId),'unexpected-task-change');
  }
  check(sameValues(client,plan,fields),'task-readback-mismatch');
  return j ? {issueKey:key,workItemId:String(item.target.id)} : {workItemId:item.target.id};
}
