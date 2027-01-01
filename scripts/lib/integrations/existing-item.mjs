import {data, digest, fingerprint, requireThat} from '../execution-core/data.mjs';
import {secretFindings} from '../package-validation.mjs';
import {adoId, adoGuid, workItemLinkId} from './config.mjs';
import {jiraIssueKey} from './jira-config.mjs';
import {htmlToText} from './ado-steps.mjs';
import {bugWorkItemType} from './bug-fields.mjs';
import {readJiraAdf} from './jira-adf.mjs';

const fields = ['title', 'description', 'reproSteps', 'expected', 'actual', 'prerequisites', 'role', 'data', 'configuration', 'environment', 'build', 'fix', 'resolution'];
const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]|(?:https?|javascript|data|file):\/\/|(?:javascript|file):|[\w.+-]+@[\w.-]+\.\w+|\b(?:bearer\s+\S+|(?:password|secret|token|api[-_ ]?key|authorization|cookie|phone|email|ssn)\s*[:=]\s*\S+)|(?:\d[ -]?){13,19}\b/i;
const personal = /\b(?:pwd|passphrase|authorization|ssn|phone|e[-_ ]?mail|access[-_ ]?token)["']?\s*(?:[:=]|\s)\s*\S+|\b\d{3}-\d{2}-\d{4}\b|(?:\+\d{1,3}[-. ]*)?\(\d{2,4}\)[-. ]*\d{3}[-. ]*\d{4}\b|(?:\b\d{3}[-. ]){2}\d{4}\b/i;
export function reviewedText(value, max = 4000) {
  requireThat(typeof value === 'string' && !personal.test(value), 'Sensitive context must be withheld.');
  requireThat(typeof value === 'string' && value.trim() && value.length <= max && !unsafe.test(value) && !secretFindings('review.txt', value).length, 'Review and sanitize bounded text before use.');
  return value;
}
export function decode(value, jira, label, omitted) {
  if (value == null) return null;
  try {
    let text;
    if (jira && value.type === 'doc') {
      const result = readJiraAdf(value);
      if (result.omissions.length || result.links.length) omitted.push(label + ' contains unsupported content or links');
      text = result.text;
    } else if (typeof value === 'string') {
      if (!jira && /<(?:script|style|iframe|img|a)\b/i.test(value)) omitted.push(label + ' contains embedded content or links');
      text = jira ? value : htmlToText(value.replace(/<(script|style|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ''), {rendered: true});
    } else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
    else if (jira && !value.accountId && !value.emailAddress) text = value.value ?? value.name;
    if (text === '') return null;
    return reviewedText(text, 16000);
  } catch {
    omitted.push(label + ' withheld for size, privacy or unsupported format');
    return null;
  }
}
export function itemProvider(client) {
  const {siteUrl, organizationUrl} = client.configuration;
  requireThat(Boolean(siteUrl) !== Boolean(organizationUrl), 'Ambiguous or unsupported issue destination.');
  return siteUrl ? 'jira' : 'ado';
}
export function checkItemKey(client, key) {
  if (itemProvider(client) === 'jira') requireThat(jiraIssueKey(key) && key.startsWith(client.configuration.project + '-'), 'Select a Jira key in the configured project.');
  else adoId(key);
}

/** Read only mapped fields. Raw provider data and actor details never enter the capture. */
export async function readExistingItem(client, key, {extra = [], links = false, fresh = false} = {}) {
  checkItemKey(client, key);
  const config = client.configuration, provider = itemProvider(client), jira = provider === 'jira';
  const type = jira ? config.issueTypes?.bug ?? 'Bug' : await bugWorkItemType(route => fresh ? client.read(route) : client.cachedRead(route), config.bugs ?? {});
  const map = {...(jira ? {title: 'summary', description: 'description', environment: 'environment', resolution: 'resolution'}
    : {title: 'System.Title', description: 'System.Description', reproSteps: 'Microsoft.VSTS.TCM.ReproSteps',
      environment: 'Microsoft.VSTS.TCM.SystemInfo', build: 'Microsoft.VSTS.Build.FoundIn'}), ...config.bugs?.fieldMap};
  const names = [...new Set([...Object.values(map), ...extra, ...(jira ? ['project', 'issuetype', 'status', 'updated', ...(links ? ['issuelinks', 'attachment'] : [])]
    : ['System.WorkItemType', 'System.TeamProject', 'System.State', 'System.Reason'])])];
  requireThat(names.length <= 64 && names.every(name => /^[a-z][a-z0-9_.]{0,199}$/i.test(name)), 'Invalid item field selection.');
  const actor = fingerprint((await client.identity({fresh})).accountId), project = await client.projectIdentity();
  const row = await client.read(jira ? `issue/${key}?fields=${names.join(',')}` :
    `wit/workitems/${adoId(key)}?fields=${names.join(',')}&api-version=7.1`);
  if (jira) await client.requireIssueProject(row);
  else await client.requireWorkItemProject(row);
  const f = row.fields, nativeType = jira ? f.issuetype?.name : f['System.WorkItemType'];
  requireThat((jira ? row.key === key && /^\d+$/.test(String(f.issuetype?.id)) : row.id === adoId(key)) && typeof nativeType === 'string', 'Original item identity mismatch.');
  requireThat(type === nativeType || jira && type === String(f.issuetype.id), 'Original item does not match the configured defect type.');
  const revision = jira ? f.updated : row.rev;
  requireThat(jira ? typeof revision === 'string' && Number.isFinite(Date.parse(revision)) : Number.isSafeInteger(revision) && revision > 0, 'Missing item revision.');
  const state = reviewedText(jira ? f.status?.name : f['System.State'], 150);
  const target = {provider, key, id: row.id, site: config.siteUrl ?? config.organizationUrl, project: config.project, projectId: project.id,
    type: reviewedText(nativeType, 150), typeId: jira ? String(f.issuetype.id) : nativeType, actor, mapping: fingerprint(map)};
  const omitted = [], values = Object.fromEntries(fields.map(name => [name, decode(f[map[name]], jira, name, omitted)]));
  const status = jira ? {state, id: String(f.status.id), category: f.status.statusCategory?.key ?? null, resolution: f.resolution?.id ?? null}
    : {state, reason: decode(f['System.Reason'], false, 'reason', omitted)};
  const url = jira ? `${target.site}/browse/${key}` : `${target.site}/${encodeURIComponent(project.name)}/_workitems/edit/${key}`;
  const content = fingerprint(Object.fromEntries([...Object.values(map), ...(jira ? ['status'] : ['System.State', 'System.Reason'])].map(name => [name, f[name] ?? null])));
  const item = data({target, revision, status, content, url, values, omitted});
  let relations;
  if (links && !jira) {
    const detail = await client.read(`wit/workitems/${key}?$expand=relations&api-version=7.1`);
    await client.requireWorkItemProject(detail);
    requireThat(detail.id === row.id && detail.rev === revision, 'Item changed during relation lookup.');
    relations = detail.relations ?? [];
  }
  return {item, fields: f, relations, project};
}

/** Optional, explicitly selected supporting context. Never use a URL supplied by an item as a request. */
export async function supportingDetails(client, current, {comments = [], attachments = [], links = false}) {
  const {item: {target}, fields: f, relations, project} = current, jira = target.provider === 'jira';
  const omitted = [], notes = [], files = [], related = [];
  requireThat(Array.isArray(comments) && comments.length <= 10 && Array.isArray(attachments) && attachments.length <= 3, 'Select bounded supporting details.');
  for (const id of comments) {
    requireThat(/^[1-9]\d{0,18}$/.test(String(id)), 'Invalid comment selection.');
    const row = await client.read(jira ? `issue/${target.key}/comment/${id}` : `wit/workitems/${target.key}/comments/${id}?api-version=7.1-preview.4`);
    requireThat(String(row.id ?? row.commentId) === String(id) && (jira || row.workItemId === target.id && !row.isDeleted), 'Comment identity mismatch.');
    notes.push({id, text: decode(jira ? row.body : row.text, jira, 'comment', omitted)});
  }
  if (links) {
    const all = jira ? f.issuelinks ?? [] : relations;
    if (all.length > 50) omitted.push('Links after the first 50');
    for (const row of all.slice(0, 50)) {
      const id = jira ? (row.inwardIssue ?? row.outwardIssue)?.key : workItemLinkId(row.url, target.site, project);
      if (jira ? jiraIssueKey(id) && id.startsWith(target.project + '-') : id) related.push(id);
    }
  }
  for (const id of attachments) {
    const found = jira ? /^[1-9]\d{0,19}$/.test(id) && f.attachment?.find(row => String(row.id) === id)
      : adoGuid(id) && relations.find(row => row.rel === 'AttachedFile' && row.url === `${target.site}/_apis/wit/attachments/${id}`);
    const name = found?.filename ?? found?.attributes?.name, bytes = found?.size ?? found?.attributes?.resourceSize;
    requireThat(found && /\.(txt|md|json)$/i.test(name) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 16000, 'Only selected small text evidence on this item is eligible.');
    const content = await client.attachment(id);
    requireThat(content.length === bytes, 'Attachment size mismatch.');
    files.push({id, sha256: digest(content), text: decode(new TextDecoder('utf-8', {fatal: true}).decode(content), true, 'attachment', omitted)});
  }
  return data({notes, files, related, omitted});
}
