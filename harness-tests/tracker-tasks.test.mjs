import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {cpSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures/execution-core.mjs';
import {config,environment,remote} from './fixtures/tracker-ops.mjs';
import {original,remaining,people} from './fixtures/tracker-tasks.mjs';
import {trackerOps} from '../scripts/lib/integrations/tracker-ops.mjs';

function setup(t,provider,patch = {}) {
  const {roots} = fixture(t), mock = remote({tasks:true,...patch});
  const settings = structuredClone(config);
  settings.jira.issueTypes.task = '4';
  writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify(settings));
  const run = (input,approval,verb = 'task') => trackerOps(roots,verb,input,{provider,environment,fetchImpl:mock.fetchImpl,
    inventory:async () => [{pid:process.pid,identity:'fixture'}],...(approval ? {execute:true,approval} : {})});
  return {...mock,run,...roots};
}
const hours = amount => ({amount,unit:'h'});
function batch(j) {
  const rows = ['Design','Regression','Automation','API testing'].map((title,i) => {
    const parent = 12345 + Number(i === 3), person = people[i%3];
    return {type:j ? '7' : 'Travail',parent:j ? 'QA-' + parent : parent,
      fields:j ? {summary:title,assignee:person.name,customfield_12:{id:'2'},labels:['release'],priority:{id:'2'}} :
        {'System.Title':title,'System.AssignedTo':person.id,'Custom.Team':'Blue','System.Tags':['release'],'Microsoft.VSTS.Common.Priority':2},
      estimates:{original:hours([3,4,6,3][i]),...i === 3 ? {remaining:{amount:90,unit:'minutes'}} : {}}};
  });
  return {rows,estimates:{remaining:'original'},...j ? {} : {azureUnit:'h'}};
}

for (const provider of ['ado','jira']) {
  const j = provider === 'jira', item = j ? 'QA-45' : 45;
  test(provider + ' four reviewed tasks, one approval, exact native values and separate receipts',async t => {
    const {run,writes,projectRoot,state} = setup(t,provider), input = batch(j);
    const preview = await run(input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    assert.equal(writes.length,0);
    await assert.rejects(run(input,'0'.repeat(64)));
    const changed = structuredClone(input);
    changed.rows[0].estimates.original = hours(9);
    await assert.rejects(run(changed,preview.fingerprint));
    assert.equal(writes.length,0);
    const result = await run(input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal(writes.length,4);
    assert.equal(new Set(result.rows.map(r => r.identity.workItemId)).size,4);
    const ids = result.rows.map(({receipt,identity},i) => {
      const events = readFileSync(join(projectRoot,receipt),'utf8').trim().split('\n').map(JSON.parse);
      const ack = events.find(e => e.event === 'acknowledged');
      assert.deepEqual(ack.identity,identity);
      const values = state[50+i].values;
      assert.equal(j ? values.timetracking.originalEstimateSeconds/3600 : values[original],[3,4,6,3][i]);
      assert.equal(j ? values.timetracking.remainingEstimateSeconds/3600 : values[remaining],[3,4,6,1.5][i]);
      return ack.requestFingerprint;
    });
    assert.equal(new Set(ids).size,4);
    assert.equal((await run(input,preview.fingerprint)).mode,'verified');
    assert.equal(writes.length,4);
  });
  test(provider + ' external task reassignment and explicit lifecycle move preserve independent estimates and history',async t => {
    const {run,writes} = setup(t,provider);
    const row = {item,transition:null,estimates:{remaining:hours(2)},fields:j ? {assignee:'Sara',description:'Review API docs'} :
      {'System.AssignedTo':people[1].id,'System.Description':'Review API docs','Microsoft.VSTS.Common.Activity':'Analyse'}};
    const input = {rows:[row],...j ? {} : {azureUnit:'h'}};
    const discover = await run(input);
    assert.equal(discover.rows[0].choices[0].to,'Fertig');
    row.transition = j ? '20' : 'Fertig';
    const preview = await run(input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run(input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(writes),/originalEstimate|OriginalEstimate|CompletedWork|timeSpent|worklog/);
  });
  test(provider + ' technical holds and consolidated choices authorize no writes',async t => {
    const {run,writes,state} = setup(t,provider);
    const input = batch(j), [a,b,c,d] = input.rows;
    a.estimates.original.unit = 'points';
    delete b.fields[j ? 'customfield_12' : 'Custom.Team'];
    c.fields[j ? 'assignee' : 'System.AssignedTo'] = 'unknown';
    d.type = j ? '5' : 'Story';
    const held = await run(input);
    assert.equal(held.fingerprint,null);
    assert.ok(held.rows.every(r => r.problems.length),JSON.stringify(held));
    const valid = batch(j), row = valid.rows[0];
    const blocked = async value => assert.equal((await run(value)).mode,'blocked',JSON.stringify(value));
    await blocked({...valid,rows:[row,row]});
    await blocked({...valid,rows:[row,{...row,fields:Object.fromEntries(Object.entries(row.fields).reverse())}]});
    await blocked({...valid,rows:[{...row,parent:j ? 'QA-7' : 4}]});
    await blocked({rows:[{item,fields:j ? {customfield_13:4} : {'Custom.ActualEffort':4}}]});
    await blocked({rows:[{item,fields:j ? {worklog:[]} : {'Microsoft.VSTS.Scheduling.CompletedWork':2}}]});
    await blocked({rows:[{item:j ? 'QA-1' : 1,transition:j ? '20' : 'Fertig'}]});
    await assert.rejects(run({...valid,query:'all'}));
    await assert.rejects(run({rows:[{item,delete:true}]}));
    if (!j) await blocked({rows:[row]});
    state.omit = j ? 'timetracking' : original;
    await blocked(valid);
    delete state.omit;
    state.denied = j ? 'CREATE_ISSUES' : true;
    await blocked(valid);
    assert.equal(writes.length,0);
  });
  test(provider + ' existing task update, exact status preservation, stale and unauthorized changes',async t => {
    const {run,state,writes} = setup(t,provider);
    const input = {rows:[{item,fields:j ? {summary:'Investigate payment failures'} : {'System.Title':'Investigate payment failures'},
      estimates:{original:hours(5)}}],...j ? {} : {azureUnit:'h'}};
    const preview = await run(input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    state[45].rev++;
    await assert.rejects(run(input,preview.fingerprint));
    const fresh = await run(input);
    state.denied = j ? 'EDIT_ISSUES' : true;
    assert.equal((await run(input,fresh.fingerprint)).mode,'blocked');
    assert.equal(writes.length,0);
    delete state.denied;
    const done = await run(input,fresh.fingerprint);
    assert.equal(done.mode,'verified',JSON.stringify(done));
    assert.doesNotMatch(JSON.stringify(writes),/remainingEstimate|RemainingWork|worklog|CompletedWork/);
    const other = {rows:[{item,fields:j ? {assignee:'Ahmed'} : {'System.AssignedTo':people[0].id}}]};
    state.afterWrite = (_,r) => {r.values[j ? 'labels' : 'System.Tags'] = j ? [] : '';};
    const accepted = (await run(other)).fingerprint;
    assert.equal((await run(other,accepted)).rows[0].status,'uncertain');
    assert.equal((await run(other,accepted)).rows[0].status,'uncertain');
    assert.equal(writes.length,2);
  });
  test(provider + ' explicit parent attachment and no replacement',async t => {
    const {run,writes} = setup(t,provider);
    const input = {rows:[{item,parent:j ? 'QA-12347' : 12345}]};
    const preview = await run(input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run(input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal((await run({rows:[{item,parent:j ? 'QA-12346' : 12346}]})).mode,'blocked');
    assert.equal(writes.length,1);
  });
  test(provider + ' independent testing relationship uses shared native linking',async t => {
    const {run,writes} = setup(t,provider);
    const input = {items:[item],kind:'task-requirement',to:j ? 'QA-12345' : 12345};
    const preview = await run(input,undefined,'link');
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run(input,preview.fingerprint,'link');
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal(writes.length,1);
    assert.equal((await run({...input,requestId:'check-existing'},undefined,'link')).rows[0].skip,'already-linked');
  });
  test(provider + ' only matching acknowledged identity, parent and estimates verify',async t => {
    const {run,writes} = setup(t,provider,{afterWrite:(_,r) => {
      if (j) r.values.parent.key = 'QA-12346';
      else r.values[original] = 7;
    }});
    const input = batch(j), {fingerprint} = await run(input);
    for (let i=0; i<2; i++) {
      const result = await run(input,fingerprint);
      assert.equal(result.rows[0].status,'uncertain');
      assert.equal(result.rows[1].status,'unsent');
      assert.equal(writes.length,1);
    }
  });
  test(provider + ' an altered verified receipt cannot authorize resumption',async t => {
    const {run,writes,projectRoot,state} = setup(t,provider,{unreadable:51});
    const input = batch(j), preview = await run(input), result = await run(input,preview.fingerprint);
    delete state.unreadable;
    const file = join(projectRoot,result.rows[0].receipt);
    const events = readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
    events.find(e => e.event === 'verified').identity.workItemId = 123;
    writeFileSync(file,events.map(e => JSON.stringify(e)).join('\n')+'\n');
    await assert.rejects(run(input,preview.fingerprint),/damaged-journal/);
    assert.equal(writes.length,2);
  });
  for (const fault of ['lost','unreadable','drift','rejectRow']) test(provider + ' partial batch ' + fault,async t => {
    const {run,writes,state} = setup(t,provider,{[fault]:fault === 'rejectRow' ? 2 : fault === 'drift' ? true : 51});
    const input = batch(j), {fingerprint} = await run(input);
    const result = await run(input,fingerprint);
    assert.equal(result.mode,'partial',JSON.stringify(result));
    assert.equal(result.rows[0].status,'verified');
    assert.equal(result.rows[1].status,fault === 'drift' ? 'unsent' : fault === 'rejectRow' ? 'rejected' : 'uncertain');
    assert.equal(writes.length,fault === 'drift' ? 1 : 2);
    delete state[fault];
    const recovery = await run(input,fingerprint);
    assert.equal(recovery.mode,fault === 'unreadable' ? 'verified' : 'partial',JSON.stringify(recovery));
    assert.equal(writes.length,fault === 'drift' ? 1 : fault === 'unreadable' ? 4 : 2);
  });
  test(provider + ' installed dispatcher preview, cancel, execute and reconcile with synthetic transport',t => {
    const {packageRoot,projectRoot} = setup(t,provider);
    const pkg = join(projectRoot,'node_modules/itestflow-harness');
    mkdirSync(pkg,{recursive:true});
    cpSync(join(packageRoot,'scripts'),join(pkg,'scripts'),{recursive:true});
    cpSync(join(packageRoot,'package.json'),join(pkg,'package.json'));
    const {version} = JSON.parse(readFileSync(join(pkg,'package.json')));
    writeFileSync(join(projectRoot,'package-lock.json'),JSON.stringify({packages:{'node_modules/itestflow-harness':{version}}}));
    const preload = new URL('./fixtures/tracker-ops.mjs',import.meta.url).href;
    const file = join(projectRoot,'remote.json');
    writeFileSync(file,JSON.stringify({tasks:true}));
    writeFileSync(join(projectRoot,'tasks.json'),JSON.stringify(batch(j)));
    function cli(...args) {
      const result = spawnSync(process.execPath,[join(pkg,'scripts/cli.mjs'),'tracker-ops','task','--input','tasks.json','--provider',provider,...args],
        {cwd:projectRoot,windowsHide:true,encoding:'utf8',env:{...process.env,...environment,TRACKER_OPS_FIXTURE:'synthetic',NODE_OPTIONS:'--import=' + preload}});
      assert.ok(result.stdout,result.stderr);
      return {status:result.status,...JSON.parse(result.stdout)};
    }
    const preview = cli();
    assert.equal(preview.mode,'dry-run',JSON.stringify(preview));
    assert.equal(cli('--execute').status,1);
    assert.equal(JSON.parse(readFileSync(file)).count,undefined);
    for (let i=0;i<2;i++) {
      const done = cli('--execute','--approval',preview.fingerprint);
      assert.equal(done.mode,'verified',JSON.stringify(done));
      assert.equal(done.status,0);
      assert.equal(JSON.parse(readFileSync(file)).count,4);
    }
  });
}

test('Jira standard tasks under a level-one parent and independent non-keyword titles',async t => {
  const {run,writes,state,calls} = setup(t,'jira');
  const rows = ['Prepare staging environment','Review API documentation','Prepare SQL queries','Investigate payment failures',
    'Configure test data','Update automation scripts'].map(summary => ({type:'4',parent:'QA-12347',fields:{summary,customfield_12:{id:'2'}}}));
  const preview = await run({rows});
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  const done = await run({rows},preview.fingerprint);
  assert.equal(done.mode,'verified',JSON.stringify(done));
  assert.equal(writes.length,6);
  // Every verified Epic sibling is read once at each subsequent dispatch.
  const siblings = calls.filter(c => /^issue\/QA-(?:5[0-9])$/.test(c.path) && c.method === 'GET' &&
    new URLSearchParams(c.params).get('fields') === 'project,issuetype,status,updated,parent');
  assert.equal(siblings.length,rows.length * (rows.length - 1) / 2);
  assert.equal(state[12347].values.subtasks,undefined);
  assert.doesNotMatch(JSON.stringify(writes),/timetracking|labels/);
});

test('Jira transition-only mandatory resolution needs a reviewed native choice on an eligible task',async t => {
  const {run,writes} = setup(t,'jira',{resolution:true});
  const row = {item:'QA-45',transition:'20'};
  const missing = await run({rows:[row]});
  assert.equal(missing.fingerprint,null);
  assert.ok(missing.rows[0].problems.some(p => p.field === 'resolution' && p.code === 'required'));
  row.fields = {resolution:{id:'30'}};
  assert.equal((await run({rows:[{item:row.item,fields:row.fields}]})).mode,'blocked');
  assert.equal(writes.length,0);
  const preview = await run({rows:[row]});
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run({rows:[row]},preview.fingerprint)).mode,'verified');
  assert.equal(writes[0].body.transition.id,'20');
});
test('Jira task mapping cannot authorize an explicitly non-task native type',async t => {
  const {run,writes,projectRoot} = setup(t,'jira');
  const path = join(projectRoot,'.harness/integrations.json');
  const settings = JSON.parse(readFileSync(path,'utf8'));
  delete settings.jira.issueTypes.requirement;
  settings.jira.issueTypes.task = '5';
  writeFileSync(path,JSON.stringify(settings));
  const result = await run({rows:[{type:'5',fields:{summary:'Prepare staging environment',customfield_12:{id:'2'}}}]});
  assert.equal(result.mode,'blocked');
  assert.equal(result.fingerprint,null);
  assert.equal(writes.length,0);
});
for (const provider of ['ado','jira']) test(provider + ' verified task field discovery exposes native estimates and keeps ordinary field discovery unchanged',async t => {
  const {run,writes} = setup(t,provider), j = provider === 'jira', item = j ? 'QA-45' : 45;
  const fields = j ? ['timetracking','customfield_13'] : [original,remaining,'Microsoft.VSTS.Common.Activity','Microsoft.VSTS.Scheduling.CompletedWork'];
  const ordinary = await run({item,fields},undefined,'fields');
  assert.ok(ordinary.fields.filter(f => !j || f.id === 'timetracking').every(f => !f.supported));
  const task = await run({item,fields,task:true},undefined,'fields');
  assert.equal(task.complete,true);
  assert.equal(task.fields.filter(f => f.supported).length,j ? 1 : 3);
  assert.ok(task.fields.filter(f => f.supported).every(f => !f.readOnly));
  await assert.rejects(run({item:j ? 'QA-1' : 1,fields,task:true},undefined,'fields'));
  assert.equal(writes.length,0);
});

test('Jira task updates and parents canonicalize verified numeric IDs without alias duplication',async t => {
  const {run,writes} = setup(t,'jira');
  const input = {rows:[{item:'145',fields:{summary:'Review API documentation'}}]};
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal(preview.rows[0].item.target.key,'QA-45');
  await assert.rejects(run({rows:[input.rows[0],{item:'QA-45',fields:{summary:'Configure test data'}}]}));
  const result = await run(input,preview.fingerprint);
  assert.equal(result.mode,'verified',JSON.stringify(result));
  const create = {rows:[{type:'7',parent:'12445',fields:{summary:'Prepare SQL queries',customfield_12:{id:'2'}}}]};
  const next = await run(create);
  assert.ok(next.fingerprint,JSON.stringify(next));
  assert.equal(next.rows[0].endpoint.key,'QA-12345');
  assert.equal((await run(create,next.fingerprint)).mode,'verified');
  assert.equal(writes.length,2);
});

test('Azure existing task under a bug preserves its native parent, blocks stale parent identity',async t => {
  const parentUrl = 'https://dev.azure.com/example-org/_apis/wit/workitems/1';
  const childUrl = 'https://dev.azure.com/example-org/_apis/wit/workitems/45';
  const {run,writes,state} = setup(t,'ado',{
    45:{rev:1,values:{},relations:[{rel:'System.LinkTypes.Hierarchy-Reverse',url:parentUrl}]},
    1:{rev:1,values:{},relations:[{rel:'System.LinkTypes.Hierarchy-Forward',url:childUrl}]}
  });
  const input = {rows:[{item:45,fields:{'System.Title':'Prepare staging environment'}}]};
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  state[1].values['System.TeamProject'] = 'Other';
  const rejected = await run(input,preview.fingerprint);
  assert.notEqual(rejected.mode,'verified');
  assert.equal(writes.length,0);
  delete state[1].values['System.TeamProject'];
  const fresh = {...input,requestId:'renewed'};
  const reviewed = await run(fresh);
  assert.ok(reviewed.fingerprint,JSON.stringify(reviewed));
  const result = await run(fresh,reviewed.fingerprint);
  assert.equal(result.mode,'verified',JSON.stringify(result));
  assert.equal(writes.length,1);
  assert.deepEqual(state[45].relations,[{rel:'System.LinkTypes.Hierarchy-Reverse',url:parentUrl}]);
  assert.ok(writes[0].body.every(p => p.path !== '/relations/-'));
});

test('Azure task creation under a native configured bug uses exact validate-only hierarchy',async t => {
  const {run,writes} = setup(t,'ado');
  const input = {rows:[{type:'Travail',parent:1,fields:{'System.Title':'Investigate payment failures','Custom.Team':'Blue'}}]};
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run(input,preview.fingerprint)).mode,'verified');
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.at(-1).value.url,'https://dev.azure.com/example-org/_apis/wit/workitems/1');
});
test('Azure Basic native task works without absent specialist categories and keeps native Issue parent',async t => {
  const {run,writes,projectRoot} = setup(t,'ado',{basic:true});
  const path = join(projectRoot,'.harness/integrations.json');
  const settings = JSON.parse(readFileSync(path,'utf8'));
  settings.ado.bugs = {workItemType:'Issue'};
  writeFileSync(path,JSON.stringify(settings));
  const change = {rows:[{item:45,fields:{'System.Title':'Review API documentation'}}]};
  const preview = await run(change);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run(change,preview.fingerprint)).mode,'verified');
  const create = {rows:[{type:'Travail',parent:12345,fields:{'System.Title':'Prepare SQL queries','Custom.Team':'Blue'}}]};
  const approved = await run(create);
  assert.ok(approved.fingerprint,JSON.stringify(approved));
  assert.equal((await run(create,approved.fingerprint)).mode,'verified');
  assert.equal(writes.length,2);
});

test('Azure ambiguous defect overlap or unavailable category list never authorizes task writes',async t => {
  const {run,writes,state,projectRoot} = setup(t,'ado',{roleOverlap:true});
  const path = join(projectRoot,'.harness/integrations.json');
  const settings = JSON.parse(readFileSync(path,'utf8'));
  delete settings.ado.bugs;
  writeFileSync(path,JSON.stringify(settings));
  const defect = {rows:[{type:'Fault',fields:{'System.Title':'Prepare staging environment','Custom.Team':'Blue'}}]};
  assert.equal((await run(defect)).mode,'blocked');
  const valid = {rows:[{type:'Travail',fields:{'System.Title':'Prepare staging environment','Custom.Team':'Blue'}}]};
  state.categoryDenied = true;
  assert.equal((await run(valid)).mode,'blocked');
  delete state.categoryDenied;
  state.incompleteCategories = true;
  assert.equal((await run(valid)).mode,'blocked');
  assert.equal(writes.length,0);
});

test('Jira parent hierarchy metadata may require verified native issue type fallback',async t => {
  const {run,writes,calls} = setup(t,'jira',{parentHierarchyOmitted:true});
  const input = {rows:[{type:'7',parent:'QA-12345',fields:{summary:'Configure test data',customfield_12:{id:'2'}}}]};
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.ok(calls.some(c => c.path === 'issuetype/5'));
  assert.equal((await run(input,preview.fingerprint)).mode,'verified');
  assert.equal(writes.length,1);
});
test('Jira original-only edit before work is logged preserves a distinct known remaining estimate in the same request',async t => {
  const {run,writes,state} = setup(t,'jira',{syncOriginal:true,
    45:{rev:1,values:{timetracking:{originalEstimateSeconds:14400,remainingEstimateSeconds:7200,timeSpentSeconds:0}}}});
  const input = {rows:[{item:'QA-45',estimates:{original:hours(5)}}]};
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run(input,preview.fingerprint)).mode,'verified');
  assert.equal(writes.length,1);
  assert.equal(preview.rows[0].remainingEstimatePreserved,true);
  assert.equal(preview.rows[0].before.timetracking.remainingEstimateSeconds,7200);
  assert.deepEqual(writes[0].body.update.timetracking,[{edit:{originalEstimate:'300m',remainingEstimate:'120m'}}]);
  assert.equal(state[45].values.timetracking.remainingEstimateSeconds,7200);
  assert.equal(state[45].values.timetracking.timeSpentSeconds,0);
});

test('Jira original-only pre-work edit with absent/unrepresentable remaining estimate requires explicit choice before writing',async t => {
  const {run,writes,state} = setup(t,'jira',{syncOriginal:true,
    45:{rev:1,values:{timetracking:{originalEstimateSeconds:14400}}}});
  const input = {rows:[{item:'QA-45',estimates:{original:hours(5)}}]};
  assert.equal((await run(input)).mode,'blocked');
  state[45].values.timetracking.remainingEstimateSeconds = 61;
  assert.equal((await run(input)).mode,'blocked');
  assert.equal(writes.length,0);
  const explicit = {rows:[{item:'QA-45',estimates:{original:hours(5),remaining:hours(2)}}]};
  const preview = await run(explicit);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run(explicit,preview.fingerprint)).mode,'verified');
  assert.equal(writes.length,1);
  assert.equal(state[45].values.timetracking.remainingEstimateSeconds,7200);
});
test('Jira original-only preservation preview rejects material remaining/work effort drift even without revision change',async t => {
  const {run,writes,state} = setup(t,'jira',{syncOriginal:true,
    45:{rev:1,values:{timetracking:{originalEstimateSeconds:14400,remainingEstimateSeconds:7200,timeSpentSeconds:0}}}});
  const input = {rows:[{item:'QA-45',estimates:{original:hours(5)}}]};
  const first = await run(input);
  assert.ok(first.fingerprint);
  state[45].values.timetracking.remainingEstimateSeconds = 3600;
  await assert.rejects(run(input,first.fingerprint));
  const refreshed = await run(input);
  assert.ok(refreshed.fingerprint);
  state[45].values.timetracking.timeSpentSeconds = 60;
  await assert.rejects(run(input,refreshed.fingerprint));
  assert.equal(writes.length,0);
});

for (const fault of ['missing','detached','reparented','type','parent']) test('Jira Epic sibling or parent changes hold later dispatch: ' + fault,async t => {
  const {run,writes,state} = setup(t,'jira');
  const rows = ['One','Two','Three'].map(summary => ({type:'4',parent:'QA-12347',fields:{summary,customfield_12:{id:'2'}}}));
  const input = {rows}, preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  state.afterWrite = id => {
    if (id !== 51) return;
    if (fault === 'missing') delete state[50];
    else if (fault === 'detached') delete state[50].values.parent;
    else if (fault === 'reparented') state[50].values.parent = {key:'QA-12345',id:'12445'};
    else if (fault === 'type') state[50].values.issuetype = {id:'5',name:'Story',subtask:false,hierarchyLevel:0};
    else {state[12347].values.summary = 'Unrelated concurrent change'; state[12347].rev++;}
  };
  const done = await run(input,preview.fingerprint);
  assert.equal(done.mode,'partial',JSON.stringify(done));
  assert.deepEqual(done.rows.map(r => r.status),['verified','verified','unsent']);
  assert.equal(writes.length,2);
  assert.equal((await run(input,preview.fingerprint)).mode,'partial');
  assert.equal(writes.length,2);
});

for (const sameParent of [true,false]) test('Azure category evidence shared only within each preparation: ' + sameParent,async t => {
  const {run,writes,calls} = setup(t,'ado'), input = batch(false);
  if (sameParent) input.rows[3].parent = input.rows[0].parent;
  const categoryReads = () => calls.filter(c => c.path === 'wit/workitemtypecategories').length;
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal(categoryReads(),input.rows.length);
  const done = await run(input,preview.fingerprint);
  assert.equal(done.mode,'verified',JSON.stringify(done));
  assert.equal(writes.length,4);
  // Recomputed preview, dispatch preparation, post-validate-only check, and
  // independent effect verification each get fresh category evidence.
  assert.equal(categoryReads(),input.rows.length * 5);
});

for (const fault of ['incompleteCategories','taskCategoryChanged']) test('Azure category change after validate-only blocks dispatch: ' + fault,async t => {
  const {run,writes,state} = setup(t,'ado'), input = batch(false);
  input.rows = input.rows.slice(0,1);
  const preview = await run(input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  let validations = 0;
  state.afterValidateOnly = () => {if (++validations === 2) state[fault] = true;};
  const done = await run(input,preview.fingerprint);
  assert.equal(validations,2);
  assert.notEqual(done.mode,'verified',JSON.stringify(done));
  assert.equal(writes.length,0);
});
