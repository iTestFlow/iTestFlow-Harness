import assert from 'node:assert/strict';
import {promisify, stripVTControlCharacters} from 'node:util';
import {execFile} from 'node:child_process';
import {cpSync, readFileSync, readdirSync, symlinkSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join} from 'node:path';
import test from 'node:test';
import {fixture} from './fixtures/execution-core.mjs';

test('Playwright and Allure correlate safe API previews with the correct business step', async t => {
  const {projectRoot: root, packageRoot} = fixture(t).roots;
  const deps = join(packageRoot, 'examples/node_modules');
  symlinkSync(deps, join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  cpSync(join(packageRoot, 'examples/src'), join(root, 'src'), {recursive: true});
  const marker = 'confidential-fixture-marker';
  const sent = [], authenticated = [];
  let applied = 0;
  async function listen(handler) {
    const server = createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const foreign = await listen((_, res) => {
    sent.push('foreign');
    res.writeHead(200, {'content-type': 'application/json', 'content-length': 21});
    res.end('{"state":"cancelled"}');
  });
  const base = await listen(async (req, res) => {
    for await (const chunk of req) void chunk;
    const path = new URL(req.url, 'http://localhost').pathname;
    sent.push(path);
    if (req.headers.authorization === 'Bearer ' + marker) authenticated.push(path);
    if (path === '/redirected') {
      res.writeHead(307, {location:'/denied?' + marker});
      return res.end();
    }
    if (path === '/denied') { res.writeHead(401); return res.end(); }
    if (path === '/charge') {
      if (sent.filter(p => p === path).length === 1) res.statusCode = 401;
      else applied++;
      return res.end();
    }
    if (path === '/payments') return res.destroy();
    if (['/same','/cross','/managed','/managed-local'].includes(path)) {
      res.writeHead(307, {location: (path === '/same' || path === '/managed-local' ? '/final' : foreign) + '?' + marker});
      return res.end();
    }
    const status = path === '/login' ? 401 : path === '/busy' ? 503 : 200;
    const body = path === '/large' ? 'x'.repeat(20000) : path === '/broken' ? '{' + marker :
      JSON.stringify({status: path === '/orders' ? 'rejected' : 'active', success: false,
        items: [{quantity: 2, password: marker, name: marker}, {quantity: marker, state: marker}],
        data: {count: 3, client_secret: marker}, message: marker, token: marker});
    res.writeHead(status, {'Content-Type': path === '/binary' ? 'application/octet-stream' :
      path === '/text' ? 'text/plain' : 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body),
      'Set-Cookie': 'fixture=' + marker, 'X-Private': marker});
    res.end(body);
  });
  writeFileSync(join(root, 'playwright.config.cjs'), `module.exports = {workers:1, retries:0, use:{baseURL:process.env.PROOF_URL},
    reporter:[['json',{outputFile:'native.json'}],['allure-playwright',{resultsDir:'allure-results'}]]};`);
  writeFileSync(join(root, 'report.spec.ts'), `
    import {test, expect} from '@playwright/test';
    import * as allure from 'allure-js-commons';
    import {ApiActions} from './src/utils/ApiActions';
    const base = process.env.PROOF_URL!, marker = process.env.PROOF_SECRET!;
    test('Inspect API outcomes', async ({request}) => {
      const api = new ApiActions(request, {consoleLogs:true});
      await allure.step('Verify customer access', async () => {
        const [customer, denied] = await Promise.all([api.get(base + '/customers?' + marker),
          api.post(base + '/login', {headers:{aUtHoRiZaTiOn:'Bearer ' + marker}, failOnStatusCode:false})]);
        expect((await customer.json()).token).toBe(marker);
        expect(denied.status()).toBe(401);
      });
      await allure.step('Check unavailable and unsupported responses', async () => {
        for (const path of ['/busy','/large','/binary','/broken','/text','/same','/cross']) {
          const result = await api.get(base + path);
          expect(result.status()).toBe(path === '/busy' ? 503 : 200);
        }
        let acquisitions = 0;
        const managed = new ApiActions(request, {bearerTokenProvider:async () => { acquisitions++; return marker; }});
        expect((await managed.get(base + '/managed-local', {maxRedirects:0})).status()).toBe(307);
        expect((await managed.get(base + '/managed', {maxRedirects:0})).status()).toBe(307);
        expect((await managed.post(base + '/redirected')).status()).toBe(401);
        expect(acquisitions).toBe(1);
        await allure.step('Pay with refreshed credentials', async () => {
          expect((await managed.post(base + '/charge', {data:{quantity:1}})).status()).toBe(200);
          expect(acquisitions).toBe(2);
        });
        expect((await managed.get(base + '/denied')).status()).toBe(401);
        expect(acquisitions).toBe(3);
      });
      await allure.step('Check unverified destination', async () => {
        const relative = new ApiActions(request, {bearerTokenProvider:async () => marker});
        expect((await relative.post('/denied')).status()).toBe(401);
      });
      await allure.step('Check lost payment reply', async () => {
        await expect(api.post(base + '/payments')).rejects.toThrow();
      });
    });
    test('Confirm order approval', async ({request}) => {
      await allure.step('Submit order and verify approval', async () => {
        const api = new ApiActions(request);
        const data = {state:'draft', items:[{quantity:2, password:marker}], email:marker, custom:marker};
        const result = await api.post(base + '/orders?' + marker, {data, headers:{
          'Content-Type':'application/json', Accept:'application/json', 'X-API-Key':marker, Cookie:'session=' + marker}});
        expect(result.status()).toBe(200);
        expect((await result.json()).status).toBe('approved');
      });
    });
  `);
  const run = await promisify(execFile)(process.execPath, [join(deps,'@playwright/test/cli.js'), 'test'],
    {cwd: root, env: {...process.env, PROOF_URL:base, PROOF_SECRET:marker}}).catch(e => e);
  assert.equal(run.code, 1, run.stderr);
  const native = JSON.parse(readFileSync(join(root,'native.json'),'utf8'));
  assert.equal(native.stats.expected, 1);
  assert.equal(native.stats.unexpected, 1);
  const results = native.suites[0].specs.map(s => s.tests[0].results[0]);
  assert.match(stripVTControlCharacters(results[1].error.message), /rejected/);
  assert(!JSON.stringify(results.map(r => [r.stdout,r.stderr])).includes(marker));
  assert.deepEqual(sent.sort(), ['/customers','/login','/busy','/large','/binary','/broken','/text','/same',
    '/final','/cross','foreign','/managed-local','/managed','/redirected','/denied','/charge','/charge','/denied','/denied','/denied','/payments','/orders'].sort());

  assert.deepEqual(authenticated, ['/login', '/managed-local', '/managed', '/redirected', '/denied', '/charge', '/charge', '/denied', '/denied', '/denied']);
  assert.equal(applied,1);
  const dir = join(root,'allure-results');
  const reports = readdirSync(dir).filter(f => f.endsWith('-result.json')).map(f => JSON.parse(readFileSync(join(dir,f),'utf8')));
  const steps = reports.flatMap(r => r.steps).flatMap(s => s.steps ?? []).flatMap(s => [s, ...s.steps ?? []]);
  const operations = steps.filter(s => / API [a-f0-9-]{36}/.test(s.name));
  assert.equal(operations.length, 19);
  const ids = new Set(), omitted = [], recovery = [];
  for (const step of operations) {
    const attachments = [...step.attachments, ...step.steps.flatMap(child => child.attachments)];
    const names = attachments.map(a => a.name);
    assert.equal(names.length, new Set(names).size);
    const files = Object.fromEntries(attachments.map(a => {
      const text = readFileSync(join(dir,a.source),'utf8');
      assert(Buffer.byteLength(text) <= 4096);
      assert(!text.includes(marker));
      return [a.name, JSON.parse(text)];
    }));
    const req = files['Request details'], result = files['Response details'] ?? files['Request error'];
    assert.equal(req.operationId, result.operationId);
    assert(step.name.includes(req.operationId));
    assert.equal(req.attempt, result.attempt);
    if (result.attempt === 2) {
      assert(ids.has(req.operationId));
      assert.match(step.name,/401 recovery/);
      recovery.push(result.status);
    }
    ids.add(req.operationId);
    if (req.auth === 'provider bearer' && result.status === 401) {
      assert.match(result.authentication, result.bodyOmitted?.includes('Cannot verify') ? /could not be verified.*matching token was invalidated/ :
        result.bodyOmitted?.includes('destination differs') ? /skipped.*differs/ :
        result.attempt === 1 ? /recovery once/ : /exhausted/);
    }
    const body = files['Response body'];
    if (result.bodyOmitted) { omitted.push(result.bodyOmitted); assert(!body); }
    if (req.endpoint === 'orders') {
      assert.equal(result.status, 200);
      assert.deepEqual(req.body, {state:'draft',items:[{quantity:2}]});
      assert.equal(body.status, 'rejected');
      assert.equal(body.data.count, 3);
      assert.deepEqual(body.items, [{quantity:2}]);
    }
    if (req.endpoint === 'customers') assert.equal(body.status, 'active');
    if (req.endpoint === 'login') assert.equal(result.status, 401);
    if (req.endpoint === 'payments') assert.equal(result.outcome, 'uncertain');
  }
  assert.equal(ids.size, 17);
  assert.deepEqual(recovery, [200,401]);
  assert.equal(omitted.filter(reason => reason.includes('destination differs')).length, 3);
  for (const reason of ['collection limit','Unsupported','Invalid JSON']) assert(omitted.some(s => s.includes(reason)));
});
