import {data, integer, keys, unique} from '../execution-core/data.mjs';
import {adoId, adoGuid, workItemLinkId} from './config.mjs';
import {checkItemKey, decode, reviewedText, supportingDetails} from './existing-item.mjs';
import {selectedTestManagement, trackerProvider} from './selection.mjs';
import {createAdoTestSource} from './ado-source.mjs';

export const jira = client => trackerProvider(client) === 'jira';
export const numeric = id => ['number','string'].includes(typeof id) && /^[1-9]\d{0,19}$/.test(String(id));
export function check(ok, code = 'invalid-selection') {
  if (!ok) throw Object.assign(new Error(code), {trackerCode: code});
}
// Only a work-item update is a JSON Patch document. An object-bodied PATCH (for
// example Azure's documented comment update) is plain JSON and has no /rev test.
export const jsonPatch = request => (request.method === 'PATCH' || request.operation === 'create-task' && request.method === 'POST') && Array.isArray(request.body);
export const revisionGuarded = request => jsonPatch(request) && request.body[0]?.op === 'test' && request.body[0].path === '/rev';
export function problem(error) {
  return error.trackerCode ?? ([401,403,404].includes(error.status) ? 'inaccessible' : error.status === 429 ? 'rate-limited' :
    error.status ? 'native-request-rejected' : 'incomplete-or-unsupported');
}
export function list(values, max = 20, min = 1) {
  check(Array.isArray(values) && integer(values.length, min, max));
  unique(values.map(String), 'selections');
  return values;
}
export function fieldNames(client, names) {
  const pattern = jira(client) ? /^[A-Za-z][A-Za-z0-9_]{0,149}$/ : /^[A-Za-z][A-Za-z0-9_.]{0,149}$/;
  check(list(names, 32, 0).every(name => typeof name === 'string' && pattern.test(name) &&
    !/password|secret|token|credential|cookie|apikey|^comment$|^changelog$|^attachment$|^issuelinks$|^System\.History$/i.test(name)), 'invalid-fields');
  return names;
}

export function selectedKey(client, value, identity) {
  check(typeof value === 'string' || integer(value, 1), 'invalid-id-or-url');
  const {siteUrl, organizationUrl, project} = client.configuration;
  const prefix = siteUrl ? siteUrl + '/browse/' : organizationUrl + '/' + encodeURIComponent(project) + '/_workitems/edit/';
  if (!siteUrl && identity && String(value).startsWith(organizationUrl + '/')) {
    const parts = value.slice(organizationUrl.length + 1).split('/');
    check(parts.length === 4 && parts[1] === '_workitems' && parts[2] === 'edit' &&
      [identity.id,identity.name].some(alias => encodeURIComponent(alias).toLowerCase() === parts[0].toLowerCase()),'invalid-project-id-or-url');
    return adoId(parts[3]);
  }
  const key = String(value).startsWith(prefix) ? value.slice(prefix.length) : value;
  try {checkItemKey(client, key);} catch {check(false,'invalid-project-id-or-url');}
  return siteUrl ? key : adoId(key);
}

function jiraExtras(links,attachments) {
  return [...(links ? ['issuelinks','parent','subtasks'] : []), ...(attachments ? ['attachment'] : [])];
}

/** Shared selected-item evidence. Callers retain native values only in memory. */
export async function readSelected(client, selection, names = [], links = false, supplied, attachments = false) {
  const j = jira(client), project = await client.projectIdentity();
  const byId = j && numeric(selection);
  const key = byId ? String(selection) : selectedKey(client, selection, project);
  const required = j ? ['project','issuetype','status','updated', ...jiraExtras(links,attachments)]
    : ['System.TeamProject','System.WorkItemType','System.State'];
  const fields = [...new Set([...required, ...fieldNames(client, names)])].join(',');
  const row = supplied ?? await client.read(j ? `issue/${key}?fields=${fields}` :
    `wit/workitems/${key}?fields=${fields}&api-version=7.1`);
  if (j) await client.requireIssueProject(row);
  else await client.requireWorkItemProject(row);
  const f = row.fields, type = reviewedText(j ? f.issuetype.name : f['System.WorkItemType'], 150);
  const revision = j ? f.updated : row.rev, site = client.configuration.siteUrl ?? client.configuration.organizationUrl;
  check(j ? (byId ? String(row.id) === key : row.key === key) && numeric(f.issuetype.id) && typeof revision === 'string' && Number.isFinite(Date.parse(revision))
    : row.id === key && integer(revision, 1), 'identity-or-revision-mismatch');
  const target = {provider: trackerProvider(client), site, project: client.configuration.project, projectId: project.id, key:j ? row.key : key, id: row.id, type,
    typeId: j ? String(f.issuetype.id) : type};
  const url = j ? site + '/browse/' + target.key : site + '/' + encodeURIComponent(project.name) + '/_workitems/edit/' + key;
  const item = {target, url, revision, state: reviewedText(j ? f.status.name : f['System.State'], 150)};
  let relations = [];
  if (!j && (links || attachments)) {
    // Azure expansion and a fields projection are separate request shapes.
    const detail = await client.read(`wit/workitems/${key}?$expand=relations&api-version=7.1`);
    await client.requireWorkItemProject(detail);
    check(detail.id === key && detail.rev === revision && Array.isArray(detail.relations ?? []),'stale-relations');
    relations = detail.relations ?? [];
  }
  return {item, project, fields:f, relations};
}

export function related(current) {
  const {item: {target}, fields, relations, project} = current;
  if (target.provider === 'ado') return relations.filter(r => r.rel !== 'AttachedFile').map(r =>
    ({type: r.rel, key: workItemLinkId(r.url, target.site, project)}));
  return [...(fields.parent ? [{type:'parent', key:fields.parent.key}] : []),
    ...(fields.subtasks ?? []).map(child => ({type:'child', key:child.key})),
    ...(fields.issuelinks ?? []).map(link => ({type:link.type.id, direction:link.outwardIssue ? 'outward' : 'inward',
      key:(link.outwardIssue ?? link.inwardIssue).key}))];
}

export async function selectedComment(client, key, id, edit = false) {
  check(numeric(id));
  key = selectedKey(client, key);
  const row = await client.read(jira(client) ? `issue/${key}/comment/${id}` :
    `wit/workitems/${key}/comments/${adoId(id)}?api-version=7.1-preview.4` + (edit ? '&$expand=all' : ''));
  check(String(row.id ?? row.commentId) === String(id) && (jira(client) || row.workItemId === key && !row.isDeleted), 'wrong-comment');
  return row;
}

async function discussion(client, key, options, omitted) {
  keys(options, ['ids','limit','contains','author'], 'discussion');
  const {ids, limit = 5, contains = '', author} = options, j = jira(client);
  check(integer(limit, 1, 20) && typeof contains === 'string' && contains.length <= 200 && (!author || typeof author === 'string'));
  const rows = [], seen = new Set(), cursors = new Set();
  let cursor, scanned = 0, total, complete = false;
  function add(row) {
    const id = String(row.id ?? row.commentId), actor = j ? row.author?.accountId : row.createdBy?.id;
    check(typeof actor === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(actor),'missing-comment-author');
    check(numeric(id) && !seen.has(id) && (j || row.workItemId === key && !row.isDeleted), 'incomplete-comment-page');
    const revision = j ? row.updated : row.version;
    if (j ? typeof revision !== 'string' || !Number.isFinite(Date.parse(revision)) : !integer(revision,1)) omitted.push('comment revision unavailable');
    seen.add(id); scanned++;
    if (author && author !== actor) return;
    const text = decode(j ? row.body : row.text, j, 'comment', omitted);
    if (!contains || text?.toLowerCase().includes(contains.toLowerCase())) rows.push({id, text, author:actor ?? null,
      revision:revision ?? null});
  }
  if (ids) {
    check(options.limit === undefined);
    for (const id of list(ids, 10)) add(await selectedComment(client, key, id));
    complete = true;
  } else for (let page = 0; page < 5; page++) {
    const count = contains || author ? 20 : limit - rows.length;
    const result = await client.read(j ? `issue/${key}/comment?orderBy=-created&startAt=${scanned}&maxResults=${count}` :
      `wit/workitems/${key}/comments?$top=${count}&order=desc&api-version=7.1-preview.4` + (cursor ? '&' + new URLSearchParams({continuationToken:cursor}) : ''));
    const batch = result.comments;
    check(Array.isArray(batch) && batch.length <= count && (!j || result.startAt === scanned), 'incomplete-comment-page');
    total ??= j ? result.total : result.totalCount;
    check(integer(total, scanned + batch.length) && total === (j ? result.total : result.totalCount), 'incomplete-comment-total');
    for (const row of batch) add(row);
    complete = scanned === total && rows.length <= limit;
    if (scanned === total || rows.length >= limit || !batch.length) break;
    cursor = result.continuationToken;
    if (!j) {
      if (!cursor) break;
      check(typeof cursor === 'string' && cursor.length <= 2048 && !cursors.has(cursor), 'repeated-comment-cursor');
      cursors.add(cursor);
    }
  }
  return {comments:rows.slice(0, ids ? ids.length : limit), scanned, complete};
}

async function history(client, key, options, names, omitted) {
  keys(options, ['offset','limit'], 'history');
  const {offset = 0, limit = 5} = options, j = jira(client);
  check(integer(offset, 0, 10000) && integer(limit, 1, 20));
  const page = await client.read(j ? `issue/${key}/changelog?startAt=${offset}&maxResults=${limit}` :
    `wit/workitems/${key}/updates?$skip=${offset}&$top=${limit + 1}&api-version=7.1`);
  const values = j ? page.values : page.value;
  check(Array.isArray(values) && values.length <= limit + Number(!j) && (!j || page.startAt === offset && integer(page.total, offset + values.length)));
  unique(values.map(row => String(j ? row.id : row.rev)), 'history revisions');
  const rows = values.slice(0, limit).map(row => {
    check(j ? numeric(row.id) : row.workItemId === key && integer(row.rev, 1));
    const changes = j ? row.items : Object.entries(row.fields ?? {}).map(([fieldId, delta]) => ({fieldId, ...delta}));
    return {revision:j ? row.id : row.rev, changes:changes.filter(c => names.includes(c.fieldId)).map(c => ({field:c.fieldId,
      from:decode(j ? c.fromString : c.oldValue, j, 'history', omitted), to:decode(j ? c.toString : c.newValue, j, 'history', omitted)}))};
  });
  return {offset, rows, complete:j ? page.total === offset + rows.length : values.length <= limit};
}

async function projectItem(client, current, input, names) {
  const {item, fields, relations} = current, {key, site} = item.target, j = jira(client), omitted = [];
  for (const name of names) if (!Object.hasOwn(fields,name)) omitted.push(name + ' absent or inaccessible');
  const result = {...item, fields:Object.fromEntries(names.map(name => {
    const value = fields[name];
    if (Array.isArray(value) && value.length <= 100) return [name,value.map(v => decode(v,j,name,omitted))];
    if (value && (j ? value.accountId : adoGuid(value.id))) return [name,{id:j ? reviewedText(value.accountId,200) : value.id}];
    return [name,decode(value,j,name,omitted)];
  }))};
  if (input.comments) result.discussion = await discussion(client, key, input.comments, omitted);
  if (input.history) result.history = await history(client, key, input.history, names, omitted);
  if (input.links) {
    if (j && !Array.isArray(fields.issuelinks)) omitted.push('Issue links unavailable');
    const selection = input.links === true ? {} : input.links;
    keys(selection,['items','types'],'links');
    const wanted = selection.items && list(selection.items,10).map(value => selectedKey(client,value,current.project));
    const types = selection.types && list(selection.types,10).map(value => reviewedText(value,150));
    const links = related(current).filter(link => !wanted || wanted.includes(link.key));
    if (wanted?.some(id => !links.some(link => link.key === id))) omitted.push('requested link absent or inaccessible');
    result.links = [];
    for (const link of links.slice(0, 10)) {
      try {
        const {item:other} = await readSelected(client, selectedKey(client,link.key));
        if (types && !types.includes(other.target.typeId) && !types.includes(other.target.type)) continue;
        result.links.push({...link, type:reviewedText(link.type), item:other});
      } catch {omitted.push('inaccessible or foreign link');}
    }
    if (links.length > 10) omitted.push('links after 10');
  }
  if (input.attachments) {
    if (j && !Array.isArray(fields.attachment)) omitted.push('Attachment metadata unavailable');
    const files = j ? fields.attachment ?? [] : relations.filter(r => r.rel === 'AttachedFile');
    result.attachments = files.slice(0, 20).map(r => {
      const id = j ? String(r.id) : r.url.slice((site + '/_apis/wit/attachments/').length);
      check(j ? numeric(id) : adoGuid(id) && r.url === site + '/_apis/wit/attachments/' + id);
      return {id, name:reviewedText(j ? r.filename : r.attributes.name, 255), bytes:(j ? r.size : r.attributes.resourceSize) ?? null};
    });
    if (files.length > 20) omitted.push('attachments after 20');
    if (input.attachments !== true) {
      const selected = await supportingDetails(client, current, {attachments:list(input.attachments, 3)});
      result.files = selected.files; omitted.push(...selected.omitted);
    }
  }
  return {...result, omitted, complete:!omitted.length && result.discussion?.complete !== false && result.history?.complete !== false};
}

async function search(client, query, limit, names) {
  reviewedText(query, 2000);
  if (jira(client)) return client.search(query, {bounded:true, maxItems:limit, fields:[...names,'issuetype','status','updated']});
  // Accept a WIQL predicate only. Check balance outside literals before wrapping it.
  const bare = query.replace(/'(?:[^']|'')*'/g, '');
  check(!/['";\r\n]|\b(select|from|where|order|asof|mode)\b|--|\/\*/i.test(bare) && /\[System\.[\w.]+\]|\[[A-Za-z][\w.]+\]/.test(bare));
  let depth = 0;
  for (const c of bare) {if (c === '(') depth++; if (c === ')') check(--depth >= 0);}
  check(depth === 0);
  const result = await client.wiql(`SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND (${query})`, {top:limit + 1});
  check(Array.isArray(result.workItems) && result.workItems.length <= limit + 1);
  return {issues:result.workItems.slice(0, limit), complete:result.workItems.length <= limit};
}

export async function trackerRead(client, input) {
  keys(input, ['items','query','limit','fields','comments','history','links','attachments'], 'read');
  const j = jira(client), names = fieldNames(client, input.fields ?? [j ? 'summary' : 'System.Title']);
  const project = await client.projectIdentity(), limit = input.limit ?? 10;
  check(integer(limit, 1, 20) && (input.links === undefined || input.links === true || input.links && typeof input.links === 'object'));
  check(input.query !== undefined ? input.items === undefined : input.limit === undefined);
  check(input.comments === undefined || input.comments && typeof input.comments === 'object');
  check(input.history === undefined || input.history && typeof input.history === 'object');
  check(input.attachments === undefined || input.attachments === true || Array.isArray(input.attachments));
  const normalize = value => j && numeric(value) ? String(value) : selectedKey(client,value,project);
  const selection = input.query === undefined ? {issues:list(input.items).map(value => ({key:normalize(value)})), complete:true}
    : await search(client, input.query, limit, [...names, ...jiraExtras(input.links,input.attachments)]);
  const rows = [], ids = selection.issues.map(issue => normalize(issue.key ?? issue.id));
  unique(ids, 'tracker items');
  for (const [i, key] of ids.entries()) {
    try {
      const current = await readSelected(client, key, names, Boolean(input.links), j && input.query ? selection.issues[i] : undefined, Boolean(input.attachments));
      rows.push(await projectItem(client, current, input, names));
    } catch (error) {rows.push({key, complete:false, problem:problem(error)});}
  }
  unique(rows.filter(r => r.target).map(r => String(r.target.id)), 'native items');
  return data({provider:trackerProvider(client), site:client.configuration.siteUrl ?? client.configuration.organizationUrl, project:client.configuration.project, rows, limit:input.query ? limit : ids.length,
    complete:selection.complete && rows.every(row => row.complete)});
}

export async function trackerCases(roots, client, input, options) {
  keys(input, ['items','steps'], 'cases');
  const ids = list(input.items), rows = [], j = jira(client);
  check(input.steps === undefined || typeof input.steps === 'boolean');
  const adapter = j ? selectedTestManagement(roots, client, options) : createAdoTestSource(client);
  if (j && !adapter.capabilities.remoteCases) return {mode:'unsupported', detail:'Local cases use load-source.'};
  const cases = [];
  if (j) for (const id of ids) cases.push(await adapter.readCase(adapter.provider === 'xray' ? selectedKey(client,id) : id));
  else {
    const project = await client.projectIdentity();
    cases.push(...await adapter.selectedCases(ids.map(id => selectedKey(client,id,project))));
  }
  unique(cases.map(c => String(c.id)),'native cases');
  const text = value => value ? reviewedText(value,16000) : '';
  for (const item of cases) rows.push({id:item.id,nativeId:item.nativeId ?? item.id, title:reviewedText(item.title), revision:item.fingerprint ?? item.rev,
    ...(input.steps ? {steps:item.steps.map(({action, data = '', expected}) => ({action:text(action), data:text(data), expected:text(expected)}))} : {})});
  return data({provider:j ? adapter.provider : 'azure-test-plans', site:client.configuration.siteUrl ?? client.configuration.organizationUrl, project:client.configuration.project, rows, complete:true});
}
