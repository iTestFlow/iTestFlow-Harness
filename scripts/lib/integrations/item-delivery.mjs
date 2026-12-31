import {data, digest, fingerprint, requireThat} from '../execution-core/data.mjs';
import {escapeHtml} from '../reporting/text.mjs';
import {adoGuid} from './config.mjs';
import {adoComments} from './ado-comments.mjs';
import {jiraComments} from './jira-comments.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {sameFieldValue} from './native-fields.mjs';
import {deliveryProgress, receiptEvents, requestFingerprint} from './delivery.mjs';
import {nativeActions, owningBatch} from './native-actions.mjs';
import {preflightItem, revisionTest} from './item-workflow.mjs';
import {readExistingItem, reviewedText, supportingDetails} from './existing-item.mjs';

const kind = 'existing-item';
const same = (a, b) => fingerprint(a) === fingerprint(b);
const attachmentUrl = (target, id) => `${target.site}/_apis/wit/attachments/${id}`;
export function comments(client, target) {
  return target.provider === 'jira' ? jiraComments(client, {...target, siteUrl: target.site}, target.key)
    : adoComments(client, {...target, organizationUrl: target.site}, target.id);
}
function effectsFor(item, request, workflow, binding) {
  const {target, revision} = item, jira = target.provider === 'jira', effects = [];
  if (request.comment) {
    const text = reviewedText(request.comment, 24000);
    const body = jira ? {body: jiraTextDocument(text), properties: [{key: 'pom-harness.delivery', value: {marker: fingerprint({binding, text})}}]}
      : {text: text.split('\n').map(line => '<p>' + escapeHtml(line) + '</p>').join('')};
    effects.push({operation: 'create-comment', method: 'POST', route: jira ? `issue/${target.key}/comment` : `wit/workitems/${target.id}/comments?format=html&api-version=7.1-preview.4`, body});
  }
  for (const file of request.attachments) {
    effects.push({operation: 'upload-attachment', file, method: 'POST', route: jira ? `issue/${target.key}/attachments` : `wit/attachments?fileName=${file.name}&api-version=7.1`});
    if (!jira) effects.push({operation: 'attach-evidence', method: 'PATCH', route: `wit/workitems/${target.id}?api-version=7.1`,
      upload: effects.length - 1, body: [revisionTest(revision), {op: 'add', path: '/relations/-', value: {rel: 'AttachedFile', url: attachmentUrl(target, '{verified-upload-id}'), attributes: {comment: 'Verified harness execution context'}}}]});
  }
  if (workflow?.request) effects.push(workflow.request);
  return effects;
}

function materialize(client, item, effect, states, bytesFor) {
  const {operation, method, route} = effect;
  let body = structuredClone(effect.body), options = {method, patch: method === 'PATCH'};
  if (method === 'PATCH') body[0] = revisionTest(item.revision);
  if (operation === 'upload-attachment') {
    const bytes = bytesFor(effect.file);
    requireThat(bytes.length === effect.file.bytes && digest(bytes) === effect.file.sha256, 'Selected evidence changed.');
    if (item.target.provider === 'jira') {
      const upload = client.attachmentRequest(item.target.key, bytes, effect.file.name);
      requireThat(upload.route === route, 'Attachment destination changed.');
      body = upload.body; options = upload.options;
    } else {body = bytes; options = {method, raw: true, contentType: 'application/octet-stream'};}
  }
  if (operation === 'attach-evidence') {
    const upload = states[effect.upload];
    requireThat(upload.status === 'verified' && adoGuid(upload.identity?.attachmentId), 'Verify the exact upload before linking.');
    body[1].value.url = attachmentUrl(item.target, upload.identity.attachmentId);
  }
  return {operation, route, body, options, hash: requestFingerprint(route, method, body, options.raw)};
}
function recover(roots, state, approved) {
  const events = receiptEvents(roots, state.receipt), [first] = events;
  requireThat(first?.event === 'authorized' && first.kind === kind && first.sourceFingerprint === approved &&
    events.every(e => e.deliveryId === first.deliveryId), 'Delivery receipt does not match the approved update.');
  const records = events.filter(e => e.operation === state.operation && e.requestFingerprint === state.request);
  const ack = records.find(e => e.event === 'acknowledged');
  if (ack) {
    state.status = 'acknowledged';
    requireThat(!state.identity || same(state.identity, ack.identity ?? null), 'Acknowledged identity changed.');
    if (ack.identity) state.identity = ack.identity;
  } else if (records.at(-1)?.effect === 'not-executed') state.status = 'rejected';
  else if (events.length === 1 || !records.some(e => e.event === 'dispatching') && records.at(-1)?.event === 'prepared') state.status = 'unsent';
  else state.status = 'uncertain';
}
async function verify(client, before, effect, state, plan, states) {
  const {target} = before, jira = target.provider === 'jira', {operation} = effect;
  if (operation === 'create-comment') {
    const adapter = comments(client, target);
    await adapter.verify(effect, adapter.id(state.identity?.commentId), []);
  }
  if (operation === 'upload-attachment') {
    const id = state.identity?.attachmentId;
    requireThat((jira ? /^[1-9]\d{0,19}$/.test(id) : adoGuid(id)) && digest(await client.attachment(id)) === effect.file.sha256, 'Upload identity or bytes differ.');
  }
  const links = operation === 'attach-evidence' || jira && operation === 'upload-attachment';
  const extra = operation !== 'transition-item' ? [] : jira ? Object.keys(effect.body.fields) : effect.body.slice(1).map(row => row.path.slice(8));
  const after = await readExistingItem(client, target.key, {links, extra});
  requireThat(same(after.item.target, target), 'Item readback belongs to a different target.');
  if (!jira) {
    const delta = after.item.revision - before.revision;
    requireThat(effect.method === 'PATCH' ? delta === 1 : operation === 'upload-attachment' ? delta === 0 : [0, 1].includes(delta), 'Unexpected work item revision after dispatch.');
  }
  if (operation === 'transition-item') {
    const {selected, resolution, reason} = plan.workflow, status = after.item.status;
    requireThat(status.state === selected.state && (jira ? status.id === selected.stateId && status.resolution === resolution &&
      Object.entries(effect.body.fields).every(([key, value]) => sameFieldValue(after.fields[key], value))
      : status.reason === reason && effect.body.slice(1).every(row => after.fields[row.path.slice(8)] === row.value)), 'Transition readback mismatch.');
  } else requireThat(before.content === after.item.content, 'Original item changed while delivering evidence.');
  if (links && jira) requireThat(after.fields.attachment?.some(row => String(row.id) === state.identity.attachmentId && row.size === effect.file.bytes && row.filename === effect.file.name), 'Uploaded attachment is not associated with the reviewed issue.');
  if (links && !jira) requireThat(after.relations.some(row => row.rel === 'AttachedFile' && row.url === attachmentUrl(target, states[effect.upload].identity.attachmentId)), 'Attachment link did not verify.');
  return after.item;
}

function effectKey(effect, effects) {
  if (effect.operation === 'attach-evidence') return fingerprint({link: effects[effect.upload].file.sha256});
  if (effect.operation === 'upload-attachment') return fingerprint({upload: effect.file.sha256});
  return fingerprint(effect);
}
function requireAcknowledged(roots, state) {
  const copy = {...state};
  recover(roots, copy, state.approved);
  requireThat(copy.status === 'acknowledged' && same(copy.identity ?? null, state.identity ?? null), 'Missing verified receipt.');
}
// A crash may leave an old terminal batch label beside a newer dispatch.
export function settledItem(roots, row) {
  if (!['COMPLETED', 'REJECTED', 'REVIEW'].includes(row?.state) ||
      row.effects?.length !== row.plan.plans[0].effects.length || fingerprint(row.plan) !== row.approval) return false;
  try {
    for (const state of row.effects) {
      if (state.status === 'verified') {requireAcknowledged(roots, state); continue;}
      if (row.state === 'COMPLETED' || !['unsent', 'rejected'].includes(state.status)) return false;
      if (!state.receipt) {
        if (state.status !== 'unsent') return false;
      } else {
        const copy = {...state};
        recover(roots, copy, row.approval);
        if (copy.status !== state.status) return false;
      }
    }
    if (row.receipts.length) {
      const progress = deliveryProgress(roots, row.receipts, {sourceFingerprint: row.approval, kind});
      for (const [request, action] of progress) {
        if (action.dispatched && !action.rejected && (!action.confirmed ||
          !row.effects.some(e => e.request === request && e.status === 'verified'))) return false;
      }
    }
    return true;
  } catch {return false;}
}

function completedEffects(roots, previous, binding) {
  if (!previous) return {};
  requireThat(fingerprint(previous.plan) === previous.approval && same(previous.plan.binding, binding), 'Prior approved target differs.');
  const plan = previous.plan.plans[0], completed = {...plan.completed};
  for (const [index, state] of previous.effects.entries()) {
    if (state.status === 'verified') {
      requireAcknowledged(roots, state);
      completed[effectKey(plan.effects[index], plan.effects)] = state;
    } else requireThat(['rejected', 'unsent'].includes(state.status), 'Reconcile uncertain effects before replanning.');
  }
  return completed;
}

function previewValue(value) {
  if (value == null || value === '') return value ?? null;
  if (typeof value === 'string') return reviewedText(value);
  if (typeof value === 'boolean' || Number.isFinite(value)) return value;
  requireThat(!value.accountId && !value.emailAddress && /^[1-9]\d{0,19}$/.test(value.id), 'Unsupported transition field.');
  const label = value.value ?? value.name;
  return {id: String(value.id), ...(label == null ? {} : {label: reviewedText(label)})};
}

function fieldChanges(item, workflow, selection) {
  if (!workflow?.request) return [];
  const {status, affected} = item, jira = item.target.provider === 'jira';
  const changes = [{field: jira ? 'status' : 'System.State', before: status.state, after: workflow.selected.state},
    jira ? {field: 'resolution', before: status.resolution, after: workflow.resolution}
      : {field: 'System.Reason', before: status.reason, after: workflow.reason}];
  for (const [field, after] of Object.entries(selection.fields ?? {})) {
    if (!changes.some(row => row.field === field)) changes.push({field, before: affected.values[field], after});
  }
  return changes;
}

export function approvedDecision(roots, target, executionId, approval) {
  return owningBatch(roots, {target, executionId}, approval)?.row.plan.plans[0].decision;
}

/** These operations know the item, the approved payload and its receipts, never the defect verdict. */
export async function deliverItem(roots, client, {captured, support, executionId, decision, request, execute, approval, reassess, bytesFor, onProgress, inventory}) {
  const {target} = captured, binding = {target, executionId}, jira = target.provider === 'jira';
  const readOnly = request === null;
  const extra = Object.keys(request?.transition?.fields ?? {});
  const fresh = async () => {
    const current = await readExistingItem(client, target.key, {fresh: true, extra, links: Boolean(support.files.length || support.related.length)});
    if (support.notes.length || support.files.length || support.related.length) {
      const details = await supportingDetails(client, current, {comments: support.notes.map(r => r.id), attachments: support.files.map(r => r.id), links: Boolean(support.related.length)});
      requireThat(same(details, support), 'Selected supporting evidence changed.');
    }
    const affected = {digest: fingerprint(extra.map(name => current.fields[name] ?? null)), values: {}, withheld: []};
    for (const name of extra) {
      try {affected.values[name] = previewValue(current.fields[name]);}
      catch {affected.withheld.push(name);}
    }
    return {...current.item, affected};
  };
  async function prepare(previous) {
    const completed = completedEffects(roots, previous, binding);
    const item = await fresh();
    requireThat(same(item.target, target) && item.content === captured.content, 'Destination, identity or defect content changed. Reassess the original item.');
    const {workflow, problems} = await preflightItem(client, item, request);
    if (item.affected.withheld.length || request.transition && item.omitted.some(reason => reason.startsWith('reason '))) {
      problems.push('An existing transition field cannot be safely shown for approval.');
    }
    const changes = problems.length ? [] : fieldChanges(item, workflow, request.transition);
    const effects = effectsFor(item, request, workflow, binding);
    const alreadyVerified = effects.map((e, i) => completed[effectKey(e, effects)] ? i : -1).filter(i => i !== -1);
    return [data({completed, alreadyVerified, before: item, after: workflow?.selected ?? item.status, changes, workflow, effects, problems, decision, exclusions: request.exclusions,
      guard: jira ? 'Jira has no atomic revision condition. Concurrent changes remain possible between check and dispatch.'
        : 'Azure patches test the latest verified revision. Upload IDs come from verified receipts. Comment and upload requests lack an atomic revision guard.'})];
  }
  async function results({row, save, plan, approved, preview}) {
    row.effects ??= plan.effects.map(effect => {
      const prior = plan.completed[effectKey(effect, plan.effects)];
      return prior ? {...prior, reused: true} : {operation: effect.operation, approved, status: 'unsent'};
    });
    const persist = () => {save(); onProgress({approved, decision: plan.decision, effects: row.effects});};
    const matchesRequest = (state, before, effect) => {
      // Upload readback verifies remote bytes against the approved digest.
      if (readOnly && effect.operation === 'upload-attachment') return true;
      return state.request === materialize(client, before, effect, row.effects, bytesFor).hash;
    };
    const result = mode => ({...preview, mode, effects: row.effects});
    if (row.state === 'COMPLETED') return result(settledItem(roots, row) ? 'resumed' : 'reconciliation-required');
    persist();
    let before = plan.before;
    for (const [i, effect] of plan.effects.entries()) {
      const state = row.effects[i];
      requireThat(state.operation === effect.operation, 'Effect order changed.');
      if (state.status === 'verified') {
        requireAcknowledged(roots, state);
        if (state.reused) requireThat(same({...plan.completed[effectKey(effect, plan.effects)], reused: true}, state), 'Reviewed receipt changed.');
        else {
          requireThat(state.approved === approved && matchesRequest(state, before, effect), 'Verified payload differs.');
          before = {...before, revision: state.revision};
        }
        continue;
      }
      if (!state.receipt && state.status !== 'unsent') return result('reconciliation-required');
      // The journal distinguishes a definitive rejection from an uncertain dispatch.
      try {
        if (state.receipt) {
          requireThat(state.approved === approved && matchesRequest(state, before, effect), 'Recovery request changed.');
          recover(roots, state, approved);
        }
        if (state.status === 'uncertain') {persist(); return result('reconciliation-required');}
        let delivery;
        if (state.status !== 'acknowledged') {
          if (readOnly) {
            row.state = 'REVIEW';
            persist();
            return result('review-required');
          }
          if (effect.operation === 'attach-evidence') {
            const upload = row.effects[effect.upload];
            requireAcknowledged(roots, upload);
            requireThat(digest(await client.attachment(upload.identity.attachmentId)) === plan.effects[effect.upload].file.sha256, 'Upload bytes changed before linking.');
          }
          const checked = await preflightItem(client, before, request);
          const normalized = structuredClone(plan.workflow);
          if (normalized?.request?.method === 'PATCH') normalized.request.body[0] = revisionTest(before.revision);
          requireThat(!checked.problems.length && same(checked.workflow, normalized), 'Workflow or permission changed.');
          requireThat(same(await fresh(), before), 'Reviewed target changed.');
          reassess();
          const write = materialize(client, before, effect, row.effects, bytesFor);
          delivery = client.delivery(kind, true, approved);
          Object.assign(state, {receipt: delivery.receipt, request: write.hash, status: 'dispatching'});
          row.state = 'IN_FLIGHT';
          row.receipts.push(delivery.receipt); persist();
          await delivery.write(write.operation, write.route, write.body, write.options);
          recover(roots, state, approved);
          requireThat(state.status === 'acknowledged', 'Missing acknowledgement.');
          persist();
        }
        const after = await verify(client, before, effect, state, plan, row.effects);
        delivery?.verified(jira ? {issueKey: target.key} : {workItemId: target.id});
        delivery?.finish();
        before = {...after, affected: before.affected};
        Object.assign(state, {status: 'verified', revision: before.revision});
        persist();
      } catch {
        if (state.receipt) {
          try {recover(roots, state, approved);} catch {state.status = 'uncertain';}
          if (state.status === 'acknowledged') state.status = 'uncertain';
        }
        row.state = state.status === 'unsent' ? 'REVIEW' : state.status === 'rejected' ? 'REJECTED' : 'INCOMPLETE';
        persist();
        return result(state.status === 'uncertain' ? 'reconciliation-required' : 'incomplete');
      }
    }
    row.state = 'COMPLETED'; persist();
    return result(readOnly ? 'reconciled' : 'execute');
  }
  const run = () => nativeActions(roots, {kind, binding, input: readOnly ? null : {decision, request}, execute, approval, prepare, results,
    settled: row => settledItem(roots, row), lockOptions: {inventory}});
  return execute && !jira ? client.resume(kind, {id: target.id}, run) : run();
}
