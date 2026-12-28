import {cpSync, mkdirSync, readdirSync, symlinkSync} from 'node:fs';
import {join} from 'node:path';

/** Real fixture node_modules permits a harness link without writing through the examples junction. */
export function linkExampleDependencies(root, packageRoot, names) {
  const dependencies = join(packageRoot, 'examples/node_modules');
  mkdirSync(join(root, 'node_modules'), {recursive: true});
  for (const name of names ?? readdirSync(dependencies, {withFileTypes: true}).filter(entry => entry.isDirectory() && entry.name !== 'playwright-pom-harness').map(entry => entry.name)) {
    const destination = join(root, 'node_modules', name); mkdirSync(join(destination, '..'), {recursive: true});
    symlinkSync(join(dependencies, name), destination, process.platform === 'win32' ? 'junction' : 'dir');
  }
  symlinkSync(packageRoot, join(root, 'node_modules/playwright-pom-harness'), process.platform === 'win32' ? 'junction' : 'dir');
}

/** Copy the starter facade with its actual logging, timing and capture dependencies. */
export function copyUiActions(root, packageRoot) {
  const files = ['utils/UiActions.ts', 'utils/UiScreenshot.ts', 'utils/ScreenshotImage.ts', 'utils/Evidence.ts', 'utils/Logger.ts',
    'config/logging.ts', 'config/reporting.ts', 'config/timeouts.ts'];
  for (const file of files)
    cpSync(join(packageRoot, 'examples/src', file), join(root, 'src', file));
  return files.map(file => 'src/' + file);
}
