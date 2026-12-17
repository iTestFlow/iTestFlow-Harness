import {readdirSync, readFileSync, mkdirSync, lstatSync, chmodSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join, relative} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {consumerRoots, consumerPath} from '../consumer-paths.mjs';
import {within} from '../skill-roots.mjs';
import {data, digest, fingerprint, id, requireThat} from '../execution-core/data.mjs';
import {publishExclusive} from '../atomic-file.mjs';
import {withFileLock} from '../execute/lock.mjs';

export function rootsFor(roots) {return consumerRoots(roots.projectRoot, roots.packageRoot);}
export function location(roots, sourceId) {id(sourceId); return consumerPath(rootsFor(roots), `.harness/state/generation/${sourceId}`);}
export function relativeFile(roots, file) {
  requireThat(typeof file === 'string' && file.length && !/[\\\r\n\0]/.test(file) && !file.split('/').some(p => ['', '.', '..'].includes(p)) && !/^[A-Za-z]:/.test(file), 'Use a relative consumer file path.');
  return consumerPath(rootsFor(roots), file);
}

/** Freeze consumer behavior, data and dependency declarations, including additions/deletions.
 * Installed packages and generated output have separate ownership. Dependencies are represented
 * by lockfiles; reviewed external imports and environment references remain a review obligation.
 */
export function snapshot(roots) {
  roots = rootsFor(roots); const files = [], excluded = new Set(['.git', '.agents', '.claude', '.codex', '.validation', 'node_modules', 'test-results', 'playwright-report', 'blob-report', 'allure-results', 'allure-report', 'reports', 'ctrf', '.playwright-cli', 'executions']);
  let bytes = 0;
  function walk(directory, prefix = '') {
    for (const entry of readdirSync(directory, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name, path = join(directory, entry.name);
      if ((!prefix && excluded.has(entry.name)) || entry.name === 'node_modules' || entry.name === '.env' || entry.name.startsWith('.env.') || /\.(?:pem|key|pfx)$/i.test(entry.name) || within(roots.packageRoot, path)) continue;
      if (name === '.harness') {for (const folder of ['project.json', 'targets.json', 'knowledge']) {
        const child = join(path, folder); let stat; try {stat = lstatSync(child);} catch (error) {if (error.code === 'ENOENT') continue; throw error;}
        requireThat(!stat.isSymbolicLink(), 'Frozen inputs cannot be linked.');
        if (stat.isDirectory()) walk(child, `.harness/${folder}/`); else add(`.harness/${folder}`, child);
      } continue;}
      requireThat(!entry.isSymbolicLink(), 'Consumer behavior contains a link; use immutable installed dependencies or ordinary files.');
      if (entry.isDirectory()) walk(path, name + '/'); else if (entry.isFile()) add(name, path);
    }
  }
  function add(name, path) {
    const stat = lstatSync(path); bytes += stat.size;
    requireThat(files.length < 10000 && stat.size <= 16 * 1024 * 1024 && bytes <= 64 * 1024 * 1024, 'Generation snapshot exceeds bounds.');
    relativeFile(roots, name); files.push({path: name, sha256: digest(readFileSync(path))});
  }
  walk(roots.projectRoot); requireThat(files.length > 0, 'Empty generation snapshot.');
  const implementation = [];
  const library = directory => {for (const entry of readdirSync(directory, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name); if (entry.isDirectory()) library(path); else implementation.push([relative(roots.packageRoot, path).replaceAll('\\', '/'), digest(readFileSync(path))]);
  }};
  library(join(roots.packageRoot, 'scripts/lib'));
  for (const name of ['VERSION', 'npm-shrinkwrap.json']) implementation.push([name, digest(readFileSync(join(roots.packageRoot, name)))]);
  const runtimeFingerprint = fingerprint(implementation);
  return {files, runtimeFingerprint, fingerprint: fingerprint({files, runtimeFingerprint, node: process.version})};
}

const protectedDirectories = new Set();
export function protect(directory) {
  if (protectedDirectories.has(directory)) return;
  if (process.platform === 'win32') {
    const owner = execFileSync('whoami', [], {encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000}).trim();
    execFileSync('icacls', [directory, '/inheritance:r', '/grant:r', `${owner}:(OI)(CI)F`], {windowsHide: true, stdio: 'pipe', timeout: 10000});
  } else chmodSync(directory, 0o700);
  protectedDirectories.add(directory);
}

const historyLists = new Set(['candidates', 'reviews', 'runs', 'repairProposals']);

function historyDelta(before, after) {
  const fields = {}, rows = {};
  for (const [key, value] of Object.entries(after)) {
    if (!historyLists.has(key)) {
      if (!isDeepStrictEqual(value, before[key])) fields[key] = value;
      continue;
    }
    const prior = before[key] ?? [];
    const changed = [];
    for (let index = 0; index < value.length; index++) {
      if (!isDeepStrictEqual(value[index], prior[index])) changed.push([index, value[index]]);
    }
    if (changed.length || value.length !== prior.length || !Object.hasOwn(before, key)) rows[key] = [value.length, changed];
  }
  const removed = Object.keys(before).filter(key => !Object.hasOwn(after, key));
  return {version: 2, fields, rows, removed};
}

function applyHistoryDelta(state, {fields, rows, removed}) {
  for (const key of removed) delete state[key];
  Object.assign(state, fields);
  for (const [key, [length, changes]] of Object.entries(rows)) {
    state[key] ??= [];
    for (const [index, value] of changes) state[key][index] = value;
    state[key].length = length;
  }
  return state;
}

/** Append-only, hash-linked changes. Version 1 records remain readable as full snapshots. */
export async function transaction(roots, sourceId, action) {
  const directory = location(roots, sourceId); mkdirSync(directory, {recursive: true, mode: 0o700});
  protect(directory);
  return withFileLock(join(directory, 'write.lock'), () => {
    const entries = readdirSync(directory).filter(name => /^\d{6}\.json$/.test(name)).sort();
    let state, previous = null;
    const history = {handoffs: new Map(), candidateHandoffs: new Map()};
    for (let index = 0; index < entries.length; index++) {
      requireThat(entries[index] === `${String(index + 1).padStart(6, '0')}.json`, 'Generation history has a gap.');
      const path = join(directory, entries[index]); requireThat(lstatSync(path).isFile() && lstatSync(path).size <= 2 * 1024 * 1024, 'Invalid generation history file.');
      const record = JSON.parse(readFileSync(path, 'utf8'));
      const delta = record.state.version === 2;
      requireThat(record.previous === previous &&
        record.sha256 === fingerprint(delta ? {previous, state: record.state} : record.state), 'Generation history integrity mismatch.');
      state = delta ? applyHistoryDelta(state ?? {}, record.state) : record.state;
      previous = record.sha256;
      // A candidate's first appearance binds it to its original assessed source.
      // Later revisions must not reinterpret an old receipt against a new oracle.
      if (state.handoff) history.handoffs.set(state.handoff.fingerprint, state.handoff);
      const candidates = delta ? (record.state.rows.candidates?.[1] ?? []).map(([, candidate]) => candidate) : state.candidates ?? [];
      for (const candidate of candidates) if (!history.candidateHandoffs.has(candidate.revision)) history.candidateHandoffs.set(candidate.revision, state.handoff);
    }
    const save = next => {
      requireThat(entries.length < 999999, 'Generation history limit reached.');
      const checked = data(historyDelta(state ?? {}, next), 1024 * 1024, {maxNodes: 100000});
      const sha256 = fingerprint({previous, state: checked}), file = join(directory, `${String(entries.length + 1).padStart(6, '0')}.json`);
      publishExclusive(file, JSON.stringify({previous, sha256, state: checked}));
      entries.push(file); previous = sha256;
      state = applyHistoryDelta(state ?? {}, checked);
    };
    return action(structuredClone(state), save, directory, history);
  }, {waitForOwner: false});
}

export function reviewArtifact(roots, file) {
  const path = relativeFile(roots, file), bytes = readFileSync(path);
  requireThat(bytes.length > 0 && bytes.length < 256 * 1024, 'Review evidence is missing or too large.');
  data({text: bytes.toString('utf8')});
  return {path: relative(roots.projectRoot, path).replaceAll('\\', '/'), sha256: digest(bytes)};
}
