#!/usr/bin/env node
// Release gate: install the actual archive into fresh projects the way users and AIs do, then rerun, clone,
// update, roll back and fail on purpose. Browsers are skipped; npm needs registry access.
// Usage: consumer-flow.mjs <new workspace> [--archive <archive or folder>] [--npm <npm-cli.js>] [--npm-major <n>]
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync, readdirSync, realpathSync, chmodSync, cpSync, rmSync, lstatSync, statSync} from 'node:fs';
import {join, resolve, dirname, basename} from 'node:path';
import {spawnSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import {createRequire} from 'node:module';
import {command, npmPath, hash} from './process.mjs';
import {requiredConsumerFlows} from './results.mjs';
import {packageRoot} from '../lib/consumer-paths.mjs';
import {within, realFuture} from '../lib/skill-roots.mjs';
import {snapshotInstalledPackage} from '../lib/host-proof-files.mjs';
import {archiveManifest} from '../lib/archive.mjs';
import {packRuntimeArchive} from './archive.mjs';
import {legacyAutomationFiles} from '../../harness-tests/fixtures/legacy-automate-suite.mjs';

const args = process.argv.slice(2), option = name => {const index = args.indexOf(name); return index < 0 ? undefined : args[index + 1];};
if (!args[0] || args[0].startsWith('--')) throw new Error('Supply a new directory outside the source package: consumer-flow.mjs <workspace> [--archive <path>] [--npm-major <n>]');
const workspace = join(realpathSync.native(dirname(resolve(args[0]))), basename(args[0]));
assert(!within(realpathSync.native(packageRoot), realFuture(workspace)), 'Keep consumer flows outside the source package.');
mkdirSync(join(workspace, 'logs'), {recursive: true, mode: 0o700});

// One fresh npm cache for the run; CI also keeps setup from downloading browsers. --npm selects another npm-cli.js.
const npm = option('--npm') ? realpathSync.native(resolve(option('--npm'))) : npmPath(), npx = join(dirname(npm), 'npx-cli.js');
const env = {npm_config_cache: join(workspace, 'cache'), npm_config_update_notifier: 'false', npm_config_audit: 'false', npm_config_fund: 'false',
  CI: '1', AUTO_ALLURE_OPEN: 'false', PW_TEST_HTML_REPORT_OPEN: 'never'};
let sequence = 0;
const run = (argv, cwd) => command(argv, {cwd, env, timeout: 900000, log: join(workspace, 'logs', `${String(++sequence).padStart(3, '0')}.log`)});
const npmVersion = run([npm, '--version'], workspace).stdout.trim();
if (option('--npm-major')) assert.equal(npmVersion.split('.')[0], option('--npm-major'), `Expected npm ${option('--npm-major')}, found ${npmVersion}.`);

function pack(source, destination) {
  return packRuntimeArchive(source, destination, {run}).file;
}
// The archive under test: given (a file, or the folder installed validation packed into), or packed here.
let archive = option('--archive') && resolve(option('--archive'));
if (archive && statSync(archive).isDirectory()) {
  const found = readdirSync(archive).filter(name => /^itestflow-harness-.+\.tgz$/.test(name));
  assert.equal(found.length, 1, 'Expected exactly one archive in the given folder.'); archive = join(archive, found[0]);
}
if (!archive) archive = pack(packageRoot, workspace);
const manifest = archiveManifest(archive), name = `itestflow-harness-${manifest.version}.tgz`;
assert.equal(basename(archive), name, 'The archive needs its versioned release name.');
// The release assets: exactly the archive these flows validate, and its checksum.
mkdirSync(join(workspace, 'release'));
copyFileSync(archive, join(workspace, 'release', name));
writeFileSync(join(workspace, 'release', `${name}.sha256`), `${hash(readFileSync(archive))}  ${name}\n`);

const git = (cwd, ...argv) => {
  const result = spawnSync('git', ['-c', 'user.email=consumer-flow@example.test', '-c', 'user.name=Consumer flow', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...argv], {cwd, encoding: 'utf8', windowsHide: true});
  assert.equal(result.status, 0, `git ${argv[0]} failed: ${(result.stderr ?? '').trim().slice(0, 300)}`); return result.stdout;
};
const write = (root, files) => {for (const [file, text] of Object.entries(files)) {mkdirSync(dirname(join(root, file)), {recursive: true}); writeFileSync(join(root, file), text);}};
const project = (id, files = {}) => {const root = join(workspace, id); mkdirSync(root, {recursive: true}); git(root, 'init', '-q'); write(root, files); return root;};
const manifestText = (id, extra = {}) => JSON.stringify({name: id, version: '1.0.0', private: true, ...extra}, null, 2) + '\n';
const commit = (root, message) => {git(root, 'add', '-A'); git(root, 'commit', '-qm', message);};
/** What an AI does: download the archive and its checksum into the project folder. */
const download = (root, file = archive) => {const tgz = join(root, basename(file)); copyFileSync(file, tgz); writeFileSync(`${tgz}.sha256`, `${hash(readFileSync(file))}  ${basename(file)}\n`); return tgz;};
const parse = result => {try {return JSON.parse(result.stdout);} catch {throw new Error(`Expected JSON output (exit ${result.exitCode}); inspect the step log.`);}};
const setup = (root, tgz, extra = []) => parse(run([npx, '--yes', '--package', tgz, 'itestflow-harness', 'setup', '--skip-browsers', '--json', ...extra], root));
const harness = (root, ...argv) => run([npx, '--no', 'itestflow-harness', ...argv], root);
const check = root => {const result = harness(root, 'check', '--json'); return {...parse(result), exit: result.exitCode};};
const feature = (report, prefix) => report.features.find(item => item.name.startsWith(prefix))?.status;
const noDrift = report => assert(!report.notes.some(note => note.startsWith('Dependency versions differ')), `Installed dependency closure drifted: ${report.notes.join(' ')}`);
const fingerprint = (root, files) => Object.fromEntries(files.map(file => [file, existsSync(join(root, file)) ? hash(readFileSync(join(root, file))) : null]));
const tracked = root => git(root, 'status', '--porcelain', '--untracked-files=no').trim();
const linked = (root, rel) => realpathSync.native(join(root, rel));
const installedSkill = (root, skill) => realpathSync.native(join(root, 'node_modules/itestflow-harness/.agents/skills', skill));
const linkedVersion = (root, skill) => JSON.parse(readFileSync(join(linked(root, `.claude/skills/${skill}`), '../../../package.json'), 'utf8')).version;
const stops = result => JSON.stringify(result.stops ?? result.errors ?? result.status);

/** The entries of an npm archive (ustar, with optional pax path records). */
function* entries(file) {
  const data = gunzipSync(readFileSync(file)), text = (block, start, length) => block.subarray(start, start + length).toString('utf8').replace(/\0[\s\S]*$/, '');
  let offset = 0, pax;
  while (offset + 512 <= data.length) {
    const header = data.subarray(offset, offset + 512); if (header.every(byte => byte === 0)) break;
    const size = parseInt(text(header, 124, 12).trim() || '0', 8), type = text(header, 156, 1) || '0', body = data.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {pax = Object.fromEntries(body.toString('utf8').split('\n').filter(Boolean).map(line => {const record = line.slice(line.indexOf(' ') + 1), at = record.indexOf('='); return [record.slice(0, at), record.slice(at + 1)];})); continue;}
    if (type === 'g') continue;
    const prefix = text(header, 345, 155), path = pax?.path ?? (prefix ? `${prefix}/${text(header, 0, 100)}` : text(header, 0, 100)); pax = undefined;
    yield {path, type, body};
  }
}
function extract(file, folder) {
  for (const {path, type, body} of entries(file)) {
    const target = resolve(folder, path); assert(within(folder, target), 'An archive entry escapes its folder.');
    if (type === '5') mkdirSync(target, {recursive: true});
    else if (type === '0') {mkdirSync(dirname(target), {recursive: true}); writeFileSync(target, body);}
  }
}
/** The same package under the next patch version, for the update flow. */
function nextArchive() {
  const folder = join(workspace, 'next'), source = join(folder, 'package'), [major, minor, patch] = manifest.version.split(/[.-]/).map(Number), version = `${major}.${minor}.${patch + 1}`;
  mkdirSync(folder); extract(archive, folder);
  for (const file of ['package.json', 'npm-shrinkwrap.json', '.claude-plugin/plugin.json']) {
    const data = JSON.parse(readFileSync(join(source, file), 'utf8')); data.version = version; if (data.packages?.['']) data.packages[''].version = version;
    writeFileSync(join(source, file), JSON.stringify(data, null, 2) + '\n');
  }
  writeFileSync(join(source, 'VERSION'), `${version}\n`);
  return {version, file: pack(source, folder)};
}

// Historical release bytes are CI inputs. Verify the same-tag checksum and
// pinned digest before allowing npx to execute any code from the fixture.
function migrateReleased(version, expected) {
  const old = 'playwright-pom-harness', current = 'itestflow-harness';
  const legacy = resolve(option('--legacy'), old + '-' + version + '.tgz');
  assert.equal(readFileSync(legacy + '.sha256', 'utf8').trim(), expected + '  ' + basename(legacy));
  assert.equal(hash(readFileSync(legacy)), expected);
  assert.equal(archiveManifest(legacy).name, old);
  assert.equal(archiveManifest(legacy).version, version);
  const target = join(workspace, 'release', name);
  assert(!existsSync(join(workspace, 'release', old + '-' + manifest.version + '.tgz')));
  assert.equal(hash(readFileSync(target)), readFileSync(target + '.sha256', 'utf8').split(' ')[0]);
  if (version === '5.1.0') {
    // Resolve the actual published instructions against a numbered future
    // fixture. The real release version stays untouched.
    const release = {tag: 'v6.0.0', assets: ['itestflow-harness-6.0.0.tgz', 'itestflow-harness-6.0.0.tgz.sha256']};
    const instructions = ['package/README.md', 'package/.agents/skills/harness-setup/references/playbook.md'];
    for (const {path, body} of entries(legacy)) if (instructions.includes(path)) {
      const text = body.toString('utf8');
      assert.match(text, /releases\/latest/);
      const asset = text.match(/playwright-pom-harness-<version>\.tgz/)[0].replace('<version>', release.tag.slice(1));
      const url = 'https://github.com/iTestFlow/iTestFlow-Harness/releases/download/' + release.tag + '/' + asset;
      assert(!release.assets.includes(basename(url)));
      const corrected = basename(url).replace(old, current);
      assert.deepEqual(release.assets, [corrected, corrected + '.sha256']);
      instructions.splice(instructions.indexOf(path), 1);
    }
    assert.deepEqual(instructions, []);
  }
  const root = project('released-' + version), json = file => JSON.parse(readFileSync(join(root, file), 'utf8'));
  git(root, 'config', 'core.autocrlf', 'false');
  const released = parse(run([npx, '--yes', '--package', legacy, 'pom-harness', 'setup', '--skip-browsers', '--json'], root));
  assert.equal(released.status, 'DONE', stops(released));
  const pkg = json('package.json'), before = pkg.devDependencies['@playwright/test'];
  pkg.scripts.postinstall = 'node before.cjs && ' + pkg.scripts.postinstall + ' && node after.cjs';
  const consumer = {
    'before.cjs': "require('node:fs').appendFileSync('hooks.log','A')",
    'after.cjs': "const fs=require('node:fs'), path='.agents/skills/element-locators'; " +
      "const pkg=Object.keys(require('./package.json').devDependencies).find(n=>n.endsWith('-harness')); " +
      "require('node:assert/strict').equal(fs.realpathSync(path),fs.realpathSync('node_modules/'+pkg+'/'+path)); " +
      "fs.appendFileSync('hooks.log','B')",
    'tests/upgrade.spec.ts': "import {test,expect} from '@playwright/test'; test('consumer migration',async()=>{expect(21+21).toBe(42)});",
    'pages/Cart.ts': 'export class Cart {}', 'services/cart.ts': 'export const currency = "EUR";',
    'azure-pipelines.yml': 'steps: []', '.github/workflows/team.yml': '# Team workflow',
    '.harness/state/pending.json': '{"marker":"pom-harness.delivery","state":"uncertain"}',
    '.harness/knowledge/team.md': 'Team knowledge', '.env': '# private local settings',
  };
  write(root, {...consumer, 'package.json': JSON.stringify(pkg, null, 2) + '\n'});
  // 3.1 shipped UiControls and DBActions, before the current filenames.
  const historical = version === '3.1.0' ? ['src/utils/UiControls.ts', 'src/utils/DBActions.ts'] : [];
  const reporter = 'src/utils/AllureReport.ts', owned = [...Object.keys(consumer), 'playwright.config.ts',
    'src/utils/ApiActions.ts', 'src/utils/UiActions.ts', ...historical, reporter, 'src/config/reporting.ts',
    '.harness/vendor/' + basename(legacy)];
  const watched = [...owned, 'package.json', 'package-lock.json', 'AGENTS.md', 'CLAUDE.md', '.harness/links.json'];
  const saved = fingerprint(root, watched), protectedFiles = fingerprint(root, owned);
  commit(root, 'Before identity upgrade');
  const preview = setup(root, target, ['--dry-run']);
  assert.equal(preview.status, 'PLANNED', stops(preview));
  if (version === '5.1.0') {
    const runner = preview.reports.find(line => line.startsWith('Target generation verification'));
    assert(runner?.includes('1.66.1') && runner.includes(before), 'Show the target and current runner before upgrading.');
    assert.equal(preview.health, undefined);
  }
  assert.deepEqual(fingerprint(root, watched), saved);
  assert(!existsSync(join(root, 'hooks.log')));
  const result = setup(root, target);
  assert.equal(result.status, 'DONE', stops(result));
  assert.deepEqual(result.migration, preview.migration);
  assert.equal(result.health.status, 'healthy');
  for (const file of historical) assert(protectedFiles[file], 'Missing historical starter ' + file);
  for (const file of ['src/utils/ApiActions.ts', 'src/utils/UiActions.ts', reporter]) {
    const shipped = file !== 'src/utils/UiActions.ts' || version !== '3.1.0';
    assert.equal(Boolean(protectedFiles[file]), shipped, version + ' original ' + file);
    assert.equal(result.preserved.includes(file), shipped, version + ' preserved ' + file);
    const outcome = report => report.utilities.items.find(item => item.path === file).outcome;
    assert.equal(outcome(result), outcome(preview));
    if (version === '5.1.0') assert.equal(outcome(result), 'verified prior match', file);
  }
  assert.deepEqual(result.links, preview.links);
  assert.deepEqual(result.changed.slice().sort(), preview.changes.filter(file => !file.endsWith('ROOTS.md') && !file.startsWith('.harness/state/') && file !== '.harness/installation.json').sort());
  assert.equal(result.previousPackage, old); assert.equal(result.previousVersion, version);
  assert.equal(result.checksum, true);
  const repeated = setup(root, target, ['--dry-run']);
  assert.equal(repeated.status, 'PLANNED', stops(repeated));
  assert.equal(preview.plannedRetirement, undefined); assert.equal(result.retiredArchive, undefined);
  assert.deepEqual(repeated.utilities, result.utilities, 'Same archive preview retains upgrade evidence');
  assert.deepEqual(fingerprint(root, owned), protectedFiles);
  assert.equal(readFileSync(join(root, 'hooks.log'), 'utf8'), 'AB');
  const updated = json('package.json');
  assert.equal(updated.scripts.postinstall, pkg.scripts.postinstall.replace(old, current));
  assert.equal(updated.devDependencies['@playwright/test'], before);
  assert(!updated.devDependencies[old] && !json('package-lock.json').packages['node_modules/' + old]);
  assert(!existsSync(join(root, 'node_modules', old)));
  assert.equal(feature(check(root), 'skills'), 'ready');
  const exercise = (delivery, compatible) => {
    const result = command([join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'tests/upgrade.spec.ts', '--retries=0'],
      {cwd: root, env: {...env, HARNESS_ALLURE_DELIVERY: delivery}});
    assert.equal(result.exitCode, 0, 'Native Playwright must stay green.');
    assert.match(result.output, /1 passed/);
    assert.equal(existsSync(join(root, delivery, 'index.html')), compatible);
    if (compatible) {
      assert(existsSync(join(root, delivery + '-html/index.html')));
      assert.doesNotMatch(result.output, /Report generation or opening failed/);
    } else assert.match(result.output, /Report generation or opening failed/);
  };
  if (version === '5.1.0') {
    const stale = 'reports/allure-report/index.html', original = readFileSync(join(root, reporter), 'utf8');
    // The verified v5 config still loads this file even when all npm packages match.
    rmSync(join(root, reporter));
    try {
      const missing = check(root);
      assert.equal(missing.exit, 0);
      const delivery = missing.features.find(item => item.name === 'Allure reporting');
      assert.equal(delivery.status, 'unavailable'); assert.match(delivery.detail, /AllureReport\.ts/);
    } finally {write(root, {[reporter]: original});}
    write(root, {[stale]: 'previous invocation'});
    exercise('reports/delivery-' + randomUUID(), false);
    write(root, {[reporter]: original.replace(old, current)});
    exercise('reports/delivery-' + randomUUID(), false);
    assert.equal(readFileSync(join(root, stale), 'utf8'), 'previous invocation');
    rmSync(join(root, stale)); // Only our deliberately invalid sentinel.
    write(root, {[reporter]: original});
  }
  // Neither entry point may turn a preview into a destructive restore.
  const journalFile = '.harness/state/setup/' + result.journal + '/journal.json';
  const guarded = [...watched, journalFile, 'hooks.log', '.harness/links.json'];
  const snapshot = fingerprint(root, guarded);
  for (const rejected of [
    harness(root, 'setup', '--restore', '--dry-run', '--json'),
    run([npx, '--yes', '--package', target, 'itestflow-harness', 'setup', '--dry-run', '--restore', '--json'], root),
  ]) {
    assert.equal(rejected.exitCode, 1);
    assert.equal(parse(rejected).status, 'STOPPED');
    assert.deepEqual(fingerprint(root, guarded), snapshot);
  }
  // A later edit is never erased. Reconcile it explicitly before retrying.
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  write(root, {'AGENTS.md': agents + 'Later decision'});
  const failed = harness(root, 'setup', '--restore', '--json');
  assert.equal(failed.exitCode, 1); assert.equal(parse(failed).status, 'FAILED');
  assert(existsSync(join(root, '.harness/state/setup', result.journal, 'journal.json')));
  assert(readFileSync(join(root, 'AGENTS.md'), 'utf8').endsWith('Later decision'));
  write(root, {'AGENTS.md': agents});
  if (version === '5.1.0') {
    // An empty offline npm cache prevents the required runner reinstall.
    const broken = command([join(root, 'node_modules', current, 'scripts/cli.mjs'), 'setup', '--restore', '--json'],
      {cwd: root, env: {...env, npm_config_cache: join(workspace, 'offline-cache'), npm_config_offline: 'true'}});
    assert.equal(broken.exitCode, 1);
    assert.match(stops(parse(broken)), /npm ci failed/);
    assert(existsSync(join(root, '.harness/state/setup', result.journal, 'journal.json')));
    assert(!existsSync(join(root, 'node_modules', current, 'scripts/cli.mjs')));
  }
  const restored = version === '5.1.0' ? setup(root, target, ['--restore']) : parse(harness(root, 'setup', '--restore', '--json'));
  assert.equal(restored.status, 'RESTORED', stops(restored));
  assert.equal(readFileSync(join(root, 'hooks.log'), 'utf8'), 'ABAB');
  assert.deepEqual(fingerprint(root, watched), saved);
  assert.equal(feature(parse(run([npx, '--no', 'pom-harness', 'check', '--json'], root)), 'skills'), 'ready');
  if (version === '5.1.0') {
    const native = run([join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'tests/upgrade.spec.ts', '--retries=0'], root);
    assert.equal(native.status, 'PASS'); assert.doesNotMatch(native.output, /Report generation or opening failed/);
    assert(statSync(join(root, 'reports/allure-report/index.html')).size > 1000);
    assert.equal(setup(root, target).status, 'DONE');
    commit(root, 'Identity upgrade');
    const clone = join(workspace, 'upgraded-crlf');
    git(workspace, 'clone', '-q', '-c', 'core.autocrlf=true', root, clone);
    assert.equal(run([npm, 'ci'], clone).status, 'PASS');
    assert.equal(feature(check(clone), 'skills'), 'ready');
    assert.equal(readFileSync(join(clone, 'hooks.log'), 'utf8'), readFileSync(join(root, 'hooks.log'), 'utf8') + 'AB');

    // Explicit approval in this disposable project only. Leave team code untouched.
    const examples = join(root, 'node_modules', current, 'examples');
    for (const file of [reporter, 'src/utils/Evidence.ts', 'src/utils/Logger.ts', 'src/config/reporting.ts',
      'playwright.config.ts', 'global-setup.ts', 'allurerc.json', 'github-actions-playwright.yml', 'azure-pipelines.yml'])
      copyFileSync(join(examples, file), join(root, file));
    const pins = JSON.parse(readFileSync(join(examples, 'package-lock.json'), 'utf8')).packages;
    const deps = ['@playwright/test', 'playwright', 'allure', 'allure-playwright', 'allure-js-commons'];
    assert.equal(run([npm, 'install', '--save-dev', '--save-exact', ...deps.map(dep => dep + '@' + pins['node_modules/' + dep].version)], root).status, 'PASS');
    for (let i = 0; i < 2; i++) exercise('reports/delivery-' + randomUUID(), true);
    commit(root, 'Approved reporting adoption');
    assert.equal(harness(root, 'unlink').status, 'PASS');
    git(root, 'revert', '--no-edit', 'HEAD');
    git(root, 'revert', '--no-edit', 'HEAD~2');
    assert.equal(run([npm, 'ci'], root).status, 'PASS');
    assert.equal(feature(parse(run([npx, '--no', 'pom-harness', 'check', '--json'], root)), 'skills'), 'ready');
    assert.deepEqual(fingerprint(root, owned), protectedFiles);
    const restoredNative = run([join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'tests/upgrade.spec.ts', '--retries=0'], root);
    assert.equal(restoredNative.status, 'PASS');
    assert.doesNotMatch(restoredNative.output, /Report generation or opening failed/);
  }
  return {version, before, previousPackage: result.previousPackage, sha256: expected, protectedFiles: owned.length};
}

const flows = [];
function flow(id, title, body) {
  const started = Date.now();
  try {const details = body(); flows.push({id, title, status: 'PASS', seconds: Math.round((Date.now() - started) / 1000), ...(details ? {details} : {})});}
  catch (error) {flows.push({id, title, status: 'FAIL', seconds: Math.round((Date.now() - started) / 1000), error: String(error?.message ?? error).split('\n')[0].slice(0, 500)});}
  console.log(`${flows.at(-1).status} ${id} ${title}`);
}
const c1 = join(workspace, 'c1-empty'), c2 = join(workspace, 'c2-no-playwright');
let next;

flow('C1', 'An empty folder gets the harness and the starter', () => {
  project('c1-empty'); const result = setup(c1, download(c1), ['--environment', 'qa', '--mode', 'test']);
  assert.equal(result.status, 'DONE', stops(result)); assert.equal(result.checksum, true, 'The published checksum was not verified.');
  assert(result.starter?.includes('playwright.config.ts') && result.starter.includes('src/config/targets.ts'), 'The starter is incomplete.');
  assert(!existsSync(join(c1, name)), 'The downloaded archive stayed in the project folder.');
  const report = check(c1); assert.equal(report.exit, 0, report.errors.join(' ')); noDrift(report);
  assert.equal(report.health.status, 'healthy');
  assert(harness(c1, 'check').stdout.includes('itestflow-harness ' + manifest.version), 'Human check must identify the verified installation.');
  const cli = join(c1, 'node_modules/itestflow-harness/scripts/cli.mjs');
  const support = 'src/utils/Evidence.ts', evidence = readFileSync(join(c1, support));
  assert.equal(feature(report, 'Allure reporting'), 'ready');
  try {
    rmSync(join(c1, support));
    const json = run([cli, 'check', '--json'], c1), text = run([cli, 'check'], c1);
    assert.equal(json.exitCode, 0); assert.equal(text.exitCode, 0);
    const delivery = parse(json).features.find(item => item.name === 'Allure reporting');
    assert.equal(delivery.status, 'unavailable');
    assert(delivery.detail.includes(support) && text.stdout.includes(delivery.detail));
  } finally {writeFileSync(join(c1, support), evidence);}
  for (const file of ['package.json', 'package-lock.json']) {
    const original = readFileSync(join(c1, file));
    try {
      writeFileSync(join(c1, file), '{broken-private-value');
      const broken = run([cli, 'check', '--json'], c1), human = run([cli, 'check'], c1);
      assert.equal(broken.exitCode, 1); assert.equal(human.exitCode, 1);
      assert.equal(parse(broken).health.status, 'broken');
      assert(human.stdout.includes(parse(broken).errors[0]));
      assert.doesNotMatch(broken.stdout + human.stdout, /broken-private-value/);
    } finally {writeFileSync(join(c1, file), original);}
  }
  // Keep the pinned version and bin physically present, but break the native
  // CLI's actual package.json export in this disposable installed fixture.
  const nativeManifest = createRequire(cli).resolve('@playwright/cli/package.json');
  const originalNative = readFileSync(nativeManifest);
  try {
    writeFileSync(nativeManifest, JSON.stringify({...JSON.parse(originalNative), exports: {}}));
    const broken = run([cli, 'check', '--json'], c1);
    assert.equal(broken.exitCode, 1);
    assert.match(parse(broken).errors.join(' '), /@playwright\/cli/);
    const incomplete = run([cli, 'setup', '--skip-browsers'], c1);
    assert.equal(incomplete.exitCode, 1);
    assert.match(incomplete.stdout, /setup is incomplete/);
    assert.doesNotMatch(incomplete.stdout, /is set up/);
  } finally {writeFileSync(nativeManifest, originalNative);}
  const early = run([cli, 'setup', '--environment', '--json'], c1);
  assert.equal(early.exitCode, 1); assert.equal(parse(early).status, 'FAILED');
  assert.equal(report.utilities.totals['current match'], report.utilities.items.length);
  for (const prefix of ['skills', 'generation verification']) assert.equal(feature(report, prefix), 'ready', `${prefix} is not ready.`);
  for (const rel of ['.claude/skills/test-data', '.agents/skills/harness-setup', '.claude/skills/project-context', '.agents/skills/context-update', '.claude/skills/context-qa', '.agents/skills/context-qa', '.claude/skills/test-case-design', '.agents/skills/test-case-design']) assert.equal(linked(c1, rel), installedSkill(c1, rel.split('/').pop()));
  assert.match(harness(c1, 'test-case-design', '--help').stdout, /preview\|publish\|reconcile\|handoff/);
  for (const host of ['.agents', '.claude']) {
    const skill = join(c1, host, 'skills/context-qa');
    assert.match(readFileSync(join(skill, 'SKILL.md'), 'utf8'), /^disable-model-invocation: true\r?$/m);
    assert.match(readFileSync(join(skill, 'agents/openai.yaml'), 'utf8'), /^policy:\r?\n  allow_implicit_invocation: false\r?$/m);
  }
  assert.equal(run([join(c1, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', 'tsconfig.json'], c1).status, 'PASS', 'The starter does not typecheck.');
  assert.equal(run([join(c1, 'node_modules/@playwright/test/cli.js'), 'test', '--list', '--pass-with-no-tests'], c1).status, 'PASS', 'The starter cannot list tests.');
  write(c1, {'.harness/sources/scenarios.json': JSON.stringify({version: 1, id: 'synthetic', title: 'Synthetic suite', scenarios: [{id: 'case-1', title: 'Synthetic observation', steps: [{action: 'Observe the fixture', expected: ['The fixture is visible']}]}]}) + '\n',
    '.harness/sources/requirements.md': 'Customers can pay for synthetic orders by card.\n',
    '.harness/knowledge/reviewed.md': '# Reviewed synthetic knowledge\n', '.harness/integrations.json': JSON.stringify({version: 1, ado: {organizationUrl: 'https://dev.azure.com/example-org', project: 'Synthetic', credentialRef: 'SYN_ADO_PAT'}}) + '\n',
    '.harness/runs/local.json': '{}\n', '.harness/knowledge-candidates/local.md': 'Unreviewed synthetic observation\n'});
  write(c1, {'.harness/runs/context-request.json': JSON.stringify({version: 1, contextId: 'synthetic-qa', identity: {project: 'Synthetic'}, scope: {application: 'starter', environment: 'qa'}, sources: [{id: 'requirements', kind: 'file', path: '.harness/sources/requirements.md'}]})});
  // A configured credential reference is missing, but a failed installation check cannot add it.
  const lockPath = join(c1, 'package-lock.json'), originalLock = readFileSync(lockPath), environment = fingerprint(c1, ['.env']);
  try {
    const stale = JSON.parse(originalLock);
    stale.packages['node_modules/itestflow-harness'].version = '0.0.0';
    writeFileSync(lockPath, JSON.stringify(stale));
    const blocked = run([cli, 'check', '--add-env-keys', '--json'], c1), diagnosis = parse(blocked);
    assert.equal(blocked.exitCode, 1); assert.equal(diagnosis.health.status, 'broken');
    assert(diagnosis.features.some(item => item.detail?.includes('SYN_ADO_PAT')));
    assert.deepEqual(diagnosis.envKeysAdded, []); assert.deepEqual(fingerprint(c1, ['.env']), environment);
  } finally {writeFileSync(lockPath, originalLock);}
  const retrieved = parse(harness(c1, 'context', 'retrieve', '--request', '.harness/runs/context-request.json'));
  assert.equal(retrieved.snapshot.status, 'complete'); assert(!existsSync(join(c1, '.harness/context')), 'Transient context was saved.');
  const captured = parse(harness(c1, 'context', 'update', '--request', '.harness/runs/context-request.json')); assert.equal(captured.saved, true);
  const contextPath = join(c1, '.harness/context/synthetic-qa/current.json'), contextBefore = readFileSync(contextPath, 'utf8');
  assert.equal(parse(harness(c1, 'context', 'read', '--id', 'synthetic-qa')).revision, captured.snapshot.revision); assert.equal(readFileSync(contextPath, 'utf8'), contextBefore);
  const searched = parse(harness(c1, 'context', 'search', '--id', 'synthetic-qa', '--query', 'synthetic'));
  assert.equal(searched.total, 1);
  assert(searched.results.some(result => result.sourceId === 'requirements' && result.excerpt.includes('Customers can pay for synthetic orders by card.') && result.authority === 'observation'));
  assert.equal(parse(harness(c1, 'context', 'search', '--id', 'synthetic-qa', '--query', 'Reviewed')).total, 0, 'Unselected knowledge entered business context.');
  assert.equal(parse(harness(c1, 'context', 'export', '--id', 'synthetic-qa', '--out', '.harness/runs/context-export.json')).status, 'EXPORTED');
  assert.equal(JSON.parse(readFileSync(join(c1, '.harness/runs/context-export.json'))).facts.length, 1);
  commit(c1, 'Adopt the harness');
  assert(git(c1, 'ls-files', `.harness/vendor/${name}`).trim(), 'The vendored archive is not committed.');
  for (const file of ['project.json', 'targets.json', 'integrations.json', 'links.json', 'sources/scenarios.json', 'sources/requirements.md', 'knowledge/reviewed.md'])
    assert.equal(git(c1, 'ls-files', `.harness/${file}`).trim(), `.harness/${file}`, `Shared input ${file} was not committed.`);
  assert.equal(git(c1, 'ls-files', '.harness/runs', '.harness/state', '.harness/context', '.harness/knowledge-candidates', '.harness/installation.json').trim(), '', 'Local harness output was committed.');
  assert.equal(git(c1, 'ls-files', '.claude/skills', '.agents/skills').trim(), '', 'Skill links or their files were committed.');
  return {starterFiles: result.starter.length, links: result.links};
});
flow('C2', 'A project without Playwright keeps its files and gets the starter', () => {
  project('c2-no-playwright', {'package.json': manifestText('existing-app', {scripts: {start: 'node index.js'}}), 'index.js': 'console.log("app");\n'});
  commit(c2, 'Existing app'); const before = fingerprint(c2, ['index.js']);
  const result = setup(c2, download(c2)); assert.equal(result.status, 'DONE', stops(result)); assert(result.starter?.length, 'The starter was not added.');
  const updated = JSON.parse(readFileSync(join(c2, 'package.json'), 'utf8'));
  assert.equal(updated.name, 'existing-app'); assert.equal(updated.scripts.start, 'node index.js');
  assert.equal(updated.devDependencies['itestflow-harness'], `file:.harness/vendor/${name}`);
  for (const dependency of ['@playwright/test', 'playwright']) assert.equal(updated.devDependencies[dependency], '1.66.1');
  assert(updated.scripts.postinstall.includes('itestflow-harness/scripts/postinstall.mjs'), 'The link-restoring postinstall is missing.');
  assert.deepEqual(fingerprint(c2, ['index.js']), before);
  const report = check(c2); assert.equal(report.exit, 0, report.errors.join(' ')); noDrift(report);
  commit(c2, 'Adopt the harness'); return {starterFiles: result.starter.length};
});
flow('C3', 'An existing Playwright framework gets only the integration', () => {
  const files = {'playwright.config.ts': "import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests' });\n",
    'tests/home.spec.ts': "import { test } from '@playwright/test';\ntest('home', async () => {});\n"};
  const root = project('c3-framework', {'package.json': manifestText('existing-framework', {devDependencies: {'@playwright/test': '1.63.0'}}), ...files});
  commit(root, 'Existing framework'); const before = fingerprint(root, Object.keys(files));
  const result = setup(root, download(root)); assert.equal(result.status, 'DONE', stops(result));
  assert.equal(result.starter, undefined); assert(!existsSync(join(root, 'src/config')), 'The starter was added to an existing framework.');
  assert.deepEqual(fingerprint(root, Object.keys(files)), before);
  const report = check(root); assert.equal(report.exit, 0, report.errors.join(' ')); noDrift(report);
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies['@playwright/test'], '1.63.0');
  assert.equal(feature(report, 'generation verification'), 'unavailable', 'The previous consumer runner must be preserved but cannot verify new candidates.');
  assert.equal(run([join(root, 'node_modules/@playwright/test/cli.js'), 'test', '--list'], root).status, 'PASS', 'The framework no longer lists its tests.');
  return {changed: result.changed.length};
});
flow('C4', 'A rerun changes nothing', () => {
  assert(existsSync(join(c1, '.harness/links.json')), 'Needs C1.');
  const result = parse(harness(c1, 'setup', '--skip-browsers', '--json')); assert.equal(result.status, 'DONE', stops(result));
  assert.deepEqual(result.changed, []); assert.equal(git(c1, 'status', '--porcelain').trim(), '');
});
flow('C5', 'A CRLF clone restores the links with npm ci', () => {
  const clone = join(workspace, 'c5-clone'); git(workspace, 'clone', '-q', '-c', 'core.autocrlf=true', c1, clone);
  assert(readFileSync(join(clone, 'package.json'), 'utf8').includes('\r\n'), 'The clone was not checked out with CRLF.');
  assert(!existsSync(join(clone, '.claude/skills/test-data')), 'A skill link was committed.');
  assert.equal(hash(readFileSync(join(clone, '.harness/vendor', name))), hash(readFileSync(join(c1, '.harness/vendor', name))), 'The archive bytes changed in the clone.');
  for (const file of ['project.json', 'targets.json', 'integrations.json', 'links.json', 'sources/scenarios.json', 'sources/requirements.md', 'knowledge/reviewed.md'])
    assert.equal(readFileSync(join(clone, '.harness', file), 'utf8').replaceAll('\r\n', '\n'), readFileSync(join(c1, '.harness', file), 'utf8').replaceAll('\r\n', '\n'), `Shared input ${file} did not survive the CRLF clone.`);
  for (const file of ['runs', 'state', 'knowledge-candidates', 'installation.json']) assert(!existsSync(join(clone, '.harness', file)), `Local output ${file} leaked into the clone.`);
  assert.equal(run([npm, 'ci'], clone).status, 'PASS', 'npm ci failed in the clone.');
  assert.equal(linked(clone, '.claude/skills/test-data'), installedSkill(clone, 'test-data'));
  const report = check(clone); assert.equal(report.exit, 0, report.errors.join(' ')); assert.equal(feature(report, 'skills'), 'ready'); noDrift(report);
  const rerun = parse(harness(clone, 'setup', '--skip-browsers', '--json')); assert.equal(rerun.status, 'DONE', stops(rerun)); assert.deepEqual(rerun.changed, []);
  write(clone, {'.harness/runs/local.json': '{}\n', '.harness/knowledge-candidates/local.md': 'Unreviewed clone observation\n'});
  assert.equal(git(clone, 'ls-files', '.harness/runs', '.harness/state', '.harness/knowledge-candidates', '.harness/installation.json').trim(), '', 'Clone-local output became tracked.');
  assert.equal(git(clone, 'status', '--porcelain').trim(), '');
});
flow('F3', 'check flags a pipeline that runs Playwright tests without installing a browser', () => {
  const pipeline = 'steps:\n  - script: npm ci\n  - script: npx playwright test\n';
  write(c2, {'azure-pipelines.yml': pipeline}); assert.equal(feature(check(c2), 'CI pipeline'), 'unavailable');
  write(c2, {'azure-pipelines.yml': pipeline.replace('  - script: npx playwright test', '  - script: npx playwright install --with-deps chromium\n  - script: npx playwright test')});
  assert.equal(feature(check(c2), 'CI pipeline'), 'ready'); rmSync(join(c2, 'azure-pipelines.yml'));
});
flow('C6', 'An update to the next archive replaces the vendored archive and keeps the project', () => {
  assert(existsSync(join(c1, '.harness/links.json')), 'Needs C1.'); next = nextArchive();
  const old = '.harness/vendor/' + basename(archive), target = download(c1, next.file);
  const plan = setup(c1, target, ['--dry-run']);
  assert.equal(plan.status, 'PLANNED', stops(plan)); assert.equal(plan.plannedRetirement, old);
  assert.equal(hash(readFileSync(join(c1, old))), hash(readFileSync(archive)));
  const result = setup(c1, target); assert.equal(result.status, 'DONE', stops(result));
  assert.equal(result.retiredArchive, old); assert(!existsSync(join(c1, old)));
  assert.equal(result.previousVersion, manifest.version); assert.equal(result.version, next.version);
  assert.deepEqual(readdirSync(join(c1, '.harness/vendor')), [basename(next.file)]);
  assert.equal(JSON.parse(readFileSync(join(c1, 'package-lock.json'), 'utf8')).packages['node_modules/itestflow-harness'].version, next.version);
  const report = check(c1); assert.equal(report.exit, 0, report.errors.join(' ')); noDrift(report);
  const revisit = () => parse(harness(c1, 'check', '--reassess', '--json'));
  assert.equal(revisit().previous.version, manifest.version);
  const config = join(c1, '.harness/project.json'), saved = readFileSync(config);
  try {
    writeFileSync(config, '{}');
    const invalid = harness(c1, 'check', '--reassess', '--json'), report = parse(invalid);
    assert.equal(invalid.exitCode, 1); assert.equal(report.previous.version, manifest.version);
    assert.deepEqual(report.upgradeActions, []); assert(report.notes.some(note => note.includes('withheld')));
  } finally {writeFileSync(config, saved);}
  const orphan = join(c1, 'node_modules/.bin/pom-harness.cmd');
  writeFileSync(orphan, 'stale', {flag: 'wx'});
  try {assert.equal(revisit().previous, undefined);} finally {rmSync(orphan);}
  const managed = ['package.json', 'package-lock.json', '.harness/vendor/' + basename(next.file)];
  const before = fingerprint(c1, managed);
  const repeat = setup(c1, download(c1, next.file));
  assert.equal(repeat.status, 'DONE', stops(repeat)); assert.equal(repeat.retiredArchive, undefined);
  assert.deepEqual(repeat.upgradeActions, []); assert.deepEqual(fingerprint(c1, managed), before);
  assert(!repeat.changed.some(path => managed.includes(path)), 'Repeat must report only observed changes');
  assert.equal(revisit().previous.version, manifest.version);
  assert.deepEqual(parse(harness(c1, 'setup', '--json')).upgradeActions, []);
  assert.equal(revisit().previous.version, manifest.version);
  commit(c1, 'Update the harness'); assert.equal(git(c1, 'status', '--porcelain').trim(), '');
  const migrations = option('--legacy') ? [
    migrateReleased('5.1.0', 'a60596e64b738e6c829f443578c0f6aa23c41b18fcff41366ea4bb63ebfc0da0'),
    migrateReleased('3.1.0', 'f527496e45e38e5890647badb2bad0dd2d6ccb4a9faa0fc2689dc878ebf6c569'),
  ] : [];
  return {from: manifest.version, to: next.version, migrations};
});
flow('C9', 'Two projects on different versions each use their own installation', () => {
  assert(next, 'Needs C6.');
  assert.equal(linkedVersion(c1, 'test-data'), next.version); assert.equal(linkedVersion(c2, 'test-data'), manifest.version);
  for (const [root, version] of [[c1, next.version], [c2, manifest.version]]) {
    assert.equal(check(root).exit, 0); assert(harness(root, 'help').stdout.includes(`itestflow-harness ${version}`), `The CLI in ${basename(root)} is not ${version}.`);
  }
});
flow('C7', 'A rollback across the old layout keeps project data and writes nothing through links', () => {
  const root = project('c7-old-layout', {'package.json': manifestText('old-layout')});
  assert.equal(run([npm, 'install'], root).status, 'PASS', 'Creating the lockfile failed.');
  // The old layout: copied .claude/skills folders (the 3.0.x redirects) holding team data.
  const current = readdirSync(join(packageRoot, '.claude/skills'), {withFileTypes: true}).filter(entry => entry.isDirectory() && !['harness-setup', 'execute-test', 'automate-test'].includes(entry.name)).map(entry => entry.name);
  for (const skill of current) cpSync(join(packageRoot, '.claude/skills', skill), join(root, '.claude/skills', skill), {recursive: true});
  write(root, legacyAutomationFiles);
  const legacy = [...current, 'automate-suite'];
  const data = {'.claude/skills/framework-review/class-ledger.md': '# Class ledger\n\n- Synthetic team finding: locator suffixes.\n',
    '.claude/skills/automate-suite/references/prerequisite-dictionary.md': '# Prerequisites\n\n- A synthetic approved customer exists before quoting.\n',
    '.claude/skills/plan-tracker/data/history.jsonl': '{"event":"synthetic","case":101}\n', '.claude/skills/plan-tracker/data/plan-77.json': '{"plan":77,"cases":[]}\n'};
  write(root, data); commit(root, 'Old layout');
  const result = setup(root, download(root)); assert.equal(result.status, 'DONE', stops(result));
  commit(root, 'Adopt the harness');
  const installed = join(root, 'node_modules/itestflow-harness'), before = JSON.stringify(snapshotInstalledPackage(installed));
  assert.equal(harness(root, 'unlink').status, 'PASS', 'unlink failed.');
  git(root, 'revert', '--no-edit', 'HEAD');
  assert.equal(JSON.stringify(snapshotInstalledPackage(installed)), before, 'The rollback wrote into node_modules.');
  assert.equal(run([npm, 'ci'], root).status, 'PASS', 'npm ci failed after the revert.');
  for (const [file, text] of Object.entries(data)) assert.equal(readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n'), text, `${file} changed.`);
  for (const skill of legacy) {
    const entry = lstatSync(join(root, '.claude/skills', skill));
    assert(entry.isDirectory() && !entry.isSymbolicLink() && existsSync(join(root, '.claude/skills', skill, 'SKILL.md')), `${skill} is not back as a project folder.`);
  }
  assert(!existsSync(installed), 'npm ci left the harness installed.'); assert.equal(tracked(root), '');
  return {legacyFolders: legacy.length, replaced: result.removedFolders.length, reported: result.reports.length};
});
flow('F1', 'A conflict found in preflight stops before anything changes', () => {
  const edited = '<!-- playwright-pom-harness -->\nTeam-edited harness rules.\n<!-- /playwright-pom-harness -->\n';
  const root = project('f1-conflict', {'package.json': manifestText('f1-conflict'), 'AGENTS.md': `# Team rules\n\n${edited}`});
  assert.equal(run([npm, 'install'], root).status, 'PASS', 'Creating the lockfile failed.'); commit(root, 'Existing project');
  const watched = ['package.json', 'package-lock.json', 'AGENTS.md'], before = fingerprint(root, watched);
  const modules = () => existsSync(join(root, 'node_modules')) ? readdirSync(join(root, 'node_modules')).sort() : [], modulesBefore = modules();
  const result = setup(root, download(root)); assert.equal(result.status, 'STOPPED', stops(result));
  assert.match(result.stops.join('\n'), /edited harness instruction block in AGENTS\.md/);
  assert.deepEqual(fingerprint(root, watched), before); assert.deepEqual(modules(), modulesBefore); assert(!existsSync(join(root, '.harness')), 'Setup wrote before stopping.');
});
flow('F2', 'A failure after install is reported, completes on a rerun, and restores the exact previous state', () => {
  const failed = id => {
    const root = project(id, {'package.json': manifestText(id), 'AGENTS.md': '# Team rules\n'});
    assert.equal(run([npm, 'install'], root).status, 'PASS', 'Creating the lockfile failed.'); commit(root, 'Existing project');
    // An uncommitted change that both recoveries must keep, then a write that stage 2 cannot make.
    write(root, {'package.json': manifestText(id, {description: 'uncommitted change'})}); const before = fingerprint(root, ['package.json', 'package-lock.json', 'AGENTS.md']);
    chmodSync(join(root, 'AGENTS.md'), 0o444);
    const result = setup(root, download(root)); chmodSync(join(root, 'AGENTS.md'), 0o644);
    assert.equal(result.status, 'FAILED', stops(result)); assert.match((result.recovery ?? []).join(' '), /setup --restore/);
    return {root, before};
  };
  const rerun = failed('f2-rerun'), done = parse(harness(rerun.root, 'setup', '--skip-browsers', '--json'));
  assert.equal(done.status, 'DONE', stops(done)); assert.equal(JSON.parse(readFileSync(join(rerun.root, 'package.json'), 'utf8')).description, 'uncommitted change');
  const restore = failed('f2-restore'), restored = parse(harness(restore.root, 'setup', '--restore', '--json'));
  assert.equal(restored.status, 'RESTORED', stops(restored));
  assert.deepEqual(fingerprint(restore.root, ['package.json', 'package-lock.json', 'AGENTS.md']), restore.before);
  assert(!existsSync(join(restore.root, '.harness')), 'The restore left harness state behind.'); assert(!existsSync(join(restore.root, 'node_modules/itestflow-harness')), 'The restore left the harness installed.');
});
flow('C8', 'An empty folder under a parent package.json needs an explicit project root', () => {
  const parent = join(workspace, 'c8-parent'), root = join(parent, 'tests'), parentManifest = manifestText('c8-parent');
  mkdirSync(root, {recursive: true}); writeFileSync(join(parent, 'package.json'), parentManifest); git(root, 'init', '-q'); const tgz = download(root);
  const stopped = setup(root, tgz); assert.equal(stopped.status, 'STOPPED', stops(stopped)); assert.match(stopped.stops.join(' '), /--project-root \./);
  const done = setup(root, tgz, ['--project-root', '.']); assert.equal(done.status, 'DONE', stops(done));
  assert.equal(readFileSync(join(parent, 'package.json'), 'utf8'), parentManifest); assert(!existsSync(join(parent, 'node_modules')), 'npm installed into the parent.');
  assert.equal(check(root).exit, 0);
});

flow('C10', 'Consumer dependencies retain their own versions through setup and npm ci', () => {
  const root = project('c10-independent', {'package.json': manifestText('independent-app', {dependencies: {'@azure/identity': '4.13.3'},
    devDependencies: {'@playwright/test': '1.66.1'}, scripts: {postinstall: 'node consumer-hook.cjs'}}),
    'consumer-hook.cjs': 'require("node:fs").appendFileSync("consumer-hook.log", "postinstall\\n");\n',
    'playwright.config.ts': 'export default {testDir: "./tests"};\n'});
  const hookRuns = () => readFileSync(join(root, 'consumer-hook.log'), 'utf8').trim().split('\n').length;
  const dependency = (parent, name) => {
    let directory = dirname(createRequire(join(parent, 'package.json')).resolve(name));
    for (;;) {
      const file = join(directory, 'package.json'), metadata = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
      if (metadata.name === name) return {directory, version: metadata.version};
      const outer = dirname(directory); assert.notEqual(outer, directory, `Cannot locate ${name}'s metadata.`); directory = outer;
    }
  };
  const versions = parent => {
    const identity = dependency(parent, '@azure/identity'), open = dependency(identity.directory, 'open'), wsl = dependency(open.directory, 'wsl-utils');
    const core = dependency(identity.directory, '@azure/core-client'), tslib = dependency(core.directory, 'tslib');
    return {'@azure/identity': identity.version, open: open.version, 'wsl-utils': wsl.version, '@azure/core-client': core.version, tslib: tslib.version};
  };
  assert.equal(run([npm, 'install'], root).status, 'PASS', 'Installing the independent consumer failed.');
  assert.equal(hookRuns(), 1, 'The independent consumer postinstall hook must run once.');
  const before = versions(root); assert.equal(before['@azure/identity'], '4.13.3');
  const cleared = JSON.parse(readFileSync(join(packageRoot, 'npm-shrinkwrap.json'), 'utf8')).packages;
  const expected = Object.fromEntries(Object.keys(before).map(name => [name, cleared[`node_modules/${name}`].version]));
  const verify = () => {
    assert.deepEqual(versions(root), before, 'The independent consumer graph changed.');
    const tedious = dependency(join(root, 'node_modules/itestflow-harness'), 'tedious');
    assert.deepEqual(versions(tedious.directory), expected, 'The harness dependency graph drifted.');
    assert.equal(run([npm, 'ls', '--all'], root).status, 'PASS', 'npm reports an invalid dependency tree.');
    const report = check(root); assert.equal(report.exit, 0, report.errors.join(' ')); noDrift(report);
  };
  const result = setup(root, download(root)); assert.equal(result.status, 'DONE', stops(result));
  assert.equal(hookRuns(), 2, 'Setup must run the consumer postinstall hook exactly once.'); verify();
  assert.equal(run([npm, 'ci'], root).status, 'PASS', 'npm ci failed.');
  assert.equal(hookRuns(), 3, 'The following npm ci must run the consumer postinstall hook once.'); verify();
  return {consumer: before, harness: expected, consumerHookRuns: hookRuns()};
});

const expected = requiredConsumerFlows;
const status = flows.length === expected.length && flows.every(item => item.status === 'PASS') ? 'PASS' : 'FAIL';
const result = {version: 1, status, platform: process.platform, node: process.version, npm: npmVersion, archive: {name, sha256: hash(readFileSync(archive))}, flows};
writeFileSync(join(workspace, 'consumer-flow.json'), JSON.stringify(result, null, 2) + '\n', {flag: 'wx', mode: 0o600});
console.log(JSON.stringify({status, platform: process.platform, npm: npmVersion, flows: flows.map(item => `${item.id} ${item.status}`)}));
if (status !== 'PASS') process.exitCode = 1;
