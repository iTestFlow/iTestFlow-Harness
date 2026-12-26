import test from 'node:test';
import assert from 'node:assert/strict';
import {cpSync} from 'node:fs';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fixture} from './fixtures/execution-core.mjs';
import {linkExampleDependencies} from './fixtures/example-dependencies.mjs';

test('starter UI readiness, effect counts and native event cleanup', t => {
  const {roots: {packageRoot, projectRoot}} = fixture(t);
  linkExampleDependencies(projectRoot, packageRoot);
  cpSync(join(packageRoot, 'examples/src'), join(projectRoot, 'src'), {recursive: true});
  cpSync(join(packageRoot, 'harness-tests/fixtures/ui-readiness.spec.ts'), join(projectRoot, 'ui-readiness.spec.ts'));
  const run = spawnSync(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--workers=1',
    '--retries=0', '--forbid-only', '--reporter=list'], {cwd: projectRoot, encoding: 'utf8', timeout: 90000, windowsHide: true});
  assert.equal(run.status, 0, String(run.error ?? '') + run.stdout + run.stderr);
});
