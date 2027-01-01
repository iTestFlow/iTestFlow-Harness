import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {taskResponse} from './tracker-tasks.mjs';
export const guid = 'a0000000-0000-0000-0000-000000000001';
export const css = '83e28ad4-2d72-4ceb-97b0-c7726d5502c3';
export const areaRoot = 'a0000000-0000-0000-0000-000000000002', areaChild = 'a0000000-0000-0000-0000-000000000003';
export const config = {version:1,defaultProvider:'jira',
  jira:{siteUrl:'https://example.atlassian.net',project:'QA',emailRef:'QA_MAIL',credentialRef:'QA_KEY',issueTypes:{bug:'8',requirement:'5'}},
  ado:{organizationUrl:'https://dev.azure.com/example-org',project:'Demo',credentialRef:'QA_KEY',bugs:{workItemType:'Fault'}}};
export const environment = {QA_MAIL:'tester@example.test',QA_KEY:'synthetic'};
export function remote(state = {}, save = () => {}) {
  const calls = [], writes = [];
  const fetchImpl = async (address, options) => {
    const url = new URL(address), j = url.host === 'example.atlassian.net';
    if (!j && url.host !== 'dev.azure.com' || options.redirect !== 'manual') throw Error('unexpected transport');
    const path = url.pathname.split(j ? '/rest/api/3/' : '/_apis/')[1], method = options.method;
    const body = options.body && JSON.parse(options.body);
    calls.push({path,method,body,params:url.search});
    const json = value => Response.json(value);
    const numericIssue = j && /^issue\/(\d+)(?:\/|$)/.exec(path);
    const id = numericIssue ? Number(numericIssue[1])-100 : Number(/^(?:issue\/QA-|wit\/workitems\/)(\d+)/.exec(path)?.[1] ?? 1);
    const key = 'QA-' + id, actor = j ? 'person' : guid;
    const row = state[id] ??= {rev:1,values:{}};
    const rev = row.rev, type = id === 7 ? 'Sub-task' : id === 8 ? 'Risk review' : id === 4 ? 'Task' : id === 5 ? 'Story' : id === 6 ? 'Case' : 'Fault';
    const fields = j ? {summary:'Checkout',project:{id:'1',key:'QA'},issuetype:{id:type === 'Fault' ? '8' : id === 8 ? '108' : String(id),name:type,hierarchyLevel:id === 7 ? -1 : 0,subtask:id === 7},
      status:{id:'10',name:'New',statusCategory:{key:'new'}},updated:new Date(1700000000000 + rev*1000).toISOString(),resolution:null,
      labels:['keep'],issuelinks:[],attachment:[{id:'7',filename:'info.txt',size:4}],...row.values}
      : {'System.WorkItemType':type,'System.TeamProject':'Demo','System.Title':'Checkout','System.State':'New','System.Reason':'Started','System.Tags':'keep','System.AreaPath':'Demo\\Core',...row.values};
    const item = j ? {key,id:String(100 + id),fields} : {id,rev,fields,relations:row.relations ?? []};
    const comment = row.comment ?? (j ? {id:String(76 + id),body:{type:'doc',version:1,content:[{type:'paragraph',content:[{type:'text',text:'Hello'}]}]},author:{accountId:actor},updated:fields.updated}
      : {id:77,text:'<p>Hello</p>',createdBy:{id:actor},version:1,workItemId:id,format:'html'});
    if (path === 'myself') return json({active:true,accountId:actor});
    if (path === 'connectionData') return json({authorizedUser:{id:actor}});
    if (path === 'project/QA/statuses') return json([{id:'8',name:'Fault',statuses:[{id:'10',name:'New'}]}]);
    if (path === 'wit/workitemtypes') return json({value:[{referenceName:'Custom.Fault',name:'Fault'}]});
    if (path === 'project/QA') return json({id:'1',key:'QA',name:'Demo'});
    if (state.tasks) {
      const result = taskResponse({j,path,url,method,body,options,id,item,state,writes,actor,save});
      if (result) return result;
    }
    if (path.startsWith('projects/') && url.searchParams.get('$skip') === '1') return json({value:[]});
    if (path.endsWith('/teams')) return json({value:[{id:guid,name:'Core',projectId:guid}]});
    if (path.endsWith('/members')) return json({value:[{identity:{id:guid,displayName:'Tester',uniqueName:'tester',isContainer:false}}]});
    if (path === 'projects/Demo' || path === 'projects/' + guid) return json({id:guid,name:'Demo'});
    const adoActions = state.adoActions ?? [
      {name:'WORK_ITEM_WRITE',displayName:'Edit work items in this node',bit:16},
      {name:'WORK_ITEM_SAVE_COMMENT',displayName:'Edit work item comments in this node',bit:1024}];
    if (path === 'securitynamespaces/' + css) {
      return json({count:1,value:[{namespaceId:css,name:'CSS',actions:adoActions}]});
    }
    if (path.startsWith('wit/classificationnodes/Areas')) {
      const child = path.endsWith('/Core');
      return json({identifier:child ? areaChild : areaRoot,name:child ? 'Core' : 'Demo',
        path:child ? '\\Demo\\Area\\Core' : '\\Demo\\Area',structureType:'area'});
    }
    if (path.startsWith('permissions/' + css + '/')) {
      const matches = adoActions.filter(a => a.name === 'WORK_ITEM_SAVE_COMMENT');
      const correct = matches.length === 1 && path === 'permissions/' + css + '/' + matches[0].bit &&
        url.searchParams.get('tokens') === 'vstfs:///Classification/Node/' + areaRoot + ':vstfs:///Classification/Node/' + areaChild &&
        url.searchParams.get('alwaysAllowAdministrators') === 'false';
      if (!correct) throw Error('wrong native action or permission token');
      return json(state.adoPermissionResult ?? {count:1,value:[state.onAdoPermission?.() ?? (state.denied !== 'WORK_ITEM_SAVE_COMMENT')]});
    }
    if (path === 'mypermissions') {
      const name = url.searchParams.get('permissions');
      return json({permissions:{[name]:{havePermission:state.denied !== name}}});
    }
    if (path.startsWith('user/')) return json([{accountId:'abc',displayName:'Demo',active:true,accountType:'atlassian'}]);
    if (path === 'search/jql') return json({issues:[item],isLast:true});
    if (path === 'wit/workitemsbatch') return json({value:body.ids.map(id => ({id,rev:3,fields:{'System.TeamProject':'Demo','System.WorkItemType':'Case','System.Title':'Verify',
      'Microsoft.VSTS.TCM.Steps':'<steps><step id="1" type="ValidateStep"><parameterizedString>Buy</parameterizedString><parameterizedString>Done</parameterizedString></step></steps>'}}))});
    if (path === 'wit/wiql') return json({workItems:[{id}]});
    if (path.endsWith('/updates') && state.update) return json({count:1,value:[state.update]});
    if (path.endsWith('/updates')) return json({count:1,value:[{workItemId:id,rev:1,fields:{'System.Title':{newValue:'Checkout'}}}]});
    if (path === 'attachment/content/7') return new Response('Demo');
    if (path.endsWith('/changelog')) return json({values:[{id:'21',items:[{fieldId:'summary',toString:'Checkout'}]}],total:1,startAt:0});
    if (path.endsWith('/editmeta')) return json({fields:Object.fromEntries(['summary','labels','priority','assignee','customfield_1'].map(name =>
      [name,{name,required:false,operations:['set'],schema:name === 'labels' ? {type:'array',items:'string'} : {type:({priority:'priority',assignee:'user',customfield_1:'number'})[name] ?? 'string'},
        ...(name === 'priority' ? {allowedValues:[{id:'2'}]} : {})}]))});
    if (path === 'wit/fields') return json({value:['System.Title','System.Tags','System.State','System.AssignedTo'].map(referenceName =>
      ({referenceName,type:referenceName.endsWith('AssignedTo') ? 'identity' : 'string',readOnly:false}))});
    if (path.endsWith('/fields')) return json({value:[...(state.extraFields ?? []),'System.Title','System.Tags','System.State','System.AssignedTo'].map(referenceName => ({referenceName}))});
    if (path.startsWith('wit/fields/')) return json({referenceName:path.slice(11),type:path.endsWith('AssignedTo') ? 'identity' : 'string',readOnly:false});
    if (path === 'comment/77/properties') return json({keys:state.properties ?? []});
    if (path.endsWith('/transitions') && method === 'GET') return json({transitions:[
      {id:'11',name:'Start',to:{id:'11',name:'Working',statusCategory:{key:'indeterminate'}},fields:{}},
      {id:'12',name:'Resolve',to:{id:'12',name:'Done',statusCategory:{key:'done'}},fields:{}}]});
    if (path === 'wit/workitemtypes/Fault') return json({name:'Fault',transitions:{New:[{to:'Working'},{to:'Done'}]}});
    if (path.endsWith('/states')) return json({value:[{name:'New',category:'Proposed'},{name:'Working',category:'InProgress'},{name:'Done',category:'Completed'}]});
    if (path.includes('workitemtypecategories')) return json({referenceName:path.split('/').at(-1),workItemTypes:[{name:path.includes('TestCase') ? 'Case' : path.includes('TaskCategory') ? 'Task' : 'Story'}]});
    if (path === 'issueLinkType') return json({issueLinkTypes:[{id:'55',inward:'relates to',outward:'relates to'},{id:'56',inward:'is tested by',outward:'tests'}]});
    if (path === 'wit/workitemrelationtypes') return json({value:[{referenceName:'System.LinkTypes.Related',attributes:{enabled:true,usage:'workItemLink',directional:false,topology:'network'}},
      {referenceName:'Microsoft.VSTS.Common.TestedBy-Reverse',attributes:{enabled:true,usage:'workItemLink',directional:true,isForward:false}}]});
    if (path.includes('/properties/')) return json(state[Number(path.split('/')[1]) - 76].comment.properties[0]);
    if (method === 'GET') {
      if (state.unreadable === id && rev > 1) throw Error('temporary failure');
      if (path.endsWith((j ? '/comment/' : '/comments/') + comment.id)) {
        // Test seam: a concurrent change can land at any read boundary.
        state.onRead?.(row,comment);
        return json(row.comment ?? comment);
      }
      if (/comments?$/.test(path)) return json({comments:[comment],startAt:0,total:1,totalCount:1});
      if (id === 9) return new Response('',{status:403});
      return json(item);
    }
    if (!j && method === 'PATCH' && Array.isArray(body)) {
      if (body[0].path !== '/rev' || body[0].value !== rev) return new Response('',{status:412});
      for (const patch of body.slice(1)) if (patch.path.startsWith('/fields/')) fields[patch.path.slice(8)] = patch.path.endsWith('AssignedTo') ? {id:patch.value} : patch.value;
      if (url.searchParams.has('validateOnly')) return json(item);
    }
    writes.push({path,body});
    if (state.reject === id) return new Response('',{status:403});
    if (/comments?$/.test(path)) row.comment = {...comment,...body,...(body.text?.includes('data-vss-mention') ? {mentions:[{artifactType:'person',targetId:guid}]} : {})};
    else if (path === 'issueLink') {
      const target = state[Number(body.outwardIssue.key.slice(3))], source = state[Number(body.inwardIssue.key.slice(3))];
      (source.values.issuelinks ??= []).push({id:'300',type:body.type,outwardIssue:body.outwardIssue});
      (target.values.issuelinks ??= []).push({id:'300',type:body.type,inwardIssue:body.inwardIssue});
    } else if (path.endsWith('/transitions')) row.values.status = {id:'11',name:'Working',statusCategory:{key:'indeterminate'}};
    else if (!j && method === 'PATCH' && /^wit\/workitems\/\d+\/comments\/\d+$/.test(path)) {
      if (options.headers['Content-Type'] !== 'application/json' || url.searchParams.get('format') !== 'html') throw Error('expected plain JSON HTML comment PATCH');
      row.comment = state.editResult?.(comment,body,actor) ?? {...comment,text:body.text,modifiedBy:{id:actor},version:comment.version+1};
    }
    else if (j && method === 'PUT' && /^issue\/QA-\d+\/comment\/\d+$/.test(path)) {
      // Jira's documented update replaces the body and records the last updater.
      // `editResult` lets a test model a server that stores or attributes something else.
      row.comment = state.editResult?.(comment,body,actor) ?? {...comment,body:body.body,...(body.visibility ? {visibility:body.visibility} : {}),
        updated:new Date(Date.parse(comment.updated) + 1000).toISOString(),updateAuthor:{accountId:actor}};
    }
    else if (j) Object.assign(row.values,body.fields);
    else if (body[1].path === '/relations/-') {
      const link = body[1].value, target = state[Number(link.url.split('/').at(-1))];
      (row.relations ??= []).push(link);
      (target.relations ??= []).push({rel:link.rel.replace('Reverse','Forward'),url:config.ado.organizationUrl + '/_apis/wit/workitems/' + id});
    }
    else row.values = fields;
    row.rev++; save(state);
    if (state.lost === id) throw Error('lost reply');
    return json(row.comment ?? item);
  };
  return {fetchImpl,calls,writes,state};
}

// Child CLI fixture only. Every fetch stays inside this process.
if (process.env.TRACKER_OPS_FIXTURE === 'synthetic') {
  const file = 'remote.json';
  const mock = remote(existsSync(file) ? JSON.parse(readFileSync(file)) : {}, state => writeFileSync(file,JSON.stringify(state)));
  globalThis.fetch = mock.fetchImpl;
}
