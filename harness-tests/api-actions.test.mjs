import assert from 'node:assert/strict';
import {promisify} from 'node:util';
import {execFile, execFileSync} from 'node:child_process';
import {cpSync, createReadStream, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import test from 'node:test';
import {fixture} from './fixtures/execution-core.mjs';

const response = status => ({status: () => status, text: async () => 'readable'});

test('consumer ApiActions on the pinned Playwright transport', async t => {
  const {projectRoot: root, packageRoot} = fixture(t).roots;
  const deps = join(packageRoot, 'examples/node_modules');
  symlinkSync(deps, join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  cpSync(join(packageRoot, 'examples/src'), join(root, 'src'), {recursive: true});
  writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}');
  execFileSync(process.execPath, [join(deps, 'typescript/bin/tsc'), '--target', 'ES2021', '--module', 'NodeNext',
    '--skipLibCheck', '--types', 'node', '--outDir', 'out', '--rootDir', 'src', 'src/utils/ApiActions.ts'], {cwd: root});
  const require = createRequire(join(root, 'package.json'));
  const {ApiActions} = require('./out/utils/ApiActions.js');
  const {test: runner, request} = require('@playwright/test');
  const {Logger} = require('./out/utils/Logger.js');
  const logs = [];
  for (const level of ['warn', 'info', 'error']) t.mock.method(Logger, level, (_, line) => logs.push(line));
  function sequence(results, options = {}) {
    const calls = [];
    const api = new ApiActions({async fetch(url, input) {
      calls.push({url, ...input});
      const value = results[calls.length - 1];
      if (value instanceof Error) throw value;
      assert(value, 'unexpected send');
      return value;
    }}, options);
    return {api, calls};
  }

  await t.test('every verb recovers a verified provider 401 once and preserves other results', async () => {
    for (const verb of ['get', 'post', 'put', 'patch', 'delete', 'head', 'fetch']) {
      for (const status of [401, 403, 429, 500, 502, 503, 504]) {
        let acquisitions = 0;
        const original = response(status), second = response(200);
        const {api, calls} = sequence([original, second], {bearerTokenProvider: async () => String(++acquisitions)});
        const result = await api[verb]('/', {maxRedirects:0, headers: {'Idempotency-Key': 'synthetic'}, failOnStatusCode: false});
        assert.equal(result, status === 401 ? second : original);
        assert.equal(await result.text(), 'readable');
        assert.equal(calls.length, status === 401 ? 2 : 1);
        assert.equal(acquisitions, calls.length);
        assert.equal(calls[0].headers['Idempotency-Key'], 'synthetic');
        assert.equal(calls[0].maxRetries, undefined);
        assert.equal(calls[0].maxRedirects, 0);
      }
    }
  });

  await t.test('late 401 cannot clear a newer token and explicit credentials are independent', async () => {
    const late = Promise.withResolvers(), entered = Promise.withResolvers();
    const tokens = [];
    let acquisitions = 0;
    const api = new ApiActions({async fetch(url, {headers}) {
      tokens.push(headers.authorization ?? headers.aUtHoRiZaTiOn);
      if (url.endsWith('/late') && headers.authorization === 'Bearer 1') { entered.resolve(); return late.promise; }
      return response(headers.authorization === 'Bearer 2' ? 200 : 401);
    }}, {bearerTokenProvider: async () => String(++acquisitions)});
    assert.equal(acquisitions, 0);
    const pending = api.post('/late', {maxRedirects:0});
    await entered.promise;
    assert.equal((await api.get('/expired', {maxRedirects:0})).status(), 200);
    assert.equal(acquisitions, 2);
    await api.get('/ok');
    late.resolve(response(401));
    assert.equal((await pending).status(), 200);
    assert.equal((await api.post('/negative', {headers: {aUtHoRiZaTiOn: 'explicit'}})).status(), 401);
    await api.get('/ok');
    assert.deepEqual(tokens, ['Bearer 1', 'Bearer 1', 'Bearer 2', 'Bearer 2', 'Bearer 2', 'explicit', 'Bearer 2']);
    assert.equal(acquisitions, 2);
    const other = sequence([response(200)], {bearerTokenProvider: async () => 'other'});
    await other.api.get('/');
    assert.equal(other.calls[0].headers.authorization, 'Bearer other');
  });

  await t.test('single flight shares acquisition failure and permits a later independent request', async () => {
    const error = new Error('synthetic acquisition failure');
    let acquisitions = 0;
    const {api, calls} = sequence([response(200), response(200)], {bearerTokenProvider: async () => {
      if (++acquisitions === 1) throw error;
      return 'new';
    }});
    await Promise.all([api.get('/'), api.post('/')].map(p => assert.rejects(p, e => e === error)));
    assert.equal(calls.length, 0);
    await Promise.all([api.get('/'), api.post('/')]);
    assert.equal(acquisitions, 2);
    assert.equal(calls.length, 2);
    const recursive = sequence([], {bearerTokenProvider: () => recursive.api.get('/')});
    await assert.rejects(recursive.api.get('/'), /Recursive/);
    assert.equal(recursive.calls.length, 0);
  });

  await t.test('provider credentials stay on one origin and explicit credentials retain native options', async () => {
    const {api, calls} = sequence([response(200), response(401)], {bearerTokenProvider: async () => 'managed'});
    await api.get('https://one.test/path', {maxRetries: 2});
    assert.equal(calls[0].maxRetries, 2);
    const embedded = new URL('https://one.test/');
    embedded.username = 'synthetic';
    for (const url of ['https://other.test', '//other.test', '/relative', embedded.href]) {
      await assert.rejects(api.get(url));
    }
    const headers = {AUTHORIZATION: 'negative'};
    await api.get('https://other.test', {headers, maxRedirects: 3});
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].headers, headers);
    assert.equal(calls[1].maxRedirects, 3);
  });

  await t.test('caught provider failures retain messages without serializing arbitrary throws or stacks', async t => {
    const errors = [];
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, o) => {
      if (name === 'Request error') errors.push(o.body);
    }}));
    t.mock.method(runner, 'step', (_, body) => body());
    for (const thrown of [new Error('Account disabled'), 'Unavailable', null, {}, {message: 42},
      {get message() { throw new Error('unreadable'); }}, new Error('x'.repeat(1000))]) {
      let acquisitions = 0;
      const {api, calls} = sequence([], {maxBodyLength: 400, bearerTokenProvider: async () => {
        acquisitions++;
        throw thrown;
      }});
      await assert.rejects(api.get('https://example.test/claims'), e => e === thrown);
      assert.equal(acquisitions, 1);
      assert.equal(calls.length, 0);
    }
    assert.equal(errors.length, 7);
    assert.match(errors.pop(), /^.{400}\n…\[truncated /s);
    const details = errors.map(body => JSON.parse(body));
    assert.deepEqual(details.map(e => e.message), ['Account disabled', 'Unavailable', undefined, undefined, undefined, undefined]);
    assert(details.every(e => e.diagnostic === 'The business request was not sent.' &&
      !('outcome' in e || 'stack' in e || 'category' in e)));
    let acquisitions = 0;
    const failure = new Error('Refresh denied');
    const {api, calls} = sequence([response(401)], {bearerTokenProvider: async () => {
      if (++acquisitions === 1) return 'expired';
      throw failure;
    }});
    await assert.rejects(api.post('https://example.test/payments', {maxRedirects: 0}), e => e === failure);
    const refresh = JSON.parse(errors.at(-1));
    assert.equal(refresh.attempt, 2);
    assert.equal(refresh.diagnostic, 'This attempt was not sent.');
    assert.equal(refresh.message, failure.message);
    assert.equal(acquisitions, 2);
    assert.equal(calls.length, 1);
  });

  await t.test('step and console protect caller credentials without probing thrown proxies', async t => {
    const titles = [], lines = [];
    t.mock.method(runner,'info',()=>({timeout:0,attach:async()=>{}}));
    t.mock.method(runner,'step',(title,body)=>{titles.push(title); return body();});
    t.mock.method(Logger,'info',(_,line)=>lines.push(line));
    const {api,calls}=sequence([response(200)],{consoleLogs:true});
    await api.get('/orders/known-marker',{headers:{authorization:'Bearer known-marker'}});
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'/orders/known-marker');
    assert.deepEqual(titles,['GET /orders/***']);
    assert(lines[0].includes('/orders/***') && !lines[0].includes('known-marker'));
    let traps=0;
    const failure=new Proxy({}, {getPrototypeOf(){traps++;return null;}});
    const failing=new ApiActions({fetch:async()=>{throw failure;}});
    const caught=await failing.get('/probe').catch(error=>error===failure);
    assert.equal(caught,true);
    assert.equal(traps,0);
  });

  await t.test('native abort reasons retain messages and categories without sending', async t => {
    const errors=[];
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if(name==='Request error') errors.push(JSON.parse(body));
    }}));
    t.mock.method(runner,'step',(_,body)=>body());
    const {api,calls}=sequence([]);
    for(const signal of [AbortSignal.abort(), AbortSignal.abort(new DOMException('Deadline elapsed','TimeoutError'))]){
      await assert.rejects(api.get('/orders',{signal}),error=>error===signal.reason);
      assert.equal(errors.at(-1).category,signal.reason.name);
      assert.equal(errors.at(-1).message,signal.reason.message);
    }
    assert.equal(calls.length,0);
  });

  await t.test('optional query snapshots skip proxy prototypes before native dispatch', async t => {
    let traps=0;
    const prototype=new Proxy({},{
      ownKeys(){traps++; params.businessId='mutated'; return [];},
      getPrototypeOf(){traps++; return null;}
    });
    const params=Object.assign(Object.create(prototype),{businessId:'first'});
    t.mock.method(runner,'info',()=>({timeout:0,attach:async()=>{}}));
    t.mock.method(runner,'step',(_,body)=>body());
    const {api,calls}=sequence([response(200)]);
    await api.get('/orders',{params});
    assert.equal(calls.length,1);
    assert.equal(calls[0].params.businessId,'first');
    assert.equal(traps,0);
  });

  await t.test('destination guards report only the unsent error without inspecting rejected data', async t => {
    const errors = [], lines = [];
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, o) => errors.push([name, JSON.parse(o.body)])}));
    t.mock.method(Logger, 'error', (_, line) => lines.push(line));
    let acquisitions = 0, reads = 0;
    const {api, calls} = sequence([], {bearerTokenProvider: async () => { acquisitions++; return 'private'; }});
    const credentialUrl = new URL('https://example.test');
    credentialUrl.username = 'private';
    const data = {get password() { reads++; return 'private'; }};
    for (const [url, options, message] of [
      ['/private', {headers:{hOsT:'private'}}, 'Provider auth requires no Host override'],
      ['/private', {url:'https://private.test'}, 'Conflicting options.url and positional URL'],
      ['//private.test', {}, 'Ambiguous API origin'],
      [credentialUrl.href, {}, 'Unexpected URL credentials'],
    ]) {
      await assert.rejects(api.post(url, {...options, data}), e => e.message === message);
      const [name, error] = errors.at(-1);
      assert.equal(name, 'Request error');
      assert.equal(error.message, message);
      assert.equal(error.diagnostic, 'The business request was not sent.');
      assert.equal(error.attempt, 1);
      assert(lines.at(-1).includes(error.operationId));
      assert(!('category' in error || 'outcome' in error));
    }
    assert.deepEqual([errors.length, lines.length, calls.length, acquisitions, reads], [4,4,0,0,0]);
    assert(!JSON.stringify([errors,lines]).includes('private'));
  });

  await t.test('a throwing classification getter cannot suppress error evidence', async t => {
    const errors = [], lines = [];
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, o) => {
      if (name === 'Request error') errors.push(JSON.parse(o.body));
    }}));
    t.mock.method(runner, 'step', (_, body) => body());
    t.mock.method(Logger, 'error', (_, line) => lines.push(line));
    const failure = Object.defineProperty(new Error('Original message'), 'code', {get() { throw new Error('unreadable'); }});
    const {api, calls} = sequence([failure]);
    await assert.rejects(api.post('/claims'), e => e === failure);
    assert.deepEqual([calls.length, errors.length, lines.length], [1,1,1]);
    assert.equal(errors[0].message, failure.message);
    assert.match(lines[0], /^POST \/claims /);
    assert(errors[0].operationId);
    assert(!('category' in errors[0] || 'diagnostic' in errors[0]));
  });

  await t.test('report faults cannot cause extra sends, expose secrets or rewrite outcomes', async t => {
    const marker = 'private-fixture-marker', evidence = [], titles = [];
    const info = {timeout:0,attach: async (_, o) => { evidence.push(o.body); throw new Error(marker); }};
    t.mock.method(runner, 'info', () => info);
    let created = 0;
    t.mock.method(runner, 'step', async (title, body) => {
      titles.push(title);
      if (++created > 1) { await body().catch(() => {}); await body().catch(() => {}); }
      throw new Error(marker);
    });
    const original = response(200), error = new Error('Failure\nCall log:\n  - POST /claims');
    const {api, calls} = sequence([original, error, original, error], {consoleLogs: true});
    const input = {method: marker, headers: {Authorization: marker}, data: {password: marker}};
    assert.equal(await api.fetch('/resource?secret=' + marker, input), original);
    await assert.rejects(api.fetch('/resource?secret=' + marker, input), e => e === error);
    const detail = evidence.map(e=>JSON.parse(e)).find(e=>e.message);
    assert(!('outcome' in detail || 'category' in detail || 'diagnostic' in detail));
    assert.equal(detail.message, error.message);
    assert(!('stack' in detail));
    assert(![...logs, ...titles].join('').includes(error.message));
    assert(![...logs, ...titles, ...evidence].join('').includes(marker));
    for (const level of ['warn','info','error']) t.mock.method(Logger, level, () => { throw error; });
    const stringify = JSON.stringify;
    t.mock.method(JSON, 'stringify', (value, ...args) => {
      if (value?.operationId) throw error;
      return stringify(value, ...args);
    });
    assert.equal(await api.get('/'), original);
    await assert.rejects(api.post('/'), e => e === error);
    assert.equal(calls.length, 4);
    const redirect = {...response(307), headers: () => ({location: marker})};
    const managed = sequence([redirect], {bearerTokenProvider: async () => marker});
    assert.equal(await managed.api.get('/'), redirect);
    assert.equal(managed.calls.length, 1);
    const unreadable = {status() { throw error; }};
    assert.equal(await sequence([unreadable]).api.get('/'), unreadable);
  });

  await t.test('concurrent 401s share one replacement and a second rejection stops', async () => {
    let tokens = 0;
    const second = response(401);
    const {api,calls} = sequence([response(401),response(401),second,second,response(200)],
      {bearerTokenProvider:async () => String(++tokens)});
    const url = 'https://service.test/orders';
    const results = await Promise.all([api.get(url,{maxRedirects:0}),api.post(url,{maxRedirects:0})]);
    assert.deepEqual(results,[second,second]);
    assert.equal(tokens,2);
    await api.get(url);
    assert.deepEqual(calls.map(c=>c.headers.authorization),['Bearer 1','Bearer 1','Bearer 2','Bearer 2','Bearer 3']);
  });

  await t.test('concurrent unverified 401s expire only their own generation', async t => {
    const details = [], late = Promise.withResolvers(), entered = Promise.withResolvers();
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body}) => {
      if (name === 'Response details') details.push(JSON.parse(body));
    }}));
    t.mock.method(runner, 'step', (_, body) => body());
    let tokens = 0, sends = 0;
    const api = new ApiActions({async fetch(path, {headers}) {
      sends++;
      if (path === '/late') { entered.resolve(); return late.promise; }
      return response(headers.authorization === 'Bearer 1' ? 401 : 200);
    }}, {bearerTokenProvider:async () => String(++tokens)});
    const pending = api.get('/late');
    await entered.promise;
    const pair = await Promise.all([api.post('/a'),api.get('/b')]);
    assert.deepEqual(pair.map(r=>r.status()),[401,401]);
    assert.deepEqual([tokens,sends],[1,3]);
    await Promise.all([api.get('/new'),api.get('/new')]);
    const original = response(401);
    late.resolve(original);
    assert.equal(await pending,original);
    assert.match(details.at(-1).authentication,/no longer current/);
    assert.equal((await api.get('/check')).status(),200);
    assert.deepEqual([tokens,sends],[2,6]);
  });

  await t.test('same-turn 401 and refresh failure share the original rejection', async () => {
    const slow = Promise.withResolvers(), refresh = Promise.withResolvers(), started = Promise.withResolvers();
    const error = new Error('refresh failed');
    const sends = [];
    let acquisitions = 0;
    const api = new ApiActions({fetch(url, {headers}) {
      sends.push([url, headers.authorization]);
      if (headers.authorization !== 'Bearer 1') return Promise.resolve(response(200));
      return url === '/slow' ? slow.promise : Promise.resolve(response(401));
    }}, {bearerTokenProvider() {
      if (++acquisitions === 2) { started.resolve(); return refresh.promise; }
      return Promise.resolve(String(acquisitions));
    }});
    const results = Promise.allSettled(['/slow', '/fast'].map(url => api.get(url, {maxRedirects: 0})));
    await started.promise;
    refresh.reject(error);
    slow.resolve(response(401));
    const pair = await results;
    assert.deepEqual([acquisitions, sends], [2, [['/slow', 'Bearer 1'], ['/fast', 'Bearer 1']]]);
    for (const result of pair) assert.equal(result.reason, error);
    assert.equal((await api.get('/next')).status(), 200);
    assert.deepEqual([acquisitions, sends.length, sends.at(-1)], [3, 3, ['/next', 'Bearer 3']]);
  });

  await t.test('late rejection shares a failed refresh even after an independent login', async () => {
    const delayed = Promise.withResolvers(), entered = Promise.withResolvers();
    const error = new Error('refresh failed');
    let acquisitions = 0, sends = 0;
    const api = new ApiActions({async fetch(url) {
      sends++;
      if (url === '/late') { entered.resolve(); return delayed.promise; }
      return response(url === '/fast' ? 401 : 200);
    }}, {bearerTokenProvider:async () => {
      if (++acquisitions === 2) throw error;
      return String(acquisitions);
    }});
    const late = api.get('/late',{maxRedirects:0});
    await entered.promise;
    await assert.rejects(api.get('/fast',{maxRedirects:0}), e=>e===error);
    await api.get('/new');
    delayed.resolve(response(401));
    await assert.rejects(late,e=>e===error);
    assert.deepEqual([acquisitions,sends],[3,3]);
  });

  await t.test('report copies avoid getters, proxies and stream reads and honor published options', async t => {
    const entries = [];
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body,contentType}) => {
      entries.push([name, contentType === 'application/json' ? JSON.parse(body) : body,contentType]);
    }}));
    t.mock.method(runner, 'step', (_, body) => body());
    const url = 'https://service.test/orders';
    let reads = 0, getters = 0;
    const marker = 'private-marker', mask = '***', exposed = 'test-only';
    const data = Object.freeze({status:'approved', get quantity() { getters++; return 4; },
      items:Array.from({length:100},()=>({quantity:2, password:marker})), get toJSON() { getters++; return null; }});
    const original = {...response(200), url:()=>url, headers:()=>({'content-type':'application/json'}),
      body:async()=>{reads++;return Buffer.from(JSON.stringify({access_token:marker,code:7}))}};
    const {api} = sequence([original,original,original]);
    assert.equal(await api.post(url,{data}),original);
    assert.equal(entries[0][1].body.items.length,100);
    assert.deepEqual(entries.at(-1)[1],{access_token:mask,code:7});
    await api.post(url,{data:Object.defineProperty({success:true},'quantity',{value:1234})});
    assert.deepEqual(entries.at(-3)[1].body,{success:true});
    await api.post(url,{data:new Proxy({}, {getPrototypeOf(){getters++;return null;}})});
    const date = new Date('2026-12-24');
    date.toJSON = () => { getters++; return marker; };
    const cyclic = {date};
    cyclic.self = cyclic;
    await sequence([original]).api.post(url,{data:cyclic});
    assert.deepEqual(entries.at(-3)[1].body,{date:'2026-12-24T00:00:00.000Z',self:'<circular>'});
    const form = new FormData();
    for (const plan of ['Basic','Premium']) {
      form.append('plan',plan);
      form.append('password',marker);
    }
    await sequence([original]).api.post(url,{multipart:form});
    assert.deepEqual(entries.at(-3)[1].body,{plan:['Basic','Premium'],password:[mask,mask]});
    assert.equal(getters,0);
    assert.equal(reads,5);
    const text = 'Plan = Basic & amount = 50';
    await sequence([response(200)]).api.post(url,{data:text});
    assert.equal(entries.at(-3)[1].body,text);
    assert(!JSON.stringify(entries).includes('private-marker'));
    await sequence([original],{redactResponseBody:true}).api.get(url);
    assert.equal(entries.at(-1)[1],'***');
    assert.equal(reads,5);
    process.env.DATA_SENSITIVITY='off';
    await sequence([original]).api.post(url,{headers:{Authorization:exposed},form:{password:exposed}});
    assert.equal(entries.at(-3)[1].headers.Authorization,'test-only');
    assert.equal(entries.at(-3)[1].body.password,'test-only');
    assert.equal(entries.at(-1)[1].access_token,'private-marker');
    for (const text of ['An ordinary business message', 'status=approved']) {
      await sequence([original]).api.post(url,{data:text});
      assert.equal(entries.at(-3)[1].body,text);
    }
    const encoded = new URLSearchParams({client_secret:marker}).toString();
    process.env.DATA_SENSITIVITY='off';
    await sequence([original]).api.post(url,{data:encoded});
    assert.equal(entries.at(-3)[1].body,encoded);
    delete process.env.DATA_SENSITIVITY;
    await sequence([original],{maxBodyLength:10}).api.get(url);
    assert.equal(entries.at(-1)[2],'text/plain');
    assert.match(entries.at(-1)[1],/^.{10}\n…\[truncated /s);
    const unreadable = {...original,body:async()=>{throw new Error('private-marker')}};
    assert.equal(await sequence([unreadable]).api.get(url),unreadable);
    assert.equal(entries.at(-1)[1],'<response body unavailable>');
  });

  await t.test('submitted query preserves ordered values, masks credentials and avoids getters', async t => {
    const entries = [], titles = [];
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if (name === 'Request details') entries.push(JSON.parse(body));
    }}));
    t.mock.method(runner,'step',(title,body)=>{ titles.push(title); return body(); });
    const url = '/gateway/users?filter=one&access%5Ftoken=demo&filter=two&access_token=sample&empty=#section';
    const params = Object.freeze({nationalId:'ID 42',page:2,active:true});
    for (const redact of [true,false]) {
      process.env.DATA_SENSITIVITY=redact?'moderate':'off';
      const {api}=sequence([response(200)]);
      await api.get(url,{params});
      assert.deepEqual(entries.at(-1).queryOrder,['filter','access_token','filter','access_token','empty','nationalId','page','active']);
      assert.deepEqual(entries.at(-1).query,{filter:['one','two'],access_token:redact?['***','***']:['demo','sample'],
        empty:'',nationalId:redact?'***':'ID 42',page:'2',active:'true'});
      delete process.env.DATA_SENSITIVITY;
    }
    let reads=0;
    await sequence([response(200)]).api.get(url,{params:{get page(){reads++;return 1;}}});
    assert.equal(reads,0);
    assert(!('query' in entries.at(-1)));
    assert.deepEqual(titles,Array(3).fill('GET /gateway/users'));
    await sequence([response(200)]).api.get('/orders?z=one&2=abc&1=def');
    assert.deepEqual(entries.at(-1).queryOrder,['z','2','1']);
  });

  await t.test('separate params can redirect back to the positional URL without proving the submitted destination', async t => {
    const paths = [], evidence = [];
    const server = createServer((req, res) => {
      paths.push(req.url);
      if (req.url.includes('view=summary')) {
        res.writeHead(307, {location: '/orders?view=detail'});
        return res.end();
      }
      res.setHeader('Content-Type', 'application/json');
      res.end('{"status":"approved"}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port + '/orders?view=detail';
    const ctx = await request.newContext();
    t.after(() => ctx.dispose());
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body}) => evidence.push([name, JSON.parse(body)])}));
    t.mock.method(runner, 'step', (_, body) => body());
    let original, reads;
    const api = new ApiActions({async fetch(...args) {
      original = await ctx.fetch(...args);
      reads = t.mock.method(original, 'body');
      return original;
    }});
    for (const params of [{view:'summary'}, 'view=summary', new URLSearchParams('view=summary'), undefined]) {
      const result = await api.get(url, {params});
      assert.equal(result, original);
      assert.equal(result.url(), url);
      assert.equal(result.status(), 200);
      const submitted = new URL(paths[0],url).searchParams.getAll('view');
      assert.deepEqual(evidence[0][1].query,{view:submitted.length === 1 ? submitted[0] : submitted});
      if (params) assert.equal(paths.shift(), '/orders?view=detail&view=summary');
      assert.deepEqual(paths.splice(0), ['/orders?view=detail']);
      assert.equal(reads.mock.callCount(), 1);
      assert.deepEqual(evidence.at(-1), ['Response body', {status:'approved'}]);
      assert.deepEqual(await result.json(), {status:'approved'});
      evidence.length = 0;
    }
  });

  await nativeChecks(t, ApiActions, request, root, runner, Logger);
});

async function nativeChecks(t, ApiActions, request, root, runner, Logger) {
  await t.test('multipart stream 401 returns promptly while buffered files recover with identical bytes', {timeout: 5000}, async t => {
    const bytes = Buffer.from([0,255,10,0,42,128]);
    const file = join(root,'private-upload.bin');
    writeFileSync(file,bytes);
    const received = [], responses = [], details = [];
    const server = createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const start = body.indexOf('\r\n\r\n') + 4;
      const end = body.indexOf('\r\n--', start);
      received.push([req.url,req.headers.authorization,body.subarray(start,end).equals(bytes)]);
      res.statusCode = received.length === 1 || received.length === 3 ? 401 : 200;
      res.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const base = 'http://127.0.0.1:' + server.address().port;
    const ctx = await request.newContext();
    t.after(()=>ctx.dispose());
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if (name === 'Response details') details.push(JSON.parse(body));
    }}));
    t.mock.method(runner,'step',(_,body)=>body());
    let tokens = 0, sends = 0;
    const api = new ApiActions({async fetch(...args) {
      sends++;
      const r = await ctx.fetch(...args);
      responses.push(r);
      return r;
    }}, {bearerTokenProvider:async()=>String(++tokens)});
    const started = performance.now();
    const result = await api.post(base+'/stream',{timeout:400,multipart:{file:createReadStream(file)}});
    assert(performance.now()-started < 2200);
    assert.equal(result,responses[0]);
    assert.equal(result.status(),401);
    assert.deepEqual([tokens,sends,received.length],[1,1,1]);
    assert.match(details[0].authentication,/multipart.*stream/);
    assert(!JSON.stringify(details).includes('private-upload'));
    assert.equal((await api.get(base+'/next')).status(),200);
    const buffered = await api.post(base+'/buffer',{multipart:{file:{name:'file.bin',mimeType:'application/octet-stream',buffer:bytes}}});
    assert.equal(buffered,responses[3]);
    assert.equal(buffered.status(),200);
    assert.deepEqual([tokens,sends],[3,4]);
    assert.deepEqual(received,[
      ['/stream','Bearer 1',true], ['/next','Bearer 2',false],
      ['/buffer','Bearer 2',true], ['/buffer','Bearer 3',true],
    ]);
  });

  await t.test('single-source queries preserve configured paths, encoded values and signed URLs', async t => {
    const wire = [];
    const server = createServer(async (req,res)=>{
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      wire.push([req.method,req.url,Buffer.concat(chunks).toString()]);
      res.end('{"success":true}');
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const base = 'http://127.0.0.1:'+server.address().port+'/gateway/v1';
    const context = await request.newContext();
    t.after(()=>context.dispose());
    const api = new ApiActions(context);
    const customers = base+'/customers', orders = base+'/orders', policies = base+'/policies';
    const filters = new URLSearchParams([['tag','A & B'],['tag','C'],['empty','']]);
    const signed = base+'/download?part=2&part=1&sig=Demo%2B42%3D';
    for (const result of [
      await api.get(customers,{params:{page:2,limit:20}}),
      await api.post(orders,{params:{view:'summary'},data:{quantity:3}}),
      await api.get(policies,{params:filters}),
      await api.get(customers+'?name=A%20B'),
      await api.get(orders,{params:'code=A%2FB&empty='}),
      await api.get(signed),
    ]) assert.deepEqual(await result.json(),{success:true});
    assert.deepEqual(wire,[
      ['GET','/gateway/v1/customers?page=2&limit=20',''],
      ['POST','/gateway/v1/orders?view=summary','{"quantity":3}'],
      ['GET','/gateway/v1/policies?tag=A+%26+B&tag=C&empty=',''],
      ['GET','/gateway/v1/customers?name=A%20B',''],
      ['GET','/gateway/v1/orders?code=A%2FB&empty=',''],
      ['GET','/gateway/v1/download?part=2&part=1&sig=Demo%2B42%3D',''],
    ]);
  });

  await t.test('relative requests omit an unknowable inherited query but report explicit queries and paths', async t => {
    const wire = [], responses = [], reports = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      wire.push([req.method, req.url, req.headers.authorization, body]);
      res.writeHead(401).end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const inherited = '/payments?tenant=42&view=prior';
    const ctx = await request.newContext({baseURL:'http://127.0.0.1:' + server.address().port + inherited});
    t.after(() => ctx.dispose());
    t.mock.method(runner, 'step', (_, body) => body());
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body}) => {
      if (name === 'Request details') reports.push(JSON.parse(body));
    }}));
    let tokens = 0;
    const api = new ApiActions({async fetch(...args) {
      const response = await ctx.fetch(...args);
      responses.push(response);
      return response;
    }}, {bearerTokenProvider: async () => String(++tokens)});
    for (const params of ['view=current', new URLSearchParams('view=current'), {view:'current'}]) {
      for (const [url, path, query] of [
        ['', inherited + '&view=current'],
        ['#receipt', inherited + '&view=current'],
        ['orders', '/orders?view=current', {view:'current'}],
        ['?', '/payments?view=current', {view:'current'}],
        ['?view=first', '/payments?view=first&view=current', {view:['first','current']}],
      ]) {
        const before = tokens;
        const result = await api.post(url, {params, data:{amount:42}, maxRetries:0});
        assert.deepEqual(wire.splice(0), [['POST', path, 'Bearer ' + (before + 1), '{"amount":42}']]);
        assert.deepEqual([tokens, responses.length, reports.length, result.status()], [before + 1,1,1,401]);
        assert.equal(result, responses.pop());
        const report = reports.pop();
        if (query) assert.deepEqual(report.query, query);
        else assert(!('query' in report), JSON.stringify(report.query));
      }
    }
  });

  await t.test('a view-only 303 followed by 401 cannot repeat an applied payment or evict its token', async t => {
    const wire = [], requests = [], decisions = [];
    let applied = 0;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      wire.push([req.method, req.url, req.headers.authorization, body]);
      if (req.method === 'POST') {
        applied += JSON.parse(body).amount === 42 ? 1 : 0;
        res.writeHead(303, {location: '/payments?view=current'});
      } else if (req.url !== '/next') res.statusCode = 401;
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const base = 'http://127.0.0.1:' + server.address().port;
    const ctx = await request.newContext();
    t.after(() => ctx.dispose());
    t.mock.method(runner, 'step', (_, body) => body());
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body}) => {
      if (name === 'Request details') requests.push(JSON.parse(body));
      if (name === 'Response details') decisions.push(JSON.parse(body));
    }}));
    for (const params of ['view=current', new URLSearchParams('view=current'), {view:'current'}]) {
      let tokens = 0;
      const responses = [], before = applied;
      const api = new ApiActions({async fetch(...args) {
        const response = await ctx.fetch(...args);
        responses.push(response);
        return response;
      }}, {bearerTokenProvider: async () => String(++tokens)});
      const result = await api.post(base + '/payments?tenant=42', {params, data:{amount:42}, maxRetries:0});
      assert.deepEqual([applied - before, responses.length, tokens, requests.length, decisions.length], [1,1,1,1,1]);
      assert.equal(result, responses[0]);
      assert.equal(result.status(), 401);
      assert.equal(result.url(), base + '/payments?view=current');
      assert.deepEqual(wire.splice(0), [
        ['POST','/payments?tenant=42&view=current','Bearer 1','{"amount":42}'],
        ['GET','/payments?view=current','Bearer 1',''],
      ]);
      assert.deepEqual(requests[0].query, {tenant:'42',view:'current'});
      assert.equal(requests[0].attempt, 1);
      assert.equal(requests[0].operationId, decisions[0].operationId);
      assert.match(decisions[0].authentication, /differs/);
      assert.equal((await api.get(base + '/next')).status(), 200);
      assert.equal(tokens, 1);
      assert.deepEqual(wire.splice(0), [['GET','/next','Bearer 1','']]);
      requests.length = decisions.length = 0;
    }
  });

  await t.test('verified expired payments retry once with the exact native query and one effect', async t => {
    const wire = [], requests = [];
    let applied = 0;
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      wire.push([req.method, req.url, req.headers.authorization, body]);
      if (req.headers.authorization === 'Bearer 1') res.statusCode = 401;
      else if (req.method === 'POST' && JSON.parse(body).amount === 42) applied++;
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const base = 'http://127.0.0.1:' + server.address().port;
    const ctx = await request.newContext();
    t.after(() => ctx.dispose());
    t.mock.method(runner, 'step', (_, body) => body());
    t.mock.method(runner, 'info', () => ({timeout:0,attach: async (name, {body}) => {
      if (name === 'Request details') requests.push(JSON.parse(body));
    }}));
    const inline = '?tag=A%20B&token=one', encoded = 'tag=C%2bD&empty=&tag=E+F&token=two';
    for (const [search, params, expected] of [
      ['?part=2&part=1&sig=Demo%2B42%3D', undefined, '?part=2&part=1&sig=Demo%2B42%3D'],
      ['', {page:2,active:true}, '?page=2&active=true'],
      ['', encoded, '?' + encoded],
      ['', new URLSearchParams(encoded), '?tag=C%2BD&empty=&tag=E+F&token=two'],
      [inline, {tag:'C+D', empty:'', token:'<second>'}, '?tag=A+B&token=one&tag=C%2BD&empty=&token=%3Csecond%3E'],
      [inline, '?' + encoded, inline + '&' + encoded],
      [inline, new URLSearchParams(encoded), inline + '&tag=C%2BD&empty=&tag=E+F&token=two'],
      [inline, '?', inline],
      [inline, new URLSearchParams(), inline],
    ]) {
      let tokens = 0;
      const before = applied;
      const api = new ApiActions(ctx, {bearerTokenProvider: async () => String(++tokens)});
      const result = await api.post(base + '/payments' + search, {params, data:{amount:42}, maxRetries:0});
      assert.deepEqual([result.status(), applied - before, tokens, requests.length], [200,1,2,2], expected);
      assert.deepEqual(wire, [1,2].map(n => ['POST','/payments' + expected,'Bearer ' + n,'{"amount":42}']));
      assert.equal(requests[0].operationId, requests[1].operationId);
      for (const [i, request] of requests.entries()) {
        assert.equal(request.attempt, i + 1);
        const query = new URL(wire[i][1], base).searchParams;
        assert.deepEqual(Object.keys(request.query), [...new Set(query.keys())]);
        for (const key of Object.keys(request.query)) {
          const values = query.getAll(key).map(value => key === 'token' ? '***' : value);
          assert.deepEqual(request.query[key], values.length === 1 ? values[0] : values);
        }
      }
      wire.length = requests.length = 0;
    }
  });

  await t.test('custom params including self-removing serializers cannot authorize a second payment', async t => {
    const wire = [], evidence = [];
    let effects = 0;
    const server = createServer((req,res)=>{
      wire.push([req.method,req.url,req.headers.authorization]);
      if (req.method === 'POST') {
        effects++;
        if (req.url.includes('tenant=42')) res.writeHead(303,{location:'/pay?view=current'});
        else res.statusCode=401;
      } else if (req.url.startsWith('/pay')) res.statusCode=401;
      res.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const base='http://127.0.0.1:'+server.address().port;
    const ctx=await request.newContext();
    t.after(()=>ctx.dispose());
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if (name !== 'Response body') evidence.push(JSON.parse(body));
    }}));
    t.mock.method(runner,'step',(_,body)=>body());
    for (const kind of ['ordinary','stable','deleting method','deleting getter','proxy','iterator']) {
      let params=new URLSearchParams('view=current');
      const responses=[];
      let tokens=0, reads=0, serializations=0;
      const serialize=()=>{
        serializations++;
        if (kind==='deleting method') delete params.toString;
        return 'tenant=42&view=current';
      };
      if (kind==='ordinary') params.append('tenant','42');
      else if (kind==='proxy') params=new Proxy(params,{get(target,key){
        if (key==='toString') return serialize;
        if (key===Symbol.iterator) { reads++; return target.entries.bind(target); }
        return Reflect.get(target,key,target);
      }});
      else if (kind==='iterator') {
        params.set('tenant','42');
        params.sort();
        Object.defineProperty(params,Symbol.iterator,{get(){
          reads++;
          return function*(){yield ['view','current'];};
        }});
      }
      else Object.defineProperty(params,'toString',{configurable:true,...(kind==='deleting getter'
        ? {get(){reads++; delete params.toString; return serialize;}} : {value:serialize})});
      if (kind==='proxy' || kind==='iterator') {
        const initial=effects;
        const native=await ctx.post(base+'/pay',{params,maxRetries:0,data:{amount:42}});
        assert.deepEqual([native.status(),effects-initial,reads,serializations],[401,1,0,kind==='proxy'?1:0]);
        assert.deepEqual(wire.splice(0),[
          ['POST','/pay?tenant=42&view=current',undefined],['GET','/pay?view=current',undefined],
        ]);
        serializations=0;
      }
      const api=new ApiActions({async fetch(...args){
        const result=await ctx.fetch(...args);
        responses.push(result);
        return result;
      }},{bearerTokenProvider:async()=>String(++tokens)});
      const before=effects;
      const result=await api.post(base+'/pay',{params,maxRetries:0,data:{amount:42}});
      assert.equal(effects-before,1,kind);
      assert.equal(result,responses[0]);
      assert.equal(result.status(),401);
      assert.deepEqual([responses.length,tokens,evidence.length],[1,1,2]);
      const ordinary=kind==='ordinary';
      assert.equal(reads,kind==='deleting getter'?1:0);
      assert.equal(serializations,ordinary || kind==='iterator'?0:1);
      assert.deepEqual(evidence[0].query,ordinary?{view:'current',tenant:'42'}:undefined);
      assert.match(evidence[1].authentication,ordinary?/differs/:/could not be verified/);
      assert.equal((await api.get(base+'/next')).status(),200);
      assert.equal(tokens,ordinary?1:2);
      assert.deepEqual(wire.splice(0),[
        ['POST',ordinary?'/pay?view=current&tenant=42':'/pay?tenant=42&view=current','Bearer 1'],
        ['GET','/pay?view=current','Bearer 1'],['GET','/next','Bearer '+tokens],
      ]);
      evidence.length=0;
    }
  });

  await t.test('inherited enumerable headers override context credentials exactly as native POST does', async t => {
    const wire = [];
    let effects = 0, acquired = 0;
    const server = createServer((req, res) => {
      wire.push([req.method, req.headers.authorization, req.headers['x-test']]);
      if (req.headers.authorization === 'Bearer valid') effects++;
      else res.statusCode = 401;
      res.end();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const url = 'http://127.0.0.1:' + server.address().port + '/orders';
    const ctx = await request.newContext({extraHTTPHeaders: {Authorization: 'Bearer valid'}});
    t.after(() => ctx.dispose());
    const managed = new ApiActions(ctx, {bearerTokenProvider: async () => { acquired++; return 'valid'; }});
    for (const client of [ctx, new ApiActions(ctx), managed]) {
      let reads = 0;
      const headers = Object.create({get aUtHoRiZaTiOn() { reads++; return 'negative'; }, 'X-Test': 'order'});
      Object.defineProperty(headers, 'hidden', {get() { throw new Error('non-enumerable'); }});
      const result = await client.post(url, {headers});
      assert.deepEqual([result.status(), reads, acquired, effects, wire.splice(0)],
        [401, 1, 0, 0, [['POST', 'negative', 'order']]]);
    }
    await assert.rejects(managed.post(url, {headers: Object.create({hOsT: 'other.test'})}), /Host override/);
    assert.deepEqual([acquired, effects, wire.length], [0, 0, 0]);
  });

  await t.test('native option accessors preserve caller auth, serialization and preparation failures', async t => {
    const wire = [], evidence = [], lines = [];
    const server = createServer((req,res)=>{
      wire.push([req.url,req.headers.authorization]);
      res.statusCode = req.headers.authorization === 'Bearer approved' && req.url === '/negative' ? 200 : 401;
      res.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>server.close());
    const base='http://127.0.0.1:'+server.address().port;
    const ctx=await request.newContext();
    t.after(()=>ctx.dispose());
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if (name !== 'Response body') evidence.push([name,JSON.parse(body)]);
    }}));
    t.mock.method(runner,'step',(_,body)=>body());
    t.mock.method(Logger,'error',(_,line)=>lines.push(line));
    let acquired=0;
    const api=new ApiActions(ctx,{bearerTokenProvider:async()=>{acquired++;return 'approved';}});
    for(const once of [false,true]){
      let reads=0;
      const result=await api.get(base+'/negative',{get headers(){
        if (++reads===1) return {aUtHoRiZaTiOn:'negative'};
        if (once) throw new Error('already read');
        return {};
      }});
      assert.deepEqual([reads,result.status(),acquired],[1,401,0]);
      assert.deepEqual(wire.pop(),['/negative','negative']);
    }
    class NegativeOptions {
      get headers(){return {Authorization:'negative'};}
    }
    assert.equal((await api.get(base+'/negative',new NegativeOptions())).status(),401);
    assert.deepEqual(wire.pop(),['/negative','negative']);
    const failure=new Error('parameter unavailable');
    await assert.rejects(api.get(base+'/fault',{params:{get filter(){throw failure;}}}),e=>e===failure);
    assert.equal(acquired,0);
    assert.equal(wire.length,0);
    const [name,error]=evidence.at(-1);
    assert.equal(name,'Request error');
    assert.equal(error.message,failure.message);
    assert.equal(error.diagnostic,'The business request was not sent.');
    assert(lines.at(-1).includes(error.operationId));
    let serializations=0;
    class Custom extends URLSearchParams {
      toString(){serializations++;return 'page=2';}
    }
    for(const client of [ctx,new ApiActions(ctx),api]){
      const result=await client.get(base+'/orders',{params:new Custom('page=1')});
      assert.equal(result.status(),401);
      assert.equal(wire.at(-1)[0],'/orders?page=2');
      if(client!==ctx)assert(!('query' in evidence.at(-2)[1]));
    }
    assert.deepEqual([wire.length,serializations,acquired],[3,3,1]);
    assert.match(evidence.at(-1)[1].authentication,/could not be verified/);
    await api.get(base+'/negative');
    assert.equal(acquired,2);
    let redactReads=0;
    await new ApiActions(ctx,{get redact(){redactReads++;return true;}}).post(base+'/plain',{data:{plan:'basic'}});
    assert.equal(redactReads,0);
  });

  await t.test('multipart accessors run only in native fetch and FormData retains recovery', async t => {
    const file = join(root,'getter.bin'), bytes = Buffer.from('synthetic upload');
    writeFileSync(file, bytes);
    const wire = [], details = [], streams = [];
    const server = createServer(async (req,res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      wire.push([req.url,req.headers.authorization,Buffer.concat(chunks).includes(bytes)]);
      res.statusCode = req.url === '/next' || req.headers.authorization === 'Bearer 2' ? 200 : 401;
      res.end();
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{ for (const stream of streams) stream.destroy(); server.close(); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const ctx = await request.newContext();
    t.after(()=>ctx.dispose());
    t.mock.method(runner,'info',()=>({timeout:0,attach:async(name,{body})=>{
      if (name === 'Response details') details.push(JSON.parse(body));
    }}));
    t.mock.method(runner,'step',(_,body)=>body());
    for (const kind of ['fresh','single-use','buffered','cached','deleted','nested','form']) {
      const start = wire.length, opened = streams.length, responses = [];
      let tokens = 0, reads = 0;
      const makeMultipart = () => {
        if (kind === 'form') {
          const form = new FormData();
          form.append('file',new Blob([bytes]),'upload.bin');
          return form;
        }
        if (kind === 'nested') return {file:{name:'upload.bin',mimeType:'application/octet-stream',
          get buffer(){return Buffer.concat([bytes,Buffer.from('chunk'+(++reads))]);}}};
        return {get file() {
          if (++reads > 1 && kind === 'single-use') throw new Error('already opened');
          if (kind === 'buffered' || kind === 'cached') {
            const upload = {name:'upload.bin',mimeType:'application/octet-stream',buffer:bytes};
            if (kind === 'cached') Object.defineProperty(this,'file',{value:upload,enumerable:true});
            return upload;
          }
          if (kind === 'deleted') delete this.file;
          const stream = createReadStream(file);
          streams.push(stream);
          return stream;
        }};
      };
      const url = base+'/'+kind;
      assert.equal((await ctx.post(url,{multipart:makeMultipart()})).status(),401);
      const nativeReads = reads, nativeStreams = streams.length-opened;
      reads = 0;
      const api = new ApiActions({async fetch(...args) {
        const response = await ctx.fetch(...args);
        responses.push(response);
        return response;
      }}, {bearerTokenProvider:async()=>String(++tokens)});
      const result = await api.post(url,{multipart:makeMultipart()});
      assert.equal(reads,nativeReads);
      assert.equal(nativeReads,kind === 'form' ? 0 : kind === 'nested' ? 3 : 1);
      assert.equal(streams.length-opened,2*nativeStreams);
      assert(streams.slice(opened).every(stream=>stream.readableEnded));
      if (kind === 'form') {
        assert.equal(result.status(),200);
        assert.equal(result,responses[1]);
      } else {
        assert.equal(result,responses[0]);
        assert.equal(result.status(),401);
        assert.equal(tokens,1);
        assert.equal(responses.length,1);
        assert.match(details.at(-1).authentication,/multipart.*accessor/);
        assert.equal((await api.get(base+'/next')).status(),200);
      }
      assert.equal(tokens,2);
      assert.equal(responses.length,2);
      assert.deepEqual(wire.slice(start),[
        ['/'+kind,undefined,true], ['/'+kind,'Bearer 1',true],
        [kind === 'form' ? '/form' : '/next','Bearer 2',kind === 'form'],
      ]);
    }
  });

  await t.test('native redirect destinations, payment effects and verified bearer recovery', async t => {
    const sent = [], targets = [];
    let effects = 0, tokens = 0, fetches = 0;
    async function listen(handler) {
      const server = createServer(handler);
      await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
      t.after(() => server.close());
      return 'http://127.0.0.1:' + server.address().port;
    }
    async function target(req,res) {
      let body = '';
      for await (const chunk of req) body += chunk;
      targets.push([req.method, body, req.headers.authorization, req.headers['x-api-key']]);
      res.writeHead(401);
      res.end();
    }
    const foreign = await listen(target);
    const base = await listen((req,res) => {
      if (req.url === '/target') return target(req,res);
      req.resume();
      sent.push(req.url);
      if (req.url.startsWith('/pay')) {
        if (req.method === 'POST') effects++;
        res.writeHead(Number(req.url.slice(-3)), {Location:req.url.includes('cross') ? foreign : '/target'});
      } else if (req.url === '/deny' || sent.filter(url=>url===req.url).length === 1) res.statusCode = 401;
      res.end();
    });
    const ctx = await request.newContext({baseURL:base});
    t.after(() => ctx.dispose());
    const client = () => new ApiActions({fetch(...args) { fetches++; return ctx.fetch(...args); }},
      {bearerTokenProvider:async () => String(++tokens)});
    const api = client();
    const embedded = new URL(base);
    embedded.username = 'synthetic';
    for (const url of [' //other.test', ' '+base, base.replace('127.', '127. '), '/\\other.test', '/\t/other.test', '//other.test', embedded.href]) {
      await assert.rejects(api.get(url));
    }
    assert.deepEqual([tokens,fetches,sent.length],[0,0,0]);
    for (const method of ['GET','POST']) for (const code of [307,308]) for (const dest of ['same','cross']) {
      for (const maxRedirects of [undefined,0,1]) {
        const before = [fetches,sent.length,targets.length,effects];
        const r = await api.fetch(base+'/pay/'+dest+'/'+code,{method,maxRedirects,
          headers:{'X-API-Key':'synthetic'},data:method==='POST'?'fixture':undefined});
        assert.equal(r.status(),maxRedirects===0 ? code : 401);
        assert.deepEqual([fetches,sent.length,targets.length,effects].map((n,i)=>n-before[i]),
          [1,1,maxRedirects===0?0:1,method==='POST'?1:0]);
        if (maxRedirects!==0) assert.deepEqual(targets.at(-1),
          [method,method==='POST'?'fixture':'',dest==='same'?'Bearer 1':undefined,'synthetic']);
        assert.equal(tokens,1);
      }
    }
    for (const [i,params] of [undefined,'',new URLSearchParams(),{x:'a b',z:1},'x=a%20b&x=2',new URLSearchParams('x=a+b&x=2')].entries()) {
      const before = fetches;
      assert.equal((await api.get(base+'/orders/'+i+'?x=1%20a',{params})).status(),200);
      assert.equal(fetches-before,2);
      assert.equal(sent.at(-1),sent.at(-2));
    }
    const relative = client();
    assert.equal((await relative.post('/relative',{maxRedirects:0})).status(),200);
    for (const raw of ['/customers?name=A B','/customers/A B']) {
      for (const absolute of [true,false]) {
        const path = raw + (absolute ? '' : (raw.includes('?') ? '&relative=1' : '?relative=1'));
        const before = fetches;
        const result = absolute ? await api.get(base+path) : await relative.get(path,{maxRedirects:0});
        assert.equal(result.status(),200);
        assert.equal(fetches-before,2);
        const encoded = path.replace(' ', '%20');
        assert.deepEqual(sent.slice(-2),[encoded,encoded]);
      }
    }
    let cached = tokens;
    for (const path of ['/root?x=1','path?x=1']) {
      const before = fetches;
      assert.equal((await relative.get(path)).status(),401);
      assert.equal(fetches-before,1);
      assert.equal(tokens,cached);
      assert.equal((await relative.get(path)).status(),200);
      assert.equal(fetches-before,2);
      assert.equal(tokens,++cached);
    }
    const prior = [fetches, sent.length, targets.length, effects];
    assert.equal((await relative.post('/pay/cross/307')).status(),401);
    assert.equal(tokens,cached);
    assert.equal((await relative.get('/root?x=1')).status(),200);
    assert.equal(tokens,cached+1);
    assert.deepEqual([fetches,sent.length,targets.length,effects].map((n,i)=>n-prior[i]),[2,2,1,1]);
    const before = fetches;
    await assert.rejects(api.get(base+'/deny',{failOnStatusCode:true}),/401/);
    assert.equal(fetches-before,1);
    assert.equal((await api.get(base+'/deny')).status(),401);
    assert.equal(fetches-before,3);
  });

  await t.test('native challenge, refusal, redirects, context defaults and lost payments on loopback', async t => {
    const seen = [], escaped = [], effects = [];
    let invocations = 0, native = 0, foreign;
    async function listen(handler) {
      const server = createServer(handler);
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      t.after(() => { server.closeAllConnections(); server.close(); });
      return 'http://127.0.0.1:' + server.address().port;
    }
    foreign = await listen((req, res) => { escaped.push(req.headers); res.end(); });
    const transmissions = [];
    const baseURL = await listen(async (req, res) => {
      transmissions.push(req.url);
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const key = req.headers['idempotency-key'], auth = req.headers.authorization;
      const cookie = req.headers.cookie;
      seen.push({path: req.url, media: req.headers['content-type'], key, body: Buffer.concat(body).toString(), auth, cookie});
      const count = seen.filter(item => item.path === req.url).length;
      switch (req.url) {
        case '/reset': if (count === 1) { res.destroy(); return; } break;
        case '/api/users': res.statusCode = count === 1 ? 503 : 201; break;
        case '/payment': effects.push(key); res.destroy(); return;
        case '/basic':
          if (auth?.startsWith('Basic ')) effects.push('authorized');
          else res.writeHead(401, {'www-authenticate': 'Basic realm="synthetic"'});
          break;
        case '/same': case '/cross':
          res.writeHead(307, {location: req.url === '/same' ? '/basic' : foreign});
          break;
        case '/slow': setTimeout(() => res.end('late'), 700).unref(); return;
        default: res.writeHead(count === 1 ? Number(req.url.slice(1)) : 200, {'retry-after': '0'});
      }
      res.end('synthetic reply');
    });
    async function context(options = {}) {
      const ctx = await request.newContext({baseURL, ...options});
      t.after(() => ctx.dispose());
      return {async fetch(...args) { native++; return ctx.fetch(...args); }};
    }
    const counts = () => [invocations, native, seen.length, effects.length];
    async function check(delta, fn) {
      const before = counts();
      const value = await fn();
      assert.deepEqual(counts().map((n, i) => n - before[i]), delta);
      return value;
    }
    const post = (api, path, options) => { invocations++; return api.post(path, options); };
    const options = {method: 'POST', data: 'input', maxRetries: 0, maxRedirects: 0};
    for (const send of [undefined, 'unauthorized', 'always']) {
      const httpCredentials = send && {origin: baseURL, username: 'synthetic', password: '<loopback-only>', send};
      const ctx = await context({httpCredentials});
      await check([0, 1, send === 'unauthorized' ? 2 : 1, send ? 1 : 0], () => ctx.fetch('/basic', options));
      const api = new ApiActions(ctx);
      const result = await check([1, 1, send === 'unauthorized' ? 2 : 1, send ? 1 : 0], () => post(api, '/basic', options));
      assert.equal(result.status(), send ? 200 : 401);
    }
    const ctx = await context({maxRedirects: 10});
    await t.test('a descriptor cannot override a relative or absolute bearer destination', async () => {
      let acquisitions = 0;
      const paths = ['/200', baseURL + '/200'];
      const clients = paths.map(() => new ApiActions(ctx, {bearerTokenProvider: async () => {
        acquisitions++;
        return 'synthetic';
      }}));
      const descriptor = {url: foreign + '/other', data: {order: 42}, maxRetries: 0, maxRedirects: 0};
      const before = counts();
      const results = await Promise.allSettled(paths.map((path, i) => post(clients[i], path, descriptor)));
      assert.equal(escaped.length, 0);
      assert.equal(acquisitions, 0);
      assert.deepEqual(counts().map((n, i) => n - before[i]), [2, 0, 0, 0]);
      for (const result of results) {
        assert.equal(result.status, 'rejected');
        assert.match(result.reason.message, /options.url/);
      }
      for (const [i, path] of paths.entries()) {
        await check([1, 1, 1, 0], () => post(clients[i], path, {data: descriptor.data}));
        assert.equal(seen.at(-1).path, '/200');
        assert.equal(seen.at(-1).auth, 'Bearer synthetic');
        assert.equal(seen.at(-1).body, '{"order":42}');
      }
      assert.equal(escaped.length, 0);
    });
    const ordinary = new ApiActions(ctx);
    const redirected = await check([1, 1, 2, 0], () => post(ordinary, '/same', {maxRedirects: 1}));
    assert.equal(redirected.status(), 401);
    const retried = await check([1, 1, 2, 0], () => post(ordinary, '/reset', {maxRetries: 1}));
    assert.equal(retried.status(), 200);
    const inherited = new ApiActions(await context({extraHTTPHeaders: {Authorization: 'Bearer inherited'}}));
    await post(inherited, '/basic');
    assert.equal(seen.at(-1).auth, 'Bearer inherited');
    await post(inherited, '/basic', {headers: {aUtHoRiZaTiOn: 'Bearer explicit'}});
    assert.equal(seen.at(-1).auth, 'Bearer explicit');
    const api = new ApiActions(ctx, {bearerTokenProvider: async () => 'synthetic'});
    for (const path of ['/same', '/cross', '/429', '/500', '/503']) {
      const r = await check([1, 1, 1, 0], () => post(api, path, {maxRedirects:0}));
      assert.equal(r.status(), Number(path.slice(1)) || 307);
      assert.equal(await r.text(), 'synthetic reply');
    }
    for (const input of [{headers: {hOsT: 'other.test'}}]) {
      await check([1, 0, 0, 0], () => assert.rejects(post(api, '/basic', input)));
    }
    await check([1, 0, 0, 0], () => assert.rejects(post(api, foreign), /origin/));
    assert.equal(escaped.length, 0);
    await check([1, 1, 1, 1], () => assert.rejects(post(api, '/payment', {
      data: {amount: 5}, headers: {'Idempotency-Key': 'logical-payment'},
    }), /socket hang up|ECONNRESET/));
    assert.equal(effects.at(-1), 'logical-payment');
    assert.equal(seen.at(-1).body, '{"amount":5}');
    await check([1, 1, 1, 0], () => assert.rejects(post(api, '/slow', {timeout: 150}), /Timeout/));
    const strict = new ApiActions(await context({failOnStatusCode: true}));
    await check([1, 1, 1, 0], () => assert.rejects(post(strict, '/404'), /404/));
    const negative = await check([1, 1, 1, 0], () => post(strict, '/403', {failOnStatusCode: false}));
    assert.equal(negative.status(), 403);
    await t.test('native service and fixture preserve Playwright whole-test retries and flaky classification', async () => {
      writeFileSync(join(root, 'consumer.spec.ts'), `
        import {test, expect} from '@playwright/test';
        import {ApisUserManagement} from './src/apis/ApisUserManagement';
        let service: ApisUserManagement;
        test.beforeEach(({request}) => { service = new ApisUserManagement(request); });
        test('create', async () => {
          const result = await service.createUser('synthetic', 'user@example.test', '<loopback-only>');
          expect(result.status()).toBe(201);
        });
      `);
      const {stdout} = await promisify(execFile)(process.execPath, [
        join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'consumer.spec.ts', '--retries=1', '--reporter=json',
      ], {cwd: root, env: {...process.env, APP_URL: baseURL}});
      const report = JSON.parse(stdout);
      assert.equal(report.stats.flaky, 1);
      assert.deepEqual(report.suites[0].specs[0].tests[0].results.map(r => r.status), ['failed', 'passed']);
      assert.equal(transmissions.filter(path => path === '/api/users').length, 2);
    });
    assert.equal(transmissions.length, seen.length);
  });
}
