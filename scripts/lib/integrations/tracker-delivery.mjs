import {fingerprint} from '../execution-core/data.mjs';
import {nativeActions} from './native-actions.mjs';
import {deliveryProgress, recoveredReceipt, receiptEvents, requestFingerprint} from './delivery.mjs';
import {check, jsonPatch, problem} from './tracker-read.mjs';

const kind = 'tracker-ops';
function evidence(roots, record, plan, approved) {
  const {method, route, body, operation} = plan.request;
  const id = requestFingerprint(route,method,body);
  const events = receiptEvents(roots,record.receipt);
  check(events.length && events[0].deliveryId === record.receipt.split('/').at(-1).slice(0,-6) && events.every(e => !e.requestFingerprint || e.requestFingerprint === id && e.operation === operation), 'receipt-mismatch');
  const prior = deliveryProgress(roots,[record.receipt],{kind,sourceFingerprint:approved}).get(id);
  const ack = events.find(e => e.event === 'acknowledged' && e.requestFingerprint === id);
  if (plan.taskType) {
    const sent = events.filter(e => e.event === 'dispatching');
    check(sent.length <= 1 && sent.every(e => e.requestFingerprint === id) &&
      events.filter(e => e.event === 'acknowledged').length === Number(!!ack) &&
      (!ack || !prior?.rejected && events.indexOf(ack) > events.indexOf(sent[0])),'receipt-mismatch');
  }
  if (prior?.confirmed && prior.dispatched && ack) return {status:'acknowledged', identity:ack.identity ?? {}};
  check(!ack,'receipt-mismatch');
  const recovered = events.find(e => e.event === 'verified' && e.recovered && e.requestFingerprint === id);
  if (operation !== 'create-task' && prior?.dispatched && !prior.rejected && recovered) return {status:'acknowledged',identity:recovered.identity};
  if (prior?.rejected) return {status:'rejected'};
  return {status:prior?.dispatched ? 'uncertain' : 'unsent'};
}

function intact(roots,binding,row) {
  if (row?.plan?.kind !== kind || fingerprint(row.plan) !== row.approval || row.plan.inputFingerprint !== row.inputFingerprint ||
      fingerprint(row.plan.binding) !== fingerprint(binding)) return false;
  if (!row.effects) return row.state === 'INTENT' && !row.receipts.length;
  if (row.effects.length !== row.plan.plans.length) return false;
  try {
    const progress = row.receipts.length ? deliveryProgress(roots,row.receipts,{kind,sourceFingerprint:row.approval}) : new Map();
    const accounted = new Set(), created = new Set();
    for (const [index,record] of row.effects.entries()) {
      const plan = row.plan.plans[index];
      if (record.key !== plan.key || Boolean(plan.skip) !== (record.status === 'skipped')) return false;
      if (row.state === 'COMPLETED' && !['verified','skipped'].includes(record.status)) return false;
      if (row.state === 'REVIEW' && !['verified','skipped','unsent','rejected'].includes(record.status)) return false;
      if (!record.receipt) {
        if (!['unsent','skipped'].includes(record.status)) return false;
        continue;
      }
      if (!row.receipts.includes(record.receipt) || plan.skip) return false;
      const prior = evidence(roots,record,plan,row.approval);
      if (record.status === 'verified') {
        if (prior.status !== 'acknowledged' || prior.identity.commentId && prior.identity.commentId !== record.identity?.commentId) return false;
        if (plan.request.operation === 'create-task') {
          const id = record.identity?.workItemId;
          if (!id || created.has(id) || fingerprint(prior.identity) !== fingerprint(record.identity)) return false;
          created.add(id);
        }
        if (plan.taskType) {
          const verified = receiptEvents(roots,record.receipt).filter(e => e.event === 'verified');
          if (verified.length !== 1 || fingerprint(verified[0].identity) !== fingerprint(record.identity)) return false;
        }
      } else if (!['dispatching','uncertain'].includes(record.status) && record.status !== prior.status) return false;
      if (record.status === 'uncertain' && prior.status === 'unsent') return false;
      if (prior.status !== 'unsent') {
        const {route,method,body} = plan.request;
        accounted.add(requestFingerprint(route,method,body));
      }
    }
    return [...progress].every(([id,prior]) => !prior.dispatched || accounted.has(id));
  } catch {return false;}
}
export function trackerSettled(roots,binding,row) {
  return intact(roots,binding,row) && ['COMPLETED','REVIEW'].includes(row.state);
}

// A single destination lock also serializes overlapping explicit selections.
// Each native request has its own flushed receipt, including its response ID.
export async function deliverTracker(roots, client, {binding, input, execute, approval, prepare, verify, inventory}) {
  const settled = row => trackerSettled(roots,binding,row);
  const result = await nativeActions(roots, {kind, binding, input, execute, approval, lockOptions:{inventory}, settled,
    prepare:async () => {
      const plans = [];
      for (const key of input.items) plans.push(await prepare(key));
      if (input.verb === 'task') {
        const seen = new Set();
        for (const plan of plans) if (plan.request) {
          const id = fingerprint(plan.request);
          if (seen.has(id)) plan.problems.push('duplicate-task-request');
          seen.add(id);
        }
      }
      return plans;
    },
    async results({row, save, approved}) {
      const plans = row.plan.plans;
      check(intact(roots,binding,row),'reconcile-damaged-journal');
      row.effects ??= plans.map(plan => ({key:plan.key, status:plan.skip ? 'skipped' : 'unsent'}));
      const summary = () => {
        const done = row.effects.filter(r => ['verified','skipped'].includes(r.status)).length;
        return {mode:done === plans.length ? 'verified' : done ? 'partial' : 'blocked', approval:approved,
          rows:row.effects.map((r,i) => ({...r, ...(r.status === 'verified' ? {changes:plans[i].changes} : {})}))};
      };
      if (row.state === 'COMPLETED' || row.state === 'REVIEW') return summary();
      let stopped = false;
      for (const [index, plan] of plans.entries()) {
        const record = row.effects[index];
        if (['skipped','verified'].includes(record.status)) continue;
        let delivery;
        try {
          if (record.receipt) {
            const prior = evidence(roots,record,plan,approved);
            Object.assign(record,prior);
            if (prior.status === 'rejected') {stopped = true; continue;}
          } else check(record.status === 'unsent','missing-receipt');
          if (record.status === 'unsent') {
            if (stopped) continue;
            const fresh = await prepare(plan.key,true,plan,row);
            if (fingerprint(fresh) !== fingerprint(plan)) {
              record.problem = 'changed-repreview-remaining'; stopped = true; continue;
            }
            check(row.receipts.length < 100,'receipt-limit');
            delivery = client.delivery(kind,true,approved);
            record.receipt = delivery.receipt;
            row.receipts.push(record.receipt);
            record.status = 'dispatching'; row.state = 'DISPATCHING'; save();
            const {operation,route,body,method} = plan.request;
            await delivery.write(operation,route,body,{method,patch:jsonPatch(plan.request)});
            Object.assign(record,evidence(roots,record,plan,approved));
          }
          check(['acknowledged','uncertain'].includes(record.status),'acknowledgement-unavailable');
          const identity = await verify(plan,record.identity,record.status === 'uncertain');
          if (plan.request.operation === 'create-task')
            check(!row.effects.some(r => r.status === 'verified' && r.identity?.workItemId === identity.workItemId),'duplicate-task-id');
          if (delivery) {delivery.verified(identity); delivery.finish();}
          else {
            const {route,method,body} = plan.request;
            recoveredReceipt(roots,record.receipt,identity,{sourceFingerprint:approved,kind,operation:plan.request.operation,request:requestFingerprint(route,method,body)});
          }
          Object.assign(record,{status:'verified',identity});
          delete record.problem;
          save();
        } catch (error) {
          stopped = true;
          if (record.status === 'verified') throw error;
          record.status = record.receipt ? 'uncertain' : 'unsent';
          try {
            if (record.receipt) {
              const prior = evidence(roots,record,plan,approved);
              if (prior.status === 'acknowledged') record.identity = prior.identity;
              else record.status = prior.status;
            }
          } catch { /* corrupt receipts never authorize a retry */ }
          record.problem = record.status === 'uncertain' ? 'reconcile-original-approval' : problem(error);
          save();
        }
      }
      const result = summary();
      row.state = result.mode === 'verified' ? 'COMPLETED' : row.effects.some(r => r.status === 'uncertain') ? 'UNCERTAIN'
        : row.effects.some(r => r.status === 'rejected' || r.problem === 'changed-repreview-remaining') ? 'REVIEW' : 'INTENT';
      save();
      return result;
    }});
  if (!Array.isArray(result.plans)) return result;
  const rows = result.plans.map(({request, types, rules, actor, preserved, preservedTarget, content, changes, editTime, addLabels, ...preview}) => {
    if (preview.parent) {
      const {state,revision} = preview.parent;
      preview.parent = {state,revision};
    }
    return preview;
  });
  return {mode:result.mode, fingerprint:result.fingerprint, destination:binding, rows};
}
