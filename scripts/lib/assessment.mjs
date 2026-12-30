import {readFileSync, readdirSync, statSync, existsSync, realpathSync, lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join, relative} from 'node:path';
import {packageRoot as runningPackage} from './consumer-paths.mjs';
import {nativeCliInstallation} from './browser/native-cli.mjs';
import {archiveManifest, integrity, sha256} from './archive.mjs';
import {within, realFuture} from './skill-roots.mjs';
import {DISCOVERY_DIRS, INSTRUCTION_BLOCK, rootsPointer, redirectText} from './adoption.mjs';

const name = 'itestflow-harness', location = 'node_modules/' + name;
const normalize = bytes => bytes.toString('utf8').replaceAll('\r\n', '\n');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const required = (root, file) => {
  const path = reviewPath(root, file);
  if (!path || !statSync(path).isFile()) throw new Error('Missing ' + file);
  return path;
};
const bounded = (root, file) => {
  const path = reviewPath(root, file);
  if (!path) return null;
  const info = statSync(path);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error('Cannot compare ' + file);
  return readFileSync(path);
};

// Only named starter files and versions, never consumer code or configuration evaluation.
export function starterEvidence() {
  const values = new Map();
  function collect(file, bytes) {
    if (STARTER_FILES.includes(file) && bytes.length <= 1024 * 1024) values.set(file, hash(normalize(bytes)));
    if (file === 'package-lock.json') {
      try {
        const lock = JSON.parse(bytes).packages;
        const direct = {...lock['']?.dependencies, ...lock['']?.devDependencies};
        for (const dep of STARTER_DEPENDENCIES) if (direct[dep] && lock['node_modules/' + dep]?.version)
          values.set(dep, lock['node_modules/' + dep].version);
      } catch { /* No version evidence. */ }
    }
  }
  return {values, collect};
}

export function consumerCopies(root) {
  const copies = {};
  for (const file of STARTER_FILES) {
    try {
      const bytes = bounded(root, file);
      if (bytes) copies[file] = {raw: hash(bytes), normalized: hash(normalize(bytes))};
    } catch {copies[file] = null;}
  }
  return copies;
}

// Compare direct declarations exactly as npm records them. Leave range
// resolution to npm and check the resulting installed version against its lock.
export function consumerDependency(root, manifest, lock, dep) {
  const direct = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
  const declared = direct.map(key => manifest[key]?.[dep]).filter(spec => spec !== undefined);
  const installedLock = lock?.packages?.['node_modules/' + dep]?.version;
  const mismatch = direct.some(key => manifest[key]?.[dep] !== lock?.packages?.['']?.[key]?.[dep]);
  if (mismatch) return {installedLock, issue: 'reconcile package.json and package-lock.json'};
  if (!declared.length) return {missing: true};
  if (declared.some(spec => /^\d+\.\d+\.\d+$/.test(spec) && installedLock && spec !== installedLock))
    return {installedLock, issue: 'reconcile exact pin and locked version'};
  try {
    const path = reviewPath(root, 'node_modules/' + dep + '/package.json');
    if (!path) return {installedLock, missing: true, issue: 'not installed, run npm ci'};
    const pkg = json(path);
    if (pkg.name === dep && installedLock && pkg.version === installedLock)
      return {installedLock, resolved: pkg.version};
  } catch { /* An unsafe or unreadable package is unverified. */ }
  return {installedLock, issue: 'verify the installed package against package-lock.json'};
}

export function mixedInstallation(root, manifest, lock) {
  const legacy = 'playwright-pom-harness';
  return [manifest, lock?.packages?.['']].some(item =>
    ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(key => item?.[key]?.[legacy] !== undefined))
    || Boolean(lock?.packages?.['node_modules/' + legacy]) || existsSync(join(root, 'node_modules', legacy))
    || ['', '.cmd', '.ps1'].some(ext => existsSync(join(root, 'node_modules/.bin/pom-harness' + ext)));
}

export function compareStarter(root, manifest, lock, target, prior, seeded = [], copies = consumerCopies(root)) {
  const known = file => copies[file] && [target.get(file), prior?.get(file)].includes(copies[file].normalized);
  // An isolated helper does not establish ownership of the rest of a framework.
  const applicable = seeded.length || STARTER_FILES.filter(file => file.startsWith('src/utils/') && known(file)).length >= 2;
  const items = [], totals = {};
  for (const file of [...STARTER_FILES, ...STARTER_DEPENDENCIES]) {
    const dep = !STARTER_FILES.includes(file), current = target.get(file), previous = prior?.get(file);
    const dependency = dep ? consumerDependency(root, manifest, lock, file) : undefined;
    const actual = dep ? dependency.resolved : copies[file]?.normalized;
    const missing = dep ? dependency.missing : !Object.hasOwn(copies, file);
    let outcome = 'unknown/insufficient evidence';
    if (!applicable && !known(file) && copies[file] !== null) outcome = 'unrelated framework';
    else if (current && actual === current) outcome = 'current match';
    else if (current && previous && actual === previous) outcome = 'verified prior match';
    else if (current && actual) outcome = 'customized/different';
    else if (missing && seeded.includes(file)) outcome = 'previously required but missing';
    else if (missing && !dep && prior?.get('playwright.config.ts') && !previous && current) outcome = 'newly available';
    items.push({path: dep ? 'package.json#' + file : file, outcome, ...(dep ? {current, previous, ...dependency} : {})});
    totals[outcome] = (totals[outcome] ?? 0) + 1;
  }
  return {items, totals};
}

// A receipt is only an index. Validate the previous lock snapshot and archive,
// and bind the completed run to the active target bytes. Never open a writable journal.
export function history(root, target, pending) {
  const base = '.harness/state/setup', result = {seeded: []};
  let runs, expected = {name, ...target};
  try {
    const path = reviewPath(root, base);
    runs = path ? readdirSync(path).filter(run => /^[0-9TZ-]+-[a-f0-9]{8}$/.test(run)).sort().reverse() : [];
  } catch {return result;}
  for (const run of runs) {
    try {
      const dir = base + '/' + run;
      const journal = json(required(root, dir + '/journal.json'));
      if (journal.run !== run || journal.version !== 1 || journal.restored || journal.npmPhase) continue;
      const active = pending === run;
      if (!journal.starter && journal.previousPackage === name && journal.previousVersion === journal.newVersion) continue;
      if (!active && !reviewPath(root, dir + '/result.json')) continue;
      const receipt = active ? undefined : json(required(root, dir + '/result.json'));
      if (!active && (receipt.status !== 'DONE' || receipt.journal !== run || receipt.version !== journal.newVersion)) continue;
      if (journal.newVersion !== expected.version) continue;
      // Prefer an exact archive digest. Legacy starter journals predate
      // checkpoints, so require the verified predecessor, vendor and lock
      // entries and a completed receipt corroborating the seeded paths.
      if (!active) {
        if (receipt.health?.integrity) {
          if (receipt.health.integrity !== expected.integrity || receipt.health.name && receipt.health.name !== expected.name) continue;
        } else {
          const vendor = '.harness/vendor/' + expected.name + '-' + expected.version + '.tgz';
          const entry = journal.entries.find(e => e.kind === 'file' && e.path === vendor);
          if (!entry) continue;
          if (entry.after) {
            if (entry.after !== sha256(expected.archive ?? required(root, vendor))) continue;
          } else if (expected.name !== 'playwright-pom-harness' || !journal.starter || !Array.isArray(receipt.starter) ||
              !journal.entries.some(e => e.path === 'package-lock.json' && e.kind === 'file')) continue;
        }
      }
      if (journal.starter) {
        const seeded = journal.entries.filter(e => e.kind === 'file' && !e.existed && STARTER_FILES.includes(e.path)
          && expected.values?.has(e.path) && (active || receipt.starter?.includes(e.path))).map(e => e.path);
        if (!seeded.length) continue;
        result.seeded = [...seeded, ...STARTER_DEPENDENCIES.filter(dep => expected.values?.has(dep))];
        break;
      }
      const old = journal.prior?.[0];
      if (!old || ![name, 'playwright-pom-harness'].includes(old.name) || !/^\d+\.\d+\.\d+$/.test(old.version)
          || old.version !== journal.previousVersion || old.name !== journal.previousPackage
          || (old.name === expected.name && compare(old.version, expected.version) >= 0)
          || old.archive !== '.harness/vendor/' + old.name + '-' + old.version + '.tgz') continue;
      const backup = entry => {
        if (!/^\d+$/.test(entry?.blob)) throw new Error('Missing snapshot');
        return required(root, dir + '/blobs/' + entry.blob);
      };
      const before = file => json(backup(journal.entries.find(e => e.kind === 'file' && e.path === file)));
      const lock = before('package-lock.json').packages, entry = lock['node_modules/' + old.name];
      const moved = journal.entries.find(e => e.kind === 'moved' && e.path === old.archive);
      const archive = moved ? backup(moved) : required(root, old.archive);
      if (entry.version !== old.version || entry.resolved !== 'file:' + old.archive || entry.integrity !== integrity(archive)
          || lock[''].devDependencies?.[old.name] !== entry.resolved || before('package.json').devDependencies?.[old.name] !== entry.resolved) continue;
      const evidence = starterEvidence(), pkg = archiveManifest(archive, undefined, evidence.collect);
      if (pkg.name !== old.name || pkg.version !== old.version) continue;
      if (!result.previous) {
        result.previous = {name: old.name, version: old.version, run};
        result.values = evidence.values;
      }
      expected = {name: old.name, version: old.version, integrity: entry.integrity, archive, values: evidence.values};
    } catch { /* A damaged or unrelated record cannot mask an earlier valid run. */ }
  }
  return result;
}

export function installation(roots, manifest, lock, archive, errors, pending, copies) {
  const {projectRoot: root, packageRoot: pkg} = roots;
  const skills = new Set(), starter = starterEvidence(), target = {name};
  let native, pluginReady = false;
  const entry = lock?.packages?.[location], spec = manifest.devDependencies?.[name];
  try {
    if (!archive) throw new Error();
    const file = required(root, archive), installed = json(required(root, location + '/package.json'));
    if (relative(join(root, location), pkg) || installed.name !== name || installed.bin?.[name] !== 'scripts/cli.mjs' || !/^\d+\.\d+\.\d+$/.test(installed.version)
        || archive !== '.harness/vendor/' + name + '-' + installed.version + '.tgz' || spec !== 'file:' + archive
        || entry?.version !== installed.version || entry.resolved !== spec || lock.packages['']?.devDependencies?.[name] !== spec
        || [manifest, lock.packages['']].some(item => ['dependencies', 'optionalDependencies', 'peerDependencies'].some(key => item[key]?.[name]))
        || !entry.integrity || entry.integrity !== integrity(file)) throw new Error();
    if (mixedInstallation(root, manifest, lock)) errors.push('Mixed Harness installation. Review legacy dependencies and binaries before repair.');
    const packed = archiveManifest(file, skills, starter.collect);
    if (packed.name !== name || packed.version !== installed.version || !skills.size
        || normalize(readFileSync(required(pkg, 'VERSION'))).trim() !== installed.version) throw new Error();
    Object.assign(target, {version: packed.version, integrity: entry.integrity});
    const resolver = createRequire(join(pkg, 'package.json'));
    for (const [dep, version] of Object.entries(packed.dependencies ?? {})) {
      try {
        if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(dep) || installed.dependencies?.[dep] !== version) throw new Error();
        const local = 'node_modules/' + dep, nested = location + '/' + local;
        const path = reviewPath(root, nested + '/package.json') ? nested : local;
        const actual = json(required(root, path + '/package.json'));
        if (actual.name !== dep || actual.version !== version || lock.packages[path]?.version !== version) throw new Error();
        if (dep === '@playwright/cli') {
          const resolved = nativeCliInstallation(pkg);
          if (actual.bin?.['playwright-cli'] !== 'playwright-cli.js' ||
              relative(resolved.executable, required(root, path + '/playwright-cli.js'))) throw new Error();
          native = resolved;
        } else if (!within(join(root, path), realpathSync(resolver.resolve(dep)))) throw new Error();
      } catch {errors.push('Harness runtime cannot resolve ' + dep + ' ' + version + ' from its installation. Run npm ci.');}
    }
    try {
      const plugin = json(required(pkg, '.claude-plugin/plugin.json'));
      pluginReady = plugin.name === name && plugin.version === packed.version &&
        Array.isArray(plugin.skills) && plugin.skills.length === 1 && plugin.skills[0] === './.agents/skills/';
    } catch { /* Missing or invalid plugin metadata. */ }
    if (!pluginReady) errors.push('Invalid installed .claude-plugin/plugin.json. Restore the canonical skill catalog with npm ci.');
    for (const file of ['scripts/cli.mjs', 'scripts/postinstall.mjs', 'scripts/managed-digests.json',
      'scripts/legacy-skill-hashes.json', 'scripts/redirect-skill-hashes.json', 'CHANGELOG.md', '.agents/skills/ROOTS.md']) {
      try {required(pkg, file);} catch {errors.push('Missing installed ' + file + '. Run npm ci.');}
    }
  } catch {
    errors.push('Verify the installed itestflow-harness, package.json, package-lock.json and matching vendor archive. Restore matching files and run npm ci.');
    skills.clear(); starter.values.clear();
  }
  copies ??= consumerCopies(root);
  const prior = target.integrity && !errors.length ? history(root, {...target, values: starter.values}, pending) : {};
  const utilities = compareStarter(root, manifest, lock, starter.values, prior.values, prior.seeded, copies);
  // Only the verified starter reporter establishes these direct imports.
  const reporter = 'src/utils/AllureReport.ts';
  let missingReporterFiles = [];
  if (!copies[reporter]) missingReporterFiles.push(reporter);
  else if (copies[reporter].normalized === starter.values.get(reporter)) {
    missingReporterFiles = ['src/utils/Evidence.ts', 'src/utils/Logger.ts', 'src/config/reporting.ts'].filter(path => !copies[path]);
  }
  return {target, skills, prior, utilities, pluginReady, native, missingReporterFiles};
}

export function instructions(roots) {
  const issues = [];
  for (const file of ['AGENTS.md', 'CLAUDE.md', ...DISCOVERY_DIRS.map(dir => dir + '/ROOTS.md')]) {
    try {
      const text = normalize(bounded(roots.projectRoot, file));
      if (file.includes('/')) {
        if (text !== rootsPointer(roots, file.slice(0, -9))) throw new Error();
        required(roots.packageRoot, '.agents/skills/ROOTS.md');
      } else if (!text.includes(INSTRUCTION_BLOCK) || text.split('<!-- playwright-pom-harness -->').length !== 2 ||
          text.split('<!-- /playwright-pom-harness -->').length !== 2) throw new Error();
    } catch {issues.push(file);}
  }
  return issues;
}

export function missingRegistrations(roots, skills, links) {
  const missing = [], exceptions = [], unexpected = [];
  try {
    const catalog = reviewPath(roots.packageRoot, '.agents/skills');
    for (const item of readdirSync(catalog, {withFileTypes: true})) {
      if (skills.has(item.name)) continue;
      if (item.isSymbolicLink() || item.isDirectory() && reviewPath(catalog, item.name + '/SKILL.md')) unexpected.push(item.name);
    }
  } catch {unexpected.push('unreadable catalog');}
  for (const skill of skills) for (const dir of DISCOVERY_DIRS) {
    const rel = dir + '/' + skill;
    try {
      required(roots.packageRoot, '.agents/skills/' + skill + '/SKILL.md');
      if (links.includes(rel)) continue;
      if (dir === '.claude/skills') {
        const path = rel + '/SKILL.md', bytes = bounded(roots.projectRoot, path);
        if (bytes && (normalize(bytes) === redirectText(path) ||
            json(required(roots.packageRoot, 'scripts/redirect-skill-hashes.json'))[path]?.includes(hash(normalize(bytes))))) {
          exceptions.push(rel);
          continue;
        }
      }
    } catch { /* Missing, linked or uninspectable. */ }
    missing.push(rel);
  }
  return {missing, exceptions, unexpected};
}


// The minimal starter: run configuration and the technical utils, no demo pages or tests.
export const STARTER_FILES = ['playwright.config.ts', 'global-setup.ts', 'allurerc.json', 'tsconfig.json',
  'src/config/applications.ts', 'src/config/databases.ts', 'src/config/logging.ts', 'src/config/reporting.ts', 'src/config/targets.ts', 'src/config/timeouts.ts',
  'src/utils/AllureReport.ts', 'src/utils/ApiActions.ts', 'src/utils/DbActions.ts', 'src/utils/Expects.ts',
  'src/utils/Evidence.ts', 'src/utils/Logger.ts', 'src/utils/UiActions.ts', 'src/utils/UiScreenshot.ts', 'src/utils/ScreenshotImage.ts', 'src/utils/ScreenshotReporter.ts'];
export const STARTER_DEPENDENCIES = ['@playwright/test', 'playwright', '@types/node', 'typescript', 'dotenv', 'allure', 'allure-playwright',
  '@napi-rs/canvas', 'pngjs', '@types/pngjs', 'allure-js-commons', 'playwright-ctrf-json-reporter', 'mssql', '@types/mssql'];
const compare = (left, right) => {const a = left.split(/[.-]/).map(Number), b = right.split(/[.-]/).map(Number); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0;};
/** The CHANGELOG "### Upgrade actions" of every version after the previous one, up to this one. A run without a previous version has none. */
export function upgradeActions(previousVersion, version, changelog = join(runningPackage, 'CHANGELOG.md')) {
  if (!previousVersion || !existsSync(changelog)) return [];
  const actions = [];let current, inActions = false;
  for (const line of readFileSync(changelog, 'utf8').split(/\r?\n/)) {
    const heading = line.match(/^## (\d+\.\d+\.\d+)\b/);
    if (heading) {current = heading[1]; inActions = false; continue;}
    if (/^## /.test(line)) {current = undefined; inActions = false; continue;}
    if (/^### /.test(line)) {inActions = /^### Upgrade actions\s*$/.test(line); continue;}
    if (inActions && current && /^- /.test(line) && compare(current, version) <= 0 && compare(current, previousVersion) > 0) actions.push(`${current}: ${line.slice(2)}`);
  }
  const seen = new Set();
  return actions.filter(action => {
    const text = action.slice(action.indexOf(': ') + 2);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}
// Resolve the known files one component at a time. Never list an external
// workflows directory or follow a replacement junction, including across drives.
export function reviewPath(root, file) {
  let path = root;
  for (const part of file.split('/')) {
    path = join(path, part);
    if (!within(root, path)) throw new Error('Outside project');
    const info = lstatSync(path, {throwIfNoEntry: false});
    if (!info) {realFuture(path); return undefined;}
    if (info.isSymbolicLink() || !within(root, realpathSync(path))) throw new Error('Linked path');
  }
  return path;
}
