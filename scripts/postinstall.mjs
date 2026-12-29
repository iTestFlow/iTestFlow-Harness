// Restores this project's harness skill links after npm install, from the committed record.
// Started by the project's guarded postinstall entry; it never fails the install.
import {restoreLinks} from './lib/setup.mjs';

try {
  // During setup record link creation before the next consumer hook runs.
  const result = restoreLinks(process.cwd(), undefined, process.env.POM_HARNESS_SETUP_NOTES === 'configuring');
  if (result.problems?.length) console.warn(`[itestflow-harness] Kept, needs review: ${result.problems.join(', ')}. Run "npx --no itestflow-harness setup".`);
} catch {
  console.warn('[itestflow-harness] Skill links were not restored; run "npx --no itestflow-harness setup".');
}
