import {createRequire} from 'node:module';
import {readFileSync, statSync} from 'node:fs';
import {dirname, join} from 'node:path';

// The installed CLI can run without the starter files. CI checks this pin against both starter packages.
export const GENERATION_PLAYWRIGHT = '1.66.1';

// Resolve from the consumer without executing the runner or its configuration.
export function resolveRunner(projectRoot) {
  const require = createRequire(join(projectRoot, 'package.json'));
  const packages = ['@playwright/test', 'playwright'].map(name => require.resolve(name + '/package.json'));
  const cli = join(dirname(packages[1]), 'cli.js');
  if (!statSync(cli).isFile()) throw new Error('Missing Playwright CLI.');
  return {cli, versions: packages.map(path => JSON.parse(readFileSync(path, 'utf8')).version)};
}
