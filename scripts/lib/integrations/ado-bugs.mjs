import {fingerprint, requireThat} from '../execution-core/data.mjs';
import {adoId, workItemLinkId} from './config.mjs';
import {adoRequestFingerprint} from './ado-client.mjs';
import {loadBugSchema, inspectBugFields, equivalentFieldValue, validFieldType} from './bug-fields.mjs';
import {normalizeParagraphSpacing} from './ado-html.mjs';
import {escapeHtml} from '../reporting/render.mjs';
import {bugScreenshots, renderBugNarrative, draftMetadata, executionBugEvidence} from '../execute/bug-narrative.mjs';
import {executionBugObservation} from '../execute/report.mjs';

export const workItem = async (client, id) => {const item = await client.read(`wit/workitems/${adoId(id)}?$expand=relations&api-version=7.1`); requireThat(adoId(item.id) === adoId(id) && Number.isInteger(item.rev) && item.rev > 0 && item.fields, 'Bug readback has an invalid identity.'); await client.requireWorkItemProject(item); return item;};
const correlationTag = tag => /^harness-(?:defect|filing)-[a-f0-9]+$/i.test(tag);
export async function bugMetadata(client) {
  return loadBugSchema(client, {refresh: true});
}
async function validatePath(client, group, path) {
  if (!path) return;
  const project = await client.projectIdentity(), parts = path.split('\\'); requireThat(parts[0].toLowerCase() === project.name.toLowerCase(), 'Bug path belongs to another project.');
  const suffix = parts.slice(1).map(encodeURIComponent).join('/'), found = await client.cachedRead(`wit/classificationnodes/${group}${suffix ? `/${suffix}` : ''}?api-version=7.1`);
  const nodeParts = typeof found.path === 'string' ? found.path.replace(/^\\/, '').split('\\') : [];
  const structure = group === 'areas' ? 'area' : 'iteration';
  requireThat(nodeParts[1]?.toLowerCase() === structure && [nodeParts[0], ...nodeParts.slice(2)].join('\\').toLowerCase() === path.toLowerCase(), 'ADO area/iteration path did not match.');
}
export async function prepareBug(client, view, defect, revisions, metadata, drafts, retainedRequest) {
  const defaults = client.configuration.bugs ?? {}, edited = draftMetadata(drafts, defect.fingerprint, defaults, defect.title), changed = revisions.find(item => item.caseId === defect.caseId);
  const fields = {...defaults.fields, ...(defaults.tags?.length ? {'System.Tags': defaults.tags.join('; ')} : {}), ...edited.fields, [metadata.mappings.title]: edited.title};
  let paths = {};
  if (defaults.pathsFrom) {
    requireThat(defaults.pathsFrom !== 'story' || view.source.scope.kind === 'story', 'pathsFrom:story requires story scope.');
    const parent = await workItem(client, defaults.pathsFrom === 'story' ? view.source.scope.storyId : defect.caseId); paths = parent.fields;
  }
  for (const [name, configured] of [['System.AreaPath', defaults.areaPath], ['System.IterationPath', defaults.iterationPath]]) if (metadata.fields.some(field => field.referenceName === name)) fields[name] ??= configured ?? paths[name] ?? (await client.projectIdentity()).name;
  if (defaults.assignedTo) fields['System.AssignedTo'] ??= defaults.assignedTo;
  if (edited.priority !== undefined) fields['Microsoft.VSTS.Common.Priority'] = edited.priority;
  if (edited.severity !== undefined) fields['Microsoft.VSTS.Common.Severity'] = edited.severity;
  const attachments = (view.reportAttachments ?? executionBugEvidence(view, defect).map(item => item.record))
    .filter(record => record.bytes <= (defaults.maxAttachmentBytes ?? 2 * 1024 * 1024));
  requireThat(metadata.mappings.reproSteps || metadata.mappings.description, 'Configure an available bug narrative field mapping.');
  const narrativeFields = [...new Set([metadata.mappings.reproSteps, metadata.mappings.description].filter(Boolean))];
  // Only a request that already dispatched can retain the previous layout.
  const legacy = retainedRequest && edited.configuration === undefined ? renderBugNarrative(view, defect, edited, changed, {legacy: true}) : null;
  const retainedLegacy = legacy && narrativeFields.every(field => retainedRequest.body.some(entry => entry.path === `/fields/${field}` && entry.value === legacy.html));
  const recordedObservation = !retainedLegacy && !view.reportContext && edited.actual === undefined ? executionBugObservation(view, defect) : '';
  const {html, actual} = retainedLegacy ? legacy : renderBugNarrative(view, defect, edited, changed, {attachments, recordedObservation});
  for (const name of narrativeFields) fields[name] = html;
  for (const name of ['expected', 'actual']) if (metadata.mappings[name] && edited[name] !== undefined) {const spec = metadata.fields.find(field => field.referenceName === metadata.mappings[name]), value = name === 'actual' ? actual : edited[name]; fields[metadata.mappings[name]] = /^html$/i.test(spec?.type ?? '') ? `<pre>${escapeHtml(value)}</pre>` : value;}
  for (const name of edited.omitFields ?? []) {requireThat(!Object.values(metadata.mappings).includes(name), 'Cannot omit bug narrative fields.'); delete fields[name];}
  requireThat(!String(fields['System.Tags'] ?? '').split(';').some(tag => correlationTag(tag.trim())), 'Harness correlation tags are not supported. Review the proposed Tags field.');
  const inspection = inspectBugFields(metadata, fields);
  if (!inspection.ready) {const details = inspection.problems.map(problem => problem.code === 'allowed-value' ? `Bug field ${problem.field} is outside its allowed values.` : ['unavailable', 'read-only'].includes(problem.code) ? `Bug field ${problem.field} is unavailable or read-only.` : problem.code === 'required' ? `Required bug field ${problem.field} needs a supplied value or configured default.` : `${problem.field}:${problem.code}`); const error = new Error(`Bug fields need review: ${details.join(' ')}`); error.fieldProblems = inspection.problems; error.fieldReview = inspection.review; throw error;}
  await validatePath(client, 'areas', fields['System.AreaPath']); await validatePath(client, 'iterations', fields['System.IterationPath']);
  const body = Object.entries(fields).map(([name, value]) => ({op: 'add', path: `/fields/${name}`, value}));
  // A dispatched request keeps its approved links across a change to the default.
  if (retainedRequest) body.push(...retainedRequest.body.filter(row => row.path === '/relations/-'));
  else if (defaults.storyLink !== false && view.source.scope.kind === 'story') {
    const rel = defaults.storyLink === true || defaults.storyLink === 'related' ? 'System.LinkTypes.Related' : 'System.LinkTypes.Hierarchy-Reverse';
    body.push({op: 'add', path: '/relations/-', value: {rel, url: `${client.configuration.organizationUrl}/_apis/wit/workitems/${view.source.scope.storyId}`}});
  }
  await client.validateWorkItem(metadata.type, body, {fresh: true});
  const request = {route: `wit/workitems/$${encodeURIComponent(metadata.type)}?api-version=7.1`, method: 'POST', body};
  const fieldSpecifications = metadata.fields.filter(field => Object.hasOwn(fields, field.referenceName)).map(({referenceName, type, isIdentity}) => ({referenceName, type, isIdentity}));
  const executionAttachments = !view.reportAttachments && !retainedLegacy ? bugScreenshots(attachments).map(({id, name, kind, bytes, sha256}) => ({name: name ?? `${id}.png`, kind, bytes, sha256})) : [];
  return {defect, type: metadata.type, request, fields, fieldSpecifications, schemaFingerprint: metadata.fingerprint, review: inspection.review, revisions: changed ?? null, executionAttachments};
}

// Older standalone reports retained the approved fields and relation choices separately.
export async function legacyBugOperation(client, row, view, preview) {
  const original = preview?.bugs.find(bug => bug.fingerprint === row.fingerprint);
  const {organizationUrl, project} = client.configuration;
  if (!original || original.request || !row.bodyFingerprint || !Array.isArray(original.duplicates?.closed) ||
      preview.destination.organizationUrl !== organizationUrl || preview.destination.project !== project || row.planHash !== fingerprint(original)) return;
  const related = id => ({op: 'add', path: '/relations/-', value: {rel: 'System.LinkTypes.Related', url: `${organizationUrl}/_apis/wit/workitems/${adoId(id)}`}});
  const body = [...Object.entries(original.fields).map(([name, value]) => ({op: 'add', path: `/fields/${name}`, value})), ...original.duplicates.closed.map(related)];
  const candidates = view.source.scope.kind === 'story' ? [body, [...body, related(view.source.scope.storyId)]] : [body];
  const route = `wit/workitems/$${encodeURIComponent(original.type)}?api-version=7.1`, method = 'POST';
  const exact = candidates.find(patch => fingerprint(patch) === row.bodyFingerprint && adoRequestFingerprint(route, method, patch) === row.requestFingerprint);
  if (!exact) return;
  const schema = await loadBugSchema(client);
  requireThat(schema.type === original.type, 'The approved legacy bug type differs from the configured type.');
  return {type: original.type, request: {route, method, body: exact}, legacyPreview: original, fieldSpecifications: schema.fields,
    organizationUrl, projectId: (await client.projectIdentity()).id, source: view.execution.freezeFingerprint};
}

export async function verifyBug(client, operation, id, userConfirmed = false) {
  const item = await workItem(client, id), project = await client.projectIdentity();
  const verify = async target => {
    await client.requireWorkItemProject(target);
    requireThat(target.id === id && target.fields['System.WorkItemType']?.toLowerCase() === operation.type.toLowerCase(), 'Bug readback type or ID differs from the approved creation.');
    for (const row of operation.request.body) {
      if (row.path === '/relations/-') {
        const linkId = workItemLinkId(row.value.url, client.configuration.organizationUrl, project);
        requireThat(linkId && (target.relations ?? []).some(relation => relation.rel === row.value.rel && workItemLinkId(relation.url, client.configuration.organizationUrl, project) === linkId), 'Bug readback lacks an approved relationship.');
        continue;
      }
      const name = row.path.slice('/fields/'.length), value = row.value;
      const actual = target.fields[name], spec = operation.fieldSpecifications.find(field => field.referenceName === name);
      const matches = name === 'System.Tags' ? String(value).split(';').map(tag => tag.trim()).filter(tag => tag && !(operation.legacyPreview && correlationTag(tag))).every(tag => String(actual ?? '').split(';').map(tag => tag.trim()).includes(tag))
        : ['System.AreaPath', 'System.IterationPath'].includes(name) ? typeof actual === 'string' && actual.toLowerCase() === String(value).toLowerCase()
        : spec && equivalentFieldValue(spec, value, actual);
      const equivalentHtml = !matches && spec?.type?.toLowerCase() === 'html'
        && typeof value === 'string' && typeof actual === 'string' && validFieldType(spec, value) && validFieldType(spec, actual)
        && normalizeParagraphSpacing(value) === normalizeParagraphSpacing(actual);
      requireThat(matches || equivalentHtml, `Bug field ${name} did not match its approved value at readback.`);
    }
  };
  await verify(item);
  if (userConfirmed && item.rev !== 1) {
    const original = await client.read(`wit/workitems/${id}/revisions/1?$expand=relations&api-version=7.1`);
    requireThat(original.rev === 1, 'The original bug revision could not be verified.');
    await verify(original);
  }
  return item;
}
