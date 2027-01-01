import {fingerprint, unique} from '../execution-core/data.mjs';
import {workItemLinkId} from './config.mjs';
import {check, jira, readSelected, related} from './tracker-read.mjs';
import {permission} from './tracker-fields.mjs';
import {adoTaskRoles,jiraTypeHierarchy} from './tracker-links.mjs';

const reverse = 'System.LinkTypes.Hierarchy-Reverse', forward = 'System.LinkTypes.Hierarchy-Forward';

export function parentKey(current) {
  const parents = related(current).filter(e => ['parent',reverse].includes(e.type));
  check(!parents.length || parents.length === 1 && parents[0].key,'ambiguous-parent');
  return parents[0]?.key;
}

async function hierarchy(client) {
  const result = await client.relationTypes();
  const matches = result.value.filter(t => t.referenceName === reverse);
  const attributes = matches[0]?.attributes;
  check(matches.length === 1 && attributes?.enabled === true && attributes.usage === 'workItemLink' &&
    attributes.directional === true && attributes.isForward === false && attributes.topology === 'tree' &&
    attributes.oppositeEndReferenceName === forward,'unsupported-parent-relation');
  return fingerprint(matches[0]);
}

// Only accept the exact native reverse effect of each verified sibling.
// An advancing timestamp or a matching title alone proves nothing.
async function siblingRevisions(client,parent,prior,siblings,actor) {
  const {target,revision} = parent.item;
  const ids = siblings.map(s => String(s.workItemId));
  if (jira(client)) {
    if (revision === prior.revision) return;
    const page = await client.read('issue/' + target.key + '/changelog?startAt=' + prior.history + '&maxResults=20');
    check(page.startAt === prior.history && page.total === prior.history + ids.length && page.values?.length === ids.length &&
      Date.parse(page.values.at(-1)?.created) === Date.parse(revision) && Date.parse(revision) > Date.parse(prior.revision),'stale-parent');
    for (const [i,event] of page.values.entries()) {
      const change = event.items?.[0];
      check(fingerprint(event.author?.accountId) === actor && event.items.length === 1 && change.fieldId === 'subtasks' &&
        change.from == null && String(change.to) === ids[i],'unrelated-parent-change');
    }
  } else {
    check(revision === prior.revision + ids.length,'stale-parent');
    const page = await client.read('wit/workitems/' + target.key + '/updates?$skip=' + prior.revision + '&$top=20&api-version=7.1');
    check(page.value?.length === ids.length,'incomplete-parent-revisions');
    for (const [i,delta] of page.value.entries()) {
      const links = delta.relations, add = links?.added;
      check(delta.workItemId === target.id && delta.rev === prior.revision + i + 1 && fingerprint(delta.revisedBy?.id) === actor &&
        add?.length === 1 && add[0].rel === forward && workItemLinkId(add[0].url,target.site,parent.project) === Number(ids[i]) &&
        !links.removed?.length && !links.updated?.length && Object.keys(delta.fields ?? {}).every(id =>
          /^System\.(Rev|Watermark|AuthorizedDate|AuthorizedAs|RevisedDate|ChangedDate|ChangedBy|RelatedLinkCount)$/.test(id)),
      'unrelated-parent-change');
    }
  }
}

export async function taskParent(client,key,taskType,actor,prior,journal,{attach,child,roles}) {
  const j = jira(client), parent = await readSelected(client,key,[j ? 'summary' : 'System.Title'],true);
  const {target,state,revision} = parent.item;
  const type = j ? await jiraTypeHierarchy(client,parent.fields.issuetype) : undefined;
  if (!j && attach) {
    const role = (roles ?? await adoTaskRoles(client))(target.type);
    check(!role.testCase && (role.requirement || role.defect || role.task),'ineligible-parent-type');
  } else if (j) {
    check(type.subtask === false && type.hierarchyLevel === taskType.level + 1 &&
      target.typeId !== client.configuration.testManagement?.testIssueTypeId,'ineligible-parent-level');
    await permission(client,key,'BROWSE_PROJECTS');
  }
  const rules = j ? fingerprint(type) : await hierarchy(client);
  const siblings = [];
  if (journal) for (const [i,effect] of journal.effects.entries()) {
    const plan = journal.plan.plans[i];
    if (effect.status !== 'verified' || !plan.attach || plan.endpoint?.id !== target.id) continue;
    if (j && taskType.level === 0) {
      // Epic children are not sub-tasks. Their own parent field is authoritative.
      const child = await readSelected(client,effect.identity.issueKey,['parent']);
      check(String(child.item.target.id) === effect.identity.workItemId && child.item.target.typeId === plan.taskType.id &&
        child.fields.parent?.key === key &&
        child.fields.parent.id === target.id,'missing-verified-sibling');
    } else siblings.push(effect.identity);
  }
  const links = related(parent);
  check(links.length <= 500 && (!j || Array.isArray(parent.fields.subtasks) && Array.isArray(parent.fields.issuelinks)),'incomplete-parent-links');
  const children = links.filter(e => e.type === (j ? 'child' : forward)).map(e => e.key);
  unique(children,'parent children');
  // Existing links do not become ineligible solely because the native parent is
  // not a requirement. Verify the already-owned reverse effect instead.
  if (!attach && child && (!j || taskType.level === -1))
    check(children.includes(child.key) && (!j || parent.fields.subtasks.some(s => s.key === child.key && s.id === child.id)),'missing-existing-parent-link');
  for (const sibling of siblings) {
    const child = j ? sibling.issueKey : sibling.workItemId;
    check(children.includes(child) && (!j || parent.fields.subtasks.some(s => s.key === child && String(s.id) === sibling.workItemId)),
      'missing-verified-sibling');
    children.splice(children.indexOf(child),1);
  }
  let history = null;
  if (j && taskType.level === -1) {
    const page = await client.read('issue/' + key + '/changelog?startAt=0&maxResults=1');
    check(Number.isSafeInteger(page.total) && page.total >= 0,'parent-history-unavailable');
    history = page.total;
  }
  if (siblings.length) {
    await siblingRevisions(client,parent,prior,siblings,actor);
    check(!j || history === (revision === prior.revision ? prior.history : prior.history + siblings.length),'stale-parent');
  }
  const content = fingerprint([parent.fields[j ? 'summary' : 'System.Title'] ?? null,children.sort(),
    links.filter(e => !['child',forward].includes(e.type)),parent.fields.status ?? null]);
  return {endpoint:target,parent:{state,revision:siblings.length ? prior.revision : revision,
    history:siblings.length ? prior.history : history,content,rules}};
}

export function parentPatch(target) {
  return {op:'add',path:'/relations/-',value:{rel:reverse,url:target.site + '/_apis/wit/workitems/' + target.key}};
}
