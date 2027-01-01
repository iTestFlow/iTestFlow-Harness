import assert from 'node:assert/strict';

export const original = 'Microsoft.VSTS.Scheduling.OriginalEstimate', remaining = 'Microsoft.VSTS.Scheduling.RemainingWork';
export const people = ['Ahmed','Sara','Mahmoud'].map((name,i) => ({name,id:'b0000000-0000-0000-0000-00000000000' + (i+1)}));
const sub = {name:'Unteraufgabe',id:'7',subtask:true,hierarchyLevel:-1};
const task = {name:'Travail',id:'4',subtask:false,hierarchyLevel:0};
const story = {name:'Story',id:'5',subtask:false,hierarchyLevel:0};
const reverse = 'System.LinkTypes.Hierarchy-Reverse', forward = 'System.LinkTypes.Hierarchy-Forward';
const json = value => Response.json(value);
const updated = rev => new Date(1700000000000 + rev*1000).toISOString();

export function taskResponse({j,path,url,method,body,options,id,item,state,writes,actor,save}) {
  const row = state[id], parent = [12345,12346,12347].includes(id);
  const creating = path === 'issue' || path === 'wit/workitems/$Travail';
  const names = j ? {summary:'string',description:'string',priority:'priority',assignee:'user',parent:'issuelink',
    labels:'array',timetracking:'timetracking',customfield_12:'option',customfield_13:'number'} :
    {'System.Title':'string','System.Description':'html','System.Tags':'string','System.AssignedTo':'identity',
      'Microsoft.VSTS.Common.Priority':'integer','Microsoft.VSTS.Common.Activity':'string','Custom.Team':'string',
      [original]:'double',[remaining]:'double','Microsoft.VSTS.Scheduling.CompletedWork':'double','Custom.ActualEffort':'double'};
  delete names[state.omit];
  const specs = Object.entries(names).map(([name,type]) => j ? {fieldId:name,name:name === 'customfield_13' ? 'Actual effort' : name,
    operations:name === 'timetracking' && !path.includes('createmeta') ? ['edit'] : ['set'],
    schema:{type,system:name,...name === 'labels' ? {items:'string'} : {}},required:name === 'customfield_12',
    ...['priority','customfield_12'].includes(name) ? {allowedValues:[{id:'2'}]} : {}} :
    {referenceName:name,alwaysRequired:name === 'Custom.Team',...name === 'Custom.Team' ? {allowedValues:['Blue']} : {}});
  const edit = Object.fromEntries(specs.map(s => [s.fieldId,s]));
  if (state.resolution) edit.resolution = {name:'Outcome',required:true,schema:{type:'resolution',system:'resolution'},
    operations:['set'],allowedValues:[{id:'30'}]};
  if (path.endsWith('/members')) return json({value:url.searchParams.get('$skip') === '0' ?
    people.map(p => ({identity:{id:p.id,uniqueName:p.name,displayName:p.name,isContainer:false}})) : []});
  if (path === 'user/assignable/search') {
    const accountId = url.searchParams.get('accountId');
    return json(people.filter(p => p.name === accountId).map(() => ({accountId,active:true})));
  }
  if (path === 'issue/createmeta/QA/issuetypes') return json({issueTypes:[task,sub,story],total:3});
  if (path === 'issuetype/5') return json(story);
  if (path === 'issuetype/9') return json({name:'Epic',id:'9',hierarchyLevel:1,subtask:false});
  if (path.startsWith('issue/createmeta/')) return json({fields:specs,total:specs.length});
  if (path.endsWith('/editmeta')) return json({fields:edit});
  if (path.endsWith('/transitions') && method === 'GET') return json({transitions:[
    {id:'20',name:'Versetzen',to:{id:'21',name:'Fertig',statusCategory:{key:'done'}},fields:edit}]});
  if (path === 'wit/workitemtypecategories') {
    if (state.categoryDenied) return new Response('',{status:403});
    const category = (name,types) => ({referenceName:'Microsoft.'+name+'Category',workItemTypes:types.map(name => ({name}))});
    const value = [category('Task',[...(state.taskCategoryChanged ? [] : ['Travail']),...(state.roleOverlap ? ['Fault'] : [])]),category('Requirement',[state.basic ? 'Issue' : 'Story'])];
    if (!state.basic) value.push(category('Bug',state.roleOverlap ? ['PrimaryBug','Fault'] : ['Fault']),category('TestCase',['Case']));
    return json({value,count:value.length+(state.incompleteCategories ? 1 : 0)});
  }
  if (path.endsWith('/TaskCategory') || path.endsWith('/Microsoft.TaskCategory'))
    return json({referenceName:'Microsoft.TaskCategory',workItemTypes:[{name:'Travail'}]});
  if (path === 'wit/workitemtypes/Travail') return json({name:'Travail',transitions:{New:[{to:'Fertig'}]}});
  if (path.endsWith('/states')) return json({value:[{name:'New',category:'Proposed'},{name:'Fertig',category:'Completed'}]});
  if (path.endsWith('/fields')) return json({value:specs});
  if (path.startsWith('wit/fields/')) return json({referenceName:path.slice(11),type:names[path.slice(11)],readOnly:false});
  if (path === 'wit/workitemrelationtypes') return json({value:[
    {referenceName:'System.LinkTypes.Related',attributes:{enabled:true,usage:'workItemLink',directional:false,topology:'network'}},
    {referenceName:reverse,attributes:{enabled:true,
    usage:'workItemLink',directional:true,isForward:!!state.inverted,topology:'tree',oppositeEndReferenceName:forward}}]});
  if (path.endsWith('/updates') || path.endsWith('/changelog')) {
    const all = row.history ?? [];
    const start = Number(url.searchParams.get(j ? 'startAt' : '$skip')) - (j ? 0 : 1);
    return json(j ? {values:all.slice(start,start+Number(url.searchParams.get('maxResults'))),total:all.length,startAt:start} :
      {value:all.slice(start)});
  }
  if (!creating && !/^(issue\/(?:QA-)?|wit\/workitems\/)\d+/.test(path)) return;
  if (!j && body?.[1]?.value?.rel === 'System.LinkTypes.Related') return;
  if (method === 'GET') {
    if (parent || id === 45) Object.assign(item.fields,j ? {issuetype:id === 12347 ? {name:'Epic',id:'9',hierarchyLevel:1,subtask:false} :
      parent ? (state.parentHierarchyOmitted ? {name:story.name,id:story.id,subtask:false} : story) : task,subtasks:row.values.subtasks ?? [],
      ...parent ? {} : {customfield_12:{id:'2'},timetracking:{originalEstimateSeconds:14400,timeSpentSeconds:3600},...row.values}} :
      {'System.WorkItemType':parent ? (state.basic ? 'Issue' : 'Story') : 'Travail',...parent ? {} : {'Custom.Team':'Blue',[original]:4,
        'Microsoft.VSTS.Scheduling.CompletedWork':1,...row.values}});
    if (state.unreadable === id) throw Error('lost readback');
    if (url.searchParams.has('fields')) {
      const selected = url.searchParams.get('fields').split(',');
      item.fields = Object.fromEntries(Object.entries(item.fields).filter(([name]) => selected.includes(name)));
    }
    return json(item);
  }
  const target = creating ? 50 + (state.count ?? 0) : id;
  const taskRow = creating ? {values:{},rev:1} : row;
  const values = {...taskRow.values};
  let parentId;
  if (j) {
    assert.equal(method,creating || body.transition ? 'POST' : 'PUT');
    Object.assign(values,body.fields);
    if (creating) {
      assert.equal(values.project.id,'1');
      values.project.key = 'QA';
      values.issuetype = values.issuetype.id === '7' ? sub : task;
    }
    if (body.fields.parent) {
      parentId = Number(body.fields.parent.key.slice(3));
      values.parent = {id:String(parentId+100),key:'QA-' + parentId};
    }
    const tracking = creating ? body.fields.timetracking : body.update?.timetracking?.[0]?.edit;
    if (tracking) {
      values.timetracking = {...(row.values.timetracking ?? (id === 45 ? {originalEstimateSeconds:14400,timeSpentSeconds:3600} : {}))};
      for (const [key,value] of Object.entries(tracking)) {
        assert.match(value,/^\d+m$/);
        values.timetracking[key+'Seconds'] = parseInt(value)*60;
      }
      // Model Atlassian's documented pre-work original/remaining coupling.
      if (state.syncOriginal && tracking.originalEstimate && !Object.hasOwn(tracking,'remainingEstimate') &&
          !values.timetracking.timeSpentSeconds)
        values.timetracking.remainingEstimateSeconds = values.timetracking.originalEstimateSeconds;
    }
    if (body.transition) values.status = {id:'21',name:'Fertig',statusCategory:{key:'done'}};
  } else {
    assert.equal(options.headers['Content-Type'],'application/json-patch+json');
    assert.equal(method,creating ? 'POST' : 'PATCH');
    if (!creating) assert.deepEqual(body[0],{op:'test',path:'/rev',value:row.rev});
    for (const patch of body) {
      if (patch.path === '/relations/-') {
        assert.equal(patch.value.rel,reverse);
        parentId = Number(patch.value.url.split('/').at(-1));
      }
      if (patch.path.startsWith('/fields/')) values[patch.path.slice(8)] = patch.path.endsWith('AssignedTo') ? {id:patch.value} : patch.value;
    }
    values['System.WorkItemType'] = 'Travail';
    if (url.searchParams.has('validateOnly')) {
      state.afterValidateOnly?.();
      return state.denied ? new Response('',{status:403}) :
      json({id:target,fields:{...item.fields,...id === 45 ? {[original]:4,'Microsoft.VSTS.Scheduling.CompletedWork':1} : {},...values}});
    }
  }
  writes.push({path,body});
  if (state.rejectRow === writes.length) return new Response('',{status:403});
  if (creating) state.count = (state.count ?? 0)+1;
  else taskRow.rev++;
  taskRow.values = values;
  state[target] = taskRow;
  if (parentId && parentId !== 12347) {
    const p = state[parentId];
    p.rev++;
    const history = p.history ??= [];
    if (j) {
      const child = {key:'QA-'+target,id:String(100+target)};
      (p.values.subtasks ??= []).push(child);
      history.push({author:{accountId:actor},created:updated(p.rev).replace('.000Z','Z'),items:[{fieldId:'subtasks',to:child.id}]});
    } else {
      const link = {rel:forward,url:'https://dev.azure.com/example-org/_apis/wit/workitems/'+target};
      (p.relations ??= []).push(link);
      taskRow.relations = [body.at(-1).value];
      history.push({rev:p.rev,workItemId:parentId,revisedBy:{id:actor},fields:{'System.Rev':{newValue:p.rev}},relations:{added:[link]}});
    }
    if (state.drift) {
      if (j) history.at(-1).items.push({fieldId:'description'});
      else history.at(-1).fields['Custom.Other'] = {newValue:'changed'};
    }
  }
  state.afterWrite?.(target,taskRow);
  save(state);
  if (state.lost === target) throw Error('lost acknowledgement');
  return json(j ? {id:String(100+target),key:'QA-'+target} : {id:target});
}
