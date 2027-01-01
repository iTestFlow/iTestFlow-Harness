import {constants, mkdirSync, openSync, writeSync, fsyncSync, closeSync, existsSync, readdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {consumerPath} from '../consumer-paths.mjs';
import {validateAdoConfiguration, requireValue, adoGuid} from './config.mjs';
import {withTransition} from '../execute/lock.mjs';
import {readOptional, writeJson} from '../execute/storage.mjs';

const commentNamespace = '83e28ad4-2d72-4ceb-97b0-c7726d5502c3';
const digest = value => createHash('sha256').update(value).digest('hex');
import {requestFingerprint as adoRequestFingerprint, receiptEvents as adoReceiptEvents} from './delivery.mjs';
export {adoRequestFingerprint, adoReceiptEvents};
export class AdoError extends Error {
  constructor(code, status, {adoCode, fieldReference} = {}) {
    const hint = adoCode === 'TF401289' ? 'Creating tags requires Create tag definition permission and a supported access level; private-project Stakeholders cannot create tags. Delivery remains blocked until access is corrected.'
      : adoCode === 'TF51535' ? 'Field metadata is unavailable; check the field reference and selected work-item type.'
      : status === 403 ? 'Check operation permissions and access level.' : [400, 422].includes(status) ? 'Check required fields, values, identities, paths and process rules.' : '';
    super(`ADO ${code}${status ? ` (HTTP ${status})` : ''}.${adoCode ? ` ${adoCode}:` : ''}${hint ? ` ${hint}` : ''}`);
    this.code = code; this.status = status;
    if (adoCode) this.adoCode = adoCode;
    if (fieldReference) this.fieldReference = fieldReference;
  }
}

/** Error text is untrusted. Keep only bounded codes and a strict field identity, never raw server messages. */
async function responseError(response, code, bound, route) {
  let adoCode, fieldReference;
  try {
    const limit = Math.min(bound, 8192), chunks = []; let length = 0;
    if (Number(response.headers.get('content-length')) > limit) throw new Error('Bounded diagnostic');
    for await (const chunk of response.body ?? []) {
      length += chunk.length; if (length > limit) throw new Error('Bounded diagnostic'); chunks.push(chunk);
    }
    const {message} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof message === 'string') {
      adoCode = /^(TF\d{5,7}):/.exec(message)?.[1];
      const requestedField = /^wit\/fields\/([A-Za-z][A-Za-z0-9_.]{0,199})\?api-version=7\.1$/.exec(route)?.[1];
      if (requestedField && message === `TF51535: Cannot find field ${requestedField}.`) fieldReference = requestedField;
    }
  } catch { /* Diagnostic failure must preserve the received status and delivery certainty. */ }
  return new AdoError(code, response.status, {adoCode, fieldReference});
}

/** ADO transport only; no application executor or host dependency. No write retries. */
export function createAdoClient({configuration, roots, resolveCredential, fetchImpl = fetch, inventory}) {
  const config = validateAdoConfiguration(configuration);
  const base = `${config.organizationUrl}/${encodeURIComponent(config.project)}/_apis/`;
  function destination(route, projectLookup = false, teamLookup = false, commentPermissionLookup = false) {
    const scopedBase = projectLookup || teamLookup || commentPermissionLookup ? `${config.organizationUrl}/_apis/` : base;
    if (projectLookup) requireValue(route === 'connectionData?api-version=7.1-preview.1' || route === 'wit/workitemrelationtypes?api-version=7.1' || route === `projects/${encodeURIComponent(config.project)}?api-version=7.1`, 'Only configured project, acting identity and relation metadata can be resolved at collection scope.');
    if (commentPermissionLookup) {
      requireValue(route === 'securitynamespaces/' + commentNamespace + '?api-version=7.1' ||
        new RegExp('^permissions/' + commentNamespace + '/[1-9]\\d{0,9}\\?tokens=[^&]+&alwaysAllowAdministrators=false&api-version=7.1$').test(route),
      'Only comment-edit permission metadata and evaluation can be read at collection scope.');
    }
    if (teamLookup) {
      const match = /^projects\/([a-f0-9-]{36})\/teams(?:\/([a-f0-9-]{36})\/members)?\?api-version=7\.1&\$skip=\d+&\$top=100$/i.exec(route);
      requireValue(match && identity && match[1].toLowerCase() === identity.id.toLowerCase() && (!match[2] || adoGuid(match[2])), 'Only configured-project teams and members can be read at collection scope.');
    }
    requireValue(typeof route === 'string' && /^[A-Za-z]/.test(route) && !/[\\#\x00-\x20]/.test(route), 'Invalid ADO relative route.');
    const url = new URL(route, scopedBase), decoded = decodeURIComponent(url.pathname);
    requireValue(url.href.startsWith(scopedBase) && !decoded.includes('..') && !url.username && !url.password, 'ADO route escapes the configured project.');
    return url.href;
  }
  async function request(route, {method = 'GET', body, patch = false, raw = false, binary = false, contentType, beforeDispatch, projectLookup = false, teamLookup = false, commentPermissionLookup = false} = {}) {
    requireValue(!(projectLookup || teamLookup || commentPermissionLookup) || method === 'GET', 'Project identity and team lookup are read-only.');
    requireValue(!raw || Buffer.isBuffer(body) && contentType === 'application/octet-stream', 'Raw ADO bodies require bounded attachment bytes.');
    const url = destination(route, projectLookup, teamLookup, commentPermissionLookup), serialized = body === undefined ? undefined : raw ? body : JSON.stringify(body);
    requireValue(serialized === undefined || Buffer.byteLength(serialized) <= (raw ? config.bugs?.maxAttachmentBytes ?? 2 * 1024 * 1024 : config.maxResponseBytes), 'ADO request exceeds configured bound.');
    let credential; try { credential = await resolveCredential(); } catch { throw new AdoError('credential-unresolved'); }
    requireValue(typeof credential === 'string' && credential.length > 0 && !/[\r\n]/.test(credential), 'ADO credential reference is unresolved.');
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), config.timeoutMs);
    let response;
    try {
      beforeDispatch?.();
      response = await fetchImpl(url, {method, redirect: 'manual', signal: controller.signal,
        headers: {Authorization: `Basic ${Buffer.from(`:${credential}`).toString('base64')}`, Accept: binary ? 'application/octet-stream' : 'application/json', 'Content-Type': raw ? contentType : patch ? 'application/json-patch+json' : 'application/json'}, body: serialized});
      if (response.status === 203 || [401, 403].includes(response.status)) throw await responseError(response, 'authentication-rejected', config.maxResponseBytes, route);
      if (response.status >= 300 && response.status < 400) throw new AdoError('redirect-refused', response.status);
      if (!response.ok) throw await responseError(response, 'request-rejected', config.maxResponseBytes, route);
      if (Number(response.headers.get('content-length')) > config.maxResponseBytes) throw new AdoError('response-too-large');
      const chunks = []; let length = 0;
      for await (const chunk of response.body ?? []) {
        length += chunk.length; if (length > config.maxResponseBytes) throw new AdoError('response-too-large'); chunks.push(chunk);
      }
      if (binary) return {data: Buffer.concat(chunks)};
      let data; try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AdoError('invalid-json'); }
      if (!data || typeof data !== 'object') throw new AdoError('invalid-json');
      return {data, continuation: response.headers.get('x-ms-continuationtoken') || undefined};
    } catch (error) {
      if (error instanceof AdoError) throw error;
      throw new AdoError(controller.signal.aborted ? 'timeout' : 'transport-failure');
    } finally { clearTimeout(timer); if (response?.body && !response.bodyUsed) await response.body.cancel().catch(() => {}); }
  }
  async function read(route) { return (await request(route)).data; }
  // Discover the documented non-localized CSS action and its current native bit;
  // display labels are localized and cannot establish permission identity.
  async function commentEditPermission(area) {
    const project = await projectIdentity(), names = typeof area === 'string' ? area.split('\\') : [];
    requireValue(names.length > 0 && names.length <= 15 && names[0].toLowerCase() === project.name.toLowerCase() &&
      names.every(n => n.length > 0 && n.length <= 255 && !/[\/\\?#\x00-\x1f]/.test(n) && !n.includes('..')), 'Invalid comment area path.');
    const ns = (await request('securitynamespaces/' + commentNamespace + '?api-version=7.1', {commentPermissionLookup:true})).data;
    const definitions = ns.value ?? (Array.isArray(ns) ? ns : []);
    requireValue(Array.isArray(definitions) && definitions.length === 1 && definitions[0].namespaceId?.toLowerCase() === commentNamespace &&
      definitions[0].name === 'CSS' && Array.isArray(definitions[0].actions), 'Comment permission namespace unavailable.');
    const actions = definitions[0].actions, matches = actions.filter(a => a.name === 'WORK_ITEM_SAVE_COMMENT');
    requireValue(matches.length === 1 && (matches[0].namespaceId === undefined || matches[0].namespaceId?.toLowerCase() === commentNamespace) &&
      Number.isSafeInteger(matches[0].bit) &&
      matches[0].bit > 0 && matches[0].bit <= 0x40000000 && (matches[0].bit & (matches[0].bit - 1)) === 0 &&
      actions.filter(a => a.bit === matches[0].bit).length === 1, 'Comment permission action unavailable.');
    const bit = matches[0].bit, ids = [];
    for (let i = 0; i < names.length; i++) {
      const route = 'wit/classificationnodes/Areas' + (i ? '/' + names.slice(1,i+1).map(encodeURIComponent).join('/') : '') + '?api-version=7.1';
      const node = await read(route);
      const expected = '\\' + names[0] + '\\Area' + (i ? '\\' + names.slice(1,i+1).join('\\') : '');
      requireValue(adoGuid(node.identifier) && node.structureType === 'area' && node.name?.toLowerCase() === names[i].toLowerCase() &&
        node.path?.toLowerCase() === expected.toLowerCase() && !ids.includes(node.identifier.toLowerCase()), 'Comment permission area identity unavailable.');
      ids.push(node.identifier.toLowerCase());
    }
    const token = ids.map(id => 'vstfs:///Classification/Node/' + id).join(':');
    const result = (await request('permissions/' + commentNamespace + '/' + bit + '?tokens=' + encodeURIComponent(token) +
      '&alwaysAllowAdministrators=false&api-version=7.1',{commentPermissionLookup:true})).data;
    const values = result.value ?? (Array.isArray(result) ? result : []);
    requireValue(Array.isArray(values) && values.length === 1 && typeof values[0] === 'boolean' &&
      (result.count === undefined || result.count === 1), 'Comment permission evaluation unavailable.');
    return {allowed:values[0], action:matches[0].name, bit, scopeFingerprint:digest(token)};
  }
  let identity;
  async function projectIdentity() {
    if (!identity) {
      const {data} = await request(`projects/${encodeURIComponent(config.project)}?api-version=7.1`, {projectLookup: true});
      requireValue(adoGuid(data.id) && typeof data.name === 'string' && data.name.trim() && [data.id, data.name].some(value => value.toLowerCase() === config.project.toLowerCase()), 'ADO project identity does not match configuration.');
      identity = Object.freeze({id: data.id, name: data.name});
    }
    return identity;
  }
  async function requireWorkItemProject(item) {
    const project = await projectIdentity(), name = item?.fields?.['System.TeamProject'];
    requireValue(typeof name === 'string' && name.toLowerCase() === project.name.toLowerCase(), 'ADO work item has missing or mismatched project ownership.');
  }
  async function list(route, pagination = 'continuation', teamLookup = false) {
    const values = [], seen = new Set(); let continuation, skip = 0;
    for (let page = 0; page < 100; page++) {
      const extra = pagination === 'offset' ? `&$skip=${skip}&$top=100` : continuation ? `&continuationToken=${encodeURIComponent(continuation)}` : '';
      const result = await request(`${route}${extra}`, {teamLookup}), rows = result.data.value ?? (Array.isArray(result.data) ? result.data : undefined);
      requireValue(Array.isArray(rows), 'ADO list response is incomplete.');
      requireValue(result.data.count === undefined || result.data.count === rows.length, 'ADO list page count is incomplete or mismatched.');
      if (teamLookup) requireValue(rows.length <= 100 && (result.data.count === undefined || result.data.count === rows.length), 'ADO team page is incomplete or exceeds its bound.');
      values.push(...rows); requireValue(values.length <= 10000, 'ADO list exceeds bounded scope.');
      if (pagination === 'offset') {
        if (rows.length === 0) return values;
        const key = digest(JSON.stringify(rows)); requireValue(!seen.has(key), 'ADO pagination did not advance.'); seen.add(key); skip += rows.length;
      } else {
        continuation = result.continuation; if (!continuation) return values;
        requireValue(!seen.has(continuation) && continuation.length <= 2048, 'ADO continuation did not advance.'); seen.add(continuation);
      }
    }
    throw new Error('ADO pagination exceeds 100 pages.');
  }
  function delivery(kind, execute, sourceFingerprint) {
    requireValue(execute === true, 'External ADO writes require explicit execution authorization.');
    requireValue(['outcomes', 'automation', 'tags', 'relations', 'pull-request', 'bugs', 'case-edits', 'case-design', 'story-comment', 'existing-item', 'tracker-ops'].includes(kind), 'Unknown ADO delivery kind.');
    const id = randomUUID(), receipt = `.harness/state/integrations/${id}.jsonl`;
    const file = consumerPath(roots, receipt); mkdirSync(dirname(file), {recursive: true});
    // Recheck after mkdir and use exclusive creation; each event is flushed before dispatch.
    const fd = openSync(consumerPath(roots, receipt), 'wx', 0o600); closeSync(fd);
    function record(event) {
      const descriptor = openSync(consumerPath(roots, receipt), constants.O_WRONLY | constants.O_APPEND);
      try { writeSync(descriptor, JSON.stringify({deliveryId: id, at: new Date().toISOString(), ...event}) + '\n'); fsyncSync(descriptor); } finally { closeSync(descriptor); }
    }
    function recordIncomplete(event) {
      try {record(event);} catch (error) {if (error.code !== 'ENOENT') throw error;}
    }
    requireValue(sourceFingerprint === undefined || /^[a-f0-9]{64}$/.test(sourceFingerprint), 'Invalid publication fingerprint.');
    record({event: 'authorized', kind, destinationFingerprint: digest(base), ...(sourceFingerprint ? {sourceFingerprint} : {})});
    let stopped = false;
    return Object.freeze({id, receipt,
      async write(operation, route, body, {method = 'PATCH', patch = false, raw = false, contentType, onIdentity} = {}) {
        requireValue(!stopped && ['PATCH', 'POST'].includes(method), 'ADO delivery is stopped or method unsupported.');
        requireValue(/^[a-z-]+$/.test(operation), 'Invalid ADO operation label.');
        destination(route); const requestFingerprint = adoRequestFingerprint(route, method, body, raw); let dispatched = false;
        record({event: 'prepared', operation, requestFingerprint}); let data, identity;
        try {
          const result = await request(route, {method, body, patch, raw, contentType, beforeDispatch() {record({event: 'dispatching', operation, requestFingerprint, effect: 'uncertain'}); dispatched = true;}});
          const key = {'create-run': 'runId', 'create-bug': 'workItemId', 'create-case': 'workItemId', 'upload-attachment': 'attachmentId', 'create-pull-request': 'pullRequestId', 'create-comment': 'commentId', 'edit-comment': 'commentId'}[operation], value = key === 'pullRequestId' ? result.data.pullRequestId : key === 'commentId' ? result.data.id ?? result.data.commentId : result.data.id;
          identity = key && ((Number.isSafeInteger(value) && value > 0) || adoGuid(value)) ? {[key]: value} : undefined;
          if (operation === 'create-task' && Number.isSafeInteger(value) && value > 0) identity = {workItemId:value};
          record({event: 'acknowledged', operation, requestFingerprint, effect: 'confirmed', ...(identity ? {identity} : {})});
          data = result.data;
        } catch (error) {
          stopped = true;
          const rejected = error instanceof AdoError && [400, 401, 403, 404, 409, 412, 413, 415, 422].includes(error.status);
          const effect = dispatched && !rejected ? 'uncertain' : 'not-executed';
          recordIncomplete({event: 'incomplete', operation, requestFingerprint, effect, code: error instanceof AdoError ? error.code : 'local-failure'});
          const diagnostic = error instanceof AdoError ? error.message : '';
          throw Object.assign(new Error(`ADO delivery incomplete; inspect receipt ${receipt}. No automatic replay.${diagnostic ? ` ${diagnostic}` : ''}`), {delivery: {effect, ...(diagnostic ? {diagnostic} : {})}});
        }
        // The acknowledgement is durable. A local callback failure must not rewrite a confirmed effect as uncertain.
        if (identity) await onIdentity?.(identity); return data;
      },
      verified(identity) {
        requireValue(!stopped && identity && Object.values(identity).every(value => Number.isSafeInteger(value) && value > 0), 'Invalid ADO verification identity.');
        record({event: 'verified', identity});
      },
      identified(identity) {
        requireValue(!stopped && identity && Object.values(identity).every(value => (Number.isSafeInteger(value) && value > 0) || adoGuid(value)), 'Invalid ADO response identity.');
        record({event: 'identified', identity});
      },
      finish() { requireValue(!stopped, 'Cannot complete a stopped ADO delivery.'); record({event: 'completed'}); stopped = true; return {mode: 'execute', receipt}; },
      incomplete(error, identity) {
        stopped = true;
        recordIncomplete({event: 'verification-incomplete', ...(identity ? {identity} : {})});
        const reason = error?.delivery?.diagnostic ?? (error instanceof AdoError || error && !error.code && !error.delivery ? error.message : '');
        return new Error(`ADO verification incomplete; inspect receipt ${receipt}.${identity ? ` Saved ${Object.entries(identity).map(([key, value]) => `${key}=${value}`).join(', ')}.` : ''}${reason ? ` ${reason}` : ''} Reconcile before another delivery.`);
      }
    });
  }
  const cache = new Map();
  const cached = (key, action) => {if (!cache.has(key)) {const pending = Promise.resolve().then(action); cache.set(key, pending); pending.catch(() => {if (cache.get(key) === pending) cache.delete(key);});} return cache.get(key);};
  async function deliveryJournal(kind, scope) {
    const project = await projectIdentity();
    const key = digest(JSON.stringify({organization: config.organizationUrl, project: project.id.toLowerCase(), kind, scope}));
    return {key, file: consumerPath(roots, `.harness/state/ado-delivery/${key}.json`)};
  }
  return Object.freeze({configuration: config, read, list, delivery, projectIdentity, requireWorkItemProject, commentEditPermission,
    async identity({fresh = false} = {}) {
      if (fresh) identity = undefined;
      const {data} = await request('connectionData?api-version=7.1-preview.1', {projectLookup: true});
      requireValue(adoGuid(data.authorizedUser?.id), 'ADO acting identity is unavailable.');
      return {accountId: data.authorizedUser.id};
    },
    receiptEvents: receipt => adoReceiptEvents(roots, receipt),
    previousReceipt(kind, matches) {
      const directory = '.harness/state/integrations', path = consumerPath(roots, directory);
      if (!existsSync(path)) return undefined;
      const files = readdirSync(path).filter(name => /^[a-f\d-]{36}\.jsonl$/i.test(name));
      requireValue(files.length <= 10000, 'Review retained ADO receipts before starting another delivery.');
      let newest;
      for (const name of files) {
        const receipt = `${directory}/${name}`, events = adoReceiptEvents(roots, receipt), first = events[0];
        if (first?.kind === kind && first.destinationFingerprint === digest(base) && matches(events)
          && (!newest || first.at >= newest.events[0].at)) newest = {receipt, events};
      }
      return newest;
    },
    async savedDelivery(kind, scope) {return readOptional((await deliveryJournal(kind, scope)).file, 8 * 1024 * 1024);},
    async resume(kind, scope, action) {
      consumerPath(roots, '.harness/state/integrations');
      const {key, file} = await deliveryJournal(kind, scope);
      return withTransition(roots, () => action(readOptional(file, 8 * 1024 * 1024), value => writeJson(file, value, {maximum: 8 * 1024 * 1024, maxNodes: 300000, compact: true})), {key: `ado-${key.slice(0, 32)}`, ...(inventory ? {inventory} : {})});
    },
    async relationTypes() {
      await projectIdentity();
      return (await request('wit/workitemrelationtypes?api-version=7.1', {projectLookup:true})).data;
    },
    async projectTeams() {const project = await projectIdentity(); return list(`projects/${project.id}/teams?api-version=7.1`, 'offset', true);},
    async teamMembers(teamId) {requireValue(adoGuid(teamId), 'Invalid ADO team identity.'); const project = await projectIdentity(); return list(`projects/${project.id}/teams/${teamId}/members?api-version=7.1`, 'offset', true);},
    cachedRead: route => cached(`read:${route}`, () => read(route)),
    async wiql(query, {top} = {}) {
      // Keywords in quoted field values are data, including localized area names.
      const statement = typeof query === 'string' ? query.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"/g, '') : '';
      requireValue(typeof query === 'string' && query.length <= 16000 && /^SELECT\s+/i.test(query) && !/['";]|\b(?:INSERT|UPDATE|DELETE|DROP)\b/i.test(statement), 'WIQL must be a bounded read-only SELECT.');
      requireValue(top === undefined || Number.isInteger(top) && top > 0 && top <= 20000, 'Invalid WIQL page bound.');
      return (await request(`wit/wiql?api-version=7.1${top === undefined ? '' : `&$top=${top}`}`, {method: 'POST', body: {query}})).data;
    },
    async attachment(id) {requireValue(adoGuid(id), 'Invalid ADO attachment identity.'); return (await request(`wit/attachments/${encodeURIComponent(id)}?api-version=7.1`, {binary: true})).data;},
    validateWorkItem(type, body, {fresh = false} = {}) {requireValue(typeof type === 'string' && type.trim() && type.length <= 150 && !/[\/\\?#\r\n]/.test(type), 'Invalid work-item type.'); const validate = async () => (await request(`wit/workitems/$${encodeURIComponent(type)}?validateOnly=true&api-version=7.1`, {method: 'POST', body, patch: true})).data; return fresh ? validate() : cached(`validate:${type}:${digest(JSON.stringify(body))}`, validate);},
    validateWorkItemUpdate(id, body) {requireValue(Number.isSafeInteger(id) && id > 0 && id <= 2147483647, 'Invalid work-item identity.'); return request(`wit/workitems/${id}?validateOnly=true&api-version=7.1`, {method: 'PATCH', body, patch: true}).then(result => result.data);},
    upload(delivery, bytes, name, options = {}) {requireValue(typeof name === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(name), 'Invalid attachment name.'); return delivery.write('upload-attachment', `wit/attachments?fileName=${encodeURIComponent(name)}&api-version=7.1`, bytes, {method: 'POST', raw: true, contentType: 'application/octet-stream', ...options});},
    // This POST has a documented read-only contract; callers cannot select a mutation route.
    async workItems(ids, fields) {requireValue(Array.isArray(ids) && ids.length > 0 && ids.length <= 200, 'ADO work-item batches require 1–200 IDs.'); return (await request('wit/workitemsbatch?api-version=7.1', {method: 'POST', body: {ids, fields, errorPolicy: 'fail'}})).data;}
  });
}
