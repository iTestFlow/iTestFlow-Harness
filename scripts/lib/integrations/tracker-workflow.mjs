import {fingerprint} from '../execution-core/data.mjs';
import {escapeHtml} from '../requirements/review.mjs';
import {reviewedText} from './existing-item.mjs';
import {jiraTextDocument} from './jira-adf.mjs';
import {revisionTest} from './item-workflow.mjs';
import {check, jira, numeric, selectedComment} from './tracker-read.mjs';
import {defect, describe, fieldPlan, jiraFields, permission} from './tracker-fields.mjs';

export async function editPreview(client, current, input, actor) {
  const {key} = current.item.target, j = jira(client);
  const row = await selectedComment(client,key,input.commentId);
  const author = j ? row.author?.accountId : row.createdBy?.id;
  check(typeof author === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(author) && fingerprint(author) === actor, 'not-own-comment');
  await permission(client,key,'EDIT_OWN_COMMENTS');
  const revision = j ? row.updated : row.version;
  check((j ? typeof revision === 'string' && Number.isFinite(Date.parse(revision)) : Number.isSafeInteger(revision) && revision > 0) &&
    revision === input.revision, 'stale-comment');
  const text = reviewedText(input.text);
  let before, after;
  if (j) {
    check(numeric(row.id),'wrong-comment');
    const properties = await client.read(`comment/${row.id}/properties`);
    check(Array.isArray(properties.keys) && !properties.keys.length, 'protected-comment-properties');
    check(row.body?.type === 'doc' && row.body.version === 1 && row.body.content.every(p =>
      p.type === 'paragraph' && !p.attrs && p.content.every(n => n.type === 'text' && !n.marks)), 'preserve-native-format');
    before = row.body;
    after = jiraTextDocument(text);
  } else {
    check(/^html$/i.test(row.format) && !row.mentions?.length && /^(?:<p>[^<>]*<\/p>)+$/i.test(row.text), 'preserve-native-format');
    before = row.text;
    after = '<p>' + escapeHtml(text) + '</p>';
  }
  const content = JSON.stringify(before);
  if (row.visibility) reviewedText(JSON.stringify(row.visibility),1024);
  check(!/pom-harness|itestflow|execution|verdict|retest|test result/i.test(content), 'protected-result-comment');
  reviewedText(content,16000);
  // Neither existing native update contract establishes compare-and-swap for
  // the comment body. A fresh GET or the work-item rev cannot protect it.
  return {commentId:input.commentId,author,revision,before,after,visibility:row.visibility ?? null,
    problems:['conditional-comment-edit-unavailable',...(!j ? ['native-comment-edit-permission-unavailable'] : [])]};
}

const lifecycle = /close|resolve|reopen|reactivat|verdict|verified|passed|failed|fix verified|reject|cancel|done/i;
async function available(client,current) {
  const {item:{state,target},fields} = current;
  if (jira(client)) {
    await permission(client,target.key,'TRANSITION_ISSUES');
    const {transitions} = await client.read(`issue/${target.key}/transitions?expand=transitions.fields`);
    check(Array.isArray(transitions) && transitions.length <= 100 && numeric(fields.status.id),'transition-metadata-unavailable');
    const active = ['new','indeterminate'].includes(fields.status.statusCategory?.key) && fields.resolution === null;
    return transitions.map(t => {
      check(numeric(t.id) && numeric(t.to?.id), 'invalid-transition');
      return {id:String(t.id), action:reviewedText(t.name), to:reviewedText(t.to.name), statusId:String(t.to.id),
        eligible:active && t.isAvailable !== false && !t.isConditional && !t.isGlobal && String(t.to.id) !== String(fields.status.id) &&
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
  return transitions.map(t => ({id:reviewedText(t.to),to:t.to,eligible:t.to !== state && !lifecycle.test(state + ' ' + t.to) &&
    ['Proposed','InProgress'].includes(category(state)) && category(t.to) === 'InProgress',rules:fingerprint({states,t})}));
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
