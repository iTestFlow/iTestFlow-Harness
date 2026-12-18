import {data, digest, fingerprint, requireThat} from '../execution-core/data.mjs';
import {draftMetadata, renderBugNarrative} from '../execute/bug-narrative.mjs';
import {ordinaryHtmlText} from '../requirements/sources.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {jiraIssueKey} from './jira-config.mjs';
import {requestFingerprint, receiptEvents} from './delivery.mjs';
import {jiraStoryRevision} from './jira-requirements.mjs';
import {validateFieldMetadata, validateNativeFields, sameFieldValue as sameValue} from './native-fields.mjs';

const fieldId = value => typeof value === 'string' && /^(?:[a-z][a-zA-Z0-9]*|customfield_[1-9]\d*)$/.test(value);
const scalarId = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);
const labels = item => Array.isArray(item.fields?.labels) ? item.fields.labels : [];
const marker = row => `harness-filing-${row.filingId}`;
export function matchesJiraBugSource(original, current, row, target) {
  if (original.revision === current.revision) return true;
  const owned = link => row.workItemId && link.issue.key === row.workItemId && link.direction === 'inward' && row.links?.some(entry => entry.target === target && entry.typeId === link.type && ['DISPATCHING', 'VERIFIED'].includes(entry.state));
  return current.content === original.content && current.links.some(owned) && fingerprint(current.links.filter(link => !owned(link))) === fingerprint(original.links);
}
/** Ignore only this delivery's verified new backlinks; business edits still invalidate the captured source. */
export async function reconcileJiraBugStory(client, source, entries, observed) {
  if (!source.story || !entries.length) return source;
  const original = source.story.version, current = observed ?? jiraStoryRevision(client, await client.issue(source.story.id));
  if (current.revision === original.revision || current.content !== original.content) return source;
  const introduced = current.links.filter(link => !original.links.some(previous => fingerprint(previous) === fingerprint(link)));
  if (!introduced.length) return source;
  for (const link of introduced) {
    const row = entries.find(row => link.direction === 'inward' && row.workItemId === link.issue.key && row.sourceLinks?.some(value => value.target === source.story.id && value.typeId === link.type && value.sourceVersion.content === original.content) && row.links?.some(value => value.target === source.story.id && value.typeId === link.type && ['DISPATCHING', 'VERIFIED'].includes(value.state)));
    if (!row || !labels(await client.issue(row.workItemId)).includes(marker(row))) return source;
  }
  if (fingerprint(current.links.filter(link => !introduced.includes(link))) !== fingerprint(original.links)) return source;
  return {...source, story: {...source.story, version: current}};
}

/** Jira-native fields, issue links and attachments; delivery state remains shared. */
export function createJiraBugs(client) {
  const destination = {provider: 'jira', siteUrl: client.configuration.siteUrl, project: client.configuration.project};
  const read = key => client.issue(key);
  const id = item => {requireThat(jiraIssueKey(item?.key) && item.key.startsWith(client.configuration.project + '-'), 'Jira bug identity is incomplete.'); return item.key;};
  async function find(tag) {
    requireThat(/^harness-(?:filing-[a-f0-9-]{36}|defect-[a-f0-9]{12,64})$/.test(tag), 'Invalid Jira bug marker.');
    const result = await client.search(`labels = "${tag}"`, {fields: ['labels', 'status', 'issuetype', 'project'], maxItems: 100});
    const found = []; for (const value of result) {const item = await read(value.key); if (labels(item).includes(tag)) found.push(item);} return found;
  }
  async function metadata() {
    const project = await client.projectIdentity(), types = await client.list(`issue/createmeta/${project.key}/issuetypes`, {itemsKey: 'issueTypes'});
    const selection = client.configuration.issueTypes?.bug ?? 'Bug', candidates = types.filter(type => type.id === selection || type.name === selection);
    requireThat(candidates.length === 1 && scalarId(candidates[0].id) && candidates[0].subtask !== true, 'Select one available standalone Jira bug issue type.');
    const type = candidates[0], fields = await client.list(`issue/createmeta/${project.key}/issuetypes/${type.id}`, {itemsKey: 'fields', maxItems: 1000});
    validateFieldMetadata(fields);
    requireThat(fields.length > 0 && fields.every(field => fieldId(field.fieldId)), 'Jira bug field metadata is incomplete or ambiguous.');
    const permissions = await client.read(`mypermissions?projectKey=${project.key}&permissions=CREATE_ISSUES,CREATE_ATTACHMENTS,LINK_ISSUES`);
    requireThat(permissions.permissions?.CREATE_ISSUES?.havePermission === true, 'Jira bug creation permission is unavailable.');
    const schema = {project, type: {id: type.id, name: type.name}, fields, permissions: {attachments: permissions.permissions.CREATE_ATTACHMENTS?.havePermission === true, links: permissions.permissions.LINK_ISSUES?.havePermission === true}, limitations: ['Conditional Jira workflow rules are validated by Jira when creating the issue.']};
    return {...schema, fingerprint: fingerprint({destination, ...schema, configuration: client.configuration.bugs ?? {}})};
  }
  async function prepare(view, defect, revisions, metadata, drafts, intent, narrativeOptions, batch = []) {
    const defaults = client.configuration.bugs ?? {}, edited = draftMetadata(drafts, defect.fingerprint, defaults, defect.title, {structuredFields: true}), changed = revisions.find(row => row.caseId === defect.caseId);
    requireThat(edited.severity === undefined, 'Use the configured Jira field ID for severity.');
    const narrative = renderBugNarrative(view, defect, edited, changed, narrativeOptions);
    const fields = {...defaults.fields, ...edited.fields, project: {id: metadata.project.id}, issuetype: {id: metadata.type.id}, summary: edited.title,
      description: jiraTextDocument(ordinaryHtmlText(narrative.html), {links: narrative.references}), labels: [...new Set([...(defaults.labels ?? []), defect.fingerprint, marker(intent)])]};
    if (edited.priority !== undefined) fields.priority = typeof edited.priority === 'object' ? edited.priority : {id: String(edited.priority)};
    for (const name of edited.omitFields ?? []) {requireThat(!['project', 'issuetype', 'summary', 'description', 'labels'].includes(name), 'Cannot omit bug narrative or durable identity fields.'); delete fields[name];}
    data(fields, 256 * 1024);
    const review = validateNativeFields(metadata.fields, fields, {implicit: ['project', 'issuetype'], label: 'Jira bug'});
    if (view.reportAttachments?.length || defect.occurrences?.some(row => row.evidenceIds?.length)) requireThat(metadata.permissions.attachments, 'Jira attachment permission is unavailable.');
    const found = (await find(defect.fingerprint)).filter(item => !labels(item).includes(marker(intent)));
    requireThat(found.every(item => item.fields.status?.statusCategory?.key), 'Jira duplicate status metadata is incomplete.');
    const duplicates = {open: found.filter(item => item.fields.status.statusCategory.key !== 'done').map(id), closed: found.filter(item => item.fields.status.statusCategory.key === 'done').map(id)};
    const scope = view.source.scope, originStory = scope.kind === 'story' && jiraIssueKey(scope.storyId) ? scope.storyId : scope.siteUrl === destination.siteUrl && scope.project === destination.project && scope.selection?.kind === 'story' ? scope.selection.id : undefined;
    const requestedStory = view.bugStory?.id ?? (defaults.storyLink ? originStory : undefined);
    if (view.bugStory) requireThat(view.bugStory.provider === 'jira' && view.bugStory.siteUrl === destination.siteUrl && view.bugStory.project === destination.project, 'Explicit bug story belongs to another Jira destination.');
    const targets = [...new Set([...duplicates.closed, ...(requestedStory ? [requestedStory] : [])])], links = [];
    if (targets.length) {
      requireThat(metadata.permissions.links && typeof defaults.linkType === 'string', 'Configure a Jira issue-link type and link permission for the selected bug relations.');
      const available = await client.read('issueLinkType'), types = available.issueLinkTypes?.filter(type => type.id === defaults.linkType || type.name === defaults.linkType);
      requireThat(types?.length === 1 && scalarId(types[0].id), 'Configured Jira bug link type is unavailable or ambiguous.');
      for (const target of targets) {
        const issue = await read(target), current = jiraStoryRevision(client, issue);
        const baseline = row => row.sourceLinks?.find(link => link.target === target && link.typeId === types[0].id)?.sourceVersion;
        const original = baseline(intent) ?? batch.map(baseline).find(Boolean);
        if (original && original.revision !== current.revision) {
          const checked = await reconcileJiraBugStory(client, {story: {id: target, version: original}}, batch, current);
          requireThat(checked.story.version.revision === current.revision, 'Jira bug link source changed; reconcile the original preview.');
        }
        links.push({typeId: types[0].id, target: id(issue), sourceVersion: original ?? current});
      }
    }
    return {defect, type: metadata.type.id, body: {fields}, fields, fieldSpecifications: metadata.fields, schemaFingerprint: metadata.fingerprint, review, duplicates, revisions: changed ?? null, links};
  }
  function verify(after, item, row) {
    requireThat(labels(after).includes(row.fingerprint) && labels(after).includes(marker(row)), 'Jira bug did not verify its fingerprint and filing identity.');
    for (const [name, value] of Object.entries(item.fields)) requireThat(name === 'labels' ? value.every(label => labels(after).includes(label)) : sameValue(after.fields[name], value), `Bug field ${name} did not match its approved value at readback.`);
  }
  async function completeLinks(delivery, row, prepared, save) {
    row.links ??= [];
    for (const target of prepared.links) {
      let entry = row.links.find(entry => entry.typeId === target.typeId && entry.target === target.target);
      if (!entry) {entry = {...target, state: 'INTENT'}; row.links.push(entry); save();}
      const matches = issue => (issue.fields.issuelinks ?? []).some(link => link.type?.id === target.typeId && link.outwardIssue?.key === target.target);
      if (matches(await read(row.workItemId))) {entry.state = 'VERIFIED'; save(); continue;}
      requireThat(entry.state === 'INTENT', 'Jira issue-link acknowledgement is uncertain; reconcile the selected link before retrying.');
      const body = {type: {id: target.typeId}, inwardIssue: {key: row.workItemId}, outwardIssue: {key: target.target}};
      entry.state = 'DISPATCHING'; entry.receipt = delivery.receipt; entry.requestFingerprint = requestFingerprint('issueLink', 'POST', body); save();
      try {await delivery.write('link-bug', 'issueLink', body, {method: 'POST'});}
      catch (error) {if (error.delivery?.effect === 'not-executed') {entry.state = 'INTENT'; save();} throw error;}
      requireThat(matches(await read(row.workItemId)), 'Jira bug link did not verify.'); entry.state = 'VERIFIED'; save();
    }
  }
  const attachmentName = (row, record) => `harness-${row.filingId}-${record.sha256.slice(0, 24)}-${record.name ?? record.id + '.png'}`;
  async function recoverAttachment(row, record, attachment) {
    const issue = await read(row.workItemId), name = attachmentName(row, record);
    requireThat(Array.isArray(issue.fields.attachment), 'Jira bug attachment metadata is incomplete.');
    const matches = issue.fields.attachment.filter(item => attachment.id ? String(item.id) === String(attachment.id) : item.filename === name);
    requireThat(matches.length <= 1, 'Jira attachment identity is ambiguous; reconcile before retrying.');
    if (!matches.length) return;
    const matched = matches[0]; requireThat(matched.filename === name && matched.size === record.bytes, 'Jira attachment identity or size differs from the approved evidence.');
    requireThat(digest(await client.attachment(String(matched.id))) === record.sha256, 'Jira attachment bytes differ from the approved evidence.'); return String(matched.id);
  }
  // A preview and its later dispatch must use the same marker, including across processes.
  function filingId(executionId, defect, view) {
    const hex = fingerprint({destination, executionId, source: view.execution.freezeFingerprint, defect: defect.fingerprint});
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
  }
  async function identify(row, roots) {
    if (row.workItemId) return;
    const events = receiptEvents(roots, row.receipt);
    requireThat(events[0]?.sourceFingerprint === row.approval && events[0].kind === 'bugs', 'Jira receipt differs from approved bug delivery.');
    const acknowledged = events.find(event => event.operation === 'create-bug' && event.event === 'acknowledged' && event.requestFingerprint === row.requestFingerprint);
    if (acknowledged?.identity?.issueKey) row.workItemId = acknowledged.identity.issueKey;
    else {
      const found = await find(marker(row));
      requireThat(found.length === 1, 'Jira creation uncertain. No unique filing marker found. Do not recreate.');
      row.workItemId = id(found[0]);
    }
  }
  async function ensureBug(item, row, {save, source, planHash, requestFingerprint, approval, roots}) {
    if (row.operation) {
      requireThat(row.planHash === planHash && row.requestFingerprint === requestFingerprint && row.operation.source === source
        && fingerprint(row.operation.destination) === fingerprint(destination), 'Previously dispatched Jira bug plan changed. Reconcile the original request.');
      if (row.state === 'DUPLICATE' || row.state === 'COMPLETED') return;
      if (row.state !== 'INTENT') {await identify(row, roots); save();}
    }
    row.operation = {request: item.request, destination, source};
    Object.assign(row, {planHash, requestFingerprint, sourceLinks: item.links});
    if (!row.workItemId && item.duplicates.open.length) {
      row.state = 'DUPLICATE'; row.workItemId = item.duplicates.open[0]; save(); return;
    }
    const delivery = client.delivery('bugs', true, approval);
    if (!row.workItemId) {
      Object.assign(row, {state: 'DISPATCHING', receipt: delivery.receipt, approval}); save();
      try {
        const created = await delivery.write('create-bug', item.request.route, item.request.body, {method: 'POST', onIdentity(identity) {
          row.workItemId = identity.issueKey; row.state = 'IDENTIFIED'; save();
        }});
        row.workItemId = id(created); row.state = 'IDENTIFIED'; save();
      } catch (error) {
        row.state = error.delivery?.effect === 'not-executed' ? 'INTENT' : 'UNCERTAIN'; save(); throw error;
      }
    }
    verify(await read(row.workItemId), item, row);
    await completeLinks(delivery, row, item, save);
    return delivery;
  }
  async function reconcile(journal, view, roots) {
    for (const row of journal.value.entries) {
      requireThat(row.operation?.source === view.execution.freezeFingerprint && fingerprint(row.operation.destination) === fingerprint(destination)
        && requestFingerprint('issue', 'POST', row.operation.request.body) === row.requestFingerprint, 'Jira bug request or destination changed.');
      if (['DUPLICATE', 'INTENT', 'COMPLETED'].includes(row.state)) continue;
      await identify(row, roots);
      journal.save(journal.value);
      verify(await read(row.workItemId), row.operation.request.body, row);
      row.state = 'IDENTIFIED'; journal.save(journal.value);
    }
    return {mode: 'reconciled', bugs: journal.value.entries.map(row => ({fingerprint: row.fingerprint, id: row.workItemId ?? null, state: row.state}))};
  }
  return {destination, metadata, prepare, ensureBug, filingId, reconcile,
    attachmentRequest: (row, record, bytes) => client.attachmentRequest(row.workItemId, bytes, attachmentName(row, record)),
    attachmentIdentity(result) {requireThat(Array.isArray(result) && result.length === 1 && /^[1-9]\d{0,19}$/.test(String(result[0]?.id)), 'Jira attachment upload returned an invalid identity.'); return String(result[0].id);},
    recoverAttachment, async verifyAttachment(delivery, row, attachment, record) {requireThat(await recoverAttachment(row, record, attachment) === String(attachment.id), 'Jira bug attachment did not verify.'); attachment.url = `${destination.siteUrl}/rest/api/3/attachment/content/${attachment.id}`;}
  };
}
