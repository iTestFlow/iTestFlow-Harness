import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {adoRequestFingerprint, adoReceiptEvents} from '../integrations/ado-client.mjs';
import {createAdoTestSource} from '../integrations/ado-source.mjs';
import {createAdoTestManagement, prepareExecutionPublication} from '../integrations/ado-management.mjs';
import {adoId, adoGuid, workItemLinkId} from '../integrations/config.mjs';
import {fingerprint, keys, requireThat} from '../execution-core/data.mjs';
import {bugMetadata, prepareBug, legacyBugOperation, verifyBug, workItem} from '../integrations/ado-bugs.mjs';
import {draftMetadata, executionBugEvidence} from './bug-narrative.mjs';
import {collectExecution, executionDefects, executionBugObservation, deliverableDefects, readVerifiedEvidence} from './report.mjs';
import {createTrackerClient, trackerProvider, selectedTestManagement} from '../integrations/selection.mjs';
import {createJiraBugs, reconcileJiraBugStory} from '../integrations/jira-bugs.mjs';
import {checkJiraSourceRevisions} from '../integrations/jira-source.mjs';
import {prepareExecutionRows} from '../integrations/publication.mjs';
import {deliverNativeResults} from '../integrations/native-publication.mjs';
import {aggregateSourceConditions} from './verdicts.mjs';
import {checkSourceRevisions} from './source.mjs';
import {EXECUTION_DOCUMENT, readBounded, writeJson, ownedFile} from './storage.mjs';
import {withTransition} from './lock.mjs';
import {consumerPath, packageRoot} from '../consumer-paths.mjs';
import {digest} from '../execution-core/data.mjs';
import {bugSchemaFingerprint, allowedFieldValue} from '../integrations/bug-fields.mjs';
import {discoverWorkItems} from '../integrations/ado-discovery.mjs';

function ledger(roots, executionId, name) {const path = ownedFile(roots, executionId, `delivery/${name}.json`), bounds = name === 'bugs' ? {...EXECUTION_DOCUMENT, compact: true} : {}; return {path, value: existsSync(path) ? readBounded(path, bounds.maximum) : {version: 1, entries: []}, save(value) {writeJson(path, value, bounds);}};}
export function acknowledgedId(roots, receipt, operation, key, requestFingerprint) {
  if (!receipt || !requestFingerprint) return undefined;
  return adoReceiptEvents({packageRoot, ...roots}, receipt).findLast(record =>
    record.event === 'acknowledged' && record.operation === operation && record.requestFingerprint === requestFingerprint)?.identity?.[key];
}
export {draftMetadata, allowedFieldValue};
const terminalBug = row => row && ['COMPLETED', 'DUPLICATE'].includes(row.state);
const attachmentUrl = (client, id) => `${client.configuration.organizationUrl}/_apis/wit/attachments/${id}`;
const hasAttachment = (item, url) => (item.relations ?? []).some(relation => relation.rel === 'AttachedFile' && relation.url === url);
function recoverUpload(roots, attachment) {
  if (attachment.id || !['DISPATCHING', 'UNCERTAIN'].includes(attachment.state)) return;
  const id = acknowledgedId(roots, attachment.receipt, 'upload-attachment', 'attachmentId', attachment.requestFingerprint);
  if (id) {
    requireThat(adoGuid(id), 'Attachment receipt has an invalid identity.');
    attachment.id = id;
  }
  const dispatch = attachment.receipt ? adoReceiptEvents({packageRoot, ...roots}, attachment.receipt).filter(event => event.requestFingerprint === attachment.requestFingerprint) : [];
  attachment.state = id ? 'UPLOADED' : dispatch.at(-1)?.effect === 'not-executed' ? 'INTENT' : 'UNCERTAIN';
}
function confirmAttachment(attachment, url) {
  attachment.url = url;
  attachment.state = 'ATTACHED';
  delete attachment.linkState;
  delete attachment.linkRevision;
}
function bugOutcome(row) {
  const id = row.workItemId ?? null;
  const status = terminalBug(row) || row.verified ? 'confirmed' : id ? 'acknowledged' : row.state === 'INTENT' ? 'pending' : 'uncertain';
  return {fingerprint: row.fingerprint, state: row.state, id, ...(row.reason ? {reason: row.reason} : {}),
    ...(row.requestFingerprint ? {requestFingerprint: row.requestFingerprint} : {}),
    ...(row.confirmation ? {confirmation: row.confirmation} : {}),
    writes: [{operation: row.state === 'DUPLICATE' ? 'legacy-reference' : 'create-bug', status, adoId: id, ...(row.reason ? {reason: row.reason} : {})},
      ...(row.attachments ?? []).flatMap(attachment => [
        {operation: 'upload-attachment', status: attachment.id ? 'confirmed' : attachment.state === 'INTENT' ? 'pending' : 'uncertain', ...(attachment.id ? {attachmentId: attachment.id} : {sha256: attachment.sha256}), ...(attachment.requestFingerprint ? {requestFingerprint: attachment.requestFingerprint} : {})},
        {operation: 'attach-evidence', status: attachment.state === 'ATTACHED' ? 'confirmed' : attachment.linkState === 'dispatching' ? 'uncertain' : 'pending', adoId: id, ...(attachment.id ? {attachmentId: attachment.id} : {sha256: attachment.sha256})}
      ])],
    ...(row.state === 'ATTACHMENTS_PENDING' ? {uncertainAttachments: (row.attachments ?? []).filter(item => item.state === 'UNCERTAIN').map(item => `${row.fingerprint}:${item.sha256}`)} : {})};
}

async function reconcileBugs(client, roots, executionId, view, options) {
  const journal = ledger(roots, executionId, 'bugs'), confirmation = options.confirmation;
  const project = await client.projectIdentity();
  if (confirmation !== undefined) {
    keys(confirmation, ['fingerprint', 'requestFingerprint', 'adoId', 'attachmentId'], 'bug recovery confirmation');
    const row = journal.value.entries.find(item => item.fingerprint === confirmation.fingerprint);
    if (confirmation.attachmentId !== undefined) {
      requireThat(row?.workItemId && confirmation.adoId === undefined && adoGuid(confirmation.attachmentId)
        && row.attachments?.some(item => !item.id && ['DISPATCHING', 'UNCERTAIN'].includes(item.state) && item.requestFingerprint === confirmation.requestFingerprint),
      'Confirm an unresolved attachment upload for its exact request.');
      requireThat(!journal.value.entries.some(item => item.attachments?.some(attachment => attachment.id === confirmation.attachmentId)),
        'The confirmed attachment ID is already bound to another upload.');
    } else {
      requireThat(row && !row.workItemId && row.requestFingerprint && row.requestFingerprint === confirmation.requestFingerprint && ['UNCERTAIN', 'DISPATCHING'].includes(row.state), 'Confirm an unresolved bug creation for its exact request.');
      requireThat(!journal.value.entries.some(item => item.workItemId === adoId(confirmation.adoId)), 'The confirmed ADO ID is already bound to another bug.');
    }
  }
  let candidateSearch;
  for (const row of journal.value.entries) {
    if (terminalBug(row) || row.state === 'INTENT') continue;
    try {
      const selected = confirmation?.fingerprint === row.fingerprint && confirmation.adoId !== undefined ? adoId(confirmation.adoId) : undefined;
      const acknowledged = acknowledgedId(roots, row.receipt, 'create-bug', 'workItemId', row.requestFingerprint);
      requireThat(!acknowledged || [row.workItemId, selected].every(id => !id || id === acknowledged), 'The selected or saved ADO ID conflicts with the acknowledged ID.');
      const known = row.workItemId || acknowledged;
      if (known) row.workItemId = adoId(known);
      const operation = row.operation ?? await legacyBugOperation(client, row, view, options.approvedPreview);
      requireThat(operation && operation.source === view.execution.freezeFingerprint && operation.organizationUrl === client.configuration.organizationUrl && operation.projectId === project.id && row.requestFingerprint === adoRequestFingerprint(operation.request.route, operation.request.method, operation.request.body), 'The original bug request or destination cannot be verified from the local journal. Preserve the existing receipt.');
      if (!known && !selected && !candidateSearch) {
        const title = operation.request.body.find(item => item.path === '/fields/System.Title')?.value;
        if (typeof title === 'string' && title.trim()) candidateSearch = {fingerprint: row.fingerprint, ...await discoverWorkItems(client, {queries: [[title.replace(/[\x00-\x1f]/g, ' ').slice(0, 100)]]}, {types: [operation.type], fields: {}})};
      }
      requireThat(known || selected, 'Creation ID is unknown. Confirm the ADO ID for this request before resuming.');
      const id = adoId(known || selected);
      const item = await verifyBug(client, operation, id, !known && Boolean(selected));
      row.workItemId = id;
      row.verified = true;
      if (!known && selected) row.confirmation = {source: 'user', adoId: id, requestFingerprint: row.requestFingerprint};
      for (const attachment of row.attachments ?? []) {
        if (attachment.state === 'ATTACHED') continue;
        recoverUpload(roots, attachment);
        if (confirmation?.attachmentId && confirmation.fingerprint === row.fingerprint && confirmation.requestFingerprint === attachment.requestFingerprint) {
          const id = confirmation.attachmentId;
          requireThat(!attachment.id || attachment.id === id, 'Selected attachment ID conflicts with the acknowledged ID.');
          requireThat(digest(await client.attachment(id)) === attachment.sha256, 'Selected attachment bytes differ from the approved evidence.');
          attachment.id = id; attachment.state = 'UPLOADED';
        }
        if (!attachment.id) continue;
        const url = attachmentUrl(client, attachment.id);
        if (hasAttachment(item, url)) confirmAttachment(attachment, url);
      }
      row.state = row.state === 'ATTACHMENTS_PENDING' || row.attachments?.some(attachment => attachment.state !== 'ATTACHED') ? 'ATTACHMENTS_PENDING' : 'IDENTIFIED';
      delete row.reason;
    } catch (error) {row.state = 'UNCERTAIN'; row.reason = error.code ? 'Recovery read failed.' : error.message;}
    journal.save(journal.value);
  }
  return {mode: 'reconcile', executionId, bugs: journal.value.entries.map(bugOutcome), ...(candidateSearch ? {candidateSearch} : {})};
}
async function attachEvidence(client, roots, delivery, row, prepared, view, save, adapter) {
  row.attachments ??= [];
  const used = new Set(); let complete = true;
  const selected = view.reportAttachments
    ? view.reportAttachments.map(record => ({record, evidenceRoots: {runRoot: roots.projectRoot}}))
    : executionBugEvidence(view, prepared.defect);
    for (const {record, evidenceRoots} of selected) {
      if (used.has(record.sha256) || record.bytes > (client.configuration.bugs?.maxAttachmentBytes ?? 2 * 1024 * 1024)) continue; used.add(record.sha256);
      let attachment = row.attachments.find(item => item.sha256 === record.sha256);
      if (!attachment) {
        attachment = {sha256: record.sha256, state: 'INTENT'}; row.attachments.push(attachment); save();
      }
      if (attachment.state === 'ATTACHED') continue;
      if (['DISPATCHING', 'UNCERTAIN'].includes(attachment.state)) {
        if (adapter) {
          const id = acknowledgedId(roots, attachment.receipt, 'upload-attachment', 'attachmentId', attachment.requestFingerprint) ?? await adapter.recoverAttachment(row, record, attachment);
          if (id) {attachment.id = id; attachment.state = 'UPLOADED';}
          else attachment.state = 'UNCERTAIN';
        } else recoverUpload(roots, attachment);
        if (!attachment.id && attachment.state !== 'INTENT') {complete = false; save(); continue;}
        save();
      }
      if (!attachment.id) {
        if (view.reportAttachments) consumerPath(roots, record.path);
        const bytes = readVerifiedEvidence(evidenceRoots, record), name = record.name ?? `${record.id}.png`;
        const request = adapter?.attachmentRequest(row, record, bytes);
        attachment.receipt = delivery.receipt; attachment.state = 'DISPATCHING';
        attachment.requestFingerprint = request ? adoRequestFingerprint(request.route, request.options.method, request.body, request.options.raw)
          : adoRequestFingerprint(`wit/attachments?fileName=${encodeURIComponent(name)}&api-version=7.1`, 'POST', bytes, true);
        save();
        let result;
        const onIdentity = identity => {attachment.id = identity.attachmentId; attachment.state = 'UPLOADED'; save();};
        try {result = request ? await delivery.write('upload-attachment', request.route, request.body, {...request.options, onIdentity}) : await client.upload(delivery, bytes, name, {onIdentity});}
        catch (error) {attachment.state = attachment.id ? 'UPLOADED' : error.delivery?.effect === 'not-executed' ? 'INTENT' : 'UNCERTAIN'; save(); return false;}
        if (adapter) attachment.id = adapter.attachmentIdentity(result);
        else {requireThat(adoGuid(result.id), 'Attachment upload returned an invalid identity.'); attachment.id = result.id;}
      }
      if (adapter) {
        await adapter.verifyAttachment(delivery, row, attachment, record);
        attachment.state = 'ATTACHED'; save(); continue;
      }
      const url = attachmentUrl(client, attachment.id);
      const item = await workItem(client, row.workItemId);
      if (!hasAttachment(item, url)) {
        if (attachment.linkState === 'dispatching' && attachment.linkRevision !== item.rev) {complete = false; continue;}
        attachment.linkState = 'dispatching'; attachment.linkRevision = item.rev; save();
        try {
          await delivery.write('attach-evidence', `wit/workitems/${row.workItemId}?api-version=7.1`, [{op: 'test', path: '/rev', value: item.rev}, {op: 'add', path: '/relations/-', value: {rel: 'AttachedFile', url, attributes: {comment: 'Verified harness execution context'}}}], {patch: true});
        } catch (error) {
          if (error.delivery?.effect === 'not-executed') {delete attachment.linkState; save();}
          throw error;
        }
      }
      const after = await workItem(client, row.workItemId); requireThat(hasAttachment(after, url), 'Bug attachment did not verify.'); confirmAttachment(attachment, url); save();
    }
  return complete;
}

async function fileBugs(client, roots, executionId, view, revisions, options) {
  const adapter = trackerProvider(client) === 'jira' ? createJiraBugs(client) : undefined;
  const journal = ledger(roots, executionId, 'bugs');
  for (const row of journal.value.entries) {
    const destination = row.operation?.destination;
    requireThat(adapter ? destination && fingerprint(destination) === fingerprint(adapter.destination)
      : !destination && (!row.operation?.organizationUrl || row.operation.organizationUrl === client.configuration.organizationUrl),
    'Bug delivery belongs to another provider or destination. Resume using the original tracker.');
  }
  requireThat(!adapter || options.referenceId === undefined && options.confirmation === undefined, 'Jira cannot use an Azure ID confirmation or reference.');
  if (options.reconcile) {
    requireThat(!options.execute && !options.recreate, 'Reconciliation is read-only in ADO. Resume publication separately.');
    if (adapter) return adapter.reconcile(journal, view, roots);
    return reconcileBugs(client, roots, executionId, view, options);
  }
  requireThat(options.confirmation === undefined, 'Use reconciliation to confirm a missing ADO ID.');
  if (!adapter && view.source.scope.kind === 'story') {
    const story = await workItem(client, view.source.scope.storyId);
    if (!view.reportDefects) requireThat(Number.isSafeInteger(view.source.scopeRev) && story.rev === view.source.scopeRev, 'Executed story revision changed or is unavailable; capture and review current source before filing.');
  }
  const save = () => journal.save(journal.value), drafts = options.draftValues ?? (options.drafts ? readBounded(options.drafts) : {}), {defects, skipped} = view.reportDefects ? {defects: view.reportDefects, skipped: []} : deliverableDefects(view, options.include), prepared = [], filed = [];
  if (options.referenceId !== undefined) {
    requireThat(view.reportDefects && !journal.value.entries.some(row => row.state !== 'INTENT'), 'Reconcile the original bug delivery before changing it to an existing reference.');
    const {type} = await bugMetadata(client), item = await workItem(client, options.referenceId);
    requireThat(item.fields['System.WorkItemType']?.toLowerCase() === type.toLowerCase(), 'Selected reference has a different work-item type.');
    const reference = {id: item.id, revision: item.rev, title: item.fields['System.Title'], state: item.fields['System.State'] ?? null};
    const planHash = fingerprint({executionId, reference, destination: client.configuration.organizationUrl, project: client.configuration.project});
    if (options.execute) requireThat(options.approvedPlan === planHash, 'Approved bug reference changed; review and approve the updated preview.');
    return {mode: options.execute ? 'execute' : 'dry-run', executionId, reference, planHash, bugs: options.execute ? [{state: 'REFERENCED', id: item.id, writes: []}] : []};
  }
  let metadata;
  for (const defect of defects) {
    if (drafts[defect.fingerprint]?.file === false) {skipped.push({fingerprint: defect.fingerprint, reason: 'draft-excluded'}); continue;}
    const row = journal.value.entries.find(item => item.fingerprint === defect.fingerprint);
    if (adapter) {
      const current = row ?? {fingerprint: defect.fingerprint, state: 'INTENT', filingId: adapter.filingId(executionId, defect, view)};
      metadata ??= await adapter.metadata();
      const evidence = view.reportAttachments ?? executionBugEvidence(view, defect).map(item => item.record).filter(record => record.bytes <= (client.configuration.bugs?.maxAttachmentBytes ?? 2 * 1024 * 1024));
      const approval = current.approval ?? options.approval ?? options.approvedPlan;
      const batch = journal.value.entries.filter(entry => entry === current || approval && entry.approval === approval);
      const item = await adapter.prepare(view, defect, revisions, metadata, drafts, current, {attachments: evidence, recordedObservation: view.reportContext ? '' : executionBugObservation(view, defect)}, batch);
      prepared.push({...item, row, current, request: {route: 'issue', method: 'POST', body: item.body}, executionAttachments: evidence.map(({id, name, kind, bytes, sha256}) => ({name: name ?? `${id}.png`, kind, bytes, sha256}))});
      continue;
    }
    if (terminalBug(row)) {
      if (options.execute && options.reportHead) requireThat(row.operation?.reportHead ? row.operation.reportHead === options.reportHead : options.approvedPreview?.bugs[0] && row.planHash === fingerprint(options.approvedPreview.bugs[0]), 'Previously dispatched bug plan changed; the edited draft was not delivered.');
      filed.push(bugOutcome(row)); continue;
    }
    const legacy = row && row.state !== 'INTENT' && !row.operation && await legacyBugOperation(client, row, view, options.approvedPreview);
    if (legacy) {prepared.push({row, defect, ...legacy}); continue;}
    metadata ??= await bugMetadata(client);
    prepared.push({row, ...await prepareBug(client, view, defect, revisions, metadata, drafts, row && row.state !== 'INTENT' ? row.operation?.request : undefined)});
  }
  const attachments = view.reportAttachments ?? [];
  for (const record of attachments) {consumerPath(roots, record.path); const bytes = readVerifiedEvidence({runRoot: roots.projectRoot}, record); requireThat(bytes.length <= (client.configuration.bugs?.maxAttachmentBytes ?? 2 * 1024 * 1024), 'Bug evidence exceeds the destination attachment bound.');}
  const bugPreview = item => item.legacyPreview ?? {fingerprint: item.defect.fingerprint, type: item.type, fields: item.fields, request: item.request, ...(adapter ? {links: item.links, duplicates: item.duplicates} : {}), review: item.review, schemaFingerprint: item.schemaFingerprint, revision: item.revisions, attachments: view.reportAttachments ?? item.executionAttachments};
  const intent = bug => fingerprint({type: bug.type, request: bug.request, attachments: bug.attachments});
  const approvedBug = item => options.approvedPreview?.bugs.find(bug => bug.fingerprint === item.defect.fingerprint);
  const matchesApproved = item => {
    const original = approvedBug(item);
    return original?.request && intent(original) === intent(bugPreview(item));
  };
  // Old receipts hash storyLink in the schema. Accept only a full original-plan match.
  for (const item of prepared) {
    if (adapter || !item.row?.operation || item.row.state === 'INTENT' || item.row.planHash === fingerprint(bugPreview(item))) continue;
    const {storyLink, ...settings} = client.configuration.bugs ?? {};
    for (const value of [undefined, 'parent', 'related', true, false]) {
      const bugs = {...settings, ...(value === undefined ? {} : {storyLink: value})};
      const schemaFingerprint = bugSchemaFingerprint(metadata, {...client.configuration, bugs});
      if (item.row.planHash === fingerprint(bugPreview({...item, schemaFingerprint}))) {item.schemaFingerprint = schemaFingerprint; break;}
    }
  }
  const preview = {mode: 'dry-run', executionId, revisions, skipped, bugs: prepared.map(bugPreview), ...(filed.length ? {completed: filed} : {})};
  preview.planHash = fingerprint({executionId, revisions, skipped, bugs: preview.bugs, destination: adapter?.destination ?? {organizationUrl: client.configuration.organizationUrl, project: client.configuration.project}, ...(adapter ? {source: view.execution.freezeFingerprint} : {})});
  if (!options.execute) return preview;
  if (adapter) requireThat((options.approvedPlan ?? options.approval) === preview.planHash, 'Approved bug preview changed or missing. Review and approve the exact plan.');
  else if (options.approvedPlan && prepared.length) requireThat(options.approvedPlan === preview.planHash || prepared.every(matchesApproved) && options.approvedPreview.planHash === options.approvedPlan
    && options.approvedPreview.destination.organizationUrl === client.configuration.organizationUrl && options.approvedPreview.destination.project === client.configuration.project, 'Approved bug preview changed; review and approve the updated plan.');
  for (const item of prepared) {
    const row = item.current ?? item.row ?? {fingerprint: item.defect.fingerprint, state: 'INTENT'};
    const {request} = item, requestFingerprint = adoRequestFingerprint(request.route, request.method, request.body), itemPlanHash = fingerprint(bugPreview(item));
    if (adapter) {
      const saveCreated = () => {if (!item.row) {journal.value.entries.push(row); item.row = row;} save();};
      const delivery = await adapter.ensureBug(item, row, {save: saveCreated, source: view.execution.freezeFingerprint, planHash: itemPlanHash, requestFingerprint, approval: preview.planHash, roots});
      if (delivery) {
        const attached = await attachEvidence(client, roots, delivery, row, item, view, save, adapter);
        if (attached) {delivery.verified({issueKey: row.workItemId}); delivery.finish();}
        row.state = attached ? 'COMPLETED' : 'ATTACHMENTS_PENDING'; save();
      }
      filed.push({fingerprint: row.fingerprint, state: row.state, id: row.workItemId ?? null});
      continue;
    }
    if (item.legacyPreview) requireThat(fingerprint(item.legacyPreview.attachments) === fingerprint(attachments), 'Approved legacy bug attachments changed.');
    if (row.state !== 'INTENT') {
      requireThat(row.requestFingerprint === requestFingerprint && (row.planHash === itemPlanHash || row.intent === intent(bugPreview(item)) || matchesApproved(item) && row.planHash === fingerprint(approvedBug(item))), 'Previously dispatched bug plan changed; reconcile the original report before another delivery.');
      if (!row.workItemId) {
        requireThat(!item.legacyPreview, 'A legacy bug request can only resume a known creation.');
        const acknowledged = acknowledgedId(roots, row.receipt, 'create-bug', 'workItemId', row.requestFingerprint);
        if (acknowledged) row.workItemId = adoId(acknowledged);
        else {
          row.state = 'UNCERTAIN'; row.reason = 'Creation ID is unknown. Reconcile with a user-confirmed ADO ID before resuming.'; save(); filed.push(bugOutcome(row)); continue;
        }
      }
    }
    const project = await client.projectIdentity(), organizationUrl = client.configuration.organizationUrl, source = view.execution.freezeFingerprint;
    if (!item.row) journal.value.entries.push(row);
    if (row.operation) requireThat(row.operation.projectId === project.id && row.operation.organizationUrl === organizationUrl && row.operation.source === source, 'Bug request destination or source changed.');
    const delivery = client.delivery('bugs', true, source);
    try {
      if (!row.workItemId) {
        Object.assign(row, {state: 'DISPATCHING', planHash: itemPlanHash, intent: intent(bugPreview(item)), requestFingerprint, receipt: delivery.receipt,
          operation: {type: item.type, request, fieldSpecifications: item.fieldSpecifications, organizationUrl, projectId: project.id, source, ...(options.reportHead ? {reportHead: options.reportHead} : {})}});
        save();
        try {
          const created = await delivery.write('create-bug', request.route, request.body, {method: request.method, patch: true, onIdentity(identity) {row.workItemId = adoId(identity.workItemId); row.state = 'IDENTIFIED'; save();}});
          row.workItemId = adoId(created.id); row.state = 'IDENTIFIED'; save();
        } catch (error) {
          if (error.delivery?.effect === 'not-executed') {row.state = 'INTENT'; save(); throw error;}
          row.state = 'UNCERTAIN'; row.reason = 'Creation was not verified. Reconcile its local receipt before resuming.'; save(); filed.push(bugOutcome(row)); continue;
        }
      }
      await verifyBug(client, item, row.workItemId);
      row.verified = true; row.state = 'ATTACHMENTS_PENDING'; delete row.reason; save();
      const attached = await attachEvidence(client, roots, delivery, row, item, view, save);
      if (attached) {delivery.verified({workItemId: row.workItemId}); delivery.finish();}
      row.state = attached ? 'COMPLETED' : 'ATTACHMENTS_PENDING'; save(); filed.push(bugOutcome(row));
    } catch (error) {
      if (row.state === 'IDENTIFIED') row.state = 'UNCERTAIN';
      row.reason = error.message; save(); throw error;
    }
  }
  const order = new Map(defects.map((item, index) => [item.fingerprint, index]));
  return {...preview, mode: 'execute', bugs: filed.sort((a, b) => order.get(a.fingerprint) - order.get(b.fingerprint))};
}
/** Shared filing/attachment journal; reported drafts carry no fabricated execution verdicts. */
export async function deliverBugReports(client, roots, reportId, view, options = {}) {
  requireThat(Array.isArray(view.reportDefects) && view.reportDefects.length === 1 && Array.isArray(view.reportAttachments), 'Invalid reported bug projection.');
  return fileBugs(client, roots, reportId, view, [], options);
}
async function reconcilePublication(client, roots, row, planId) {
  if (!row.runId) {const acknowledged = acknowledgedId(roots, row.receipt, 'create-run', 'runId', row.requestFingerprint); if (acknowledged) row.runId = acknowledged;} if (row.runId) {row.state = 'IDENTIFIED'; return;}
  const runs = await client.list(`test/runs?planId=${adoId(planId)}&includeRunDetails=true&api-version=7.1`, 'offset'), matches = runs.filter(run => run.name === row.name && adoId(run.plan?.id) === planId);
  requireThat(matches.length <= 1, 'Publication identity matched multiple runs; reconcile manually.');
  if (matches.length) {row.runId = adoId(matches[0].id); row.state = 'IDENTIFIED';} else row.state = 'UNCERTAIN';
}
export function publicationIndexes(view, points, counters = {}, {bugs = [], revisions = []} = {}) {
  const index = {points: new Map(), scenarios: new Map(), caseByScenario: new Map(), runs: new Map(), defectCases: new Map(), bugIds: new Map(), revisions: new Map(), legacyCases: new Set()};
  const selected = new Map(view.scenarios.map(item => [item.id, item.selectedRunId]));
  const append = (map, key, value) => {if (!map.has(key)) map.set(key, []); map.get(key).push(value);};
  for (const point of points) {append(index.points, adoId(point.testCase.id), point); counters.points = (counters.points ?? 0) + 1;}
  for (const scenario of view.scenarios) {append(index.scenarios, scenario.caseId, scenario); index.caseByScenario.set(scenario.id, scenario.caseId); counters.scenarios = (counters.scenarios ?? 0) + 1;}
  for (const run of view.runs) {
    index.runs.set(run.runId, run); counters.runs = (counters.runs ?? 0) + 1;
    if (run.state === 'ASSESSED' && (selected.get(run.scenarioId) === run.runId || run.result?.status === 'FAIL') && run.conditions.some(item => item.family === 'browser' && item.legacy)) index.legacyCases.add(index.caseByScenario.get(run.scenarioId));
  }
  counters.defectPasses = (counters.defectPasses ?? 0) + 1;
  for (const defect of executionDefects(view)) index.defectCases.set(defect.fingerprint, defect.caseId);
  for (const row of bugs) {counters.bugs = (counters.bugs ?? 0) + 1; if (row.workItemId && index.defectCases.has(row.fingerprint)) append(index.bugIds, index.defectCases.get(row.fingerprint), row.workItemId);}
  for (const change of revisions) index.revisions.set(change.caseId, change);
  return index;
}
async function publishResults(client, roots, executionId, view, revisions, options, nativeManagement) {
  const jira = view.source.provider === 'jira';
  requireThat(jira || view.source.scope.kind === 'suite', 'Story executions file bugs; publishing results requires suite scope.');
  requireThat(!jira || !options['point-map'], 'Jira publication uses native case/execution identities, not Azure test points.');
  const {planId, suiteId} = view.source.scope, journal = ledger(roots, executionId, 'publications'), save = () => journal.save(journal.value), points = jira ? [] : await client.list(`test/Plans/${planId}/Suites/${suiteId}/points?api-version=7.1`, 'offset'), suppliedPoints = options['point-map'] ? readBounded(options['point-map']) : {};
  if (jira && options['new-run']) requireThat(!journal.value.entries.some(entry => entry.state !== 'COMPLETED'), 'Reconcile unfinished publication before starting another result delivery.');
  let pointIds = {}, omitted = [], row = options['new-run'] ? undefined : journal.value.entries.at(-1);
  const bugJournal = ledger(roots, executionId, 'bugs'), index = publicationIndexes(view, points, {}, {bugs: bugJournal.value.entries, revisions});
  requireThat(suppliedPoints && typeof suppliedPoints === 'object' && !Array.isArray(suppliedPoints) && Object.keys(suppliedPoints).every(caseId => view.source.cases.some(tc => String(tc.id) === caseId)), 'Point selections contain cases outside captured scope.');
  for (const pointId of Object.values(suppliedPoints)) adoId(pointId);
  const eligible = view.source.cases.filter(tc => {
    if (index.legacyCases.has(tc.id)) {omitted.push({caseId: tc.id, reason: 'legacy-evidence'}); return false;}
    if (!options['include-changed'] && index.revisions.has(tc.id)) {omitted.push({caseId: tc.id, reason: 'source-changed'}); return false;}
    const candidates = index.points.get(tc.id) ?? [], selected = Object.hasOwn(suppliedPoints, tc.id) ? candidates.filter(point => adoId(point.id) === adoId(suppliedPoints[tc.id])) : candidates;
    if (!jira && !selected.length) {omitted.push({caseId: tc.id, reason: 'no-test-point'}); return false;} requireThat(jira || selected.length === 1, 'Ambiguous test point; provide --point-map.');
    if (!(index.scenarios.get(tc.id) ?? []).some(scenario => scenario.selectedRunId && (scenario.state === 'ASSESSED' || scenario.status === 'FAIL'))) {omitted.push({caseId: tc.id, reason: 'no-verdict'}); return false;}
    if (!jira) pointIds[tc.id] = adoId(selected[0].id); return true;
  });
  if (!eligible.length && !row?.inputs) return {mode: options.execute ? 'no-op' : 'dry-run', executionId, cases: [], omitted, revisions};
  const eligibleIds = new Set(eligible.map(tc => tc.id)), selectedRuns = new Set(view.scenarios.map(item => item.selectedRunId));
  let scope = view.source.scenarios.filter(scenario => eligibleIds.has(scenario.caseId)), selected = view.runs.filter(run => run.state === 'ASSESSED' && eligibleIds.has(index.caseByScenario.get(run.scenarioId)) && (run.result.status === 'FAIL' || selectedRuns.has(run.runId))), comments = {};
  for (const tc of eligible) {
    const scenarios = index.scenarios.get(tc.id) ?? [], methods = scenarios.reduce((sum, scenario) => ({checked: sum.checked + scenario.methods.checked, observed: sum.observed + scenario.methods.observed, mixed: sum.mixed + scenario.methods.mixed}), {checked: 0, observed: 0, mixed: 0}), bugIds = index.bugIds.get(tc.id) ?? [], current = index.revisions.get(tc.id);
    const revision = jira ? tc.revision : tc.rev;
    comments[tc.id] = `Harness manual; checked=${methods.checked}; observed=${methods.observed}; mixed=${methods.mixed}; bugs=${bugIds.join(',') || 'none'}; revision=${revision}/${current?.current ?? revision}${current ? '; SOURCE CHANGED' : ''}`.slice(0, 400);
  }
  let inputs = {scenarioIds: scope.map(item => item.id), runIds: selected.map(item => item.runId), comments, pointIds, omitted, revisions};
  if (row?.inputs) {
    inputs = row.inputs; const scenarioIds = new Set(inputs.scenarioIds);
    scope = view.source.scenarios.filter(item => scenarioIds.has(item.id)); selected = inputs.runIds.map(id => index.runs.get(id));
    requireThat(scope.length === scenarioIds.size && selected.every(item => item?.state === 'ASSESSED'), 'Stored publication inputs are missing or no longer assessable.');
    requireThat(scope.every(item => !index.legacyCases.has(item.caseId)), 'Legacy browser evidence cannot resume publication.');
    comments = inputs.comments; pointIds = inputs.pointIds; omitted = inputs.omitted;
  }
  if (jira) {
    const publication = prepareExecutionRows(selected.map(item => item.result), scope, comments);
    return publishJiraResults(nativeManagement, roots, executionId, view, {journal, save, row, inputs, publication, selected, scope, omitted, revisions}, options);
  }
  const publication = prepareExecutionPublication(selected.map(item => item.result), scope, comments), management = createAdoTestManagement(client), preview = await management.publish({publication, planId, suiteId, pointIds, points, name: row?.name ?? 'Manual execution preview'});
  if (!options.execute) return {...preview, executionId, omitted, revisions};
  if (row && !['INTENT', 'COMPLETED'].includes(row.state)) {await reconcilePublication(client, roots, row, planId); save();}
  requireThat(!row || row.state !== 'UNCERTAIN' || options['new-run'], 'UNCERTAIN publication; reconcile its exact run name or use --new-run.');
  const publicationFingerprint = fingerprint(publication);
  if (!row || options['new-run']) {
    const publicationId = randomUUID(), number = journal.value.entries.length + 1; row = {publicationId, number, name: `Harness manual execution ${executionId} p${number}-${publicationId.slice(0, 6)}`, state: 'INTENT', publicationFingerprint, inputs};
    row.requestFingerprint = adoRequestFingerprint('test/runs?api-version=7.1', 'POST', {name: row.name, plan: {id: String(planId)}, pointIds: publication.map(item => pointIds[item.caseId]), automated: false}); journal.value.entries.push(row); save();
  }
  requireThat(row.publicationFingerprint === publicationFingerprint, 'Publication content changed; use --new-run for a new assessed scope.');
  if (row.state === 'COMPLETED') return {mode: 'resumed', runId: row.runId, executionId, omitted, revisions};
  const result = await management.publish({publication, planId, suiteId, pointIds, points, execute: true, name: row.name, ...(row.runId ? {resumeRunId: row.runId} : {}), onReceipt(receipt) {row.receipt = receipt; if (!row.runId) row.state = 'DISPATCHING'; save();}, onIdentity(identity) {row.runId = adoId(identity.runId); row.state = 'IDENTIFIED'; save();}});
  row.runId = result.runId; row.state = 'COMPLETED'; save(); return {...result, executionId, omitted, revisions};
}
export function jiraStepResults(item, scope, selected) {
  return item.stepIds.map((_id, index) => {
    const position = index + 1 + (item.setupSteps ?? 0), keys = new Set(scope.filter(scenario => scenario.caseId === item.id).flatMap(scenario => scenario.expectations.filter(expected => expected.step === position).map(expected => expected.key)));
    const conditions = [], latest = new Map(), failures = new Set();
    for (const run of selected) {
      const relevant = run.conditions.filter(condition => keys.has(condition.key));
      conditions.push(...relevant);
      for (const group of aggregateSourceConditions(relevant)) {
        if (group.status === 'FAIL') failures.add(group.key);
        latest.set(group.key, group.conditions.every(condition => condition.status === 'NOT_EVALUATED') ? 'NOT_EVALUATED' : group.status);
      }
    }
    const statuses = [...keys].map(key => failures.has(key) ? 'FAIL' : latest.get(key) ?? 'NOT_EVALUATED');
    const outcome = statuses.includes('FAIL') ? 'FAIL' : statuses.includes('INDETERMINATE') ? 'REVIEW_REQUIRED' : !statuses.length || statuses.includes('NOT_EVALUATED') ? 'NOT_RUN' : statuses.every(status => status === 'PASS') ? 'PASS' : 'REVIEW_REQUIRED';
    return {outcome, actual: `Harness assessed ${outcome}; evidence=${[...new Set(conditions.flatMap(condition => condition.evidenceIds))].join(',') || 'none'}`.slice(0, 2000)};
  });
}
async function publishJiraResults(management, roots, executionId, view, state, options) {
  const {journal, save, inputs, publication, selected, scope, omitted, revisions} = state; let {row} = state;
  const selection = view.source.scope.selection;
  const groupId = options.group ?? (selection.kind === 'execution' || management.provider === 'zephyr-scale' && selection.kind === 'suite' ? selection.id : undefined);
  requireThat(typeof groupId === 'string' && groupId, 'Select an existing native execution/cycle with --group before publishing Jira results.');
  requireThat(!row || row.groupId === groupId, 'Publication destination changed; reconcile the original delivery first.');
  if (row) requireThat(row.nativePlan && row.nativePlanFingerprint === fingerprint(row.nativePlan), 'Stored Jira publication plan changed; preserve it for recovery.');
  const number = row?.number ?? journal.value.entries.length + 1;
  const marker = row?.nativePlan.marker ?? 'pom-harness-' + fingerprint({executionId, number, groupId, inputs, publication}).slice(0, 48);
  const statuses = options.statusValues ?? (options.statuses ? readBounded(consumerPath(roots, options.statuses)) : undefined);
  const stepStatuses = options.stepStatusValues ?? (options['step-statuses'] ? readBounded(consumerPath(roots, options['step-statuses'])) : undefined);
  const mapping = fingerprint({statuses: statuses ?? null, stepStatuses: stepStatuses ?? null});
  if (row && (statuses || stepStatuses)) requireThat(row.mapping === mapping, 'Result status mapping differs from the stored approval.');
  const plan = row?.nativePlan ?? await management.prepareResults({groupId, marker, statuses, stepStatuses, automated: false,
    results: publication.map(item => ({caseId: item.caseId, outcome: {SKIPPED: 'NOT_RUN', NEEDS_REVIEW: 'REVIEW_REQUIRED'}[item.status] ?? item.status, comment: item.comment,
      steps: jiraStepResults(view.source.cases.find(value => value.id === item.caseId), scope, selected)}))});
  const approved = fingerprint({source: view.execution.sourceFingerprint, destination: view.source.scope, plan});
  const preview = {mode: 'dry-run', executionId, fingerprint: approved, plan, omitted, revisions};
  if (!options.execute) return preview;
  requireThat(options.approval === approved, 'Explicit publication approval must match the exact native result preview.');
  if (!row) {row = {number, groupId, mapping, state: 'INTENT', inputs, nativePlan: plan, nativePlanFingerprint: fingerprint(plan), identities: []}; journal.value.entries.push(row); save();}
  return deliverNativeResults(management, {roots, row, save, plan, approved, preview, beforeWrite() {
    requireThat(fingerprint(inputs.revisions) === fingerprint(revisions), 'Source changed after approval. Reconcile before sending any missing results.');
  }});
}
export async function deliverExecution(roots, executionId, command, options = {}, dependencies = {}) {
  return withTransition(roots, () => deliverOwned(roots, executionId, command, options, dependencies), {key: `delivery-${executionId}`, attempts: 1, ...(dependencies.inventory ? {inventory: dependencies.inventory} : {})});
}
async function deliverOwned(roots, executionId, command, options, dependencies = {}) {
  const view = collectExecution(roots, executionId); requireThat(!view.integrityFailures.length, `Integrity failure blocks delivery; rerun ${view.integrityFailures.join(', ')}.`);
  requireThat(['local', 'jira', 'suite', 'story'].includes(view.source.scope.kind) && [undefined, 'local', 'jira'].includes(view.source.provider), 'Bug scope or unsupported source cannot publish cases or file new bugs.');
  if (view.source.provider === 'local' && command === 'publish-results') return {mode: 'local', executionId, cases: view.scenarios.map(({caseId, status, state}) => ({caseId, status, state})), detail: 'Results remain in the local execution history and report.'};
  requireThat(view.source.provider !== 'local' || options.provider === 'jira', 'Local executions have no tracker destination. Use the separate bug-report preview and approval workflow.');
  const sourceProvider = view.source.provider === 'jira' ? 'jira' : view.source.provider === 'local' ? undefined : 'ado';
  requireThat(command === 'file-bugs' || options.provider === undefined || options.provider === sourceProvider, 'Result publication uses the captured test source provider.');
  const client = createTrackerClient(roots, {...dependencies, provider: options.provider ?? sourceProvider});
  const sourceClient = sourceProvider && trackerProvider(client) !== sourceProvider ? dependencies.sourceClient ?? createTrackerClient(roots, {...dependencies, client: undefined, provider: sourceProvider}) : client;
  let management, revisions = [];
  if (view.source.provider === 'jira') {
    requireThat(sourceClient.configuration.siteUrl === view.source.scope.siteUrl && sourceClient.configuration.project === view.source.scope.project, 'Jira source differs from captured source.');
    const checked = command === 'file-bugs' ? await reconcileJiraBugStory(sourceClient, view.source, ledger(roots, executionId, 'bugs').value.entries) : view.source;
    management = selectedTestManagement(roots, sourceClient, dependencies); revisions = await checkJiraSourceRevisions(checked, management, sourceClient);
  } else if (view.source.provider !== 'local') {
    requireThat(sourceClient.configuration.organizationUrl === view.source.organizationUrl && sourceClient.configuration.project.toLowerCase() === view.source.project.toLowerCase(), 'ADO source differs from captured source.');
    if (command === 'file-bugs' && options.reconcile) return fileBugs(client, roots, executionId, view, [], options);
    revisions = await checkSourceRevisions(view.source, createAdoTestSource(sourceClient));
  } else if (options.story) {
    requireThat(trackerProvider(client) === 'jira', 'An explicit local story destination currently requires Jira.');
    view.bugStory = {provider: 'jira', siteUrl: client.configuration.siteUrl, project: client.configuration.project, id: options.story};
  }
  writeJson(ownedFile(roots, executionId, 'delivery/revisions.json'), {version: 1, sourceFingerprint: view.execution.sourceFingerprint, checkedAt: new Date().toISOString(), revisions});
  return command === 'file-bugs' ? fileBugs(client, roots, executionId, view, revisions, options) : publishResults(client, roots, executionId, view, revisions, options, management);
}
