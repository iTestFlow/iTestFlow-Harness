import assert from 'node:assert/strict';
import {promisify} from 'node:util';
import {execFile, execFileSync} from 'node:child_process';
import {cpSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import test from 'node:test';
import timers from 'node:timers/promises';
import {fixture} from './fixtures/execution-core.mjs';

const transport = {baseURL: 'https://service.test/', contentType: 'application/json', httpCredentials: 'none', cookies: 'omit'};
const safe = {safety: 'read-only', maxAttempts: 3, statuses: [503], errors: ['ECONNRESET'], delayMs: 0};
const reset = () => Object.assign(new Error('synthetic disconnect'), {code: 'ECONNRESET'});
const response = (status, after) => ({
  status: () => status, headers: () => ({'retry-after': after}), disposed: 0,
  async dispose() { this.disposed++; },
  async text() { assert.equal(this.disposed, 0); return 'readable'; },
});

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
    }}, {transport, ...options});
    return {api, calls};
  }

  await t.test('unsafe and one-shot inputs never gain permission from a method, a key or a 401', async () => {
    for (const verb of ['get', 'head', 'post', 'put', 'patch', 'delete', 'fetch']) {
      const original = response(401);
      const {api, calls} = sequence([original], {bearerTokenProvider: async () => 'token'});
      assert.equal(await api[verb]('/item', {headers: {'Idempotency-Key': 'unsupported'}}), original);
      assert.equal(calls.length, 1);
      assert.equal(original.disposed, 0);
    }
    for (const input of [{multipart: {file: 'one-shot'}}, {data: {pipe() {}}}, {form: new FormData()}]) {
      const original = response(503);
      const {api, calls} = sequence([original]);
      assert.equal(await api.post('/', {...input, replay: safe}), original);
      assert.equal(calls.length, 1);
    }
    const lost = reset(), {api, calls} = sequence([lost]);
    await assert.rejects(api.post('/payment'), error => error === lost);
    assert.equal(calls.length, 1);
  });

  await t.test('validate before acquisition or dispatch and exclude unrelated errors and successful statuses', async () => {
    let acquired = 0;
    const {api, calls} = sequence([], {bearerTokenProvider: async () => { acquired++; }});
    for (const bad of [{maxAttempts: Infinity}, {maxAttempts: 0}, {maxAttempts: 1.5}, {delayMs: -1}, {maxDelayMs: NaN},
      {maxElapsedMs: 0}, {maxElapsedMs: 2 ** 31}, {jitterMs: 6000}, {statuses: [401]}, {statuses: [200]},
      {statuses: [404]}, {errors: ['Error']}, {backoff: 'loop'}, {safety: 'deduplicated'}, {safety: 'unknown'}]) {
      await assert.rejects(api.get('/', {replay: {...safe, ...bad}}));
    }
    for (const bad of [{maxRetries: 1}, {maxRedirects: 1}, {timeout: Infinity}, {headers: {HOST: 'another.test'}},
      {headers: {'IDEMPOTENCY-key': 'another'}, replay: {...safe, safety: 'deduplicated', idempotencyKey: 'original'}}]) {
      await assert.rejects(api.post('/', bad));
    }
    await assert.rejects(api.get('//another.test/'), /origin/);
    await assert.rejects(api.get('/', {signal: AbortSignal.abort()}), {name: 'AbortError'});
    assert.equal(calls.length + acquired, 0);
    for (const error of [new Error('ECONNRESET'), new Error('apiRequestContext.fetch: 503 ECONNRESET'),
      Object.assign(reset(), {name: 'AbortError'}), new assert.AssertionError({message: 'failure'}), new Error('other')]) {
      const run = sequence([error]);
      await assert.rejects(run.api.get('/', {replay: safe}), e => e === error);
      assert.equal(run.calls.length, 1);
    }
    for (const [status, replay] of [[503, undefined], [503, {safety: 'read-only'}], [200, safe], [400, safe], [404, safe]]) {
      const returned = response(status), run = sequence([returned]);
      assert.equal(await run.api.get('/', {replay}), returned);
      assert.equal(run.calls.length, 1);
    }
  });

  await t.test('fixed and exponential recovery apply bounded jitter and the full server minimum', async t => {
    let now = 0;
    const base = Date.UTC(2026, 0, 2);
    t.mock.method(performance, 'now', () => now);
    t.mock.method(Date, 'now', () => base + now);
    t.mock.method(Math, 'random', () => 0.5);
    const waits = [];
    t.mock.method(timers, 'setTimeout', async ms => { waits.push(ms); now += ms; });
    for (const [backoff, expected] of [['fixed', [105, 105]], ['exponential', [105, 180]]]) {
      waits.length = 0;
      const responses = [response(503), response(503), response(200)];
      const {api, calls} = sequence(responses);
      assert.equal(await api.get('/', {timeout: 30_000, replay: {...safe, backoff, delayMs: 100, jitterMs: 10, maxDelayMs: 180}}), responses[2]);
      assert.deepEqual(waits, expected);
      assert.deepEqual(responses.map(r => r.disposed), [1, 1, 0]);
      assert.equal(calls.length, 3);
      assert.equal(calls[2].timeout, 30_000 - expected[0] - expected[1]);
      assert.equal(await responses[2].text(), 'readable');
    }
    for (const [after, expected] of [['2', 2000], [new Date(base + 3000).toUTCString(), 3000],
      [new Date(base - 1000).toUTCString(), 10], ['-1', 10], ['1.5', 10], ['bad', 10], ['6', null], ['9'.repeat(500), null],
      ['Thursday, 01-Jan-60 00:00:00 GMT', null], ['Thu, 01 Jan 2060 00:00:00 GMT', null]]) {
      now = 0; waits.length = 0;
      const first = response(429, after), last = response(200);
      const run = sequence([first, last]);
      const result = await run.api.get('/', {replay: {...safe, delayMs: 10, statuses: [429]}});
      assert.equal(result, expected === null ? first : last);
      assert.deepEqual(waits, expected === null ? [] : [expected]);
      assert.equal(run.calls.length, 1 + waits.length);
    }
    const first = response(503, '1'), limited = sequence([first]);
    assert.equal(await limited.api.get('/', {timeout: 1000, replay: safe}), first);
    assert.equal(first.disposed, 0);
    const exhausted = [response(503), response(503), response(503)], run = sequence(exhausted);
    assert.equal(await run.api.get('/', {replay: safe}), exhausted[2]);
    assert.deepEqual(exhausted.map(r => r.disposed), [1, 1, 0]);
  });

  await t.test('one cap counts auth and transient sends, preserves final failure and freezes the logical request', async () => {
    const expired = response(401), unavailable = response(503), finalError = reset();
    let providers = 0;
    const {api, calls} = sequence([expired, unavailable, finalError], {bearerTokenProvider: async () => String(++providers)});
    const data = {nested: [{quantity: 1}]}, headers = {'x-id': 'original'}, params = new URLSearchParams('a=1');
    const replay = {...safe, safety: 'deduplicated', idempotencyKey: 'paid-once'};
    const send = api.fetch('/payment', {method: 'post', data, headers, params, replay, timeout: 0});
    data.nested[0].quantity++; headers['x-id'] = 'changed'; params.set('a', '2'); replay.maxAttempts++;
    await assert.rejects(send, e => e === finalError);
    assert.deepEqual([providers, calls.length, expired.disposed, unavailable.disposed], [2, 3, 1, 1]);
    assert.deepEqual(calls.map(c => c.headers.authorization), ['Bearer 1', 'Bearer 2', 'Bearer 2']);
    for (const call of calls) {
      assert.equal(call.url, 'https://service.test/payment');
      assert.equal(call.method, 'POST');
      assert.equal(call.params, 'a=1');
      assert.deepEqual(JSON.parse(call.data.toString()), {nested: [{quantity: 1}]});
      assert.equal(call.headers['x-id'], 'original');
      assert.equal(call.headers['idempotency-key'], 'paid-once');
      assert.equal(call.maxRetries + call.maxRedirects, 0);
      assert(call.timeout > 0 && call.signal instanceof AbortSignal);
    }
    const second = response(401), stop = sequence([response(401), second], {bearerTokenProvider: async () => 'same'});
    assert.equal(await stop.api.get('/', {replay: safe}), second);
    assert.equal(stop.calls.length, 2);
  });

  for (const fail of [false, true]) await t.test('parallel and late 401s share a single ' + (fail ? 'failed' : 'successful') + ' replacement', async () => {
    const entered = Promise.withResolvers(), replace = Promise.withResolvers();
    const barriers = Array.from({length: 3}, () => Promise.withResolvers());
    const expired = barriers.map(() => response(401));
    const failure = new Error('refresh failed');
    let providers = 0, requests = 0;
    const api = new ApiActions({async fetch(_, {headers}) {
      const n = requests++;
      if (requests === 3) entered.resolve();
      if (headers.authorization !== 'Bearer old') return response(200);
      await barriers[n].promise;
      return expired[n];
    }}, {transport, bearerTokenProvider: async () => {
      providers++;
      if (providers === 1) return 'old';
      if (providers === 2) return replace.promise;
      return 'fresh';
    }});
    const sends = barriers.map(() => api.get('/', {replay: safe}).catch(e => e));
    await entered.promise;
    barriers[0].resolve(); barriers[1].resolve();
    await timers.setImmediate();
    assert.equal(providers, 2);
    if (fail) replace.reject(failure); else replace.resolve('new');
    await Promise.all(sends.slice(0, 2));
    barriers[2].resolve();
    for (const result of await Promise.all(sends)) {
      if (fail) assert.equal(result, failure);
      else assert.equal(result.status(), 200);
    }
    assert.equal(providers, 2);
    assert.deepEqual(expired.map(r => r.disposed), [1, 1, 1]);
    assert.equal((await api.get('/')).status(), 200);
    assert.equal(providers, fail ? 3 : 2);
    assert.equal(requests, fail ? 4 : 7);
  });

  await t.test('provider recursion, explicit authorization, disabled refresh, identity and cancelled waiters', async () => {
    let acquisitions = 0;
    const later = sequence([response(401), response(401), response(200)], {bearerTokenProvider: async () => String(++acquisitions)});
    assert.equal((await later.api.post('/')).status(), 401);
    assert.equal(acquisitions, 1);
    assert.equal((await later.api.post('/', {replay: false})).status(), 401);
    await later.api.post('/');
    assert.deepEqual(later.calls.map(call => call.headers.authorization), ['Bearer 1', 'Bearer 2', 'Bearer 2']);
    const recursive = sequence([], {bearerTokenProvider: async () => recursive.api.get('/')});
    await assert.rejects(recursive.api.get('/'), /Recursive/);
    const failure = new Error('acquisition failed');
    let providers = 0;
    const run = sequence([response(401), response(401)], {bearerTokenProvider: async () => {
      if (++providers === 1) throw failure;
      return 'identity-1';
    }});
    await assert.rejects(run.api.get('/'), e => e === failure);
    await run.api.get('/', {replay: {...safe, refreshOn401: false}});
    await run.api.get('/', {headers: {aUtHoRiZaTiON: 'override'}, replay: safe});
    assert.equal(providers, 2);
    assert.deepEqual(run.calls.map(c => c.headers.authorization), ['Bearer identity-1', 'override']);
    const token = Promise.withResolvers(), controller = new AbortController();
    const other = sequence([response(200), response(200)], {bearerTokenProvider: () => { providers++; return token.promise; }});
    const cancelled = other.api.get('/', {signal: controller.signal});
    const active = other.api.get('/');
    controller.abort();
    await assert.rejects(cancelled, e => e === controller.signal.reason);
    token.resolve('identity-2');
    await active; await other.api.get('/');
    assert.equal(providers, 3);
    assert.deepEqual(other.calls.map(c => c.headers.authorization), ['Bearer identity-2', 'Bearer identity-2']);
    const raced = new AbortController();
    const rejected = {...response(401), status: () => { raced.abort(); return 401; }};
    const activeToken = sequence([rejected, response(200)], {bearerTokenProvider: async () => String(++providers)});
    assert.equal(await activeToken.api.get('/', {signal: raced.signal, replay: safe}), rejected);
    await activeToken.api.get('/');
    assert.equal(providers, 4, 'A cancelled 401 cannot invalidate a shared token.');
  });

  await t.test('cancel during refresh or wait, or exhaust the remaining test budget without another send', async t => {
    const controller = new AbortController(), expired = response(401), refresh = Promise.withResolvers();
    let providers = 0;
    const shared = sequence([expired, response(200)], {bearerTokenProvider: async () => {
      if (++providers === 1) return 'old';
      controller.abort();
      return refresh.promise;
    }});
    await assert.rejects(shared.api.get('/', {signal: controller.signal, replay: safe}), e => e === controller.signal.reason);
    assert.equal(expired.disposed, 1);
    refresh.resolve('fresh');
    await shared.api.get('/');
    assert.equal(shared.calls[1].headers.authorization, 'Bearer fresh');
    assert.equal(providers, 2);
    t.mock.method(runner, 'info', () => ({timeout: 1000}));
    await assert.rejects(shared.api.get('/'), /apiTest/);
    assert.equal(shared.calls.length, 2);
  });

  await t.test('a late timer cannot launch recovery past the operation deadline', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    t.mock.method(timers, 'setTimeout', async () => { now += 110; });
    const busy = response(503), run = sequence([busy]);
    await assert.rejects(run.api.get('/', {timeout: 100, replay: {...safe, delayMs: 20}}), /deadline/);
    assert.equal(run.calls.length, 1);
    assert.equal(run.calls[0].timeout, 100);
    assert.equal(busy.disposed, 1);
  });

  await t.test('explicit single-send timeouts can exceed the recovery limit', async () => {
    for (const replay of [undefined, false, {...safe, maxAttempts: 1}]) {
      const {api, calls} = sequence([response(200)]);
      await api.get('/', {timeout: 90000, replay});
      assert(calls[0].timeout > 89000 && calls[0].timeout <= 90000);
    }
  });

  await t.test('an explicit elapsed limit also bounds one attempt and multipart fallback', async () => {
    for (const input of [{replay: {...safe, maxAttempts: 1}}, {multipart: {field: 'value'}, replay: safe}]) {
      const {api, calls} = sequence([response(200)], {bearerTokenProvider: async ({timeout}) => {
        assert(timeout > 0 && timeout <= 40);
        await timers.setTimeout(110);
        return 'late';
      }});
      await assert.rejects(api.post('/', {...input, timeout: 90000,
        replay: {...input.replay, maxElapsedMs: 40}}), {name: 'TimeoutError'});
      assert.equal(calls.length, 0);
    }
  });

  await t.test('failed refresh remains shared after an independent acquisition succeeds', async () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const failure = new Error('second acquisition failed'), tokens = [];
    let acquisitions = 0;
    const api = new ApiActions({async fetch(url, {headers}) {
      tokens.push(headers.authorization);
      if (url.endsWith('/late')) {
        entered.resolve();
        await release.promise;
      }
      return response(headers.authorization === 'Bearer 3' ? 200 : 401);
    }}, {transport, bearerTokenProvider: async () => {
      if (++acquisitions === 2) throw failure;
      return String(acquisitions);
    }});
    const late = api.get('/late', {replay: safe});
    await entered.promise;
    await assert.rejects(api.get('/fast', {replay: safe}), error => error === failure);
    assert.equal((await api.get('/fresh')).status(), 200);
    release.resolve();
    await assert.rejects(late, error => error === failure);
    assert.deepEqual(tokens, ['Bearer 1', 'Bearer 1', 'Bearer 3']);
    assert.equal(acquisitions, 3);
  });

  await t.test('late original 401 skips the rejected second generation', async () => {
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), tokens = [];
    let acquisitions = 0;
    const api = new ApiActions({async fetch(url, {headers}) {
      const token = headers.authorization;
      tokens.push(token);
      if (url.endsWith('/late') && token === 'Bearer 1') {
        entered.resolve();
        await release.promise;
      }
      return response(token === 'Bearer 3' ? 200 : 401);
    }}, {transport, bearerTokenProvider: async () => String(++acquisitions)});
    const late = api.get('/late', {replay: safe});
    await entered.promise;
    assert.equal((await api.get('/fast', {replay: safe})).status(), 401);
    assert.equal((await api.get('/fresh')).status(), 200);
    release.resolve();
    assert.equal((await late).status(), 200);
    assert.deepEqual(tokens, [1, 1, 2, 3, 3].map(n => 'Bearer ' + n));
    assert.equal(acquisitions, 3);
  });

  await t.test('a stalled multipart read is bounded and a late response disposed once', async () => {
    const pending = Promise.withResolvers(), late = response(503);
    const {api, calls} = sequence([pending.promise]);
    const fallback = setTimeout(() => pending.resolve(late), 1000);
    try {
      await assert.rejects(api.post('/', {multipart: {file: 'one-shot'}, replay: safe, timeout: 25}), {name: 'TimeoutError'});
      assert.equal(calls.length, 1);
      assert(calls[0].signal.aborted);
      pending.resolve(late);
      await timers.setImmediate();
      assert.equal(late.disposed, 1);
    } finally { clearTimeout(fallback); }
  });

  await t.test('an uncooperative provider is bounded and its late result cannot overwrite a new generation', async () => {
    const late = Promise.withResolvers();
    let count = 0;
    const run = sequence([response(200), response(200)], {bearerTokenProvider: () => ++count === 1 ? late.promise : 'new'});
    const keepAlive = setTimeout(() => late.resolve('stale'), 1000);
    try {
      await assert.rejects(run.api.get('/', {timeout: 25}), {name: 'TimeoutError'});
      await run.api.get('/');
      late.resolve('stale');
      await run.api.get('/');
      assert.deepEqual(run.calls.map(c => c.headers.authorization), ['Bearer new', 'Bearer new']);
    } finally { clearTimeout(keepAlive); }
  });

  await t.test('report, metadata and disposal faults cannot rewrite an outcome or leak raw material', async t => {
    const marker = 'secret-marker';
    const evidence = [], titles = [], failures = [];
    const info = {timeout: 0, attach: async (name, options) => { evidence.push(name, options.body); throw new Error(marker); }};
    t.mock.method(runner, 'info', () => info);
    t.mock.method(runner, 'step', async (title, body) => {
      titles.push(title);
      try { await body(); } catch (error) { failures.push(error.message); throw error; }
      throw new Error(marker);
    });
    const original = response(200), busy = response(503), terminal = reset();
    busy.dispose = async () => { busy.disposed++; throw new Error(marker); };
    original.text = original.headers = () => { throw new Error(marker); };
    const run = sequence([original, busy, terminal], {consoleLogs: true, redact: false});
    const replay = {...safe, safety: 'deduplicated', idempotencyKey: marker, maxAttempts: 2};
    assert.equal(await run.api.fetch('/' + marker, {method: marker, data: marker, replay}), original);
    await assert.rejects(run.api.get('/', {replay}), e => e === terminal);
    assert.equal(run.calls.length, 3);
    assert.equal(busy.disposed, 1);
    assert.equal(evidence.length, 4);
    assert.deepEqual(failures, ['API operation failed']);
    assert.deepEqual(JSON.parse(evidence[3]).attempts.map(a => a.status ?? a.transport), [503, 'ECONNRESET']);
    assert(![...logs, ...titles, ...evidence].join('').includes(marker));
    const unreadable = response(503);
    unreadable.headers = () => { throw new Error(marker); };
    const faults = sequence([original, terminal, unreadable], {consoleLogs: true});
    for (const level of ['warn', 'info', 'error']) t.mock.method(Logger, level, () => { throw new Error(marker); });
    const stringify = JSON.stringify;
    t.mock.method(JSON, 'stringify', (value, ...args) => {
      if (value?.operationId) throw new Error(marker);
      return stringify(value, ...args);
    });
    assert.equal(await faults.api.get('/'), original);
    await assert.rejects(faults.api.get('/'), e => e === terminal);
    assert.equal(await faults.api.get('/', {replay: safe}), unreadable);
    assert.equal(faults.calls.length, 3);
    assert.equal(original.disposed + unreadable.disposed, 0);
  });

  await nativeChecks(t, ApiActions, request, runner, root);
});

async function nativeChecks(t, ApiActions, request, runner, root) {
  await t.test('native challenge, refusal, redirects, context defaults and deduplicated payments on loopback', async t => {
    const seen = [], escaped = [], effects = [], payments = new Set();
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
        case '/api/users':
          if (!auth) res.writeHead(401, {'www-authenticate': 'Basic realm="synthetic"'});
          break;
        case '/lost': res.destroy(); return;
        case '/large': case '/timed': res.statusCode = 503; break;
        case '/basic':
          if (auth?.startsWith('Basic ')) effects.push('authorized');
          else res.writeHead(401, {'www-authenticate': 'Basic realm="synthetic"'});
          break;
        case '/payment':
          if (!payments.has(key)) {
            payments.add(key); effects.push('payment');
            res.destroy(); return;
          }
          break;
        case '/session':
          if (!payments.has(cookie + key)) {
            payments.add(cookie + key); effects.push('session-payment');
            res.writeHead(503, {'set-cookie': 'account=other; Path=/'});
          }
          break;
        case '/same': case '/cross':
          res.writeHead(307, {location: req.url === '/same' ? '/basic' : foreign});
          break;
        case '/mixed':
          res.statusCode = count === 1 ? 401 : count === 2 ? 503 : 200; break;
        case '/busy': res.statusCode = 503; break;
        case '/slow': setTimeout(() => res.end('late'), 700).unref(); return;
        case '/denied': res.statusCode = 401; break;
        case '/limited': res.writeHead(429, {'retry-after': '120'}); break;
        default: res.statusCode = 404;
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
    const plain = {baseURL, httpCredentials: 'none', cookies: 'omit'};
    const post = (api, path, options) => { invocations++; return api.post(path, options); };
    const options = {method: 'POST', data: 'input', maxRetries: 0, maxRedirects: 0};
    for (const send of [undefined, 'unauthorized', 'always']) {
      const httpCredentials = send && {origin: baseURL, username: 'synthetic', password: '<loopback-only>', send};
      const ctx = await context({httpCredentials});
      await check([0, 1, send === 'unauthorized' ? 2 : 1, send ? 1 : 0], () => ctx.fetch('/basic', options));
      const transport = {baseURL, httpCredentials: send ? {send, origin: baseURL} : 'none'};
      const api = new ApiActions(ctx, {transport});
      if (send === 'unauthorized') {
        for (const replay of [undefined, safe]) {
          await check([1, 0, 0, 0], () => assert.rejects(post(api, '/basic', {replay}), /httpCredentials/));
        }
        await check([1, 0, 0, 0], () => assert.rejects(post(new ApiActions(ctx), '/basic'), /httpCredentials/));
      } else {
        const result = await check([1, 1, 1, send ? 1 : 0], () => post(api, '/basic', options));
        assert.equal(result.status(), send ? 200 : 401);
      }
    }
    const ctx = await context({failOnStatusCode: true, maxRedirects: 10});
    const short = new ApiActions(await context({timeout: 150}), {transport: plain});
    await assert.rejects(short.get('/slow'), /Timeout 150ms exceeded/);
    const long = new ApiActions(await context({timeout: 0}), {transport: plain});
    await assert.rejects(long.get('/slow', {replay: {...safe, maxElapsedMs: 100}}), /abort|timeout|timed out/i);
    assert.equal(seen.filter(c => c.path === '/slow').length, 2);
    let providers = 0;
    const api = new ApiActions(ctx, {transport: plain, bearerTokenProvider: async () => 'native-' + (++providers)});
    for (const path of ['/denied', '/busy']) {
      await check([1, 1, 1, 0], () => assert.rejects(post(api, path, {replay: safe}), /401|503/));
    }
    const mixed = await check([1, 3, 3, 0], () => post(api, '/mixed', {failOnStatusCode: false, replay: {...safe, safety: 'repeatable'}}));
    assert.equal(mixed.status(), 200);
    assert.deepEqual(seen.slice(-3).map(c => c.auth), ['Bearer native-1', 'Bearer native-2', 'Bearer native-2']);
    assert.equal(providers, 2);
    for (const path of ['/same', '/cross']) {
      for (const replay of [undefined, {...safe, safety: 'repeatable'}]) {
        const result = await check([1, 1, 1, 0], () => post(api, path, {replay}));
        assert.equal(result.status(), 307);
      }
    }
    await check([1, 0, 0, 0], () => assert.rejects(post(api, foreign), /origin/));
    assert.deepEqual(escaped, []);
    const limited = await check([1, 1, 1, 0], () => post(api, '/limited', {
      failOnStatusCode: false, replay: {...safe, safety: 'repeatable', statuses: [429]},
    }));
    assert.equal(limited.status(), 429);
    await check([1, 1, 1, 1], () => assert.rejects(post(api, '/payment', {
      headers: {'Idempotency-Key': 'unsupported'}, data: {amount: 5},
    }), /socket hang up|ECONNRESET/));
    const payment = await check([1, 2, 2, 1], () => post(api, '/payment', {
      data: {amount: 10}, replay: {...safe, safety: 'deduplicated', idempotencyKey: 'logical-payment'},
    }));
    assert.deepEqual(seen.at(-1), seen.at(-2));
    assert.equal(seen.at(-1).key, 'logical-payment');
    assert.equal(seen.at(-1).body, '{"amount":10}');
    assert.equal(await payment.text(), 'synthetic reply');
    assert.equal(await mixed.text(), 'synthetic reply');
    await t.test('prepared JSON and strings preserve native bytes and media types', async () => {
      for (const [data, headers] of [[{answer: 42}, {}], ['hello', {}], ['hello', {'Content-Type': 'application/json'}],
        ['{"answer":42}', {'Content-Type': 'application/json'}], [{answer: 42}, {'Content-Type': 'application/vnd.test+json'}]]) {
        const opts = {data, headers, failOnStatusCode: false};
        await ctx.fetch('/content', {...opts, method: 'POST'});
        await api.post('/content', {...opts, replay: {...safe, safety: 'repeatable'}});
        assert.equal(seen.at(-2).body, seen.at(-1).body);
        assert.equal(seen.at(-2).media, seen.at(-1).media);
      }
    });

    await t.test('native PATCH media defaults survive single sends and recovery with caller overrides', async () => {
      const contentType = 'application/merge-patch+json';
      const patch = await context({extraHTTPHeaders: {'Content-Type': contentType}});
      for (const declared of [undefined, contentType]) {
        const client = new ApiActions(patch, {transport: {...plain, contentType: declared}});
        for (const headers of [{}, {'Content-Type': 'application/vnd.test+json'}]) {
          const input = {data: {answer: 42}, headers};
          await patch.fetch('/busy', {...input, method: 'PATCH'});
          await client.patch('/busy', input);
          await client.patch('/busy', {...input, replay: {...safe, safety: 'repeatable', maxAttempts: 2}});
          const actual = seen.slice(-4).map(r => [r.body, r.media]);
          assert.deepEqual(actual, Array(4).fill(['{"answer":42}', headers['Content-Type'] ?? contentType]));
        }
      }
    });

    await t.test('single-send JSON serialization consumes the budget before native dispatch', async () => {
      const start = transmissions.length;
      let serializations = 0;
      for (const replay of [undefined, false]) {
        const data = {toJSON() {
          serializations++;
          const until = performance.now() + 120;
          while (performance.now() < until) { /* synchronous serializer */ }
          return {payload: 'late'};
        }};
        await assert.rejects(api.post('/serializer', {data, replay, timeout: 80}), /deadline/);
        await assert.rejects(api.post('/serializer', {
          data: {optional: undefined, nested: {payload: 'a'.repeat(6_720_000)}}, replay, timeout: 10,
        }), /deadline/);
      }
      await timers.setImmediate();
      assert.equal(serializations, 2);
      assert.deepEqual(transmissions.slice(start), []);
    });

    await t.test('non-repeatable JSON keeps native bytes and media with one send', async () => {
      const media = 'application/merge-patch+json';
      const patch = await context({extraHTTPHeaders: {'Content-Type': media}});
      for (const contentType of [undefined, media]) {
        const client = new ApiActions(patch, {transport: {...plain, contentType}});
        const data = {optional: undefined, nested: [undefined, {value: 1}]};
        await patch.fetch('/busy', {method: 'PATCH', data});
        const expected = seen.at(-1);
        const start = transmissions.length;
        let calls = 0;
        for (const replay of [undefined, false, {...safe, safety: 'repeatable'}]) {
          await client.patch('/busy', {data, replay});
          await client.patch('/busy', {data: {toJSON() { calls++; return data; }}, replay});
        }
        assert.equal(calls, 3);
        assert.equal(transmissions.length - start, 6);
        for (const item of seen.slice(-6)) {
          assert.equal(item.body, expected.body);
          assert.equal(item.media, media);
        }
      }
      const data = {toJSON: () => 'quoted'};
      await assert.rejects(api.post('/busy', {data}), /content type/);
      await api.post('/busy', {data, headers: {'Content-Type': 'application/json'}, failOnStatusCode: false});
      assert.equal(seen.at(-1).body, '"quoted"');
    });

    await t.test('large JSON is prepared before dispatch and a nearly exhausted budget prevents wire replay', async () => {
      const data = {label: 'a'.repeat(6_720_000)};
      for (const replay of [undefined, false]) {
        await assert.rejects(api.post('/too-late', {data, replay, timeout: 10}), /deadline/);
      }
      await timers.setTimeout(60);
      assert(!transmissions.includes('/too-late'));
      const result = await api.post('/large', {data, failOnStatusCode: false,
        replay: {...safe, safety: 'repeatable', delayMs: 985, maxElapsedMs: 1000}});
      assert.equal(result.status(), 503);
      assert.equal(transmissions.filter(path => path === '/large').length, 1);
      assert.equal(seen.at(-1).body, JSON.stringify(data));
    });

    await t.test('lost POST reply survives cancellation during backoff', async t => {
      const controller = new AbortController();
      let original, evidence;
      const client = new ApiActions({async fetch(...args) {
        try { return await ctx.fetch(...args); }
        catch (error) { original = error; throw error; }
      }}, {transport: plain});
      t.mock.method(runner, 'info', () => ({timeout: 0, attach: async (_, o) => { evidence = o.body; }}));
      t.mock.method(runner, 'step', async (_, body) => body());
      t.mock.method(timers, 'setTimeout', async () => {
        controller.abort(new Error('private reason'));
        throw controller.signal.reason;
      });
      await assert.rejects(client.post('/lost', {signal: controller.signal,
        replay: {...safe, safety: 'repeatable', delayMs: 100}}), e => e === original);
      assert(controller.signal.aborted);
      assert.equal(transmissions.filter(path => path === '/lost').length, 1);
      assert.equal(JSON.parse(evidence).outcome, 'uncertain');
      assert.equal(JSON.parse(evidence).attempts[0].reason, 'cancelled-or-expired');
      assert(!evidence.includes('private reason'));
    });

    await t.test('starter service verifies credentials and charges automatic fixture time before recovery', async () => {
      writeFileSync(join(root, 'service.spec.ts'), `
        import {apiTest} from './src/utils/ApiActions';
        import {ApisUserManagement} from './src/apis/ApisUserManagement';
        import {expect} from '@playwright/test';
        const origin = process.env.APP_URL!;
        const test = apiTest(origin, 'omit').extend<{delayed: void}>({
          delayed: [async ({}, use, info) => {
            if (info.title === 'timed') await new Promise(resolve => setTimeout(resolve, 600));
            await use();
          }, {auto: true}],
        });
        for (const mode of ['plain', 'always', 'unauthorized'] as const) test.describe(mode, () => {
          test.use({extraHTTPHeaders: {'cOntent-TYPe': 'application/merge-patch+json'},
            httpCredentials: mode === 'plain' ? undefined :
            {username:'synthetic', password:'<loopback-only>', origin, send:mode}});
          test('service', async ({apiActions}) => {
            const response = await new ApisUserManagement(apiActions).createUser('test','test','test');
            expect(response.status()).toBe(mode === 'plain' ? 401 : 200);
          });
        });
        test.describe('virtual host', () => {
          test.use({extraHTTPHeaders: {hOsT: 'other.test'},
            httpCredentials: {username: 'synthetic', password: '<loopback-only>', origin, send: 'always'}});
          test('refuse', async ({apiActions}) => {
            await new ApisUserManagement(apiActions).createUser('test', 'test', 'test');
          });
        });
        test('legacy caller', async ({request}) => {
          expect(() => new ApisUserManagement(request as any)).toThrow(/apiActions fixture/);
        });
        test.describe('budget', () => {
          test.describe.configure({timeout: 1000});
          test('timed', async ({apiActions}) => {
            const result = await apiActions.get('/timed', {replay:{safety:'read-only', statuses:[503], delayMs:500}});
            expect(result.status()).toBe(503);
          });
          test.afterEach(async ({apiCleanup, apiActions}) => {
            await new Promise(resolve => setTimeout(resolve, 520));
            await apiActions.get('/cleanup');
          });
        });
      `);
      const run = async pattern => promisify(execFile)(process.execPath, [join(root,'node_modules/@playwright/test/cli.js'),
        'test', 'service.spec.ts', '--workers=1', '--retries=0', '--reporter=list', '-g', pattern],
        {cwd: root, env: {...process.env, APP_URL: baseURL}}).catch(e => {
          assert.equal(e.code, 1, e.stderr);
          return e;
        });
      const before = transmissions.length;
      const refused = await run('unauthorized');
      assert.match(refused.stdout, /Require explicitly preemptive httpCredentials/);
      const redirected = await run('virtual host');
      assert.match(redirected.stdout, /Host overrides are not allowed/);
      assert.equal(transmissions.length, before);
      const result = await run('plain|always|timed|legacy caller');
      assert.match(result.stdout, /4 passed/, result.stdout + result.stderr);
      assert.deepEqual(transmissions.slice(before), ['/api/users', '/api/users', '/timed', '/cleanup']);
      assert.deepEqual(seen.slice(-4,-2).map(r => !!r.auth), [false,true]);
      assert(seen.slice(-4,-2).every(r => r.media === 'application/merge-patch+json'));
    });

    const implicit = new ApiActions(ctx, {transport: {baseURL, httpCredentials: 'none'}});
    const pay = {failOnStatusCode: false, replay: {...safe, safety: 'deduplicated', idempotencyKey: 'per-account'}};
    await check([1, 0, 0, 0], () => assert.rejects(post(implicit, '/session', pay), /Cookie/));
    for (const [client, headers, expected] of [[api, {}, ''], [implicit, {Cookie: 'account=first'}, 'account=first']]) {
      const result = await check([1, 2, 2, 1], () => post(client, '/session', {...pay, headers}));
      assert.equal(result.status(), 200);
      assert.deepEqual(seen.slice(-2).map(item => item.cookie), [expected, expected]);
    }
  });
}
