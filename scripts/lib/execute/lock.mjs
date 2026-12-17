import {existsSync, lstatSync, mkdirSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {consumerPath} from '../consumer-paths.mjs';
import {processInventory} from '../browser/processes.mjs';
import {recoverOwnedRun} from '../browser/recovery.mjs';
import {readOptional, writeJson, publishExclusive} from './storage.mjs';
import {requireThat, id, fingerprint} from '../execution-core/data.mjs';
import {protect} from '../generation/storage.mjs';

const same = (all, item) => item && all.some(process => process.pid === item.pid && process.identity === item.identity);
const selfIdentities = new WeakMap();
export async function processIdentity(pid = process.pid, inventory = processInventory) {
  if (pid === process.pid && selfIdentities.has(inventory)) return selfIdentities.get(inventory);
  const item = (await inventory()).find(item => item.pid === pid); requireThat(item, 'Process creation identity is unavailable.');
  const identity = {pid: item.pid, identity: item.identity}; if (pid === process.pid) selfIdentities.set(inventory, identity); return identity;
}
export function lockPaths(roots, key = 'active') {
  id(key);
  const directory = consumerPath(roots, '.harness/state/execute'); mkdirSync(directory, {recursive: true, mode: 0o700});
  protect(directory);
  return {directory, lock: join(directory, `${key}.lock`), mutex: join(directory, `${key}.lock.mutex`)};
}
function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {process.kill(pid, 0); return true;} catch (error) {return error.code !== 'ESRCH';}
}

/** Recover an abandoned file lock only when its owner is gone. */
export async function withFileLock(file, action, {inventory, attempts = 100, waitForOwner = true} = {}) {
  const holder = {...(inventory ? await processIdentity(process.pid, inventory) : {pid: process.pid}), nonce: randomUUID()};
  const base = file;
  for (let attempt = 1; ; attempt++) {
    try {publishExclusive(file, JSON.stringify(holder)); break;}
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try {owner = readOptional(file);} catch (readError) {
        if (!(readError instanceof SyntaxError) && !['EPERM', 'EBUSY', 'EACCES'].includes(readError.code)) throw readError;
        if (!waitForOwner) throw error;
        requireThat(attempt < attempts, 'BUSY: execution mutex is not readable.'); continue;
      }
      if (!owner) {requireThat(attempt < attempts, 'BUSY: execution mutex changed.'); continue;}
      const ownerHash = fingerprint(owner);
      const successor = inventory ? undefined : `${base}.after-${ownerHash}`;
      const active = inventory ? same(await inventory(), owner) : !existsSync(successor) && pidAlive(owner.pid);
      if (!active) {
        if (fingerprint(readOptional(file)) === ownerHash) {
          if (successor) {
            // The directory records confirmed abandonment and gives contenders one successor slot.
            mkdirSync(successor, {recursive: true, mode: 0o700});
            requireThat(lstatSync(successor).isDirectory(), 'Invalid lock successor directory.');
            file = join(successor, 'owner');
            attempt = 0;
            continue;
          }
          try {unlinkSync(file);} catch (error) {if (error.code !== 'ENOENT') throw error;}
        }
        if (attempt === attempts) throw new Error('BUSY: stale ownership changed; retry the command.');
        continue;
      }
      if (!waitForOwner) throw error;
      requireThat(attempt < attempts, 'BUSY: execution ownership transition is active.'); await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try {return await action();}
  finally {const owner = readOptional(file); if (owner && fingerprint(owner) === fingerprint(holder)) try {unlinkSync(file);} catch (error) {if (error.code !== 'ENOENT') throw error;}}
}

/** Serialize short lock transitions. Absence is established by creation identity, never age. */
export async function withTransition(roots, action, {inventory = processInventory, key = 'active', attempts = 100} = {}) {
  const paths = lockPaths(roots, key);
  return withFileLock(paths.mutex, () => action(paths, readOptional(paths.lock)), {inventory, attempts});
}
export async function acquireLauncher(roots, {executionId, runId}, options = {}) {
  return withTransition(roots, async (paths, current) => {
    if (current) {
      const all = await (options.inventory ?? processInventory)();
      requireThat(!['launcher', 'spawned', 'host'].some(name => same(all, current[name])), 'BUSY: an execution host already owns the lock.');
      const recovery = await (options.recover ?? recoverOwnedRun)(roots.packageRoot, roots.projectRoot, consumerPath(roots, `.harness/runs/${current.executionId}/${current.runId}`));
      requireThat(recovery.complete, 'Owned run recovery requires remediation.'); unlinkSync(paths.lock);
    }
    const record = {version: 1, state: 'launching', nonce: randomUUID(), executionId, runId, launcher: await processIdentity(process.pid, options.inventory ?? processInventory)};
    writeJson(paths.lock, record, {exclusive: true}); return record;
  }, options);
}
export async function recordSpawned(roots, nonce, spawned, options = {}) {
  return withTransition(roots, (paths, current) => {requireThat(current?.nonce === nonce, 'Launch lock changed.'); writeJson(paths.lock, {...current, spawned});}, options);
}
export async function claimHost(roots, nonce, options = {}) {
  const host = await processIdentity(process.pid, options.inventory ?? processInventory);
  return withTransition(roots, (paths, current) => {requireThat(current?.nonce === nonce && current.state === 'launching', 'Launch ownership changed.'); const next = {...current, state: 'running', host}; writeJson(paths.lock, next); return next;}, options);
}
export async function releaseHost(roots, nonce, options = {}) {
  return withTransition(roots, (paths, current) => {if (current?.nonce !== nonce) return false; unlinkSync(paths.lock); return true;}, options);
}
export async function lockStatus(roots) {const {lock} = lockPaths(roots); return readOptional(lock);}
