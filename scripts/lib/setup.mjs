import {existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync, realpathSync, rmSync} from 'node:fs';
import {join, dirname, basename, resolve, relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {packageRoot as runningPackage, consumerRoots, consumerPath, setupPath} from './consumer-paths.mjs';
import {adoptProject, AdoptionConflict, LINKS_FILE, DISCOVERY_DIRS, isPointer, rootsPointer} from './adoption.mjs';
import {discoveryEntry, harnessSkillTarget, createSkillLink, removeSkillLink} from './skill-roots.mjs';
import {archiveManifest, sha256, integrity} from './archive.mjs';
import {npmPath} from './npm.mjs';
import {startJournal, openJournal, latestJournal, restoreJournal} from './setup-journal.mjs';
import {nativeCliInstallation} from './browser/native-cli.mjs';
import {history, STARTER_FILES, STARTER_DEPENDENCIES, upgradeActions, compareStarter, starterEvidence, consumerCopies} from './assessment.mjs';
import {runCheck, migrationNotes} from './check.mjs';

// Let check report malformed installed metadata through its normal JSON path.
export const VERSION = (() => {
  try {return JSON.parse(readFileSync(join(runningPackage, 'package.json'), 'utf8')).version ?? 'unknown';}
  catch {return 'unknown';}
})();
const posix = path => path.replaceAll('\\', '/');
const readJsonFile = file => {
  try {return JSON.parse(readFileSync(file, 'utf8'));}
  catch (error) {if (error instanceof SyntaxError) throw new Error('Invalid JSON in ' + basename(file)); throw error;}
};
// Git-ignored files each machine writes for itself; the summary lists only what the user reviews and commits.
const machineLocal = file => ['.harness/state/', '.harness/runs/', '.harness/knowledge-candidates/'].some(prefix => file.startsWith(prefix))
  || file === '.harness/installation.json' || DISCOVERY_DIRS.some(dir => file === `${dir}/ROOTS.md`);
// Restores links after npm install; it never fails the install, and does nothing without the harness.
export const POSTINSTALL = `node -e "import('itestflow-harness/scripts/postinstall.mjs').catch(()=>{})"`;

/** Runs the npm that launched us (or Node's bundled npm) without a shell; never npm.cmd. */
export const defaultNpm = cwd => args => {
  const result = spawnSync(process.execPath, [npmPath(), ...args], {cwd, env: args.includes('--ignore-scripts=false') ? {...process.env, POM_HARNESS_SETUP_NOTES: 'configuring'} : process.env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024});
  return {status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}`};
};
const git = (cwd, ...args) => spawnSync('git', args, {cwd, encoding: 'utf8', windowsHide: true});

/** The project this package is installed into, when it sits in npm's default layout. */
export function installedProject(packageRoot = runningPackage) {
  return basename(packageRoot) === 'itestflow-harness' && basename(dirname(packageRoot)) === 'node_modules' ? dirname(dirname(packageRoot)) : undefined;
}
/** Commands act only as the project's own installation: npm's place for it, and the version the lockfile records. */
export function verifyInstallation(packageRoot = runningPackage) {
  const projectRoot = installedProject(packageRoot);
  if (!projectRoot) throw new Error('This itestflow-harness is not installed in a project. Run it from the project folder with "npx --no itestflow-harness".');
  const lock = join(projectRoot, 'package-lock.json'), entry = existsSync(lock) ? readJsonFile(lock).packages?.['node_modules/itestflow-harness'] : undefined;
  if (entry?.version !== VERSION) throw new Error(`The project lockfile records itestflow-harness ${entry?.version ?? 'nothing'}, not ${VERSION}; run npm ci.`);
  return projectRoot;
}
export function preconditions(projectRoot, {explicitRoot = false} = {}) {
  const stops = [], warnings = [];
  if (Number(process.versions.node.split('.')[0]) !== 24) stops.push(`Use Node 24; this is Node ${process.versions.node}.`);
  for (const file of ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']) if (existsSync(join(projectRoot, file))) stops.push(`${file} found; this harness installs with npm only.`);
  let outer = dirname(projectRoot);
  while (outer !== dirname(outer) && !existsSync(join(outer, 'package.json'))) outer = dirname(outer);
  if (existsSync(join(outer, 'package.json'))) {
    let workspaces; try {workspaces = readJsonFile(join(outer, 'package.json')).workspaces;} catch {/* An unreadable parent manifest is not a workspace. */}
    if (workspaces) stops.push(`${outer} is an npm workspace root; adopting a workspace member is not supported.`);
    else if (!existsSync(join(projectRoot, 'package.json')) && !explicitRoot) stops.push(`There is no package.json here, but ${outer} has one, so npm would install there. Pass --project-root . to adopt this folder.`);
  }
  if (git(projectRoot, 'rev-parse', '--is-inside-work-tree').status !== 0) warnings.push('This folder is not a git repository, so the changes cannot be reviewed as a diff.');
  return {stops, warnings};
}
/** The archive this command was started from: --archive, the spec npx recorded, or one matching file in the project. */
export function locateArchive(projectRoot, explicit, packageRoot = runningPackage) {
  const matches = file => {try {const manifest = archiveManifest(file); return manifest.name === 'itestflow-harness' && manifest.version === VERSION;} catch {return false;}};
  if (explicit) {
    const file = resolve(explicit);
    if (!existsSync(file) || !matches(file)) throw new Error(`${explicit} is not the itestflow-harness ${VERSION} archive. For another version run: npx --yes --package "<full path to that archive>" itestflow-harness setup`);
    return file;
  }
  // npx installs into <cache>/_npx/<hash>/node_modules and records the archive spec there; no other layout counts.
  const npxRoot = dirname(dirname(packageRoot));
  if (basename(dirname(npxRoot)) === '_npx') {
    try {
      const spec = readJsonFile(join(npxRoot, 'package.json')).dependencies?.['itestflow-harness'];
      if (spec?.startsWith('file:') && matches(resolve(npxRoot, spec.slice(5)))) return resolve(npxRoot, spec.slice(5));
    } catch {/* npx recorded no readable archive spec. */}
  }
  const found = readdirSync(projectRoot).filter(name => /^itestflow-harness-.+\.tgz$/.test(name)).map(name => join(projectRoot, name)).filter(matches);
  if (found.length === 1) return found[0];
  throw new Error(found.length ? `Several itestflow-harness ${VERSION} archives are in the project folder; pass --archive <path>.` : `Cannot find the itestflow-harness ${VERSION} archive; pass --archive <path>.`);
}
function verifyChecksum(archive) {
  const file = `${archive}.sha256`; if (!existsSync(file)) return false;
  if (readFileSync(file, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() !== sha256(archive)) throw new Error(`${basename(archive)} does not match ${basename(file)}; download both files again.`);
  return true;
}
export function hasPlaywrightFramework(projectRoot) {
  const manifest = existsSync(join(projectRoot, 'package.json')) ? readJsonFile(join(projectRoot, 'package.json')) : {};
  return Boolean(manifest.dependencies?.['@playwright/test'] ?? manifest.devDependencies?.['@playwright/test']) || readdirSync(projectRoot).some(name => /^playwright\.config\.[cm]?[jt]s$/.test(name));
}
function starterDependencies(packageRoot, projectRoot) {
  const locked = readJsonFile(join(packageRoot, 'examples/package-lock.json')).packages;
  const manifest = existsSync(join(projectRoot, 'package.json')) ? readJsonFile(join(projectRoot, 'package.json')) : {};
  const present = {...manifest.dependencies, ...manifest.devDependencies}, install = [], kept = [];
  for (const name of STARTER_DEPENDENCIES) {
    const version = locked[`node_modules/${name}`].version;
    if (present[name] === undefined) install.push(`${name}@${version}`);
    else if (present[name] !== version) kept.push(`${name} ${present[name]} (the starter is validated with ${version})`);
  }
  return {install, kept};
}
const npmName = folder => basename(folder).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+|[-.]+$/g, '').slice(0, 214) || 'playwright-tests';

const LEGACY = 'playwright-pom-harness', CURRENT = 'itestflow-harness';
const oldHook = POSTINSTALL.replace(CURRENT, LEGACY);

// Accept the exact setup-owned command alone or in a simple && chain. Never
// reinterpret a quoted, wrapped, conditional or otherwise customized command.
function managedHook(current = '', legacy = false) {
  const segments = current.split(/(\s*&&\s*)/);
  const hooks = segments.filter(part => part === oldHook || part === POSTINSTALL);
  const ambiguous = segments.some((part, index) => !(index % 2) && (!part.trim()
    || (part.match(/"/g) ?? []).length % 2 || (part.match(/'/g) ?? []).length % 2 || /[\r\n]/.test(part)));
  if (hooks.length > 1 || (hooks.includes(oldHook) && !legacy)
      || segments.some(part => part !== POSTINSTALL && part !== oldHook && /(?:playwright-pom|itestflow)-harness\/scripts\/postinstall|\bpom-harness\b/.test(part))
      || (hooks.length && ambiguous)) {
    throw new Error('Review package.json scripts.postinstall. Keep one standalone managed command and separate custom hooks before retrying.');
  }
  return hooks.length ? current.replace(oldHook, POSTINSTALL) : current ? POSTINSTALL + ' && ' + current : POSTINSTALL;
}

function identicalArchive(prior, version) {
  return prior.length === 1 && prior[0].name === CURRENT && prior[0].version === version
    && prior[0].archive === `.harness/vendor/${CURRENT}-${version}.tgz`;
}

function previousInstall(roots, manifest, lock, targetArchive, comparison) {
  const prior = [];
  for (const name of [LEGACY, CURRENT]) {
    const spec = manifest.devDependencies?.[name], entry = lock?.packages?.['node_modules/' + name];
    const root = lock?.packages?.[''], installed = join(roots.projectRoot, 'node_modules', name, 'package.json');
    const conflict = () => {throw new Error('Review ' + name + ' in package.json, package-lock.json and .harness/vendor. Restore matching managed files before setup.');};
    if (manifest.peerDependencies?.[name] || manifest.dependencies?.[name] || manifest.optionalDependencies?.[name] || root?.dependencies?.[name]) conflict();
    if (!spec && !entry && !root?.devDependencies?.[name]) {
      if (existsSync(installed)) conflict();
      continue;
    }
    if (!/^file:\.harness\/vendor\/[\w.-]+\.tgz$/.test(spec) || entry?.resolved !== spec
        || (root && root.devDependencies?.[name] !== spec)) conflict();
    const archive = consumerPath(roots, spec.slice(5));
    if (!existsSync(archive) || integrity(archive) !== entry.integrity) conflict();
    // Preflight already compared the target bytes. A clean checkout or interrupted
    // install may have no usable local catalog, so capture it from that exact archive.
    const packaged = !prior.length && name === CURRENT && spec.slice(5) === targetArchive ? new Set() : undefined;
    const pkg = archiveManifest(archive, packaged, comparison?.get(name)?.collect);
    if (packaged && pkg.version !== VERSION) conflict();
    if (packaged && !packaged.size) throw new Error('Missing skill catalog. Restore the complete verified archive and matching lockfile before setup.');
    if (pkg.name !== name || pkg.version !== entry.version || !/^\d+\.\d+\.\d+$/.test(pkg.version)) conflict();
    if (existsSync(installed)) {
      if (relative(realpathSync(installed), installed)) conflict();
      const live = readJsonFile(installed);
      if (live.name !== name || live.version !== pkg.version) conflict();
    }
    const runtime = ['@playwright/test', 'playwright', 'allure', 'allure-playwright', 'allure-js-commons']
      .filter(dep => (manifest.devDependencies?.[dep] || manifest.dependencies?.[dep]) && lock.packages['node_modules/' + dep]?.version);
    const catalog = join(dirname(installed), '.agents/skills');
    const skills = packaged ? [...packaged].sort() : existsSync(catalog)
      ? readdirSync(catalog).filter(skill => existsSync(join(catalog, skill, 'SKILL.md'))) : [];
    prior.push({name, version: pkg.version, archive: spec.slice(5), runtime, skills});
  }
  if (prior.length > 1) {
    const active = new Set(), hook = manifest.scripts?.postinstall ?? '';
    if (hook.includes(oldHook)) active.add(LEGACY);
    if (hook.includes(POSTINSTALL)) active.add(CURRENT);
    const record = consumerPath(roots, LINKS_FILE);
    for (const rel of existsSync(record) ? managedPaths(roots, record).links : []) {
      const link = discoveryEntry(join(roots.projectRoot, rel));
      if (!harnessSkillTarget(link, basename(rel))) continue;
      for (const {name} of prior)
        if (!relative(join(roots.projectRoot, 'node_modules', name, '.agents/skills', basename(rel)), link.target)) active.add(name);
    }
    if (active.size !== 1) throw new Error('Review mixed Harness installations. Identify one active package with consistent managed links and postinstall before setup.');
    if (!active.has(prior[0].name)) prior.reverse();
  }
  return prior;
}

function pendingMigration(roots) {
  const record = latestJournal(roots)?.record;
  if (record?.npmPhase) throw new Error('Unresolved npm ' + record.npmPhase + ' in setup run ' + record.run + '. Save and reconcile later edits, then run setup --restore from the verified target archive before retrying setup.');
  if (record?.migrating) throw new Error('Interrupted migration ' + record.run + '. Run setup --restore from the verified target archive before retrying setup.');
}

/** Stage 1, started from the archive by npx: check everything, then install, then hand over. */
export function setupFromArchive({projectRoot, archive, environment, mode, skipBrowsers = false, explicitRoot = false, dryRun = false, npm = defaultNpm(projectRoot), handoff = defaultHandoff, packageRoot = runningPackage}) {
  projectRoot = resolve(projectRoot);
  const {stops, warnings} = preconditions(projectRoot, {explicitRoot});
  if (stops.length) return {status: 'STOPPED', stops, warnings};
  let file, checksum;
  try {file = locateArchive(projectRoot, archive, packageRoot); checksum = verifyChecksum(file);} catch (error) {return {status: 'STOPPED', stops: [error.message], warnings};}
  const vendored = `.harness/vendor/itestflow-harness-${VERSION}.tgz`, vendorPath = join(projectRoot, vendored);
  if (existsSync(vendorPath) && sha256(vendorPath) !== sha256(file)) return {status: 'STOPPED', warnings, stops: [`${vendored} already exists with different bytes; remove it only if you are sure, then rerun.`]};
  // Preflight with no writes: the new version plans its whole adoption first.
  const comparison = dryRun ? new Map([[CURRENT, starterEvidence()], [LEGACY, starterEvidence()]]) : undefined;
  let plan, manifest, prior, hook, lock, starter, registration;
  const manifestPath = join(projectRoot, 'package.json'), lockPath = join(projectRoot, 'package-lock.json');
  try {
    manifest = existsSync(manifestPath) ? readJsonFile(manifestPath) : {};
    lock = existsSync(lockPath) ? readJsonFile(lockPath) : undefined;
    const roots = consumerRoots(projectRoot, packageRoot);
    for (const path of ['package-lock.json', vendored, 'node_modules']) setupPath(roots, path);
    pendingMigration(roots);
    prior = previousInstall(roots, manifest, lock, vendored, comparison);
    starter = !prior.length && !hasPlaywrightFramework(projectRoot);
    checkSetupPaths(roots, starter);
    hook = managedHook(manifest.scripts?.postinstall, prior[0]?.name === LEGACY);
    plan = adoptProject({projectRoot, installedRoot: packageRoot, environment, mode, dryRun: true, plannedRoot: join(roots.projectRoot, 'node_modules', CURRENT)});
    if (identicalArchive(prior, VERSION) && plan.changes.some(change => change.file === LINKS_FILE)) {
      const path = setupPath(roots, LINKS_FILE);
      if (existsSync(path)) managedPaths(roots, path);
      registration = existsSync(path) ? readFileSync(path) : null;
    }
  }
  catch (error) {return {status: 'STOPPED', warnings, stops: error instanceof AdoptionConflict ? error.conflicts : [error.message]};}
  const previousPackage = prior[0]?.name, previousVersion = prior[0]?.version;
  const legacy = prior.some(item => item.name === LEGACY);
  const reports = [...plan.reports, ...migrationNotes(projectRoot, manifest)];
  const files = ['package.json', 'package-lock.json', ...(!existsSync(vendorPath) ? [vendored] : [])];
  const detached = [];
  const migration = [
    ...(legacy ? ['Remove verified devDependencies.playwright-pom-harness and its lock entry. Keep its archive for rollback.'] : []),
    ...(!identicalArchive(prior, VERSION) ? ['Pin devDependencies.itestflow-harness and package-lock.json to file:' + vendored] : []),
    ...(hook !== manifest.scripts?.postinstall ? ['Set the managed scripts.postinstall segment to ' + POSTINSTALL] : []),
    ...plan.links.map(link => link.kind + ' ' + link.path),
  ];
  const copies = consumerCopies(projectRoot);
  if (dryRun) {
    const target = starterEvidence();
    if (identicalArchive(prior, VERSION)) target.values = comparison.get(CURRENT).values;
    else if (!starter) archiveManifest(file, undefined, target.collect);
    const previous = comparison.get(previousPackage)?.values;
    const earlier = previousPackage ? history(projectRoot, {name: previousPackage, version: previousVersion,
      integrity: lock.packages['node_modules/' + previousPackage].integrity, values: previous}) : {};
    const managed = identicalArchive(prior, VERSION) ? [] : files;
    if (!managed.length && hook !== manifest.scripts?.postinstall) managed.push('package.json');
    const changes = [...managed, ...plan.changes.map(change => change.file)];
    if (starter) changes.push(...[...STARTER_FILES, '.env.example', 'README.md'].filter(path => !existsSync(join(projectRoot, path))));
    if (ignoredArchive(projectRoot) && appendLine(consumerRoots(projectRoot, packageRoot), '.gitignore', '!/.harness/vendor/*.tgz')) changes.push('.gitignore');
    if (appendLine(consumerRoots(projectRoot, packageRoot), '.gitattributes', VENDOR_RULE)) changes.push('.gitattributes');
    return {status: 'PLANNED', version: VERSION, previousPackage, previousVersion, migration, archive: file, checksum, warnings,
      considered: files, changes: [...new Set(changes)], links: summarizeLinks(plan.links), reports, starter,
      preserved: Object.keys(copies).filter(path => copies[path]),
      utilities: starter ? undefined : compareStarter(projectRoot, manifest, lock, target.values, identicalArchive(prior, VERSION) ? earlier.values : previous, earlier.seeded, copies),
      upgradeActions: upgradeActions(previousVersion, VERSION, join(packageRoot, 'CHANGELOG.md'))};
  }
  const roots = consumerRoots(projectRoot, packageRoot);
  const dependencies = starter ? starterDependencies(packageRoot, projectRoot) : {install: [], kept: []};
  let journal = startJournal(roots, {migrating: legacy, previousPackage, previousVersion: previousVersion ?? null, newVersion: VERSION, starter, files, migration, prior});
  for (const path of ['package.json', 'package-lock.json']) journal.file(path, existsSync(join(projectRoot, path)) ? readFileSync(join(projectRoot, path)) : null);
  // npm can stop before adoption journals the registration needed by the prior postinstall.
  if (registration !== undefined) journal.file(LINKS_FILE, registration);
  journal.modules(existsSync(join(projectRoot, 'node_modules')));
  if (legacy) {
    // Detach live legacy junctions while Windows can still resolve them.
    // Stage two records only the first target, even when it sees a missing link.
    for (const link of plan.links) {
      const path = join(projectRoot, link.path), entry = discoveryEntry(path);
      if (entry.kind !== 'link' || !harnessSkillTarget(entry, basename(path))) continue;
      if (relative(join(projectRoot, 'node_modules', LEGACY, '.agents/skills', basename(path)), entry.target)) continue;
      journal.link(link.path, entry.target, link.kind === 'remove' ? null : join(projectRoot, 'node_modules', CURRENT, '.agents/skills', basename(path)));
      removeSkillLink(path);
      detached.push(link);
    }
    journal.set({detached});
    delete manifest.devDependencies[LEGACY];
    if (manifest.scripts?.postinstall?.includes(oldHook)) manifest.scripts.postinstall = hook;
    const next = JSON.stringify(manifest, null, 2) + '\n';
    journal.file('package.json', readFileSync(manifestPath), next);
    writeFileSync(manifestPath, next);
  }
  if (!existsSync(manifestPath)) {
    const next = JSON.stringify({name: npmName(projectRoot), version: '1.0.0', private: true, type: 'commonjs', engines: {node: '>=24 <25'}, scripts: {test: 'playwright test'}}, null, 2) + '\n';
    journal.file('package.json', null, next);
    writeFileSync(manifestPath, next);
  }
  if (!existsSync(vendorPath)) {
    journal.file(vendored, null, readFileSync(file));
    mkdirSync(dirname(vendorPath), {recursive: true});
    copyFileSync(file, vendorPath);
  }
  journal.checkpoint('package.json', 'package-lock.json', vendored);
  // The first pass records the bundle in the consumer lock; npm ci restores its frozen graph before scripts run.
  for (const args of [
    ['install', '--save-dev', '--save-exact', '--no-audit', '--no-fund', '--install-strategy=nested', '--ignore-scripts', `file:${vendored}`, ...dependencies.install],
    ['ci', '--no-audit', '--no-fund', '--ignore-scripts=false'],
  ]) {
    journal.set({npmPhase: args[0]});
    const installed = npm(args);
    // The installed postinstall may have journaled links during npm ci.
    if (args[0] === 'ci') journal = openJournal(roots, journal.run);
    // A failed install cannot establish ownership of any new manifest or lock bytes.
    if (args[0] === 'install' && installed.status === 0) journal.checkpoint('package.json', 'package-lock.json');
    // Keep the phase pending until the command or its automatic recovery completes.
    if (installed.status !== 0) {
      let restore;
      try {restore = restoreJournal(roots, journal, {npm, modules: false});}
      catch (error) {
        return {status: 'FAILED', warnings, journal: journal.run, stops: ['npm ' + args[0] + ' failed.', error.message],
          recovery: [`Save your edits separately, reconcile the conflicting files with the pre-${args[0]} state or original journal backups, then run setup --restore from the verified archive.`]};
      }
      journal.set({npmPhase: null});
      return {status: 'FAILED', warnings, stops: [`npm ${args[0]} did not complete; its last output is shown below.`], output: installed.output.trim().split('\n').slice(-12).join('\n'),
        restored: restore.restored, notes: ['package.json, the lockfile and the copied archive were restored. node_modules and anything the project\'s own install scripts did may have changed; run npm ci (or npm install when there was no lockfile).']};
    }
    if (registration !== undefined) {
      try {
        const path = setupPath(roots, LINKS_FILE);
        if (registration ? !registration.equals(readFileSync(path)) : existsSync(path))
          throw new Error(LINKS_FILE + ' changed during npm ' + args[0] + '.');
      } catch (error) {
        return {status: 'FAILED', warnings, journal: journal.run, stops: [error.message],
          recovery: ['Save your edits, reconcile .harness/links.json with the journal, then run setup --restore from the verified archive.']};
      }
    }
    journal.set({npmPhase: null});
  }
  const after = readJsonFile(lockPath).packages;
  for (const [path, item] of Object.entries(lock?.packages ?? {})) {
    if (!path || [LEGACY, CURRENT].some(name => path === 'node_modules/' + name || path.startsWith('node_modules/' + name + '/'))) continue;
    // npm may prune hoisted dependencies used solely by a pre-bundle
    // release. No retained package or direct consumer pin may change version.
    const name = path.slice('node_modules/'.length);
    if (item.version && (after[path] || manifest.dependencies?.[name] || manifest.devDependencies?.[name])
        && item.version !== after[path]?.version) {
      return {status: 'FAILED', journal: journal.run, stops: ['npm changed an unrelated locked version at ' + path],
        recovery: ['Run setup --restore from the verified archive and review dependency constraints.']};
    }
  }
  const download = relative(projectRoot, file);
  return handoff({projectRoot, run: journal.run, environment, mode, skipBrowsers, starter, checksum, warnings, kept: dependencies.kept,
    originals: Object.fromEntries(Object.entries(copies).filter(([, value]) => value).map(([path, value]) => [path, value.raw])),
    download: download === basename(vendored) ? posix(download) : undefined});
}
/** Runs stage 2 in the freshly installed copy, so the new version performs its own migration.
 * Its console stays visible (browser downloads); the result comes back through the run's journal.
 */
function defaultHandoff({projectRoot, run, environment, mode, skipBrowsers, starter, checksum, warnings, kept, originals, download}) {
  const cli = join(projectRoot, 'node_modules/itestflow-harness/scripts/cli.mjs');
  const args = [cli, 'setup', '--configure', run, ...(environment ? ['--environment', environment] : []), ...(mode ? ['--mode', mode] : []),
    ...(skipBrowsers ? ['--skip-browsers'] : []), ...(starter ? ['--starter'] : []), ...(download ? ['--download', download] : [])];
  spawnSync(process.execPath, args, {cwd: projectRoot, stdio: ['inherit', 2, 2], windowsHide: true, env: {...process.env, POM_HARNESS_SETUP_NOTES: JSON.stringify({checksum, warnings, kept, originals})}});
  const result = join(projectRoot, '.harness/state/setup', run, 'result.json');
  return existsSync(result) ? readJsonFile(result) : {status: 'FAILED', stops: ['The installed harness did not complete setup.'], journal: run,
    recovery: ['Run setup --restore from the verified target archive before retrying setup.']};
}
/** Stage 2's result, kept beside its journal for the bootstrap that started it. */
export function writeResult(projectRoot, run, result) {
  writeFileSync(setupPath(consumerRoots(projectRoot), '.harness/state/setup/' + run + '/result.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

function repairPlan(roots, repair) {
  pendingMigration(roots);
  const manifest = readJsonFile(join(roots.projectRoot, 'package.json'));
  let prior;
  if (repair) {
    const lock = readJsonFile(join(roots.projectRoot, 'package-lock.json'));
    if (['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].some(key => manifest[key]?.[LEGACY])
        || lock?.packages?.['node_modules/' + LEGACY] || existsSync(join(roots.projectRoot, 'node_modules', LEGACY))
        || ['', '.cmd', '.ps1'].some(ext => existsSync(join(roots.projectRoot, 'node_modules/.bin/pom-harness' + ext))))
      throw new Error('Review the mixed Harness installation. Run setup --dry-run from the verified target archive to migrate before repair.');
    prior = previousInstall(roots, manifest, lock);
    if (prior[0]?.name !== CURRENT) throw new Error('Review the active managed installation before repair.');
  }
  const current = manifest.scripts?.postinstall;
  return {prior, changeHook: managedHook(current) !== current};
}

/** The installed copy's preview of a repair or new environment: the adoption plan, nothing written. */
export function planInstalled({projectRoot, environment, mode, packageRoot = runningPackage}) {
  try {
    const roots = consumerRoots(projectRoot, packageRoot);
    checkSetupPaths(roots, false);
    const {changeHook} = repairPlan(roots, installedProject(packageRoot) === roots.projectRoot);
    const plan = adoptProject({projectRoot: resolve(projectRoot), installedRoot: packageRoot, environment, mode, dryRun: true});
    const changes = plan.changes.map(change => change.file);
    if (changeHook) changes.push('package.json');
    if (ignoredArchive(projectRoot) && appendLine(roots, '.gitignore', '!/.harness/vendor/*.tgz')) changes.push('.gitignore');
    if (appendLine(roots, '.gitattributes', VENDOR_RULE)) changes.push('.gitattributes');
    const assessment = runCheck({projectRoot, packageRoot, installed: packageRoot === runningPackage && installedProject(packageRoot) === roots.projectRoot});
    return {status: 'PLANNED', version: VERSION, changes: [...new Set(changes)], links: summarizeLinks(plan.links), reports: [...plan.reports, ...assessment.errors],
      health: assessment.health, utilities: assessment.utilities, readiness: assessment.features};
  } catch (error) {return {status: 'STOPPED', stops: error instanceof AdoptionConflict ? error.conflicts : [error.message]};}
}

/** Stage 2, in the installed copy: adopt, add the starter, wire teammates, download browsers, report. */
export function configureInstalled({projectRoot, run, environment, mode, skipBrowsers = false, starter = false, download, carried = {}, packageRoot = runningPackage}) {
  projectRoot = resolve(projectRoot);
  const roots = consumerRoots(projectRoot, packageRoot);
  const repair = !run && installedProject(packageRoot) === roots.projectRoot;
  try {checkSetupPaths(roots, starter);}
  catch (error) {
    if (!run) return {status: 'STOPPED', stops: [error.message]};
    return {status: 'FAILED', stops: [error.message], journal: run, recovery: ['Run setup --restore from the verified target archive.']};
  }
  let prior;
  if (!run) {
    try {
      ({prior} = repairPlan(roots, repair));
    } catch (error) {return {status: 'STOPPED', stops: [error.message]};}
  }
  const journal = run ? openJournal(roots, run) : startJournal(roots, {previousVersion: repair ? VERSION : null,
    previousPackage: repair ? CURRENT : undefined, prior, newVersion: VERSION});
  const recovery = ['Run setup --restore from the verified target archive before retrying setup.'];
  let adoption;
  try {
    managedHook(readJsonFile(join(projectRoot, 'package.json')).scripts?.postinstall, journal.record.previousPackage === LEGACY);
    adoption = adoptProject({projectRoot, installedRoot: packageRoot, environment, mode, journal});}
  catch (error) {return {status: 'FAILED', stops: error instanceof AdoptionConflict ? error.conflicts : [error.message], recovery, journal: journal.run};}
  try {
    const seeded = [];
    if (starter) {
      for (const [file, source] of [...STARTER_FILES.map(file => [file, join(packageRoot, 'examples', file)]), ['.env.example', join(packageRoot, '.env.example')], ['README.md', join(packageRoot, 'examples/README.runbook.md')]]) {
        if (existsSync(join(projectRoot, file))) continue;
        const target = setupPath(roots, file);
        journal.file(file, null, readFileSync(source)); mkdirSync(dirname(target), {recursive: true}); copyFileSync(source, target); journal.checkpoint(file); seeded.push(file);
      }
    }
    const changed = [...adoption.changes.map(change => change.file).filter(file => !machineLocal(file)), ...seeded];
    // Teammates: npm install restores the links through a guarded postinstall.
    const manifestPath = setupPath(roots, 'package.json'), manifestText = readFileSync(manifestPath, 'utf8'), manifest = JSON.parse(manifestText);
    const current = manifest.scripts?.postinstall;
    const hook = managedHook(current, journal.record.previousPackage === LEGACY);
    if (current !== hook) {
      manifest.scripts = {...manifest.scripts, postinstall: hook};
      const indent = manifestText.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '  ', eol = manifestText.includes('\r\n') ? '\r\n' : '\n';
      const next = (JSON.stringify(manifest, null, indent) + '\n').replaceAll('\n', eol);
      journal.file('package.json', Buffer.from(manifestText), next);
      writeFileSync(manifestPath, next); journal.checkpoint('package.json'); changed.push('package.json');
    }
    // The committed archive must stay tracked even under a broad *.tgz rule.
    const vendored = `.harness/vendor/itestflow-harness-${VERSION}.tgz`, notes = [];
    if (ignoredArchive(projectRoot)) {
      if (appendLine(roots, '.gitignore', '!/.harness/vendor/*.tgz', journal)) changed.push('.gitignore');
      if (git(projectRoot, 'check-ignore', '--no-index', '-q', vendored).status === 0) notes.push(`${vendored} is still git-ignored, probably because a rule ignores its folder; adjust .gitignore so it is committed.`);
    }
    if (appendLine(roots, '.gitattributes', VENDOR_RULE, journal)) changed.push('.gitattributes');
    // Only retire a previously verified same-name archive. Keep older identities and unrelated files.
    const old = journal.record.prior?.find(item => item.name === CURRENT);
    if (old && old.archive === `.harness/vendor/itestflow-harness-${old.version}.tgz` && old.archive !== vendored) journal.moved(old.archive, join(projectRoot, old.archive));
    for (const file of download ? [download, `${download}.sha256`] : []) if (existsSync(join(projectRoot, file))) journal.moved(file, join(projectRoot, file));
    const browsers = installBrowsers(projectRoot, roots, {skip: skipBrowsers || Boolean(process.env.CI), packageRoot, journal});
    const after = consumerCopies(projectRoot);
    const readiness = runCheck({projectRoot, packageRoot, copies: after, pending: journal.run, installed: packageRoot === runningPackage && installedProject(packageRoot) === roots.projectRoot});
    const preserved = Object.keys(carried.originals ?? {}).filter(path => after[path]?.raw === carried.originals[path]);
    const observed = (journal.record.files ?? []).filter(path => {
      const entry = journal.record.entries.find(item => item.kind === 'file' && item.path === path);
      return entry && (!entry.existed || sha256(journal.blob(entry)) !== sha256(join(projectRoot, path)));
    });
    const previousVersion = journal.record.previousVersion ?? undefined;
    // A pre-install detach and a stage-two create are one repair.
    const links = [...adoption.links, ...(journal.record.hookLinks ?? [])];
    for (const detached of journal.record.detached ?? []) {
      const index = links.findIndex(link => link.path === detached.path && link.kind === 'create');
      if (index >= 0) links[index] = detached;
      else if (detached.kind === 'remove') links.push(detached);
    }
    if (journal.record.migrating && !readiness.errors.length) journal.set({migrating: false});
    return {status: readiness.errors.length ? 'INCOMPLETE' : 'DONE', version: VERSION, previousVersion, previousPackage: journal.record.previousPackage, migration: journal.record.migration, journal: journal.run, changed: [...new Set([...observed, ...changed])],
      automatic: readiness.health?.status === 'healthy' && observed.length && (!previousVersion || previousVersion !== VERSION || journal.record.previousPackage !== CURRENT)
        ? ['Verified ' + CURRENT + ' ' + VERSION + ' and matching vendor archive'] : [],
      health: readiness.health, registration: readiness.registration, utilities: readiness.utilities, preserved,
      links: summarizeLinks(links), removedFolders: adoption.removedFolders, reports: [...adoption.reports, ...readiness.notes.filter(note => note.includes('docs/migration-v6.md'))], starter: starter ? seeded : undefined,
      browsers, readiness: readiness.features, errors: readiness.errors, notes: [...(carried.warnings ?? []), ...notes, ...readiness.notes.filter(note => !note.includes('docs/migration-v6.md')), ...(carried.kept?.length ? [`Kept your versions: ${carried.kept.join(', ')}.`] : [])],
      checksum: carried.checksum ?? false, upgradeActions: upgradeActions(previousVersion, VERSION, join(packageRoot, 'CHANGELOG.md')), next: nextSteps(starter)};
  } catch (error) {return {status: 'FAILED', stops: [error.message], recovery, journal: journal.run};}
}
const VENDOR_RULE = '/.harness/vendor/*.tgz binary';
function checkSetupPaths(roots, starter) {
  for (const file of ['package.json', '.harness/state/setup/browsers.json']) setupPath(roots, file);
  appendLine(roots, '.gitattributes', VENDOR_RULE); // Preflight only, no journal.
  const ignore = consumerPath(roots, '.gitignore');
  if (relative(ignore, join(roots.projectRoot, '.gitignore')) &&
      git(roots.projectRoot, 'check-ignore', '--no-index', '-q', `.harness/vendor/itestflow-harness-${VERSION}.tgz`).status === 0)
    appendLine(roots, '.gitignore', '!/.harness/vendor/*.tgz');
  if (starter) for (const file of [...STARTER_FILES, '.env.example', 'README.md'])
    if (!existsSync(join(roots.projectRoot, file))) setupPath(roots, file);
}
function ignoredArchive(root) {
  return git(root, 'rev-parse', '--is-inside-work-tree').status === 0 &&
    git(root, 'check-ignore', '--no-index', '-q', `.harness/vendor/itestflow-harness-${VERSION}.tgz`).status === 0;
}
function appendLine(roots, file, line, journal) {
  let path;
  try {path = consumerPath(roots, file);} catch {throw new Error('Review linked setup path ' + file + ' before retrying.');}
  const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return false;
  setupPath(roots, file);
  if (!journal) return true;
  const next = `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`;
  journal.file(file, existsSync(path) ? Buffer.from(text) : null, next);
  writeFileSync(path, next); journal.checkpoint(file); return true;
}
function summarizeLinks(links) {
  const count = kind => links.filter(link => link.kind === kind).length;
  return {created: count('create'), repaired: count('repair'), removed: count('remove')};
}
/** Downloads are warnings, never failures: a missing browser makes that feature unavailable. */
function installBrowsers(projectRoot, roots, {skip, packageRoot, journal}) {
  const status = {harness: 'skipped', project: 'skipped', at: new Date().toISOString()};
  if (!skip) {
    const run = script => spawnSync(process.execPath, [script, 'install', 'chromium'], {cwd: projectRoot, stdio: ['inherit', 2, 2], windowsHide: true}).status === 0 ? 'installed' : 'failed';
    try {status.harness = run(nativeCliInstallation(packageRoot).installer);} catch {status.harness = 'failed';}
    const projectCli = join(projectRoot, 'node_modules/@playwright/test/cli.js');
    status.project = existsSync(projectCli) ? run(projectCli) : 'not installed';
  }
  const file = setupPath(roots, '.harness/state/setup/browsers.json'); mkdirSync(dirname(file), {recursive: true});
  const previous = existsSync(file) ? readJsonFile(file) : {};
  // A skipped run keeps an earlier successful download on record.
  const next = JSON.stringify({...previous, ...Object.fromEntries(Object.entries(status).filter(([, value]) => value !== 'skipped'))}, null, 2) + '\n';
  journal.file('.harness/state/setup/browsers.json', existsSync(file) ? readFileSync(file) : null, next);
  writeFileSync(file, next);
  journal.checkpoint('.harness/state/setup/browsers.json');
  return status;
}
export {upgradeActions} from './assessment.mjs';
const nextSteps = starter => [
  'Review the changes (git diff) and commit them, including the archive under .harness/vendor.',
  'Use your existing user-level ChaosEngine Core installation, or follow the one-command install instructions: https://github.com/ShaftHQ/chaos-engine#one-command-install',
  'If the skills do not appear yet, run /reload-skills in Claude Code or restart Codex.',
  starter ? 'The starter has no tests yet; ask the AI to configure the harness with your project information and automate your first scenarios.' : 'Ask the AI to configure the harness with your project information.',
];

function managedPaths(roots, record) {
  const data = readJsonFile(record);
  if (data.version !== 1 || !Array.isArray(data.links) || !Array.isArray(data.files ?? [])
      || data.links.some(rel => !/^\.(agents|claude)\/skills\/[a-z][a-z0-9-]*$/.test(rel))
      || data.files?.some(file => !DISCOVERY_DIRS.some(dir => file === dir + '/ROOTS.md')))
    throw new Error('Review invalid .harness/links.json before changing links.');
  for (const dir of DISCOVERY_DIRS) if (relative(consumerPath(roots, dir), join(roots.projectRoot, dir)))
    throw new Error('Review linked discovery root ' + dir);
  return data;
}

// A linked pointer belongs to the consumer. Preserve it without following
// its target, and let the other host finish repair or unlink.
function pointerPath(roots, file, kept) {
  try {return setupPath(roots, file);}
  catch {kept.push(file); return undefined;}
}

/** Recreates the managed links and pointers after npm install, from the committed record only. */
export function restoreLinks(projectRoot = process.cwd(), packageRoot = runningPackage, configuring = false) {
  const roots = consumerRoots(projectRoot, packageRoot);
  if (installedProject(packageRoot) !== roots.projectRoot) return {skipped: 'not installed in this project'};
  const record = consumerPath(roots, LINKS_FILE);
  if (!existsSync(record)) return {skipped: 'setup has not run here'};
  const journal = configuring ? latestJournal(roots) : undefined;
  if (configuring && journal?.record.npmPhase !== 'ci') return {skipped: 'not in setup'};
  const {links = [], files = []} = managedPaths(roots, record), restored = [], problems = [];
  for (const rel of links) {
    const name = rel.split('/').pop(), source = join(packageRoot, '.agents/skills', name), path = join(roots.projectRoot, rel), entry = discoveryEntry(path);
    if (!existsSync(join(source, 'SKILL.md'))) continue; // A skill this version no longer ships; setup tidies it.
    if (entry.kind === 'link' && entry.live && realpathSync(path) === realpathSync(source)) continue;
    if (entry.kind === 'missing') {
      journal?.link(rel, null, source);
      createSkillLink(source, path); restored.push(rel);
    }
    else if (journal) continue; // Stage two handles replacements and pointers.
    else if (entry.kind === 'link' && harnessSkillTarget(entry, name, roots.projectRoot)) {removeSkillLink(path); createSkillLink(source, path); restored.push(rel);}
    else problems.push(rel);
  }
  if (journal) {
    journal.set({hookLinks: restored.map(path => ({kind: 'create', path}))});
    return {restored, problems};
  }
  for (const file of files) {
    const target = pointerPath(roots, file, problems);
    if (!target) continue;
    const expected = rootsPointer(roots, dirname(file));
    if (!existsSync(target) || (isPointer(readFileSync(target, 'utf8')) && readFileSync(target, 'utf8') !== expected)) {mkdirSync(dirname(target), {recursive: true}); writeFileSync(target, expected); restored.push(file);}
    else if (!isPointer(readFileSync(target, 'utf8'))) problems.push(file);
  }
  return {restored, problems};
}
/** Removes only verified harness links and pointer files, before a rollback or a checkout of the old layout. */
export function unlinkHarness(projectRoot, packageRoot = runningPackage) {
  const roots = consumerRoots(projectRoot, packageRoot), record = consumerPath(roots, LINKS_FILE), removed = [], kept = [];
  if (!existsSync(record)) return {removed, kept};
  const {links = [], files = []} = managedPaths(roots, record);
  for (const rel of links) {
    const path = join(roots.projectRoot, rel), entry = discoveryEntry(path);
    if (entry.kind === 'link' && harnessSkillTarget(entry, basename(rel), roots.projectRoot)) {removeSkillLink(path); removed.push(rel);}
    else if (entry.kind !== 'missing') kept.push(rel);
  }
  for (const file of files) {
    const target = pointerPath(roots, file, kept);
    if (!target) continue;
    if (existsSync(target) && isPointer(readFileSync(target, 'utf8'))) {rmSync(target); removed.push(file);}
  }
  return {removed, kept};
}
/** Undoes the most recent setup run from its journal. */
export function restoreLastRun(projectRoot, {npm = defaultNpm(projectRoot), packageRoot = runningPackage} = {}) {
  const roots = consumerRoots(projectRoot, packageRoot), journal = latestJournal(roots);
  if (!journal) return {status: 'STOPPED', stops: ['No setup run is recorded here.']};
  if (journal.record.restored) return {status: 'STOPPED', stops: [`The last setup run (${journal.run}) was already restored.`]};
  const {previousPackage, previousVersion, newVersion, prior = []} = journal.record;
  const details = {journal: journal.run, previousPackage, previousVersion, newVersion};
  const verify = () => {
    if (!prior.length && !previousPackage) return;
    const manifest = readJsonFile(join(projectRoot, 'package.json')), lock = readJsonFile(join(projectRoot, 'package-lock.json'));
    // A repair journal written before prior metadata was recorded still
    // needs the same package, executable and runtime checks.
    const previous = prior.length ? prior : previousInstall(roots, manifest, lock);
    if (!previous.some(item => item.name === previousPackage && item.version === previousVersion))
      throw new Error('Cannot verify the previous installation.');
    for (const item of previous) {
      const root = join(projectRoot, 'node_modules', item.name), pkg = readJsonFile(join(root, 'package.json'));
      const entry = lock.packages['node_modules/' + item.name];
      if (![CURRENT, LEGACY].includes(item.name) || pkg.name !== item.name || pkg.version !== item.version
          || entry.version !== item.version || entry.resolved !== manifest.devDependencies[item.name]
          || entry.integrity !== integrity(consumerPath(roots, item.archive))) throw new Error('Previous package or archive does not match the lock.');
      for (const dep of item.runtime ?? []) {
        const path = 'node_modules/' + dep;
        const metadata = readJsonFile(consumerPath(roots, path + '/package.json'));
        if (metadata.name !== dep || metadata.version !== lock.packages[path].version)
          throw new Error('Previous runner or reporting dependency is missing or changed: ' + dep);
      }
      if (item.name !== previousPackage) continue;
      const catalog = join(root, '.agents/skills');
      if (item.skills?.length || existsSync(catalog) || existsSync(join(projectRoot, LINKS_FILE))) {
        const record = managedPaths(roots, consumerPath(roots, LINKS_FILE));
        const skills = readdirSync(catalog).filter(name => existsSync(join(catalog, name, 'SKILL.md')));
        if (!skills.length || !record.links.length || item.skills?.some(name => !skills.includes(name))) throw new Error('Previous required skills are missing.');
        for (const dir of DISCOVERY_DIRS) for (const name of skills) {
          const rel = dir + '/' + name, link = discoveryEntry(join(projectRoot, rel));
          if (link.kind === 'directory' && !record.links.includes(rel)) continue; // Preserved team folder.
          if (!record.links.includes(rel) || !link.live || link.target !== join(catalog, name))
            throw new Error('Previous required skills are incomplete at ' + rel + '. Check .harness/links.json and run npm ci before retrying.');
        }
      }
      const bin = item.name === LEGACY ? 'pom-harness' : CURRENT;
      const cli = join(root, 'scripts/cli.mjs');
      const windows = process.platform === 'win32';
      const shim = join(projectRoot, 'node_modules/.bin', bin + (windows ? '.cmd' : ''));
      const failure = 'Previous CLI or check failed. Run npm ci and inspect ' + bin + ' check.';
      if (!existsSync(shim) || relative(realpathSync(cli), cli)) throw new Error(failure);
      if (windows) {
        const target = '%dp0%\\..\\' + item.name + '\\scripts\\cli.mjs';
        if (relative(realpathSync(shim), shim) || !readFileSync(shim, 'utf8').includes('"' + target + '" %*')) throw new Error(failure);
      } else if (relative(realpathSync(shim), cli)) throw new Error(failure);
      // Run only the fixed local command, never npx or a PATH fallback.
      const args = windows ? ['/d', '/c', 'node_modules\\.bin\\' + bin + '.cmd', 'check', '--json'] : ['check', '--json'];
      const result = spawnSync(windows ? process.env.ComSpec : shim, args, {cwd: projectRoot, encoding: 'utf8', windowsHide: true,
        env: {...process.env, npm_config_offline: 'true'}});
      if (result.status !== 0) throw new Error(failure);
      const report = JSON.parse(result.stdout);
      if (!report.features.some(feature => feature.name.startsWith('skills') && feature.status === 'ready')
          || report.errors.length) throw new Error('Previous required skills or configuration are not ready. Review ' + bin + ' check.');
    }
  };
  const reinstall = args => {
    // Old postinstall versions replace any dangling link in their record,
    // even a retired skill deliberately left outside the migration journal.
    if (previousPackage) {
      const record = setupPath(roots, LINKS_FILE);
      if (existsSync(record)) {
        const {links, files = []} = managedPaths(roots, record);
        for (const rel of links) {
          const entry = discoveryEntry(join(roots.projectRoot, rel));
          if (entry.kind === 'missing') continue;
          const expected = join(roots.projectRoot, 'node_modules', previousPackage, '.agents/skills', basename(rel));
          if (entry.kind !== 'link' || relative(expected, entry.target))
            throw new Error('Review ' + rel + ' before npm ci. Move the foreign entry aside or restore its previous managed target.');
        }
        for (const file of files) setupPath(roots, file);
      }
    }
    return npm(args);
  };
  try {
    // Restore the prior record, retaining only repairs needed by the same installed catalog.
    let registration;
    const entries = journal.record.entries, requiredRepairs = new Set();
    // Archive preflight verified the prior lock integrity and rejected different bytes at the target path.
    const reinstalling = entries.some(entry => entry.kind === 'node_modules');
    const sameArchive = reinstalling && previousVersion === newVersion && identicalArchive(prior, newVersion);
    if (previousPackage === CURRENT && (!reinstalling || sameArchive)) {
      const record = entries.find(entry => entry.kind === 'file' && entry.path === LINKS_FILE);
      const original = record ? (record.existed ? journal.blob(record) : null) : consumerPath(roots, LINKS_FILE);
      const data = original ? managedPaths(roots, original) : {version: 1, links: [], files: DISCOVERY_DIRS.map(dir => dir + '/ROOTS.md')};
      const missing = [];
      for (const name of prior[0]?.skills ?? []) for (const dir of DISCOVERY_DIRS) {
        if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Review invalid skill name in the setup journal.');
        const path = dir + '/' + name, expected = join(projectRoot, 'node_modules', CURRENT, '.agents/skills', name);
        const link = entries.find(entry => entry.kind === 'link' && entry.path === path);
        if (entries.some(entry => entry.kind === 'folder' && entry.path === path)) continue;
        // A failed npm ci may have removed the live catalog. Retry from the verified prior list.
        if (!sameArchive && !existsSync(join(expected, 'SKILL.md'))) continue;
        if (link?.target === expected) requiredRepairs.add(path);
        if (!record || data.links.includes(path)) continue;
        // A stopped adoption can have written the registration before journaling
        // a missing link. Leave its row available for npm ci on a recovery retry.
        const current = discoveryEntry(join(projectRoot, path));
        if (requiredRepairs.has(path) || current.target === expected || current.kind === 'missing') missing.push(path);
        else if (current.kind !== 'directory') throw new Error('Review foreign entry at ' + path + ' before retrying.');
      }
      if (missing.length) {
        const bytes = JSON.stringify({...data, links: [...data.links, ...missing]}, null, 2) + '\n';
        registration = {entry: record, bytes};
      }
    }
    return {status: 'RESTORED', ...details, ...restoreJournal(roots, journal, {npm: reinstall, verify, requiredRepairs, registration})};}
  catch (error) {return {status: 'FAILED', ...details, stops: [error.message],
    recovery: [...(journal.record.npmPhase === 'install' ? ['Interrupted npm install. Back up later edits, reconcile package.json and package-lock.json with their pre-run journal blobs, then retry.'] : []),
      'Keep .harness/state/setup/' + journal.run + '. Resolve the conflict and retry setup --restore from the verified target archive.']};}
}
