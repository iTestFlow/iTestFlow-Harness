import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {cpSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures/execution-core.mjs';
import {config,environment,remote,guid} from './fixtures/tracker-ops.mjs';
import {trackerOps} from '../scripts/lib/integrations/tracker-ops.mjs';

function setup(t,provider = 'jira',state = {}) {
  const {roots} = fixture(t), mock = remote(state);
  writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify(config));
  const run = (verb,input,approval) => trackerOps(roots,verb,input,{provider,environment,fetchImpl:mock.fetchImpl,
    inventory:async () => [{pid:process.pid,identity:'fixture'}],...(approval ? {execute:true,approval} : {})});
  return {...mock,run,roots};
}
for (const provider of ['ado','jira']) {
  const j = provider === 'jira', items = j ? ['QA-1','QA-2'] : [1,2], fields = j ? {labels:['qa']} : {'System.Tags':['qa']};
  test(provider + ' selected tasks, scoped native search, compact discussion and ownership',async t => {
    const {run,writes,calls} = setup(t,provider);
    const item = j ? config.jira.siteUrl + '/browse/QA-4' : config.ado.organizationUrl + '/Demo/_workitems/edit/4';
    const read = await run('read',{items:[item],comments:{contains:'hello'},history:{limit:1},...(j ? {attachments:['7']} : {})});
    assert.equal(read.rows[0].history.rows[0].changes[0].to,'Checkout');
    assert.equal(read.rows[0].target.type,'Task');
    assert.equal(read.rows[0].discussion.comments[0].text,'Hello');
    if (j) {assert.equal(read.rows[0].files[0].text,'Demo'); assert.equal(read.rows[0].history.rows[0].revision,'21');}
    assert.equal((await run('read',{query:j ? 'status = New' : "[System.State] = 'New'"})).rows.length,1);
    assert.match(JSON.stringify(calls.find(c => c.method === 'POST').body),/project/i);
    await assert.rejects(run('read',{items:['https://other.test/1']}));
    assert.equal((await run('read',{items:[j ? 'QA-9' : 9]})).rows[0].problem,'inaccessible');
    assert.equal(writes.length,0);
  });
  test(provider + ' metadata, batch approval, exact delivery and durable replay',async t => {
    const {run,writes,calls} = setup(t,provider), input = {items,fields};
    assert.ok((await run('fields',{item:items[0]})).fields.length);
    const preview = await run('update',input);
    assert.equal(preview.mode,'dry-run',JSON.stringify(preview));
    await assert.rejects(run('update',input,'0'.repeat(64)));
    assert.equal(writes.length,0);
    const result = await run('update',input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal((await run('update',input,preview.fingerprint)).mode,'verified');
    assert.equal(writes.length,2);
    assert.match(JSON.stringify(writes[0].body),/keep/);
    if (!j) assert.ok(calls.some(c => c.params.includes('validateOnly=true') && c.body[0].path === '/rev'));
  });
  test(provider + ' independent native comment with verified author and ID',async t => {
    const {run,writes} = setup(t,provider), input = {items:[items[0]],text:'Check this',mentions:j ? ['abc'] : [guid]};
    const preview = await run('comment',input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run('comment',input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal(String(result.rows[0].identity.commentId),'77');
    assert.equal(writes.length,1);
  });
  test(provider + ' stale, task and dynamic-query edits cannot write',async t => {
    const {run,writes,state} = setup(t,provider), input = {items,fields};
    const preview = await run('update',input);
    state[1].rev++;
    await assert.rejects(run('update',input,preview.fingerprint));
    await assert.rejects(run('update',{...input,query:'all'}));
    assert.equal((await run('update',{...input,items:[j ? 'QA-4' : 4]})).mode,'blocked');
    assert.equal(writes.length,0);
  });
  test(provider + ' lost reply stays uncertain and prevents duplicate delivery',async t => {
    const {run,writes} = setup(t,provider,{lost:2}), input = {items,fields};
    const {fingerprint} = await run('update',input);
    for (let i=0; i<2; i++) {
      const result = await run('update',input,fingerprint);
      assert.equal(result.mode,'partial',JSON.stringify(result));
      assert.deepEqual(result.rows.map(r => r.status),['verified','uncertain']);
    }
    await assert.rejects(run('comment',{items,text:'Other'}));
    assert.equal(writes.length,2);
  });
}

test('dispatcher and child CLI use synthetic consumer layout and mocked network',t => {
  const {roots:{packageRoot,projectRoot}} = setup(t);
  const pkg = join(projectRoot,'node_modules/itestflow-harness');
  mkdirSync(pkg,{recursive:true});
  cpSync(join(packageRoot,'scripts'),join(pkg,'scripts'),{recursive:true});
  cpSync(join(packageRoot,'package.json'),join(pkg,'package.json'));
  const {version} = JSON.parse(readFileSync(join(pkg,'package.json')));
  writeFileSync(join(projectRoot,'package-lock.json'),JSON.stringify({packages:{'node_modules/itestflow-harness':{version}}}));
  cpSync(join(packageRoot,'.agents/skills/plan-tracker/assets'),join(pkg,'.agents/skills/plan-tracker/assets'),{recursive:true});
  const directory = join(projectRoot,'.harness/state/tracker');
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'plan-1.json'),JSON.stringify({planId:1,names:['QA'],branches:[{name:'Smoke',inScope:true}],
    suites:[{id:2,name:'Suite',branch:0,cases:[{id:3,title:'Check',desc:'',verdict:'k',note:''}]}],manual:{}}));
  writeFileSync(join(directory,'history.jsonl'),'');
  const progress = spawnSync(process.execPath,[join(pkg,'scripts/cli.mjs'),'tracker','--json','--dry-run'],
    {cwd:projectRoot,windowsHide:true,encoding:'utf8'});
  assert.equal(progress.status,0,progress.stderr);
  assert.match(progress.stdout,/"cases": 1/);
  const preload = new URL('./fixtures/tracker-ops.mjs',import.meta.url).href;
  function cli(verb,input,...args) {
    writeFileSync(join(projectRoot,'selection.json'),JSON.stringify(input));
    const result = spawnSync(process.execPath,[join(pkg,'scripts/cli.mjs'),'tracker-ops',verb,'--input','selection.json',...args],
      {cwd:projectRoot,windowsHide:true,encoding:'utf8',env:{...process.env,...environment,TRACKER_OPS_FIXTURE:'synthetic',NODE_OPTIONS:'--import=' + preload}});
    assert.equal(result.status,0,result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  }
  for (const provider of ['ado','jira']) {
    writeFileSync(join(projectRoot,'remote.json'),'{}');
    const items = [provider === 'jira' ? 'QA-1' : 1];
    assert.equal(cli('read',{items},'--provider',provider).rows[0].target.provider,provider);
    const input = {items,text:'Please check'};
    const preview = cli('comment',input,'--provider',provider);
    assert.equal(cli('comment',input,'--provider',provider,'--execute','--approval',preview.fingerprint).mode,'verified');
    const change = {items,transition:provider === 'jira' ? '11' : 'Working'};
    const review = cli('transition',change,'--provider',provider);
    assert.equal(cli('transition',change,'--provider',provider,'--execute','--approval',review.fingerprint).mode,'verified');
  }
});
for (const provider of ['ado','jira']) {
  const j = provider === 'jira', items = [j ? 'QA-1' : 1], to = j ? 'QA-5' : 5;
  test(provider + ' independent task, sub-task and custom discussions authorize only native comments',async t => {
    const {run,writes,calls,state} = setup(t,provider);
    const selected = [4,7,8].map(id => j ? 'QA-' + id : id);
    const input = {items:selected,text:'Please clarify the acceptance check.'};
    const preview = await run('comment',input);
    assert.deepEqual(preview.rows.map(r => r.item.target.type),['Task','Sub-task','Risk review']);
    assert.ok(preview.fingerprint);
    assert.ok(!calls.some(c => c.path.includes('Category')));
    for (const extra of [{fields:{summary:'Changed'}},{parent:5},{estimate:3},{type:'Fault'}])
      await assert.rejects(run('comment',{...input,...extra},preview.fingerprint));
    for (const key of selected) {
      const items = [key];
      assert.equal((await run('update',{items,fields:j ? {summary:'Changed'} : {'System.Title':'Changed'}})).mode,'blocked');
      assert.equal((await run('transition',{items,transition:j ? '11' : 'Working'})).mode,'blocked');
      assert.equal((await run('link',{items,to,kind:'bug-requirement'})).mode,'blocked');
    }
    if (j) {
      state.denied = 'ADD_COMMENTS';
      assert.equal((await run('comment',input,preview.fingerprint)).mode,'blocked');
      delete state.denied;
    }
    assert.equal(writes.length,0);
    const result = await run('comment',input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.deepEqual(writes.map(w => w.path),selected.map(key => j ? 'issue/' + key + '/comment' : 'wit/workitems/' + key + '/comments'));
    for (const {body} of writes) assert.deepEqual(Object.keys(body),j ? ['body','properties'] : ['text']);
    assert.ok(calls.filter(c => c.method !== 'GET').every(c => c.method === 'POST' && /comments?$/.test(c.path)));
  });
  test(provider + ' only own plain comment has a proposed edit, no unsafe dispatch',async t => {
    const {run,writes,state} = setup(t,provider);
    const input = {items,commentId:'77',revision:j ? new Date(1700000001000).toISOString() : 1,text:'Replace'};
    const preview = await run('edit-comment',input);
    assert.equal(preview.fingerprint,null);
    const row = preview.rows[0];
    assert.equal(row.author,j ? 'person' : guid);
    assert.equal(row.item.target.key,items[0]);
    assert.equal(row.commentId,input.commentId);
    assert.equal(row.revision,input.revision);
    assert.equal(row.visibility,null);
    assert.ok(row.problems.includes('conditional-comment-edit-unavailable'));
    assert.equal(j ? row.before.content[0].content[0].text : row.before,j ? 'Hello' : '<p>Hello</p>');
    assert.equal(j ? row.after.content[0].content[0].text : row.after,j ? 'Replace' : '<p>Replace</p>');
    const stale = await run('edit-comment',{...input,revision:j ? '2025-01-01T00:00:00Z' : 2});
    assert.deepEqual(stale.rows[0].problems,['stale-comment']);
    if (j) {
      const visibility = {type:'role',value:'QA',identifier:'101'};
      state[1].comment = {id:'77',author:{accountId:'person'},updated:input.revision,body:row.before,visibility};
      const restricted = await run('edit-comment',input,'0'.repeat(64));
      assert.equal(restricted.fingerprint,null);
      assert.deepEqual(restricted.rows[0].visibility,visibility);
      state.denied = 'EDIT_OWN_COMMENTS';
      assert.deepEqual((await run('edit-comment',input)).rows[0].problems,['permission-denied']);
      delete state.denied;
      state.properties = [{key:'pom-harness.delivery'}];
      assert.deepEqual((await run('edit-comment',input)).rows[0].problems,['protected-comment-properties']);
      delete state.properties;
    } else {
      state[1].comment = {id:77,workItemId:1,version:1,createdBy:{id:guid},format:'html',text:'<p>Execution verdict</p>'};
      assert.deepEqual((await run('edit-comment',input)).rows[0].problems,['protected-result-comment']);
    }
    state[1].comment = {id:77,workItemId:1,author:{accountId:'other'},createdBy:{id:'other'}};
    assert.equal((await run('edit-comment',input)).rows[0].problems[0],'not-own-comment');
    assert.equal(writes.length,0);
  });
  test(provider + ' administrative transition and lifecycle exclusion',async t => {
    const {run,writes} = setup(t,provider);
    const input = {items,transition:j ? '11' : 'Working'};
    assert.equal((await run('transition',{items,transition:j ? '12' : 'Done'})).mode,'blocked');
    const preview = await run('transition',input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run('transition',input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal(writes.length,1);
  });
  test(provider + ' testing tags require mapped requirement and additive scope',async t => {
    const {run,writes} = setup(t,provider);
    const input = {items:[to],tags:['Regression']};
    assert.equal((await run('testing',{...input,fields:{summary:'business'}})).mode,'blocked');
    assert.equal((await run('testing',{...input,items:[j ? 'QA-4' : 4]})).mode,'blocked');
    const preview = await run('testing',input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    assert.equal((await run('testing',input,preview.fingerprint)).mode,'verified');
    assert.equal(writes.length,1);
  });
  test(provider + ' directed testing links validate both endpoints and skip duplicates',async t => {
    const {run,writes} = setup(t,provider), input = {items,to,kind:'bug-requirement'};
    assert.equal((await run('link',{...input,to:j ? 'QA-4' : 4})).mode,'blocked');
    const preview = await run('link',input);
    assert.ok(preview.fingerprint,JSON.stringify(preview));
    const result = await run('link',input,preview.fingerprint);
    assert.equal(result.mode,'verified',JSON.stringify(result));
    assert.equal((await run('link',{...input,requestId:'again'})).rows[0].skip,'already-linked');
    assert.equal(writes.length,1);
  });
  test(provider + ' acknowledgement before readback recovers without repeating, then resumes unsent',async t => {
    const {run,state,writes,roots} = setup(t,provider,{unreadable:1});
    const input = {items:[...items,j ? 'QA-2' : 2],fields:j ? {summary:'New title'} : {'System.Title':'New title'}};
    const {fingerprint} = await run('update',input);
    assert.deepEqual((await run('update',input,fingerprint)).rows.map(r => r.status),['uncertain','unsent']);
    delete state.unreadable;
    const resumed = await run('update',input,fingerprint);
    assert.equal(resumed.mode,'verified');
    const events = readFileSync(join(roots.projectRoot,resumed.rows[0].receipt),'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.slice(-2).map(e => e.event),['verified','completed']);
    assert.equal(writes.length,2);
  });
}
test('ADO selected case link uses Tests direction and preserves native case owner',async t => {
  const {run,writes} = setup(t,'ado'), input = {items:[6],to:5,kind:'case-requirement'};
  const preview = await run('link',input);
  assert.equal((await run('link',input,preview.fingerprint)).mode,'verified');
  assert.equal(writes[0].body[1].value.rel,'Microsoft.VSTS.Common.TestedBy-Reverse');
});
test('Jira custom choices and permissions fail together before dispatch',async t => {
  const {run,writes,state} = setup(t);
  const input = {items:['QA-1'],fields:{priority:{id:'9'},customfield_1:'invalid',status:'Done'}};
  assert.equal((await run('update',input)).rows[0].problems.length,3);
  state.denied = 'ASSIGN_ISSUES';
  assert.equal((await run('update',{...input,fields:{assignee:'abc'}})).mode,'blocked');
  assert.equal(writes.length,0);
});
test('no plugin leaves cases local',async t => {
  const {run,calls} = setup(t);
  assert.equal((await run('cases',{items:['QA-6']})).mode,'unsupported');
  assert.equal(calls.length,0);
});
test('Azure Test Plans selected cases use native ordered step decoding',async t => {
  const {run} = setup(t,'ado');
  const result = await run('cases',{items:[6],steps:true});
  assert.equal(result.rows[0].steps[0].action,'Buy');
  assert.equal(result.rows[0].revision,3);
});
test('rejection is terminal for the old request and fresh scoped work can proceed',async t => {
  const {run,state,writes} = setup(t,'jira',{reject:2});
  const input = {items:['QA-1','QA-2'],fields:{assignee:'abc'}};
  const {fingerprint} = await run('update',input);
  const result = await run('update',input,fingerprint);
  assert.equal(result.rows[1].status,'rejected');
  delete state.reject;
  assert.equal((await run('update',input,fingerprint)).mode,'partial');
  assert.equal(writes.length,2);
  const remaining = {...input,items:['QA-2']};
  const fresh = await run('update',remaining);
  assert.equal((await run('update',remaining,fresh.fingerprint)).mode,'verified');
  assert.equal(writes.length,3);
});
test('discussion inputs reject deletion, injected routes and duplicate targets',async t => {
  for (const provider of ['ado','jira']) {
    const {run,writes} = setup(t,provider);
    const input = {items:[provider === 'jira' ? 'QA-4' : 4],text:'Request'};
    await assert.rejects(run('comment',{...input,parent:5}));
    await assert.rejects(run('delete',input));
    await assert.rejects(run('comment',{...input,route:'custom'}));
    await assert.rejects(run('comment',{...input,items:[1,1]}));
    assert.equal(writes.length,0);
  }
});
test('type discovery, recent pagination bounds and repeated Azure cursors',async t => {
  for (const provider of ['ado','jira']) {
    const {run,roots,fetchImpl} = setup(t,provider);
    assert.equal((await run('fields',{})).types[0].name,'Fault');
    const j = provider === 'jira';
    let pages = 0;
    const cursor = 'same';
    const paged = async (url,options) => {
      if (!url.includes('/comment')) return fetchImpl(url,options);
      const id = String(++pages);
      return Response.json({total:3,totalCount:3,startAt:pages-1,continuationToken:cursor,comments:[j ?
        {id,author:{accountId:'person'},body:{version:1,type:'doc',content:[]},updated:'2026-10-01'} :
        {id,createdBy:{id:'person'},workItemId:1,text:'Other',version:1}]});
    };
    const result = await trackerOps(roots,'read',{items:[j ? 'QA-1' : 1],comments:j ? {limit:2} : {contains:'no'}},
      {provider,environment,fetchImpl:paged});
    assert.equal(pages,2);
    assert.equal(result.complete,false);
    if (!j) assert.equal(result.rows[0].problem,'repeated-comment-cursor');
  }
});
test('an interruption before dispatch leaves a durable intent and only an unsent request resumes',async t => {
  const {createTrackerClient} = await import('../scripts/lib/integrations/selection.mjs');
  const {roots,writes,fetchImpl} = setup(t);
  const native = createTrackerClient(roots,{provider:'jira',environment,fetchImpl});
  let interrupted = true;
  const client = {...native,delivery(...args) {
    const delivery = native.delivery(...args);
    if (!interrupted) return delivery;
    return {...delivery,write() {interrupted = false; throw Error('before dispatch');}};
  }};
  const input = {items:['QA-1'],text:'Verify'};
  const options = {client,inventory:async () => [{pid:process.pid,identity:'fixture'}]};
  const {fingerprint} = await trackerOps(roots,'comment',input,options);
  const execute = () => trackerOps(roots,'comment',input,{...options,execute:true,approval:fingerprint});
  assert.equal((await execute()).rows[0].status,'unsent');
  assert.equal(writes.length,0);
  assert.equal((await execute()).mode,'verified');
  assert.equal(writes.length,1);
});
for (const provider of ['xray','zephyr-scale']) test(provider + ' selected case link uses the native adapter and exact endpoints',async t => {
  const {createTrackerClient} = await import('../scripts/lib/integrations/selection.mjs');
  const {createTestManagement} = await import('../scripts/lib/integrations/test-management.mjs');
  const {roots,writes,fetchImpl} = setup(t);
  const client = createTrackerClient(roots,{provider:'jira',environment,fetchImpl});
  const jira = {...client,configuration:{...client.configuration,testManagement:{provider}}};
  const issue = id => ({issueId:id,jira:{key:'QA-' + id.slice(-1),project:{key:'QA',id:'1',self:config.jira.siteUrl + '/rest/api/3/project/1'}}});
  const issues = [], transport = {
    query:async () => ({getCoverableIssue:issue('105'),getTest:{...issue('106'),projectId:'1',lastModified:'2026-11-01',
      testType:{name:'Manual'},steps:[{id:'step',action:'Buy',result:'Done'}],preconditions:{total:0,results:[]}}}),
    read:async route => route === 'projects/QA' ? {key:'QA',id:12,jiraProjectId:1,enabled:true} :
      route.endsWith('/links') ? {issues} : route.endsWith('/attachments') ? {attachments:[]} : {key:'QA-T6',id:6,name:'Check',project:{id:12}},
    list:async () => [{id:1,inline:{description:'Buy',expectedResult:'Done'}}],
    destination:route => assert.equal(route,'testcases/QA-T6/links/issues'),
    request:async (route,options) => {options.beforeDispatch(); issues.push(options.body); return {id:77};}
  };
  const management = createTestManagement({jira,roots,transport});
  const input = {kind:'case-requirement',items:[provider === 'xray' ? 'QA-6' : 'QA-T6'],to:'QA-5'};
  const options = {client:jira,management,inventory:async () => [{pid:process.pid,identity:'fixture'}]};
  const preview = await trackerOps(roots,'link',input,options);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  const result = await trackerOps(roots,'link',input,{...options,execute:true,approval:preview.fingerprint});
  assert.equal(result.mode,'verified',JSON.stringify(result));
  if (provider === 'xray') assert.equal(writes[0].body.outwardIssue.key,'QA-5');
  else assert.deepEqual(issues,[{issueId:105}]);
});
test('one approval covers 15 explicit defects and leaves verified receipt evidence',async t => {
  const {run,writes,roots} = setup(t);
  const input = {items:Array.from({length:15},(_,i) => 'QA-' + (10+i)),fields:{labels:['qa-covered']}};
  const preview = await run('update',input);
  assert.equal(preview.rows.length,15);
  await assert.rejects(run('update',{...input,fields:{labels:['other']}},preview.fingerprint));
  const result = await run('update',input,preview.fingerprint);
  assert.equal(writes.length,15);
  assert.equal(result.mode,'verified');
  assert.equal(new Set(result.rows.map(r => r.receipt)).size,15);
  assert.equal(result.rows[0].before,undefined);
  writeFileSync(join(roots.projectRoot,result.rows[0].receipt),'{}');
  await assert.rejects(run('update',input,preview.fingerprint),/damaged-journal/);
  assert.equal(writes.length,15);
});
test('server-side rejections, missing fields and sensitive content are not echoed as evidence',async t => {
  const {run,writes,state} = setup(t);
  const input = {items:['QA-1']};
  await run('read',input);
  state[1].values.summary = 'password=' + 'withheld';
  const result = await run('read',{...input,fields:['summary','customfield_123']});
  assert.equal(result.complete,false);
  assert.ok(!JSON.stringify(result).includes('password='));
  assert.equal((await run('update',{...input,fields:{summary:'Updated'}})).mode,'blocked');
  assert.equal(writes.length,0);
});
test('Azure assignment resolves the native roster ID and verifies the validated identity',async t => {
  const {run,writes} = setup(t,'ado');
  const input = {items:[1],fields:{'System.AssignedTo':guid}};
  const preview = await run('update',input);
  assert.ok(preview.fingerprint,JSON.stringify(preview));
  assert.equal((await run('update',input,preview.fingerprint)).mode,'verified');
  assert.equal(writes[0].body[1].value,guid);
});
test('Jira lost comment response requires the unique delivery marker and finishes the original receipt',async t => {
  const {roots,run,writes,state} = setup(t,'jira',{lost:1});
  const input = {items:['QA-1'],text:'Investigate'};
  const {fingerprint} = await run('comment',input);
  const send = () => run('comment',input,fingerprint);
  assert.equal((await send()).rows[0].status,'uncertain');
  const marker = state[1].comment.properties;
  state[1].comment.properties = [];
  assert.equal((await send()).rows[0].status,'uncertain');
  state[1].comment.properties = marker;
  const result = await send();
  assert.equal(result.mode,'verified',JSON.stringify(result));
  assert.equal(result.rows[0].identity.commentId,'77');
  const events = readFileSync(join(roots.projectRoot,result.rows[0].receipt),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.slice(-2).map(e => e.event),['verified','completed']);
  delete state.lost;
  const next = {...input,text:'Next'};
  const review = await run('comment',next);
  assert.equal((await run('comment',next,review.fingerprint)).mode,'verified');
  assert.equal(writes.length,2);
});

for (const provider of ['ado','jira']) {
  const j = provider === 'jira', key = n => j ? 'QA-' + n : n;
  test(provider + ' shared item coordination blocks overlapping retest and tracker intents both ways',async t => {
    const {nativeActions} = await import('../scripts/lib/integrations/native-actions.mjs');
    for (const trackerFirst of [true,false]) {
      const {run,writes,roots} = setup(t,provider,{lost:1});
      const input = {items:[key(1),key(2)],text:'Review'};
      const preview = await run('comment',input);
      const target = preview.rows[1].item.target;
      const retest = approval => nativeActions(roots,{kind:'existing-item',binding:{target,executionId:'test-1'},
        input:{decision:'review'},execute:!!approval,approval,prepare:async () => [{problems:[],effects:[]}],
        results:async () => ({mode:'interrupted'}),lockOptions:{inventory:async () => [{pid:process.pid,identity:'fixture'}]}});
      const before = await retest();
      if (trackerFirst) {
        assert.equal((await run('comment',input,preview.fingerprint)).rows[0].status,'uncertain');
        assert.equal((await retest(before.fingerprint)).mode,'reconciliation-required');
        assert.equal(writes.length,1);
      } else {
        assert.equal((await retest(before.fingerprint)).mode,'interrupted');
        assert.equal((await run('comment',input,preview.fingerprint)).mode,'reconciliation-required');
        assert.ok((await run('comment',{...input,items:[key(1)]})).fingerprint);
        assert.equal(writes.length,0);
      }
    }
  });
  test(provider + ' select only requested supporting content and validate URLs',async t => {
    const {run,calls,roots} = setup(t,provider);
    if (!j) writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify({...config,ado:{...config.ado,project:guid}}));
    for (const option of ['links','attachments']) {
      calls.length = 0;
      const read = await run('read',{items:[key(1)],[option]:true});
      const url = read.rows[0].url;
      assert.ok(url,JSON.stringify(read));
      const requests = calls.filter(c => c.path === (j ? 'issue/QA-1' : 'wit/workitems/1'));
      const fields = new URLSearchParams(requests[0].params).get('fields').split(',');
      if (j) {
        assert.equal(fields.includes('attachment'),option === 'attachments');
        assert.equal(fields.includes('issuelinks'),option === 'links');
      } else {
        assert.ok(fields.includes('System.Title'));
        assert.match(requests[1].params,/\$expand=relations/);
        assert.equal((await run('read',{items:[url]})).rows[0].url,url);
        await assert.rejects(run('read',{items:[url.replace('/Demo/','/Other/')]}));
      }
    }
  });
}

test('Azure discovery uses one type list and one catalog without per-field reads',async t => {
  const {run,calls} = setup(t,'ado');
  const result = await run('fields',{item:1});
  assert.equal(result.fields.length,4);
  assert.equal(calls.filter(c => c.path.startsWith('wit/fields')).length,1);
  assert.equal(calls.length,4);
  t.diagnostic('Azure discovery calls ' + calls.length + ', JSON bytes ' + Buffer.byteLength(JSON.stringify(result)));
});
for (const requirement of [undefined,'4']) {
  test('Jira Task cannot become a requirement with ' + (requirement ? 'conflicting mapping' : 'selection alone'),async t => {
    const {roots,run,writes} = setup(t);
    const jira = {...config.jira,issueTypes:{bug:'8',requirement}};
    writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify({...config,jira}));
    const input = {items:['QA-4'],requirementType:'4',tags:['testing']};
    const preview = await run('testing',input);
    assert.equal(preview.mode,'blocked');
    assert.deepEqual(preview.rows[0].problems,[requirement ? 'ambiguous-or-excluded-jira-requirement' : 'verify-jira-requirement-mapping']);
    if (!requirement) {
      assert.equal((await run('testing',{items:['QA-5'],tags:['testing']})).mode,'blocked');
      assert.equal((await run('comment',{items:input.items,text:'Please review'})).mode,'dry-run');
    }
    assert.equal((await run('link',{items:['QA-1'],to:'QA-4',kind:'bug-requirement',requirementType:'4'})).mode,'blocked');
    assert.equal((await run('read',{items:input.items})).rows[0].target.type,'Task');
    assert.equal(writes.length,0);
  });
}
test('Jira reviewed custom requirements still need unambiguous native metadata',async t => {
  const issuetype = {id:'5',name:'Besoin',hierarchyLevel:0,subtask:false};
  const {run,writes} = setup(t,'jira',{5:{rev:1,values:{issuetype}}});
  const input = {items:['QA-5'],tags:['testing']};
  assert.equal((await run('testing',input)).mode,'dry-run');
  for (const name of ['Epic','Feature','Sub-task','Defect','Test Case']) {
    issuetype.name = name;
    assert.equal((await run('testing',input)).mode,'blocked',name);
  }
  issuetype.name = 'Besoin';
  delete issuetype.hierarchyLevel;
  assert.equal((await run('testing',input)).mode,'blocked');
  assert.equal(writes.length,0);
});
test('Jira selection can only confirm the reviewed requirement mapping',async t => {
  const {roots,run,writes} = setup(t);
  writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify({...config,jira:{...config.jira,testingFields:['customfield_1']}}));
  const input = {items:['QA-5'],requirementType:'5',fields:{customfield_1:2},tags:['Regression']};
  assert.equal((await run('testing',{...input,requirementType:'6'})).mode,'blocked');
  assert.equal((await run('testing',{...input,fields:{priority:{id:'2'}}})).mode,'blocked');
  const {fingerprint} = await run('testing',input);
  assert.equal((await run('testing',input,fingerprint)).mode,'verified');
  assert.equal(writes.length,1);
});
test('Azure Tests can coexist with Related while hierarchy and inverted links hold',async t => {
  const {run,state,writes} = setup(t,'ado');
  const input = {items:[6],to:5,kind:'case-requirement'};
  await run('link',input);
  const edge = (id,rel) => ({url:config.ado.organizationUrl + '/_apis/wit/workitems/' + id,rel});
  for (const rel of ['System.LinkTypes.Hierarchy-Reverse','Microsoft.VSTS.Common.TestedBy-Forward']) {
    state[6].relations = [edge(5,rel)];
    assert.equal((await run('link',input)).mode,'blocked');
  }
  state[6].relations = [edge(5,'System.LinkTypes.Related')];
  state[5].relations = [edge(6,'System.LinkTypes.Related')];
  const preview = await run('link',input);
  assert.equal((await run('link',input,preview.fingerprint)).mode,'verified');
  assert.equal(state[6].relations.length,2);
  assert.equal(writes.length,1);
});
test('Azure testing fields are limited to explicitly mapped existing metadata',async t => {
  const {roots,run,writes} = setup(t,'ado',{extraFields:['Custom.Coverage','Custom.Business']});
  writeFileSync(join(roots.projectRoot,'.harness/integrations.json'),JSON.stringify({...config,ado:{...config.ado,testingFields:['Custom.Coverage']}}));
  const input = {items:[5],fields:{'Custom.Coverage':'Integration'}};
  assert.equal((await run('testing',{...input,fields:{'Custom.Business':'Change'}})).mode,'blocked');
  const review = await run('testing',input);
  assert.equal((await run('testing',input,review.fingerprint)).mode,'verified');
  assert.equal(writes[0].body[1].path,'/fields/Custom.Coverage');
});
test('Jira scoped search requests only the selected relation fields',async t => {
  const {run,calls} = setup(t);
  for (const option of ['links','attachments']) {
    calls.length = 0;
    await run('read',{query:'status = New',[option]:true});
    const fields = calls.find(c => c.path === 'search/jql').body.fields;
    assert.equal(fields.includes('issuelinks'),option === 'links');
    assert.equal(fields.includes('attachment'),option === 'attachments');
  }
});
for (const verb of ['update','link']) test('Azure lost ' + verb + ' needs exact revision, actor, delta and current readback',async t => {
  const {state,run,writes} = setup(t,'ado',{lost:1});
  const input = verb === 'link' ? {items:[1],to:5,kind:'bug-requirement'} : {items:[1],fields:{'System.Title':'New title'}};
  const preview = await run(verb,input);
  const execute = () => run(verb,input,preview.fingerprint);
  assert.equal((await execute()).rows[0].status,'uncertain');
  const approved = writes[0].body[1].value;
  state.update = {workItemId:1,rev:2,revisedBy:{id:'other'},...(verb === 'link' ?
    {relations:{added:[approved]}} : {fields:{'System.Title':{oldValue:'Checkout',newValue:approved}}})};
  assert.equal((await execute()).rows[0].status,'uncertain');
  state.update.revisedBy.id = guid;
  state.update.rev = 3;
  assert.equal((await execute()).rows[0].status,'uncertain');
  state.update.rev = 2;
  assert.equal((await execute()).mode,'verified');
  assert.equal((await execute()).mode,'verified');
  assert.equal(writes.length,1);
});
