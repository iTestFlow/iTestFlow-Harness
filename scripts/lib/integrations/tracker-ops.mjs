import {data, fingerprint, keys, unique} from '../execution-core/data.mjs';
import {escapeHtml} from '../requirements/review.mjs';
import {createTrackerClient, trackerProvider, selectedTestManagement} from './selection.mjs';
import {adoGuid} from './config.mjs';
import {comments} from './item-delivery.mjs';
import {reviewedText} from './existing-item.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {check, fieldNames, jira, list, problem, readSelected, revisionGuarded, selectedKey, trackerCases, trackerRead} from './tracker-read.mjs';
import {defect, fieldPlan, matches, permission, trackerFields} from './tracker-fields.mjs';
import {confirmComment,editPreview,transitionPlan,verifyEdit,verifyTransition} from './tracker-workflow.mjs';
import {testingPlan,linkPlan,zephyrLink,verifyLink} from './tracker-links.mjs';
import {deliverTracker} from './tracker-delivery.mjs';
import {taskBatch,prepareTask,verifyTask} from './tracker-tasks.mjs';

async function commentPlan(client, current, input) {
  const {target} = current.item, adapter = comments(client,target);
  await adapter.requireDestination();
  // Discussion access is independent of field, hierarchy and workflow eligibility.
  await permission(client,target.key,'ADD_COMMENTS');
  const text = reviewedText(input.text), selectors = list(input.mentions ?? [],10,0);
  for (const selector of selectors) if (!adoGuid(selector)) reviewedText(selector,320);
  const people = (await adapter.resolveMentions(selectors)).map(({id,displayName}) => ({id,displayName:reviewedText(displayName,320)}));
  check(people.length === selectors.length, 'ambiguous-recipients');
  let body, route;
  if (jira(client)) {
    const doc = jiraTextDocument(text);
    if (people.length) doc.content.unshift({type:'paragraph', content:people.flatMap(({id,displayName},index) => [
      ...(index ? [{type:'text',text:' '}] : []), {type:'mention',attrs:{id,text:'@' + displayName}}])});
    const marker = fingerprint({item:current.item,doc,request:input.requestId ?? null});
    body = {body:doc, properties:[{key:'pom-harness.delivery',value:{marker}}]};
    route = `issue/${target.key}/comment`;
  } else {
    const mentions = people.map(({id,displayName}) => `<a href="#" data-vss-mention="version:2.0,${id}">@${escapeHtml(displayName)}</a>`).join(' ');
    body = {text:(mentions ? '<p>' + mentions + '</p>' : '') + text.split('\n').map(line => '<p>' + escapeHtml(line) + '</p>').join('')};
    route = `wit/workitems/${target.key}/comments?format=html&api-version=7.1-preview.4`;
  }
  return {before:null,after:body,people,visibility:'item discussion',changes:['comment'],request:{operation:'create-comment',method:'POST',route,body}};
}

const schemas = {comment:['text','mentions'], update:['fields'], 'edit-comment':['commentId','revision','text'],
  transition:['transition','fields'], link:['to','kind','linkType','requirementType'], testing:['tags','fields','requirementType']};
async function prepare(client, input, key, management, binding, dispatch) {
  try {
    const actor = fingerprint((await client.identity({fresh:true})).accountId);
    check((await client.projectIdentity()).id === binding.projectId, 'destination-changed');
    const names = fieldNames(client,Object.keys(input.fields ?? {}));
    if (input.verb === 'edit-comment' && !jira(client)) names.push('System.AreaPath');
    if (input.verb === 'transition') check(!names.includes('System.State') && !names.includes('resolution'),'restricted-lifecycle');
    if (management?.provider === 'zephyr-scale') return data({actor,key,problems:[],limitations:['Zephyr permission enforced at dispatch. No conditional write.'],
      ...await zephyrLink(client,management,key,input)});
    if (input.verb === 'testing' && input.tags !== undefined) names.push(jira(client) ? 'labels' : 'System.Tags');
    if (input.verb === 'transition') names.push(jira(client) ? 'resolution' : 'System.Reason');
    const current = await readSelected(client,key,names,input.verb === 'link');
    const base = {key,actor,item:current.item,problems:[],limitations:jira(client) ? ['Fresh read before dispatch. Jira offers no atomic revision guard.'] : []};
    let effect;
    if (input.verb === 'comment') effect = await commentPlan(client,current,input);
    else if (input.verb === 'edit-comment') effect = await editPreview(client,current,input,actor);
    else if (input.verb === 'transition') effect = await transitionPlan(client,current,input);
    else if (input.verb === 'testing') effect = await testingPlan(client,current,input);
    else if (input.verb === 'link') effect = await linkPlan(client,current,input,management);
    else {
      check(names.length && await defect(client,current), 'configured-defects-only');
      effect = await fieldPlan(client,current,input.fields);
    }
    // Directory and metadata lookups can be slow. Recheck mutable inputs at the
    // last boundary for writes without a native revision test.
    if (dispatch && effect.request && !revisionGuarded(effect.request)) {
      check(fingerprint((await client.identity({fresh:true})).accountId) === actor,'actor-changed');
      const last = await readSelected(client,key,names,input.verb === 'link');
      const relevant = row => [row.item,names.map(n => row.fields[n] ?? null),
        row.fields.status ?? null,row.fields.issuelinks ?? null,row.fields.parent ?? null];
      check(fingerprint(relevant(last)) === fingerprint(relevant(current)), 'stale-content');
    }
    // The comment itself is the last thing read, immediately before the write.
    if (dispatch && input.verb === 'edit-comment' && effect.request && !effect.skip) await confirmComment(client,key,effect,current.fields['System.AreaPath']);
    const content = fingerprint([current.fields.status ?? null,current.fields['System.Reason'] ?? null,
      ...names.map(n => current.fields[n] ?? null)]);
    return data({...base,content,changes:names,...effect},256 * 1024);
  } catch (error) {return {key,problems:[problem(error)]};}
}

async function markedComment(client,key,request) {
  const [property] = request.body.properties;
  const candidates = await client.list('issue/' + key + '/comment?expand=properties',
    {itemsKey:'comments',maxPages:5,maxItems:500});
  const matches = candidates.filter(row => row.properties?.some(p =>
    p.key === property.key && fingerprint(p.value) === fingerprint(property.value)));
  check(matches.length === 1,'ambiguous-or-missing-delivery-marker');
  return matches[0].id;
}

// The revision test pins a single possible successor. Require the authenticated
// actor and every approved delta there, then still verify current native state.
async function proveAzureEffect(client,{item,actor,request,before,after}) {
  const {revision,target} = item;
  const [guard,...patch] = request.body;
  check(guard.op === 'test' && guard.path === '/rev' && guard.value === revision && patch.length,'missing-revision-guard');
  const page = await client.read('wit/workitems/' + target.id + '/updates?$skip=' + revision + '&$top=1&api-version=7.1');
  const update = page.value?.[0];
  check(page.value?.length === 1 && update?.workItemId === target.id && update.rev === revision + 1 &&
    update.revisedBy?.id && fingerprint(update.revisedBy.id) === actor,'unattributed-update');
  for (const change of patch) {
    if (change.path === '/relations/-') {
      const added = update.relations?.added;
      check(added?.length === 1 && added[0].rel === change.value.rel && added[0].url === change.value.url &&
        !update.relations.removed?.length && !update.relations.updated?.length,'unproven-link');
    } else {
      const name = change.path.slice('/fields/'.length), delta = update.fields?.[name];
      check(delta && change.path.startsWith('/fields/') && Object.hasOwn(delta,'newValue') &&
        fingerprint(delta.oldValue ?? null) === fingerprint(before[name]) &&
        fingerprint(delta.newValue) === fingerprint(after[name]),'unproven-field');
    }
  }
}

async function verify(client, plan, identity, input, management, uncertain) {
  const {key,item,actor,request} = plan;
  check(fingerprint((await client.identity({fresh:true})).accountId) === actor, 'actor-changed');
  // An edit is reconciled only by native last-updater attribution and exact readback,
  // whether the reply was acknowledged or lost. Matching text alone never qualifies.
  if (request.operation === 'edit-comment') {
    check(!identity?.commentId || String(identity.commentId) === String(plan.commentId),'comment-acknowledgement-mismatch');
    return verifyEdit(client,plan);
  }
  if (uncertain) {
    if (!jira(client) && ['link-items','update-item'].includes(request.operation)) await proveAzureEffect(client,plan);
    else {
      check(jira(client) && request.operation === 'create-comment' &&
        request.body.properties?.[0]?.key === 'pom-harness.delivery','no-native-attribution');
      identity = {commentId:await markedComment(client,key,request)};
    }
  }
  if (input.verb === 'link') return verifyLink(client,management,input,plan);
  const names = plan.types?.map(s => s.fieldId) ?? [];
  if (plan.transition) names.push(jira(client) ? 'resolution' : 'System.Reason');
  const current = await readSelected(client,key,names);
  if (plan.transition) verifyTransition(client,current,plan.transition);
  check(fingerprint(current.item.target) === fingerprint(item.target),'target-changed');
  if (request.operation === 'create-comment') {
    const adapter = comments(client,item.target), commentId = adapter.id(identity?.commentId);
    const row = await adapter.verify(request,commentId,plan.people);
    const author = jira(client) ? row.author?.accountId : row.createdBy?.id;
    check(author && fingerprint(author) === actor && !row.visibility, 'comment-author-or-visibility-mismatch');
    return {commentId,workItemId:item.target.id};
  }
  check(jira(client) ? Date.parse(current.item.revision) > Date.parse(item.revision) : current.item.revision > item.revision, 'missing-new-revision');
  check(plan.types.every(s => matches(client,s,plan.after[s.fieldId],current.fields[s.fieldId])), 'field-readback-mismatch');
  return {workItemId:item.target.id};
}

export async function trackerOps(roots, verb, raw, options = {}) {
  const {provider, execute = false, approval, inventory} = options;
  const input = data(raw,128 * 1024);
  check(input && typeof input === 'object' && !Array.isArray(input),'expected-input-object');
  check(typeof execute === 'boolean' && (execute ? typeof approval === 'string' && /^[a-f0-9]{64}$/.test(approval) : approval === undefined),'approval-required');
  const client = createTrackerClient(roots,options);
  check(!provider || provider === trackerProvider(client));
  if (['read','fields','cases'].includes(verb)) {
    check(!execute,'read-only');
    if (verb === 'read') return trackerRead(client,input);
    if (verb === 'fields') return trackerFields(client,input);
    return trackerCases(roots,client,input,options);
  }
  check(verb === 'task' || Object.hasOwn(schemas,verb),'unsupported-operation');
  if (verb !== 'task') keys(input,['items','requestId',...schemas[verb]],'tracker operation');
  check(input.requestId === undefined || typeof input.requestId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(input.requestId));
  const project = await client.projectIdentity();
  const binding = {provider:trackerProvider(client),site:client.configuration.siteUrl ?? client.configuration.organizationUrl,
    projectId:project.id};
  if (verb === 'task') {
    const batch = await taskBatch(client,project,input);
    return deliverTracker(roots,client,{binding,input:batch,execute,approval,inventory,
      prepare:(key,dispatch,plan,row) => prepareTask(client,batch,key,binding,dispatch,plan,row),
      verify:(plan,id,uncertain) => verifyTask(client,plan,id,uncertain,proveAzureEffect)});
  }
  let management;
  if (verb === 'update' || verb === 'transition' && input.fields !== undefined)
    check(input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields),'invalid-fields');
  if (verb === 'edit-comment') check(input.items?.length === 1,'select-one-comment');
  if (input.requirementType !== undefined) check(jira(client) && input.kind !== 'related-defects' &&
    typeof input.requirementType === 'string' && /^[1-9]\d{0,19}$/.test(input.requirementType),'invalid-requirement-type');
  if (verb === 'link') {
    check(['case-requirement','bug-requirement','task-requirement','related-defects'].includes(input.kind),'invalid-testing-relation');
    input.to = selectedKey(client,input.to,project);
    check(input.linkType === undefined || jira(client) && typeof input.linkType === 'string' && /^[1-9]\d{0,19}$/.test(input.linkType));
    if (jira(client) && input.kind === 'case-requirement') management = selectedTestManagement(roots,client,options);
  }
  const zephyr = management?.provider === 'zephyr-scale';
  const items = list(input.items).map(id => {
    if (!zephyr) return selectedKey(client,id,project);
    check(typeof id === 'string' && id.startsWith(client.configuration.project + '-T') && /^[A-Z][A-Z0-9_]+-T[1-9]\d{0,18}$/.test(id));
    return id;
  });
  unique(items,'native IDs');
  const batch = {...input,verb,items};
  return deliverTracker(roots,zephyr ? management : client,{binding,input:batch,execute,approval,inventory,
    prepare:(key,dispatch) => prepare(client,batch,key,management,binding,dispatch),verify:(plan,id,uncertain) => verify(client,plan,id,batch,management,uncertain)});
}
