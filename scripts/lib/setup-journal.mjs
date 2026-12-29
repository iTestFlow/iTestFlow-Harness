import {mkdirSync, writeFileSync, readFileSync, existsSync, cpSync, readdirSync, rmSync, rmdirSync, renameSync, copyFileSync} from 'node:fs';
import {join, dirname, relative} from 'node:path';
import {sha256} from './archive.mjs';
import {randomUUID, createHash} from 'node:crypto';
import {consumerPath} from './consumer-paths.mjs';
import {discoveryEntry, createSkillLink, removeSkillLink} from './skill-roots.mjs';

// One folder per setup run, git-ignored with the rest of .harness/state.
const JOURNALS = '.harness/state/setup';

/** Records what one setup run changes, before each change, so `setup --restore` can undo it.
 * Only the first capture of a path counts: it is the state before the run.
 */
export function startJournal(roots, details = {}) {
  const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  return openJournal(roots, run, details);
}
export function openJournal(roots, run, details = {}) {
  if (!/^[0-9TZ-]+-[a-f0-9]{8}$/.test(run)) throw new Error('Invalid setup run.');
  const dir = consumerPath(roots, `${JOURNALS}/${run}`), file = join(dir, 'journal.json');
  if (relative(join(roots.projectRoot, JOURNALS, run), dir) || relative(file, consumerPath(roots, `${JOURNALS}/${run}/journal.json`))
      || relative(join(dir, 'blobs'), consumerPath(roots, `${JOURNALS}/${run}/blobs`))) throw new Error('Review linked setup journal.');
  const record = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {version: 1, run, started: new Date().toISOString(), ...details, entries: []};
  if (record.run !== run || record.version !== 1 || !Array.isArray(record.entries)) throw new Error('Invalid setup journal.');
  if (record.restored) return {run, record};
  if (!existsSync(file)) mkdirSync(join(dir, 'blobs'), {recursive: true});
  const seen = new Set(record.entries.map(entry => `${entry.kind}:${entry.path}`));
  const save = () => {
    const temp = join(dir, randomUUID());
    writeFileSync(temp, JSON.stringify(record, null, 2) + '\n', {flag: 'wx'});
    renameSync(temp, file);
  };
  const add = (entry, blob) => {
    const key = `${entry.kind}:${entry.path}`; if (seen.has(key)) return; seen.add(key);
    if (blob) {entry.blob = `${record.entries.length}`; blob(join(dir, 'blobs', entry.blob));}
    record.entries.push(entry); save();
  };
  if (!existsSync(file)) save();
  const blob = entry => {
    if (!/^\d+$/.test(entry.blob)) throw new Error('Invalid setup backup.');
    return consumerPath(roots, JOURNALS + '/' + run + '/blobs/' + entry.blob);
  };
  return {
    run, record, save, blob,
    checkpoint(...paths) {
      for (const entry of record.entries) if (entry.kind === 'file' && paths.includes(entry.path)) {
        const absolute = join(roots.projectRoot, entry.path);
        const actual = existsSync(absolute) ? sha256(absolute) : null;
        if (entry.expected && entry.expected !== actual) throw new Error('Unexpected file change at ' + entry.path);
        entry.after = actual;
        delete entry.expected;
      }
      save();
    },
    set(fields) {Object.assign(record, fields); save();},
    file(path, previous, next) {
      add({kind: 'file', path, existed: previous != null}, previous == null ? undefined : target => writeFileSync(target, previous));
      if (next !== undefined) {
        const entry = record.entries.find(item => item.kind === 'file' && item.path === path);
        entry.expected = createHash('sha256').update(next).digest('hex');
        save();
      }
    },
    folder(path, absolute) {add({kind: 'folder', path}, target => cpSync(absolute, target, {recursive: true}));},
    link(path, previous, target) {add({kind: 'link', path, target: target ?? null, previous: previous ?? null});},
    // Moved, not deleted: a restore needs the previous archive.
    moved(path, absolute) {
      if (relative(consumerPath(roots, path), absolute)) throw new Error('Review linked archive ' + path);
      add({kind: 'moved', path}, target => copyFileSync(absolute, target));
      rmSync(absolute);
    },
    modules(existed) {add({kind: 'node_modules', path: 'node_modules', existed});},
  };
}
export function latestJournal(roots) {
  const dir = consumerPath(roots, JOURNALS);
  const runs = existsSync(dir) ? readdirSync(dir).filter(run => existsSync(join(dir, run, 'journal.json'))).sort() : [];
  return runs.length ? openJournal(roots, runs.at(-1)) : undefined;
}

// Compare names, file bytes and empty folders. Never follow links in either tree.
function sameFolder(original, backup) {
  const files = readdirSync(original, {withFileTypes: true});
  const saved = new Map(readdirSync(backup, {withFileTypes: true}).map(entry => [entry.name, entry]));
  return files.length === saved.size && files.every(entry => {
    const other = saved.get(entry.name);
    const left = join(original, entry.name), right = join(backup, entry.name);
    if (entry.isDirectory() && other?.isDirectory()) return sameFolder(left, right);
    return entry.isFile() && other?.isFile() && sha256(left) === sha256(right);
  });
}

/** Undo a run in reverse order. npm ci runs only when a valid lockfile existed before the run;
 * otherwise what the run created is removed, and an older node_modules is reported, not guessed.
 * With modules: false (a failed install) node_modules is left alone and only reported.
 */
export function restoreJournal(roots, journal, {npm, modules: restoreModules = true, verify, requiredRepairs = new Set(), registration}) {
  const dir = consumerPath(roots, `${JOURNALS}/${journal.run}`), restored = [], notes = [];
  const {blob} = journal;
  const entries = journal.record.entries;
  const conflict = path => {throw new Error('Review intervening edits or missing recovery evidence at ' + path + ' before retrying.');};
  // Validate the complete write set first. A retry can encounter either the
  // recorded output or the original bytes if an earlier attempt got that far.
  for (const entry of entries) {
    const absolute = join(roots.projectRoot, entry.path);
    if (['link', 'folder'].includes(entry.kind)) {
      if (!/^\.(agents|claude)\/skills\/[a-z][a-z0-9-]*$/.test(entry.path)
          || relative(consumerPath(roots, dirname(entry.path)), dirname(absolute))) conflict(entry.path);
      const current = discoveryEntry(absolute);
      if (current.kind === 'missing') continue;
      const link = entries.find(item => item.kind === 'link' && item.path === entry.path);
      if (current.kind === 'directory') {
        const folder = entries.find(item => item.kind === 'folder' && item.path === entry.path);
        if (!folder || !sameFolder(absolute, blob(folder))) conflict(entry.path);
        folder.recovered = true;
        continue;
      }
      if (current.kind !== 'link' || ![link?.target, link?.previous].includes(current.target)) conflict(entry.path);
    } else {
      if (relative(consumerPath(roots, entry.path), absolute)) conflict(entry.path);
      if (entry.kind === 'node_modules') {
        if (entry.path !== 'node_modules') conflict(entry.path);
        continue;
      }
      const actual = existsSync(absolute) ? sha256(absolute) : null;
      const original = entry.existed || entry.kind === 'moved' ? sha256(blob(entry)) : null;
      if (entry === registration?.entry && actual === createHash('sha256').update(registration.bytes).digest('hex')) continue;
      if (actual !== original && actual !== entry.expected && actual !== (entry.kind === 'moved' ? null : entry.after)) conflict(entry.path);
    }
  }
  // Folders the run created and emptied again go too; the project root itself always stays.
  const prune = from => {for (let folder = from; folder.startsWith(roots.projectRoot) && folder !== roots.projectRoot && existsSync(folder) && !readdirSync(folder).length; folder = dirname(folder)) rmdirSync(folder);};
  // Keep the captured previous target intact for ownership checks and retries.
  const restoreTarget = entry => requiredRepairs.has(entry.path) ? entry.target : entry.previous;
  for (const entry of [...entries].reverse()) {
    const absolute = join(roots.projectRoot, entry.path);
    if (entry.kind === 'link') {
      const current = discoveryEntry(absolute);
      if (current.kind === 'directory') continue;
      if (requiredRepairs.has(entry.path) && current.live && current.target === entry.target) continue;
      if (current.kind === 'link') removeSkillLink(absolute);
      // Restoring a junction before npm ci can leave Windows unable to
      // inspect it on retry. Reconnect only after the destination exists.
      if (!restoreTarget(entry)) prune(dirname(absolute));
    } else if (entry.kind === 'folder') {
      if (discoveryEntry(absolute).kind === 'missing') {
        cpSync(blob(entry), absolute, {recursive: true, force: false, errorOnExist: true});
        entry.recovered = true; journal.save();
      }
    } else if (entry.kind === 'file') {
      if (entry === registration?.entry) writeFileSync(absolute, registration.bytes);
      else if (entry.existed) {mkdirSync(dirname(absolute), {recursive: true}); writeFileSync(absolute, readFileSync(blob(entry)));}
      else if (existsSync(absolute)) {rmSync(absolute); prune(dirname(absolute));}
    } else if (entry.kind === 'moved') {mkdirSync(dirname(absolute), {recursive: true}); copyFileSync(blob(entry), absolute);}
    if (entry.kind !== 'node_modules') restored.push(entry.path);
  }
  const lock = journal.record.entries.find(entry => entry.kind === 'file' && entry.path === 'package-lock.json');
  const modules = journal.record.entries.find(entry => entry.kind === 'node_modules');
  if (!restoreModules) notes.push('node_modules was not restored.');
  else if (lock?.existed) {
    const result = npm(['ci', '--no-audit', '--no-fund']);
    if (result.status !== 0) throw new Error('npm ci failed after restoring files. Resolve the installation failure.');
  } else if (modules && !modules.existed) rmSync(join(roots.projectRoot, 'node_modules'), {recursive: true, force: true});
  else if (modules) throw new Error('Previous node_modules had no lockfile. Review dependencies and recover manually.');
  for (const entry of entries) if (entry.kind === 'link') {
    const target = restoreTarget(entry);
    if (!target) continue;
    const path = join(roots.projectRoot, entry.path);
    if (!existsSync(target)) {
      if (!restoreModules) continue;
      conflict(entry.path);
    }
    if (discoveryEntry(path).kind === 'missing') createSkillLink(target, path);
    const current = discoveryEntry(path);
    if (!current.live || current.target !== target) conflict(entry.path);
  }
  if (!restoreModules) return {restored, notes};
  verify?.();
  // Never let a second restore select an older operation.
  if (readdirSync(dirname(dir)).some(run => run !== journal.run && existsSync(join(dirname(dir), run, 'journal.json')))) {
    for (const key of Object.keys(journal.record)) if (!['run', 'version'].includes(key)) delete journal.record[key];
    journal.set({restored: true, entries: []});
    rmSync(join(dir, 'blobs'), {recursive: true, force: true});
    rmSync(join(dir, 'result.json'), {force: true});
  } else {rmSync(dir, {recursive: true, force: true}); prune(dirname(dir));}
  return {restored, notes};
}
