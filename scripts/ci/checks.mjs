#!/usr/bin/env node
import {mkdirSync, readdirSync, writeFileSync, readFileSync, existsSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {command, npmPath} from './process.mjs';
import {packageRoot} from '../lib/consumer-paths.mjs';
import {testCounts, completeTests, completeChecks, testFailureLocations, testFailureDiagnostics, partialTestProgress} from './results.mjs';
import {realFuture, within} from '../lib/skill-roots.mjs';
import {packRuntimeArchive} from './archive.mjs';
import {RUNTIME_BUNDLE_RECORD} from '../lib/package-validation.mjs';

// Serialize Windows files to isolate native ownership and ACL checks. Allow
// extra time for the serial suite without changing individual test deadlines.
export function testSuiteOptions(platform) {
  return platform === 'win32'
    ? {concurrency: 1, timeout: 20 * 60_000}
    : {timeout: 15 * 60_000};
}

/** One fixed package check list. Missing, failed, skipped and empty tests do not pass. */
export function runChecks(root, audit) {
  assert(!within(realFuture(root), realFuture(audit)), 'Use an external audit directory, outside the package.');
  mkdirSync(audit, {recursive: true, mode: 0o700});
  const tests = readdirSync(join(root, 'harness-tests')).filter(file => file.endsWith('.test.mjs')).sort();
  if (!tests.length) throw new Error('No tests discovered.');
  const {concurrency: testConcurrency, timeout: testTimeout} = testSuiteOptions(process.platform);
  const env = {npm_execpath: npmPath(), npm_config_cache: join(audit, 'npm-cache')};
  let publication = [];
  if (existsSync(join(root, 'package.json')) && JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).bundleDependencies === true && !existsSync(join(root, RUNTIME_BUNDLE_RECORD))) {
    let sequence = 0;
    const archive = packRuntimeArchive(root, join(audit, 'publication-archive'), {run: (args, cwd) => command(args, {cwd, env, timeout: 600000, log: join(audit, `publication-build-${++sequence}.log`)})});
    publication = ['--archive', archive.file, '--sha256', archive.sha256];
  }
  const definitions = [
    ...['syntax', 'json', 'links', 'privacy', 'secrets', 'provenance', 'publication'].map(name => [name, ['scripts/validate-package.mjs', name, ...(name === 'publication' ? publication : [])]]),
    ['contracts', ['scripts/ci/contracts.mjs']],
    ['conventions', ['scripts/check-conventions.mjs', '--root', 'examples', '--fail-on-warn']],
    ['generation-conventions', ['scripts/check-conventions.mjs', '--root', 'harness-tests/fixtures/generation-consumer', '--fail-on-warn']],
    ['workflow-conventions', ['scripts/check-conventions.mjs', '--root', 'harness-tests/fixtures/workflow-consumer', '--fail-on-warn']],
    ['types', ['scripts/ci/types.mjs', join(audit, 'type-consumer')]],
    ['fetch', ['scripts/fetch-ado-suite.mjs', '--self-test']],
    ['tests', ['--test', '--test-reporter=tap', ...(testConcurrency ? [`--test-concurrency=${testConcurrency}`] : []), ...tests.map(file => `harness-tests/${file}`)]]
  ];
  const checks = definitions.map(([id, args]) => {
    const started = performance.now();
    const result = command(args, {cwd: root, env, log: join(audit, `${id}.log`), ...(id === 'tests' ? {timeout: testTimeout} : {})});
    const elapsedMs = Math.round(performance.now() - started);
    const counts = id === 'tests' ? testCounts(result.output) : undefined;
    const check = {id, status: result.status === 'PASS' && (!counts || completeTests(counts)) ? 'PASS' : 'FAIL', exitCode: result.exitCode, diagnostic: result.diagnostic, log: `${id}.log`, sha256: result.sha256,
      ...(counts ? {counts, ...(!completeTests(counts) ? {failureLocations: testFailureLocations(result.output, tests), failures: testFailureDiagnostics(result.output, tests)} : {}),
        ...(result.diagnostic === 'ETIMEDOUT' ? {timeoutProgress: {timeoutMs: testTimeout, elapsedMs, ...partialTestProgress(result.stdout)}} : {})} : {})}; console.log(JSON.stringify(check)); return check;
  });
  const summary = {version: 1, status: completeChecks(checks) ? 'PASS' : 'FAIL', platform: process.platform, node: process.version, testFiles: tests.length, ...(testConcurrency ? {testConcurrency} : {}), checks};
  writeFileSync(join(audit, 'checks.json'), JSON.stringify(summary, null, 2), {flag: 'wx', mode: 0o600}); return summary;
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const audit = process.argv[2] ? resolve(process.argv[2]) : join(tmpdir(), `harness-ci-${randomUUID()}`);
  if (process.argv.length > 3) throw new Error('Supply one new audit directory.');
  console.log(JSON.stringify({privateAudit: audit}));
  const summary = runChecks(packageRoot, audit); if (summary.status !== 'PASS') process.exitCode = 1;
}
