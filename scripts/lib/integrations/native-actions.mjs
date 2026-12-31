import {existsSync, readdirSync} from 'node:fs';
import {consumerPath} from '../consumer-paths.mjs';
import {requireValue} from './config.mjs';
import {writeJson, readOptional} from '../execute/storage.mjs';
import {withTransition} from '../execute/lock.mjs';
import {fingerprint} from '../execution-core/data.mjs';
import {deliveryProgress, requestFingerprint} from './delivery.mjs';

const directory = '.harness/state/integrations';
const itemKey = ({site, id}) => fingerprint({site, id}).slice(0, 32);
function activeFile(roots, kind, binding) {
  const suffix = fingerprint(binding) + '-active.json';
  const legacy = `${directory}/compat-${kind}-${suffix}`;
  if (kind !== 'existing-item' || existsSync(consumerPath(roots, legacy))) return legacy;
  return `${directory}/compat-existing-item-${itemKey(binding.target)}-${suffix}`;
}
function itemBatch(roots, active) {
  requireValue(/^[a-f0-9]{64}$/.test(active?.inputFingerprint) &&
    active.path === '.harness/state/integrations/compat-existing-item-' + active.inputFingerprint + '.json', 'Invalid active item batch.');
  const row = readOptional(consumerPath(roots, active.path), 16 * 1024 * 1024);
  requireValue(row?.version === 1 && row.inputFingerprint === active.inputFingerprint && row.plan.inputFingerprint === active.inputFingerprint &&
    row.plan.kind === 'existing-item' && fingerprint(row.plan) === row.approval, 'Invalid prior item approval.');
  return row;
}

export function owningBatch(roots, binding, approval) {
  const active = readOptional(consumerPath(roots, activeFile(roots, 'existing-item', binding)));
  if (!active) return;
  const row = itemBatch(roots, active);
  requireValue(fingerprint(row.plan.binding) === fingerprint(binding), 'Stored update belongs to another execution.');
  if (row.approval === approval) return {row, path: active.path};
}

// A different execution has a different approval, but shares the same remote
// item. Check its existing journal under the same item lock used for dispatch.
function pendingItem(roots, target, activePath, settled) {
  const key = itemKey(target);
  let files;
  try {files = readdirSync(consumerPath(roots, directory));}
  catch (error) {if (error.code === 'ENOENT') return; throw error;}
  for (const name of files) {
    // The lock key in new pointer names scopes the search before journal I/O.
    // Legacy pointers have no key and must still be checked individually.
    const match = /^compat-existing-item-(?:([a-f0-9]{32})-)?([a-f0-9]{64})-active\.json$/.exec(name);
    if (!match || match[1] && match[1] !== key || directory + '/' + name === activePath) continue;
    const row = itemBatch(roots, readOptional(consumerPath(roots, directory + '/' + name)));
    const other = row.plan.binding.target;
    requireValue(fingerprint(row.plan.binding) === match[2] && (!match[1] || itemKey(other) === key), 'Inconsistent active item pointer.');
    if (target.site === other.site && target.id === other.id && !settled(row)) {
      return row.plan.binding.executionId;
    }
  }
}

function trackerTargets(plan) {
  return plan.plans.flatMap(p => [p.item?.target,p.endpoint].filter(Boolean));
}

async function pendingTracker(roots,target) {
  const {provider,site,projectId} = target, binding = {provider,site,projectId};
  const active = readOptional(consumerPath(roots,activeFile(roots,'tracker-ops',binding)));
  if (!active) return false;
  requireValue(/^[a-f0-9]{64}$/.test(active.inputFingerprint) &&
    active.path === directory + '/compat-tracker-ops-' + active.inputFingerprint + '.json','Invalid tracker pointer.');
  const row = readOptional(consumerPath(roots,active.path),16 * 1024 * 1024);
  requireValue(row?.inputFingerprint === active.inputFingerprint && fingerprint(row.plan) === row.approval &&
    fingerprint(row.plan.binding) === fingerprint(binding),'Invalid tracker intent.');
  if (!trackerTargets(row.plan).some(t => itemKey(t) === itemKey(target))) return false;
  const {trackerSettled} = await import('./tracker-delivery.mjs');
  return !trackerSettled(roots,binding,row);
}

async function coordinateTracker(roots, plan, execute, options, run) {
  const targets = new Map(trackerTargets(plan).map(t => [itemKey(t),t]));
  // The destination lock is already held. Take every endpoint lock in one stable order.
  const keys = [...targets.keys()].sort();
  const {settledItem} = await import('./item-delivery.mjs');
  async function next(index) {
    if (execute && index < keys.length) return withTransition(roots,() => next(index+1),
      {...options,key:'compat-existing-item-' + keys[index]});
    for (const target of targets.values()) {
      const executionId = pendingItem(roots,target,null,row => settledItem(roots,row));
      if (executionId) return {mode:'reconciliation-required',fingerprint:null,executionId};
    }
    return run();
  }
  return next(0);
}

/** One approved batch: recover verified effects, resume only proven undispatched requests. */
export async function nativeActions(roots, {kind, binding, input, execute, approval, prepare, delivery, write, verify, completion, results, settled, beforeWrite, lockOptions = {}}) {
  const inputFingerprint = fingerprint({binding, input}), path = `.harness/state/integrations/compat-${kind}-${inputFingerprint}.json`;
  const activePath = activeFile(roots, kind, binding);
  async function run() {
    if (kind === 'existing-item') {
      if (input !== null && await pendingTracker(roots,binding.target)) return {mode:'reconciliation-required',fingerprint:null,owner:'tracker-ops'};
      if (input === null) {
        // Recovery can only read the original payload under its original lock.
        const owner = owningBatch(roots, binding, approval);
        requireValue(execute && owner, 'Recovery requires the owning approval.');
        const {row, path} = owner;
        const save = () => writeJson(consumerPath(roots, path), row, {maximum: 16 * 1024 * 1024, maxNodes: 200000});
        return results({row, save, plan: row.plan.plans[0], approved: approval, preview: {...row.plan, fingerprint: null}});
      }
      const executionId = pendingItem(roots, binding.target, activePath, settled);
      if (executionId) return {mode: 'reconciliation-required', fingerprint: null, executionId};
    }
    const active = readOptional(consumerPath(roots, activePath));
    const reviewed = kind === 'existing-item' || kind === 'tracker-ops';
    if (kind === 'tracker-ops' && active) {
      requireValue(/^[a-f0-9]{64}$/.test(active.inputFingerprint) &&
        active.path === directory + '/compat-tracker-ops-' + active.inputFingerprint + '.json', 'Invalid active tracker intent.');
    }
    let previous;
    if (active && active.inputFingerprint !== inputFingerprint) {
      requireValue(typeof active.path === 'string' && /^\.harness\/state\/integrations\/compat-[a-z-]+-[a-f0-9]{64}\.json$/.test(active.path), 'Invalid active native batch.');
      previous = readOptional(consumerPath(roots, active.path), 16 * 1024 * 1024);
      requireValue(reviewed ? settled(previous) : previous?.state === 'COMPLETED', 'Reconcile the prior native batch before approving a different operation.');
    }
    let row = readOptional(consumerPath(roots, path), 16 * 1024 * 1024);
    if (kind === 'tracker-ops' && active?.path === path) requireValue(row, 'Missing active tracker intent.');
    if (row) requireValue(row.version === 1 && row.inputFingerprint === inputFingerprint && fingerprint(row.plan) === row.approval, 'Stored native approval or plan changed.');
    // A definitive rejection can resume under the original approval only while
    // the same batch is active. A new preview must re-read revision and rules.
    const retry = !previous && execute && approval === row?.approval;
    const replace = kind === 'existing-item' && (row?.state === 'REVIEW' || row?.state === 'REJECTED' && !retry) && settled(row);
    if (replace) {previous ??= row; row = null;}
    const plan = row?.plan ?? {version: 1, kind, binding, inputFingerprint, plans: await prepare(kind === 'existing-item' ? previous : undefined)}, approved = fingerprint(plan);
    const preview = {...plan, mode: 'dry-run', fingerprint: approved};
    if (reviewed && plan.plans.some(item => item.problems.length)) return {...preview, mode: 'blocked', fingerprint: null};
    if (!execute && kind === 'tracker-ops' && row) return {mode:'recorded', fingerprint:null, approval:approved,
      state:settled(row) ? row.state : 'RECONCILE', detail:'Existing intent. Reconcile only with the original input and approval.'};
    const send = () => dispatch(row, plan, approved, preview, reviewed, replace);
    return kind === 'tracker-ops' ? coordinateTracker(roots,plan,execute,lockOptions,send) : send();
  }
  async function dispatch(row, plan, approved, preview, reviewed, replace) {
    if (!execute) return preview;
    requireValue(approval === approved, 'Execute needs --approval matching the exact reviewed preview fingerprint.');
    if (row?.state === 'COMPLETED' && !results) return {...preview, mode: 'resumed', receipt: row.receipt};
    if (!row) {row = {version: 1, inputFingerprint, approval: approved, plan, state: 'INTENT', identities: [], completed: [], receipts: []}; writeJson(consumerPath(roots, path), row, {exclusive: !replace, maximum: 16 * 1024 * 1024, maxNodes: 200000});}
    if (reviewed && row.state === 'COMPLETED') return results({row, plan: plan.plans[0], approved, preview});
    writeJson(consumerPath(roots, activePath), {inputFingerprint, path});
    const save = () => writeJson(consumerPath(roots, path), row, {maximum: 16 * 1024 * 1024, maxNodes: 200000});
    if (results) return results({row, save, plan: plan.plans[0], approved, preview});
    if (row.state !== 'INTENT') {
      let recovery;
      try {
        const pending = [];
        for (const [index, item] of plan.plans.entries()) {
          let complete = false; try {await verify(item); complete = true;} catch {}
          if (complete) {row.completed = [...new Set([...(row.completed ?? []), index])]; continue;}
          const remaining = completion ? await completion(item) : {requests: item.requests};
          requireValue(remaining.requests.length > 0, 'Native action is incomplete without a recoverable request.');
          pending.push({index, item, requests: remaining.requests});
        }
        if (pending.length) {
          const receipts = [...new Set([...(row.receipts ?? []), ...(row.receipt ? [row.receipt] : [])])], progress = deliveryProgress(roots, receipts, {sourceFingerprint: approved, kind});
          for (const part of pending) for (const request of part.requests) {
            const route = request.channel ? `${request.channel}/${request.route}` : request.route, prior = progress.get(requestFingerprint(route, request.method, request.body));
            requireValue(!prior || !prior.confirmed && (!prior.dispatched || prior.rejected), 'A missing effect was already dispatched; preserve uncertainty rather than repeat it.');
          }
          await beforeWrite?.(plan.plans);
          recovery = delivery(approved); row.receipts = [...receipts, recovery.receipt]; save();
          for (const part of pending) {
            if (!completion) await write(part.item, recovery);
            else for (const request of part.requests) await recovery.write(request.operation, request.channel ? `${request.channel}/${request.route}` : request.route, request.body, {method: request.method});
            await verify(part.item); recovery.verified({workItemId: part.item.id}); row.completed = [...new Set([...(row.completed ?? []), part.index])]; save();
          }
          recovery.finish();
        }
        row.state = 'COMPLETED'; save(); return {...preview, mode: 'resumed', receipt: recovery?.receipt ?? row.receipt};
      } catch {row.state = 'UNCERTAIN'; save(); return {...preview, mode: 'reconciliation-required', receipt: recovery?.receipt ?? row.receipt, detail: 'Stored native batch is incomplete or changed; unresolved dispatched effects are never repeated.'};}
    }
    await beforeWrite?.();
    const receipt = delivery(approved); row.receipt = receipt.receipt; row.receipts = [receipt.receipt]; row.state = 'DISPATCHING'; save();
    try {
      for (const [index, item] of plan.plans.entries()) {await write(item, receipt); await verify(item); receipt.verified({workItemId: item.id}); row.completed.push(index); save();}
      receipt.finish(); row.state = 'COMPLETED'; save(); return {...preview, mode: 'execute', receipt: row.receipt};
    } catch {row.state = 'UNCERTAIN'; save(); return {...preview, mode: 'reconciliation-required', receipt: row.receipt, detail: 'Native batch was not fully verified. Re-execute the same approval to read back effects and complete only proven undispatched requests.'};}
  }
  const lock = kind === 'existing-item' ? itemKey(binding.target) : fingerprint(binding).slice(0, 32);
  return execute ? withTransition(roots, run, {...lockOptions, key: `compat-${kind}-${lock}`}) : run();
}
