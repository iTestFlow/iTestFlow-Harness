import {existsSync, lstatSync, statSync, readFileSync, readdirSync, appendFileSync, realpathSync} from 'node:fs';
import {join, relative} from 'node:path';
import {spawnSync} from 'node:child_process';
import {consumerRoots, consumerPath} from './consumer-paths.mjs';
import {consumerDependency, installation, instructions, missingRegistrations, reviewPath, upgradeActions} from './assessment.mjs';
import {discoveryEntry} from './skill-roots.mjs';
import {managedHook, LINKS_FILE} from './adoption.mjs';
import {readJson, validateConfiguration} from './project-config.mjs';
import {consumerEnvironment} from './consumer-env.mjs';
import {loadAdoConfiguration, workItemUrlTemplate} from './integrations/config.mjs';
import {loadJiraConfiguration} from './integrations/jira-config.mjs';
import {selectTracker} from './integrations/selection.mjs';
import {allureLinkTemplates, requiresAllureReporter} from './convention-source.mjs';
import {nativeCliInstallation} from './browser/native-cli.mjs';
import {integrity} from './archive.mjs';
import {GENERATION_PLAYWRIGHT, resolveRunner} from './generation/runner-version.mjs';

export const READY = 'ready', UNAVAILABLE = 'unavailable', WAITING = 'waiting for project data', OPTIONAL = 'not configured';
const ALLURE = {allure: '3.34.1', 'allure-playwright': '3.13.0', 'allure-js-commons': '3.13.0'};
// Type declarations follow the project's own @types/node; their versions never change runtime behaviour.
const TYPES_ONLY = name => name.startsWith('@types/') || name === 'undici-types';
export function runnerReadiness(projectRoot, lookup) {
  const runner = ['@playwright/test', 'playwright'].map(lookup);
  try {
    const {versions} = resolveRunner(projectRoot);
    if (versions.every(version => version === GENERATION_PLAYWRIGHT) && runner.every(item => !item.issue)) return {status: READY};
  } catch {
    if (runner.every(item => item.resolved === GENERATION_PLAYWRIGHT))
      return {status: UNAVAILABLE, detail: 'Cannot resolve Playwright packages or playwright/cli.js. Run npm ci.'};
  }
  const found = runner.map(item => item.resolved ?? (item.issue ? (item.installedLock ? 'locked ' + item.installedLock + ', ' : '') + item.issue : 'none'));
  return {status: UNAVAILABLE, detail: 'needs @playwright/test and playwright ' + GENERATION_PLAYWRIGHT + '; found ' + found.join(' and ')};
}

const git = (cwd, ...args) => spawnSync('git', args, {cwd, encoding: 'utf8', windowsHide: true});

export function migrationNotes(projectRoot, manifest, pipelines = new Map()) {
  const notes = [], workflows = '.github/workflows', files = ['azure-pipelines.yml'];
  const manual = file => notes.push('Review ' + file + ' manually with docs/migration-v6.md.');
  try {
    const directory = reviewPath(projectRoot, workflows);
    if (directory) for (const name of readdirSync(directory)) if (/\.ya?ml$/.test(name)) files.push(workflows + '/' + name);
  } catch {manual(workflows);}
  for (const [key, value] of Object.entries(manifest.scripts ?? {})) {
    if (/\bpom-harness\b/.test(value) && !value.includes("import('playwright-pom-harness/scripts/postinstall.mjs')"))
      notes.push('Review legacy command in package.json scripts.' + key + ' with docs/migration-v6.md.');
  }
  for (const file of ['src/utils/AllureReport.ts', '.claude/settings.json', '.claude/settings.local.json', ...files]) {
    let text;
    try {
      const path = reviewPath(projectRoot, file);
      if (!path) continue;
      const info = statSync(path);
      if (!info.isFile() || info.size > 1024 * 1024) {manual(file); continue;}
      text = readFileSync(path, 'utf8');
    } catch {manual(file); continue;}
    if (files.includes(file)) pipelines.set(file, text);
    // Ignore examples and comments. Keep literal legacy module specifiers for the import checks.
    const reporter = file.endsWith('AllureReport.ts') ? text.replace(
      /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/g,
      token => token.startsWith('/') ? ' ' : /^['"]playwright-pom-harness(?:\/|['"])/.test(token) ? "'playwright-pom-harness'" : 'literal') : '';
    if (/(?:\bfrom\s*|(?:^|;)\s*import\s*|\b(?:import|require(?:\.resolve)?)\s*\(\s*)['"]playwright-pom-harness(?:\/|['"])/m.test(reporter)
        || /\bcaptureAllureResults\s*\(\s*[\w$.]+(?:\(\s*\))?\s*,\s*[\w$.]+(?:\(\s*\))?\s*,\s*[\w$.]+(?:\s*\?\?\s*[\w$.]+)?\s*,?\s*\)/.test(reporter))
      notes.push(file + ': import-only migration cannot verify attempts. Review AllureReport, Evidence, Logger, config, dependencies and CI delivery together in docs/migration-v6.md.');
    else if (/\bcaptureAllureResults\s*\(/.test(reporter) && !/\bcaptureAllureResults\s*\([^,()]+,[^,()]+,[^,()]+,\s*[\w$.]+\s*,?\s*\)/.test(reporter)) manual(file);
    else if (/\bpom-harness\b/.test(text)) notes.push('Review legacy Harness reference in ' + file + ' with docs/migration-v6.md.');
  }
  return notes;
}

/** Per-feature readiness. Secret values are never printed or persisted; only names are reported.
 * Errors (exit 1) are reserved for a broken installation or invalid configuration, so a CI run
 * without secrets still passes; missing data and optional features are reported, not failed.
 */
export function runCheck(options) {
  try {return assess(options);}
  catch (error) {
    return {health: {status: 'broken'}, features: [], errors: [error instanceof SyntaxError ? 'Invalid JSON. Review package.json, package-lock.json and project configuration.' : error.message], notes: [], envKeysAdded: []};
  }
}

function assess({projectRoot, packageRoot, addEnvKeys = false, reassess = false, pending, copies, installed = !relative(join(projectRoot, 'node_modules/itestflow-harness'), packageRoot)}) {
  const roots = consumerRoots(projectRoot, packageRoot), features = [], errors = [], notes = [];
  const feature = (name, status, detail) => features.push({name, status, ...(detail ? {detail} : {})});
  const read = file => {
    const path = reviewPath(projectRoot, file);
    if (!path) return;
    try {
      const data = readJson(path);
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch { /* Report the path, never JSON contents. */ }
    throw new Error('Invalid ' + file + '. Restore valid JSON and run check again.');
  };
  const manifest = read('package.json') ?? {}, lock = read('package-lock.json');
  const spec = manifest.devDependencies?.['itestflow-harness'] ?? manifest.dependencies?.['itestflow-harness'];
  const archive = typeof spec === 'string' && /^file:\.harness\/vendor\/[\w.-]+\.tgz$/.test(spec) ? spec.slice(5) : undefined;
  const evidence = installed ? installation(roots, manifest, lock, archive, errors, pending, copies) : undefined;
  let registration;
  if (installed) {
    const issues = instructions(roots);
    feature('managed instructions', issues.length ? UNAVAILABLE : READY, issues.length ? 'Review missing or edited ' + issues.join(', ') + ' before setup' : undefined);
    const missing = evidence.utilities.items.filter(item => item.outcome === 'previously required but missing');
    if (missing.length) feature('starter files', UNAVAILABLE, 'Review missing starter files before restoring from version control');
    try {
      const current = manifest.scripts?.postinstall;
      if (managedHook(current) !== current) notes.push('Review the missing managed postinstall segment. Run setup --dry-run before repair.');
    } catch (error) {notes.push(error.message);}
  }

  // Skills: validate declared managed links; setup can intentionally retain legacy folders.
  const linksFile = reviewPath(projectRoot, LINKS_FILE);
  if (!linksFile) {
    feature('skills (Claude and Codex)', UNAVAILABLE, 'setup has not run in this project');
    if (installed) registration = missingRegistrations(roots, evidence.skills, []);
  }
  else {
    let links;
    try {
      const record = readJson(linksFile);
      // Keep the version-1 contract used by adoption, including partial manifests.
      if (record?.version !== 1 || !Array.isArray(record.links) || record.links.some(path => typeof path !== 'string' || !/^\.(?:agents|claude)\/skills\/[a-z][a-z0-9-]*$/.test(path))) throw new Error();
      links = record.links;
    } catch {
      errors.push(`${LINKS_FILE} is invalid; review the harness link record and run setup.`);
      feature('skills (Claude and Codex)', UNAVAILABLE, 'invalid harness link record; run setup');
    }
    if (links) {
      const broken = links.filter(rel => {
        try {
          reviewPath(projectRoot, rel.slice(0, rel.lastIndexOf('/')));
          const entry = discoveryEntry(join(projectRoot, rel)), skill = join(packageRoot, '.agents/skills', rel.split('/').pop());
          // relative compares resolved paths with the platform's casing rules.
          return entry.kind !== 'link' || !entry.live || !existsSync(join(skill, 'SKILL.md')) || relative(realpathSync(skill), realpathSync(entry.target)) !== '';
        } catch {return true;}
      });
      if (installed) {
        registration = missingRegistrations(roots, evidence.skills, links);
        registration.broken = broken.slice();
        for (const path of registration.missing) if (!broken.includes(path)) broken.push(path);
        if (!evidence.pluginReady) broken.push('.claude-plugin/plugin.json');
        broken.push(...registration.unexpected);
        if (!evidence.skills.size || new Set(links).size !== links.length || links.some(path => !evidence.skills.has(path.split('/').pop())))
          broken.push(LINKS_FILE);
        if (registration.exceptions.length) notes.push('Retained legacy redirects: ' + registration.exceptions.join(', '));
      }
      feature('skills (Claude and Codex)', broken.length ? UNAVAILABLE : READY, installed && (!evidence.pluginReady || registration.unexpected.length) ? 'Review installed plugin and skill catalog. Run npm ci.' : broken.length ? `${broken.length} links missing or broken; run setup` : undefined);
    }
  }

  // The committed archive: present, matching the lockfile, tracked so teammates and CI can install it.
  if (!archive) notes.push('The project does not install the harness from .harness/vendor; run setup from the release archive.');
  else {
    const absolute = reviewPath(projectRoot, archive), entry = lock?.packages?.['node_modules/itestflow-harness'];
    if (!existsSync(absolute)) errors.push(`${archive} is missing; teammates and CI cannot install the harness.`);
    else if (!installed && entry?.integrity && entry.integrity !== integrity(absolute)) errors.push(`${archive} differs from the integrity recorded in package-lock.json.`);
    else if (git(projectRoot, 'rev-parse', '--is-inside-work-tree').status === 0) {
      if (git(projectRoot, 'check-ignore', '--no-index', '-q', archive).status === 0) errors.push(`${archive} is git-ignored; teammates and CI cannot install the harness. In .gitignore, replace ignored parent directories (such as .harness/) with selective local-state rules; a file exception cannot reopen an ignored parent. If only *.tgz matches, add "!/${archive}".`);
      else if (git(projectRoot, 'ls-files', '--error-unmatch', archive).status !== 0) notes.push(`${archive} is not committed yet; commit it with the other setup changes.`);
    }
  }

  // Browser exploration: the pinned native CLI and the browser setup downloaded on this machine.
  try {
    if (installed ? !evidence.native : !nativeCliInstallation(packageRoot)) throw new Error();
    const status = existsSync(consumerPath(roots, '.harness/state/setup/browsers.json')) ? readJson(consumerPath(roots, '.harness/state/setup/browsers.json')).harness : undefined;
    feature('browser exploration', status === 'installed' ? READY : UNAVAILABLE, status === 'installed' ? undefined : `browser not downloaded on this machine (${status ?? 'not attempted'}); run setup`);
  } catch {feature('browser exploration', UNAVAILABLE, 'the pinned native CLI is not installed; run npm ci');}

  // Generation verification needs the exact Playwright Test the adapter was validated with.
  const lookup = dep => evidence?.utilities.items.find(item => item.path === 'package.json#' + dep)
    ?? consumerDependency(projectRoot, manifest, lock, dep);
  const runner = runnerReadiness(projectRoot, lookup);
  feature('generation verification', runner.status, runner.detail);
  const allure = Object.entries(ALLURE).map(([name, version]) => [name, version, lookup(name)]);
  if (allure.every(([, , item]) => item.missing && !item.issue)) feature('Allure reporting', OPTIONAL, 'Allure packages are not configured');
  else {
    const wrong = allure.filter(([, version, item]) => item.resolved !== version);
    feature('Allure reporting', wrong.length ? UNAVAILABLE : READY, wrong.length ? wrong.map(([name, version, item]) =>
      name + ' ' + (item.resolved ?? item.issue ?? 'missing') + ' (needs ' + version + ')').join(', ') : undefined);
  }

  // Targets and credentials: configuration validated, secret names looked up, values never shown.
  const environment = consumerEnvironment(roots), missing = new Set(), malformed = [];
  const present = name => typeof environment[name] === 'string' && environment[name] !== '';
  const projectFile = consumerPath(roots, '.harness/project.json'), targetsFile = consumerPath(roots, '.harness/targets.json');
  if (!existsSync(projectFile)) feature('API and database targets', WAITING, 'no environment configured yet');
  else {
    try {
      const {project, targets} = validateConfiguration(readJson(projectFile), existsSync(targetsFile) ? readJson(targetsFile) : {api: {}, databases: {}});
      const selected = project.environments[project.defaultEnvironment];
      for (const id of selected.apiTargets) {const ref = targets.api[id].credentialRef; if (ref && !present(ref.slice(4))) missing.add(ref.slice(4));}
      for (const id of selected.databaseTargets) {
        const name = targets.databases[id].connectionRef.slice(4);
        if (!present(name)) missing.add(name);
        else {try {const value = JSON.parse(environment[name]); if (typeof value?.user !== 'string' || typeof value?.password !== 'string') malformed.push(name);} catch {malformed.push(name);}}
      }
      if (!selected.apiTargets.length && !selected.databaseTargets.length && !(selected.browserTargets ?? []).length) feature('API and database targets', WAITING, `environment ${project.defaultEnvironment} has no targets yet`);
      else if (missing.size || malformed.length) feature('API and database targets', WAITING, [missing.size && `missing secrets: ${[...missing].join(', ')}`, malformed.length && `not {"user","password"} JSON: ${malformed.join(', ')}`].filter(Boolean).join('; '));
      else feature('API and database targets', READY);
      const families = [['API', selected.apiTargets.length], ['DB', selected.databaseTargets.length], ['browser', (selected.browserTargets ?? []).length]].map(([family, count]) => `${family}: ${count ? 'configured' : 'not configured'}`);
      feature('manual test execution', OPTIONAL, `${families.join('; ')}. execute next checks only the selected scenario's targets and secret references.`);
    } catch (error) {errors.push(`.harness configuration is invalid: ${error.message}`);}
  }
  const integrationsFile = consumerPath(roots, '.harness/integrations.json');
  const hasIntegrations = existsSync(integrationsFile), inspectReporter = installed && evidence.missingReporterFiles.length > 0;
  let missingReporter = false, templates = {state: 'NONE'};
  if (hasIntegrations || inspectReporter) {
    try {
      for (const extension of ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs']) {
        const config = reviewPath(projectRoot, 'playwright.config.' + extension);
        if (!config) continue;
        if (!statSync(config).isFile() || statSync(config).size > 1024 * 1024) throw new Error();
        const text = readFileSync(config, 'utf8');
        if (inspectReporter) missingReporter = requiresAllureReporter(text);
        if (hasIntegrations) templates = allureLinkTemplates(text);
        break;
      }
    } catch {templates = {state: 'UNREADABLE'};}
  }
  if (!hasIntegrations) feature('Azure DevOps', OPTIONAL);
  else {
    try {
      const integrations = readJson(integrationsFile), selected = selectTracker(roots), configured = {};
      if (integrations.ado) {
        const {configuration} = loadAdoConfiguration(roots); configured.ado = configuration;
        if (present(configuration.credentialRef)) feature('Azure DevOps', READY);
        else {missing.add(configuration.credentialRef); feature('Azure DevOps', WAITING, `missing secret: ${configuration.credentialRef}`);}
      } else feature('Azure DevOps', OPTIONAL);
      if (integrations.jira) {
        const {configuration} = loadJiraConfiguration(roots); configured.jira = configuration;
        const absent = [configuration.emailRef, configuration.credentialRef].filter(name => !present(name)); absent.forEach(name => missing.add(name));
        feature('Jira', absent.length ? WAITING : READY, absent.length ? `missing secrets: ${absent.join(', ')}` : 'Configured; live permissions are checked before use.');
        const plugin = configuration.testManagement, references = plugin.provider === 'xray' ? [plugin.clientIdRef, plugin.clientSecretRef] : plugin.provider === 'zephyr-scale' ? [plugin.credentialRef] : [];
        const absentPlugin = references.filter(name => !present(name)); absentPlugin.forEach(name => missing.add(name));
        feature('Jira test management', plugin.provider === 'none' ? OPTIONAL : absentPlugin.length ? WAITING : READY,
          plugin.provider === 'none' ? 'Local cases, execution history and reports.' : absentPlugin.length ? `missing secrets: ${absentPlugin.join(', ')}` : plugin.provider);
      }
      const configuration = configured[selected], expected = selected === 'jira' ? `${configuration.siteUrl}/browse/%s` : workItemUrlTemplate(configuration.organizationUrl, configuration.project);
      const jiraMode = selected === 'jira' ? configuration.testManagement.provider : null;
      if (templates.state === 'CONFIGURED') feature('Work-item links', READY,
        Object.values(templates.links).every(template => template.urlTemplate === expected) ? 'literal reporter templates configured' : 'customized literal reporter templates configured');
      else if (templates.state === 'UNREADABLE') feature('Work-item links', 'unresolved', 'Review the selected Playwright config manually.');
      else if (templates.state === 'UNRESOLVED') feature('Work-item links', 'unresolved', 'Dynamic reporter templates are preserved; scoped capture cannot copy them and uses raw IDs.');
      else feature('Work-item links', WAITING, jiraMode === 'zephyr-scale'
        ? `Configure reporter links.issue with ${expected}. For tests, preserve each native Zephyr case URL using allure.link; do not use Jira issue URLs for Zephyr case keys.`
        : jiraMode === 'none'
          ? `Configure reporter links.issue with ${expected}. Local tests use stable allure.testCaseId values; no remote test-case link is required.`
          : `When linking is requested, configure reporter links.tms / links.issue with URL template ${expected} and names Test: #%s / Bug: #%s.`);
    } catch (error) {errors.push(`.harness/integrations.json is invalid: ${error.message}`);}
  }

  // CI: a pipeline that runs Playwright tests also needs to install a browser.
  const pipelines = new Map();
  const migration = migrationNotes(projectRoot, manifest, pipelines);
  notes.push(...migration);
  const reporter = migration.find(note => note.startsWith('src/utils/AllureReport.ts:'));
  if (reporter || missingReporter) {
    const delivery = features.find(item => item.name === 'Allure reporting');
    delivery.status = UNAVAILABLE;
    delivery.detail = [delivery.detail, missingReporter ? 'Restore the files required by the configured Allure reporter: ' + evidence.missingReporterFiles.join(', ') + '.' : 'Copied reporter requires coordinated adoption before verified delivery.'].filter(Boolean).join(' ');
  }
  const unprovisioned = [...pipelines].filter(([, text]) => /playwright\s+test/.test(text) && !/playwright\s+install/.test(text)).map(([file]) => file);
  if (!pipelines.size) feature('CI pipeline', OPTIONAL);
  else feature('CI pipeline', unprovisioned.length ? UNAVAILABLE : READY, unprovisioned.length ? `${unprovisioned.join(', ')} runs Playwright tests without installing a browser` : undefined);

  // Dependency versions: the harness's cleared runtime graph against what npm installed here.
  // A project may hold its own version of the same package beside the harness's (for example
  // Playwright); only a cleared version missing from every installed copy counts as drift.
  // npm 12 leaves npm-shrinkwrap.json out of the archives it packs; releases are packed with npm 11.
  if (lock && !existsSync(join(packageRoot, 'npm-shrinkwrap.json'))) notes.push('This installation has no npm-shrinkwrap.json, so its dependency versions were not compared with the cleared graph; release archives include it.');
  else if (lock) {
    const cleared = readJson(join(packageRoot, 'npm-shrinkwrap.json')).packages, installed = new Map();
    for (const [path, item] of Object.entries(lock.packages ?? {})) if (path) {const name = path.split('node_modules/').at(-1); installed.set(name, (installed.get(name) ?? new Set()).add(item.version));}
    const drift = Object.entries(cleared).filter(([path]) => path).map(([path, item]) => [path.split('node_modules/').at(-1), item.version])
      .filter(([name, version]) => installed.has(name) && !installed.get(name).has(version) && !TYPES_ONLY(name));
    if (drift.length) notes.push(`Dependency versions differ from the harness's cleared graph: ${drift.map(([name, version]) => `${name} ${[...installed.get(name)].join('/')} (cleared ${version})`).join(', ')}.`);
  }

  const health = {status: errors.length ? 'broken' : evidence?.target.integrity ? 'healthy' : 'unverified', ...evidence?.target};
  const result = {health, features, errors, notes, envKeysAdded: [], utilities: evidence?.utilities, registration};
  if (reassess) {
    const previous = evidence?.prior.previous;
    if (previous) {
      result.previous = previous;
      if (errors.length) notes.push('Upgrade guidance withheld until current errors are resolved.');
      result.upgradeActions = errors.length ? [] : upgradeActions(previous.version, health.version, join(packageRoot, 'CHANGELOG.md'));
    } else notes.push('No verified upgrade history matches this installation. Showing current findings only.');
  }
  // Reassessment can still fail while reading upgrade guidance. Write only after it completes.
  if (addEnvKeys && !errors.length && missing.size) {
    const envKeysAdded = [...missing].filter(name => !(name in environment)).sort();
    if (envKeysAdded.length) {
      const file = consumerPath(roots, '.env'), existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
      appendFileSync(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}${envKeysAdded.map(name => `${name}=`).join('\n')}\n`);
      result.envKeysAdded = envKeysAdded;
    }
  }
  return result;
}
