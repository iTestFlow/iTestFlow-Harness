import {fingerprint} from '../execution-core/data.mjs';
import {escapeHtml} from '../requirements/review.mjs';
import {htmlToText} from './ado-steps.mjs';
import {reviewedText} from './existing-item.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {revisionTest} from './item-workflow.mjs';
import {check, jira, numeric, readSelected, selectedComment} from './tracker-read.mjs';
import {defect, describe, fieldPlan, jiraFields, permission} from './tracker-fields.mjs';

// Own-comment editing (#209 FR-2, owner-approved Option B). Neither provider
// documents a conditional comment update. Eligible edits rely on fresh reads and exact readback.
const bestEffort = provider => 'Best effort: ' + provider + ' documents no conditional comment update. Revision, permission, content and metadata are re-read immediately before the write. A change after that re-read and before the write cannot be detected. Exact readback follows.';
const protectedResult = /pom-harness|itestflow|execution|verdict|retest|test result/i;
// Retest-bug's canonical verificationText has a mode/build header followed by
// the classified outcome. Some valid verdicts contain none of the generic markers.
const protectedVerification = value => {
  const header = / · (?:initial|post-fix) on /i.exec(value);
  const build = header ? value.indexOf(' · build ',header.index + header[0].length) : -1;
  // Build and environment are reviewed user text and may span multiple lines.
  return build !== -1 && /\n(?:Reproduced|Fixed|Still Reproducible|Partially Fixed|Not Reproducible|Blocked|Inconclusive)\. /i.test(value.slice(build));
};
const textNode = node => node?.type === 'text' && typeof node.text === 'string' && Object.keys(node).length === 2;
// Only plain paragraphs of unformatted text can be rewritten without losing native structure.
const plainDocument = body => body?.type === 'doc' && body.version === 1 && Object.keys(body).length === 3 &&
  Array.isArray(body.content) && body.content.length > 0 && body.content.every(paragraph => paragraph?.type === 'paragraph' &&
    Object.keys(paragraph).every(name => ['type','content'].includes(name)) &&
    (paragraph.content === undefined || Array.isArray(paragraph.content) && paragraph.content.every(textNode)));

// A restriction is preserved by sending the exact native object back. Anything
// beyond a role or group restriction is an unsupported structure and is held.
function nativeVisibility(value) {
  if (value === undefined || value === null) return null;
  const names = ['type','value','identifier'];
  check(typeof value === 'object' && !Array.isArray(value) && ['group','role'].includes(value.type) && Object.keys(value).every(name => names.includes(name)) &&
    names.slice(1).every(name => value[name] === undefined || typeof value[name] === 'string' && value[name] && value[name].length <= 256) &&
    (value.value || value.identifier), 'unsupported-comment-visibility');
  try {reviewedText(JSON.stringify(value),1024);} catch {check(false,'comment-content-withheld');}
  return {...value};
}

async function commentProperties(client, row) {
  const properties = await client.read(`comment/${row.id}/properties`);
  check(Array.isArray(properties.keys), 'comment-properties-unavailable');
  // Delivery markers and other entity properties are not re-sent, so they are never edited.
  check(!properties.keys.length, 'protected-comment-properties');
  return properties.keys;
}
const azureName = 'Edit work item comments in this node';
async function azurePermission(client, area) {
  let result;
  try {result = await client.commentEditPermission(area);} catch {check(false,'native-comment-edit-permission-unavailable');}
  check(result?.allowed === true, 'permission-denied');
  return result;
}
function azureMetadata(row) {
  check(/^html$/i.test(row.format) && typeof row.text === 'string' && /^(?:<p>[^<>]*<\/p>)+$/i.test(row.text) &&
    (row.mentions == null || Array.isArray(row.mentions) && !row.mentions.length) &&
    !row.createdOnBehalfOf && !row.createdOnBehalfDate && !row.properties && !row.visibility &&
    (row.reactions == null || Array.isArray(row.reactions)), 'preserve-native-format');
  return {format:row.format,mentions:row.mentions ?? [],reactions:row.reactions ?? [],createdDate:row.createdDate ?? null};
}
const azureState = (row, metadata) => fingerprint({id:row.id ?? row.commentId,workItemId:row.workItemId,author:row.createdBy?.id,
  editor:row.modifiedBy?.id ?? null,updated:row.modifiedDate ?? null,revision:row.version,body:row.text,metadata});
const jiraMetadata = row => ({created:row.created ?? null,jsdPublic:row.jsdPublic ?? null,jsdAuthorCanSeeRequest:row.jsdAuthorCanSeeRequest ?? null});
const commentState = (row, properties) => fingerprint({id:String(row.id), author:row.author?.accountId ?? null,
  editor:row.updateAuthor?.accountId ?? null, updated:row.updated, body:row.body, visibility:row.visibility ?? null, properties,
  metadata:jiraMetadata(row)});

export async function editPreview(client, current, input, actor) {
  const {key} = current.item.target, j = jira(client);
  const row = await selectedComment(client,key,input.commentId,true);
  const author = j ? row.author?.accountId : row.createdBy?.id;
  check(typeof author === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(author) && fingerprint(author) === actor, 'not-own-comment');
  if (j) await permission(client,key,'EDIT_OWN_COMMENTS');
  const revision = j ? row.updated : row.version;
  check((j ? typeof revision === 'string' && Number.isFinite(Date.parse(revision)) : Number.isSafeInteger(revision) && revision > 0) &&
    revision === input.revision, 'stale-comment');
  if (!j) {
    const granted = await azurePermission(client,current.fields['System.AreaPath']);
    const metadata = azureMetadata(row), text = reviewedText(input.text), before = row.text;
    const decoded = htmlToText(before,{rendered:true});
    reviewedText(before,16000); reviewedText(decoded,16000);
    check(!protectedResult.test(before) && !protectedResult.test(decoded) && !protectedVerification(decoded),'protected-result-comment');
    const after = text.split('\n').map(line => '<p>' + escapeHtml(line) + '</p>').join('');
    return {commentId:Number(row.id ?? row.commentId),author,revision,before,after,visibility:null,permission:azureName,
      rules:{area:granted,state:azureState(row,metadata)},preserved:fingerprint(metadata),problems:[],limitations:[bestEffort('Azure DevOps')],changes:['comment'],
      request:{operation:'edit-comment',method:'PATCH',route:'wit/workitems/' + key + '/comments/' + input.commentId + '?format=html&api-version=7.1-preview.4',body:{text:after}},
      ...(before === after ? {skip:'already-current'} : {})};
  }
  check(numeric(row.id),'wrong-comment');
  const text = reviewedText(input.text), keys = await commentProperties(client,row);
  check(plainDocument(row.body) && row.jsdPublic !== false && row.jsdAuthorCanSeeRequest !== true, 'preserve-native-format');
  const visibility = nativeVisibility(row.visibility), before = row.body, after = jiraTextDocument(text);
  let content;
  try {content = before.content.map(p => (p.content ?? []).map(n => n.text).join('')).join('\n'); reviewedText(JSON.stringify(before),16000); reviewedText(content,16000);} catch {check(false,'comment-content-withheld');}
  check(!protectedResult.test(content) && !protectedVerification(content), 'protected-result-comment');
  return {commentId:String(row.id),author,editor:row.updateAuthor?.accountId ?? null,revision,before,after,visibility,permission:'EDIT_OWN_COMMENTS',
    rules:commentState(row,keys),preserved:jiraMetadata(row),problems:[],limitations:[bestEffort('Jira')],changes:['comment'],
    request:{operation:'edit-comment',method:'PUT',route:`issue/${key}/comment/${row.id}`,body:{body:after,...(visibility ? {visibility} : {})}},
    ...(fingerprint(before) === fingerprint(after) ? {skip:'already-current'} : {})};
}

/** Final read before dispatch. Any drift in the approved comment state stops the write. */
export async function confirmComment(client, key, effect, area) {
  if (!jira(client)) {
    const granted = await azurePermission(client,area);
    check((await readSelected(client,key,['System.AreaPath'])).fields['System.AreaPath'] === area,'stale-comment-area');
    const row = await selectedComment(client,key,effect.commentId,true);
    check(fingerprint(granted) === fingerprint(effect.rules.area) && azureState(row,azureMetadata(row)) === effect.rules.state,'stale-comment');
    return;
  }
  await permission(client,key,'EDIT_OWN_COMMENTS');
  const row = await selectedComment(client,key,effect.commentId);
  check(commentState(row,await commentProperties(client,row)) === effect.rules, 'stale-comment');
}

/**
 * Exact readback. The last-updater identity and a newer `updated` time attribute
 * the change to this actor; matching text alone never reconciles an uncertain edit.
 */
export async function verifyEdit(client, plan) {
  const {key,item,actor,commentId,revision,after,visibility} = plan;
  const row = await selectedComment(client,key,commentId,true);
  if (!jira(client)) {
    check(row.createdBy?.id && fingerprint(row.createdBy.id) === actor, 'comment-author-mismatch');
    check(row.modifiedBy?.id && fingerprint(row.modifiedBy.id) === actor, 'unattributed-update');
    check(row.version === revision + 1, 'missing-new-revision');
    check(row.text === after && fingerprint(azureMetadata(row)) === plan.preserved, 'comment-readback-mismatch');
    check(fingerprint((await readSelected(client,key)).item.target) === fingerprint(item.target), 'target-changed');
    return {commentId,workItemId:item.target.id};
  }
  check(row.author?.accountId && fingerprint(row.author.accountId) === actor, 'comment-author-mismatch');
  check(row.updateAuthor?.accountId && fingerprint(row.updateAuthor.accountId) === actor, 'unattributed-update');
  check(Number.isFinite(Date.parse(row.updated)) && Date.parse(row.updated) > Date.parse(revision), 'missing-new-revision');
  check(fingerprint(row.body) === fingerprint(after), 'comment-readback-mismatch');
  check(fingerprint(row.visibility ?? null) === fingerprint(visibility ?? null), 'comment-visibility-mismatch');
  check(fingerprint(jiraMetadata(row)) === fingerprint(plan.preserved), 'comment-readback-mismatch');
  await commentProperties(client,row);
  check(fingerprint((await readSelected(client,key)).item.target) === fingerprint(item.target), 'target-changed');
  return {commentId,workItemId:item.target.id};
}

const lifecycle = /close|resolve|reopen|reactivat|verdict|verified|passed|failed|fix verified|reject|cancel|done/i;
export async function available(client,current,task = false) {
  const {item:{state,target},fields} = current;
  if (jira(client)) {
    await permission(client,target.key,'TRANSITION_ISSUES');
    const {transitions} = await client.read(`issue/${target.key}/transitions?expand=transitions.fields`);
    check(Array.isArray(transitions) && transitions.length <= 100 && numeric(fields.status.id),'transition-metadata-unavailable');
    const active = ['new','indeterminate'].includes(fields.status.statusCategory?.key) && fields.resolution === null;
    return transitions.map(t => {
      check(numeric(t.id) && numeric(t.to?.id), 'invalid-transition');
      return {id:String(t.id), action:reviewedText(t.name), to:reviewedText(t.to.name), statusId:String(t.to.id),
        eligible:task ? t.isAvailable !== false && !!t.fields && String(t.to.id) !== String(fields.status.id) :
          active && t.isAvailable !== false && !t.isConditional && !t.isGlobal && String(t.to.id) !== String(fields.status.id) &&
          t.to.statusCategory?.key === 'indeterminate' && !!t.fields && !t.fields.resolution && !lifecycle.test([state,t.name,t.to.name].join(' ')),
        fields:t.fields ? jiraFields(t.fields) : [], rules:fingerprint(t)};
    });
  }
  check(!/[\/\\?#]/.test(target.type));
  const path = 'wit/workitemtypes/' + encodeURIComponent(target.type);
  const meta = await client.read(path + '?api-version=7.1'), states = (await client.read(path + '/states?api-version=7.1')).value;
  const transitions = meta.transitions?.[state];
  check(meta.name === target.type && !meta.isDisabled && Array.isArray(transitions) && transitions.length <= 100 &&
    Array.isArray(states) && states.length <= 100, 'transition-metadata-unavailable');
  function category(name) {
    const matches = states.filter(s => s.name === name);
    check(matches.length === 1,'ambiguous-state');
    return matches[0].category;
  }
  return transitions.map(t => ({id:reviewedText(t.to),to:t.to,eligible:t.to !== state && (task ?
    !!category(state) && !!category(t.to) : !lifecycle.test(state + ' ' + t.to) &&
    ['Proposed','InProgress'].includes(category(state)) && category(t.to) === 'InProgress'),rules:fingerprint({states,t})}));
}

export async function transitionPlan(client,current,input) {
  check(await defect(client,current),'configured-defects-only');
  const choices = await available(client,current), {item} = current;
  const selected = choices.filter(t => t.id === input.transition);
  if (selected.length !== 1 || !selected[0].eligible) return {
    problems:[input.transition ? 'ambiguous-or-lifecycle-use-retest-bug' : 'select-transition'],
    choices:choices.filter(t => t.eligible).map(({rules,fields,...t}) => ({...t,fields:(fields ?? []).map(f => describe(client,f))}))};
  const choice = selected[0], values = input.fields ?? {}, j = jira(client);
  check(Object.keys(values).every(id => j ? /^customfield_\d+$/.test(id) : /^Custom\./.test(id)), 'transition-fields-only');
  const result = await fieldPlan(client,current,values,{transition:choice});
  if (result.problems) return result;
  const {key} = item.target;
  const request = j ? {method:'POST',route:`issue/${key}/transitions`,body:{transition:{id:choice.id},fields:result.after}}
    : {method:'PATCH',route:`wit/workitems/${key}?api-version=7.1`,body:[revisionTest(item.revision),
      {op:'add',path:'/fields/System.State',value:choice.to},...result.request.body.slice(1)]};
  const transition = {id:choice.id,from:item.state,to:choice.to};
  if (j) Object.assign(transition,{statusId:choice.statusId,action:choice.action});
  else {
    const checked = await client.validateWorkItemUpdate(key,request.body);
    check(checked.id === key && checked.fields?.['System.State'] === choice.to &&
      Object.entries(result.after).every(([name,value]) => checked.fields[name] === value),'validate-only-mismatch');
    transition.reason = reviewedText(checked.fields['System.Reason'],256);
  }
  return {...result,transition,rules:fingerprint([choice.rules,result.rules]),request:{...request,operation:'transition-item'},
    changes:['state',...Object.keys(values)]};
}

export function verifyTransition(client, current, transition) {
  const {fields,item} = current;
  check(item.state === transition.to && (jira(client) ? fields.status.id === transition.statusId && fields.resolution === null :
    fields['System.Reason'] === transition.reason),'transition-readback-mismatch');
}
