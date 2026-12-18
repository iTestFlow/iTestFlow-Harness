import {existsSync} from 'node:fs';
import {fingerprint, keys, requireThat} from '../execution-core/data.mjs';
import {readBounded, writeJson} from '../execute/storage.mjs';
import {requestFingerprint as nativeRequestFingerprint, deliveryProgress, receiptEvents, requireUndispatched} from '../integrations/delivery.mjs';
import {createDesignTarget, operationRequestFingerprint as requestFingerprint, outcomeId, operationId} from './provider.mjs';
import {adoRequestFingerprint} from '../integrations/ado-client.mjs';
import {workItemLinkId, adoId, validateCaseFieldValues} from '../integrations/config.mjs';
import {verifyCaseOperation} from '../integrations/ado-case-design.mjs';
import {discoverWorkItems} from '../integrations/ado-discovery.mjs';
import {readDesign, lockDesign, saveDesignState, designPath, requireReviewed, stateToDesignView, compactCoverage} from './index.mjs';
import {requireFreshDesign} from './sources.mjs';
import {requireFreshReferences} from './references.mjs';
import {coverage, renderDesign, preparationSteps, confirmedOutcomes, designDeliveries} from './review.mjs';

function planContent(plan) {const {fingerprint: approved, ...content} = plan; requireThat(/^[a-f0-9]{64}$/.test(approved) && fingerprint(content) === approved, 'Saved approval plan changed; inspect the original immutable preview.'); return plan;}
function readPlan(roots, designId, approval) {requireThat(typeof approval === 'string' && /^[a-f0-9]{64}$/.test(approval), 'Publication requires the exact preview approval fingerprint.'); const plan = planContent(readBounded(designPath(roots, designId, `previews/${approval}.json`))); requireThat(plan.fingerprint === approval, 'Saved preview no longer matches the approved identity.'); return plan;}
async function currentOperation(target, state, operation) {
  const current = await target.prepare(state, state.draft.cases.find(row => row.id === operation.caseId), {fields: operation.publicationFields?.overrides ?? {}, approvedDefaults: operation.publicationFields?.defaults});
  // Legacy previews never carried field metadata. Fresh validation still checks their exact native request.
  if (!Object.hasOwn(operation, 'publicationFields') && operation.action !== 'Link existing case') delete current.publicationFields;
  return current;
}
function nativeFieldPreview(operation) {
  if (operation.provider) return {caseId: operation.caseId, action: operation.action, fields: []};
  const native = new Set(['System.Title', 'System.Description', 'Microsoft.VSTS.TCM.Steps', 'System.Tags', 'System.History']);
  const fields = Object.entries(operation.fields).filter(([name]) => !native.has(name) && operation.request?.body.some(row => row.path === `/fields/${name}`)).map(([referenceName, value]) => ({
    referenceName, label: operation.publicationFields?.schema.find(field => field.referenceName === referenceName)?.name ?? referenceName, value,
    ...(operation.before && Object.hasOwn(operation.before.fields, referenceName) ? {before: operation.before.fields[referenceName]} : {})
  }));
  for (const [referenceName, value] of Object.entries(operation.publicationFields?.defaults ?? {})) fields.push({referenceName, label: operation.publicationFields.schema.find(field => field.referenceName === referenceName)?.name ?? referenceName, value, source: 'server-default'});
  return {caseId: operation.caseId, action: operation.action, fields};
}
function result(roots, state, plan, delivery = state.delivery) {
  const actions = new Map(plan.operations.map(operation => [operation.caseId, operation.action]));
  const outcomes = delivery.outcomes.map(row => ({...row, action: actions.get(row.caseId)})), assessedCoverage = coverage(state, undefined, {confirmed: true, roots});
  return {mode: outcomes.every(row => ['applied', 'unchanged'].includes(row.status)) ? 'completed' : outcomes.some(row => ['uncertain', 'dispatching'].includes(row.status)) ? 'reconciliation-required' : 'incomplete', approval: delivery.approval, outcomes, coverage: assessedCoverage, execution: 'not-run', presentation: {coverage: compactCoverage(assessedCoverage, state)}};
}
function requireBinding(state, plan) {
  requireThat(state.proposal === plan.proposal && state.source === plan.source && state.assessment === plan.assessment && state.consumer === plan.consumer && (state.approvalGeneration ?? 0) === (plan.approvalGeneration ?? 0), 'Proposal, source, assessment, approval generation or consumer changed; obtain renewed approval.');
}
const completedOutcome = (state, operation) => confirmedOutcomes(state).find(row => row.caseId === operation.caseId && row.operationId === operation.identity && row.requestFingerprint === requestFingerprint(operation));
function destination(target, plan) {requireThat(fingerprint(target.destination) === fingerprint(plan.destination), 'Configured destination changed; obtain renewed approval.');}
async function makePlan(roots, state, options) {
  const selected = requireReviewed(state, options.selected, roots);
  const fields = new Map(), input = options.fields;
  if (input !== undefined) {
    requireThat(state.evidence.requirements.origin?.provider !== 'jira', 'Use reviewed nativeFields for Jira cases.');
    requireThat(input && input.version === 1 && Object.keys(input).every(key => ['version', 'cases'].includes(key)) && Array.isArray(input.cases) && input.cases.length <= selected.length, 'Publication fields need version 1 and selected cases.');
    for (const row of input.cases) {
      requireThat(row && Object.keys(row).every(key => ['caseId', 'fields'].includes(key)) && typeof row.caseId === 'string' && selected.includes(row.caseId) && !fields.has(row.caseId), 'Publication field choices must identify unique selected cases.');
      fields.set(row.caseId, validateCaseFieldValues(row.fields));
    }
  }
  requireThat(state.evidence.requirements.origin, 'Local design works without ADO; publication requires a captured originating story and configured access.');
  await requireFreshDesign(roots, state, {...options, selected});
  const origin = state.evidence.requirements.origin, target = await createDesignTarget(roots, origin, options);
  const operations = [], confirmed = [], carried = [], fieldProblems = [], fieldReview = [];
  const earlier = new Map();
  for (const delivery of designDeliveries(state)) for (const outcome of delivery.outcomes) earlier.set(outcome.caseId, {...outcome, approval: outcome.approval ?? delivery.approval});
  for (const id of selected) {
    const outcome = confirmedOutcomes(state).find(row => row.caseId === id);
    if (outcome) {
      const approved = readPlan(roots, state.id, outcome.approval);
      requireThat(approved.consumer === state.consumer, 'Completed case belongs to a different consumer.');
      const operation = approved.operations.find(row => row.caseId === id);
      requireThat(operation && completedOutcome(state, operation), 'Confirmed operation no longer matches its approved intent.');
      requireThat(!fields.has(id) || fingerprint(fields.get(id)) === fingerprint(operation.publicationFields?.overrides ?? {}), 'Completed field intent changed; refresh and propose an Update using the returned ADO ID.');
      await target.verify(operation, outcomeId(outcome), {historical: true});
      operations.push(operation); confirmed.push({caseId: id, ...(outcome.adoId ? {adoId: outcome.adoId} : outcome.externalId ? {externalId: outcome.externalId} : {local: true}), status: outcome.status});
    } else {
      requireThat(!state.created[id], 'This temporary ID was already created; refresh and use its returned ADO ID.');
      try {
        const previous = earlier.get(id);
        const approved = previous && ['pending', 'failed'].includes(previous.status) ? readPlan(roots, state.id, previous.approval) : null;
        const prior = approved?.operations.find(row => row.caseId === id);
        const operation = await target.prepare(state, state.draft.cases.find(row => row.id === id), {fields: fields.get(id) ?? prior?.publicationFields?.overrides ?? {}, approvedDefaults: prior?.publicationFields?.defaults});
        operations.push(operation);
        const intent = ({identity, ...content}) => fingerprint(content);
        if (prior && approved.consumer === state.consumer && approved.source === state.source && fingerprint(approved.destination) === fingerprint(target.destination)
          && previous.requestFingerprint === requestFingerprint(prior) && intent(prior) === intent(operation)) carried.push({caseId: id, approval: previous.approval});
      }
      catch (error) {
        if (!error.fieldProblems) throw error;
        for (const problem of error.fieldProblems) fieldProblems.push(typeof problem === 'string' ? {caseId: id, message: problem} : {...problem, caseId: id});
        for (const field of error.fieldReview ?? []) fieldReview.push({...field, caseId: id});
      }
    }
  }
  if (fieldProblems.length) {
    const details = fieldProblems.map(row => row.caseId + ': ' + (row.message ?? row.field + ' (' + row.code + ')'));
    throw Object.assign(new Error('Test Case publication fields need correction: ' + details.join(' | ') + '.'), {fieldProblems, fieldReview});
  }
  const plan = {version: 1, consumer: state.consumer, source: state.source, proposal: state.proposal, assessment: state.assessment, approvalGeneration: state.approvalGeneration ?? 0, selected, confirmed, carried,
    approvalRequired: selected.filter(id => ![...confirmed, ...carried].some(row => row.caseId === id)),
    destination: target.destination, operations,
    coverage: coverage(state, selected, {roots}), rendered: renderDesign(state.draft, state), fieldPreview: operations.map(nativeFieldPreview), preparationPreview: selected.map(id => ({caseId: id, steps: preparationSteps(state.draft.cases.find(row => row.id === id), state.draft.preparations.find(row => row.caseId === id))})), note: target.local ? 'Approved cases remain local. Handoff supplies the existing execution and automation flows with Jira story links.' : target.destination.provider === 'jira' ? 'Native case content and story links are verified after publishing. An owned operation marker supports recovery; incomplete writes are never blindly replayed.' : 'Creation links to the story atomically. Local receipts retain delivery identities. Existing unrelated Description, tags and relationships are preserved. Validate-only requests check fields, rules and permissions; they do not publish cases.'};
  return {...plan, fingerprint: fingerprint(plan)};
}
export async function previewDesign(roots, designId, options = {}) {
  const release = lockDesign(roots, designId);
  try {
    const state = readDesign(roots, designId); requireThat(!state?.delivery || state.delivery.outcomes.every(row => ['applied', 'unchanged', 'failed', 'pending'].includes(row.status)), 'Reconcile unfinished delivery before another preview.');
    const plan = await makePlan(roots, state, options), path = designPath(roots, designId, `previews/${plan.fingerprint}.json`);
    if (!existsSync(path)) writeJson(path, plan, {exclusive: true, maxNodes: 500000});
    const view = stateToDesignView(roots, state, plan.selected, {lockHeld: true, publication: plan});
    return {...plan, presentation: {rendered: view.rendered, reviewFile: view.reviewFile, previewFile: path, nativePreview: view.nativePreview, coverage: compactCoverage(plan.coverage, state)}};
  } finally {release();}
}

export async function publishDesign(roots, designId, options = {}) {
  const release = lockDesign(roots, designId);
  try {
    let state = readDesign(roots, designId);
    const plan = options.approval === undefined && options.selected ? await makePlan(roots, state, options) : readPlan(roots, designId, options.approval);
    if (options.approval === undefined) {
      requireThat(plan.approvalRequired.length === 0, `Approval needed only for changed or new cases: ${plan.approvalRequired.join(', ')}.`);
      const file = designPath(roots, designId, `previews/${plan.fingerprint}.json`);
      if (!existsSync(file)) writeJson(file, plan, {exclusive: true, maxNodes: 500000});
    }
    requireBinding(state, plan);
    const target = await createDesignTarget(roots, state.evidence.requirements.origin, options); destination(target, plan);
    const archived = state.deliveryHistory?.find(delivery => delivery.approval === plan.fingerprint);
    if (archived) return result(roots, state, plan, archived);
    if (state.delivery) {
      if (state.delivery.approval !== plan.fingerprint) requireThat(state.delivery.outcomes.every(row => ['applied', 'unchanged', 'failed', 'pending'].includes(row.status)), 'Reconcile the previous approved delivery before using another preview.');
      else {
        if (state.delivery.outcomes.some((row, index) => ['uncertain', 'dispatching'].includes(row.status) && plan.operations[index].relation)) return result(roots, state, plan);
        if (state.delivery.outcomes.every(row => ['applied', 'unchanged'].includes(row.status))) return result(roots, state, plan);
      }
    }
    const requested = options.selected ?? plan.selected;
    requireThat(requested.length > 0 && new Set(requested).size === requested.length && requested.every(id => plan.selected.includes(id)), 'Choose only cases in the approved preview.');
    const selected = requested.filter(id => !completedOutcome(state, plan.operations.find(row => row.caseId === id))
      && !(state.delivery?.approval === plan.fingerprint && state.delivery.outcomes.some(row => row.caseId === id && ['uncertain', 'dispatching'].includes(row.status))));
    if (selected.length) {
      requireReviewed(state, selected, roots);
      await requireFreshDesign(roots, state, {...options, selected});
    }
    // Verify prior completed operations and validate every pending case before writing.
    for (const operation of plan.operations) {
      const completed = completedOutcome(state, operation);
      if (completed) {await target.verify(operation, outcomeId(completed), {historical: true}); continue;}
      if (!selected.includes(operation.caseId)) continue;
      requireThat(!state.created[operation.caseId], 'This temporary ID was already created; refresh and use its returned ADO ID.');
      const current = await currentOperation(target, state, operation);
      requireThat(fingerprint(current) === fingerprint(operation), 'Native request changed; review and approve a new preview.');
    }
    if (state.delivery?.approval !== plan.fingerprint) state = saveDesignState(roots, designId, {...state, deliveryHistory: [...(state.deliveryHistory ?? []), ...(state.delivery ? [state.delivery] : [])], delivery: {approval: plan.fingerprint, selected: plan.selected, outcomes: plan.operations.map(operation => completedOutcome(state, operation) ?? {caseId: operation.caseId, operationId: operation.identity, approval: plan.fingerprint, status: 'pending', ...(operation.externalId ? {externalId: operation.externalId} : operation.adoId !== undefined ? {adoId: operation.adoId} : {}), requestFingerprint: requestFingerprint(operation)})}});
    const saveOutcome = (index, change) => {state.delivery.outcomes[index] = {...state.delivery.outcomes[index], ...change}; const outcome = state.delivery.outcomes[index]; if (outcome.status === 'applied' && outcome.caseId.startsWith('NEW-')) state.created[outcome.caseId] = outcomeId(outcome); state = saveDesignState(roots, designId, state);};
    for (const [index, operation] of plan.operations.entries()) {
      if (!selected.includes(operation.caseId) || ['applied', 'unchanged'].includes(state.delivery.outcomes[index].status)) continue;
      try {
        requireReviewed(state, [operation.caseId], roots);
        await requireFreshDesign(roots, state, {...options, selected: [operation.caseId]});
        // Recheck the relevant case revision and permission immediately before dispatch.
        const current = await currentOperation(target, state, operation);
        requireThat(fingerprint(current) === fingerprint(operation), 'Case changed immediately before dispatch.');
        if (!operation.request) {const item = await target.verify(operation, operationId(operation)); saveOutcome(index, {status: 'unchanged', ...target.outcome(item)}); continue;}
        const delivery = target.delivery(plan.fingerprint);
        saveOutcome(index, {status: 'dispatching', receipt: delivery.receipt});
        let remoteId;
        try {
          remoteId = await target.write(operation, delivery, identity => saveOutcome(index, identity));
        } catch (error) {
          let effected = error.delivery?.effect !== 'not-executed';
          if (operation.nativePlan) {
            try {effected = hasNativeDispatch(roots, [delivery.receipt], plan.fingerprint);}
            catch {effected = true;}
          }
          saveOutcome(index, {status: effected ? 'uncertain' : 'failed', reason: error.delivery?.diagnostic ?? 'Dispatch was not verified. Reconcile the durable receipt before continuing.'});
          if (effected && (operation.relation || operation.nativePlan)) return result(roots, state, plan);
          continue;
        }
        saveOutcome(index, {...(operation.nativePlan ? {externalId: remoteId} : {adoId: remoteId}), status: 'uncertain'});
        const verified = await target.verify(operation, remoteId);
        delivery.verified(target.verified(verified)); delivery.finish();
        saveOutcome(index, {status: 'applied', ...(operation.relation ? {linkedStory: true} : {}), ...target.outcome(verified)});
      } catch (error) {
        const status = ['dispatching', 'uncertain'].includes(state.delivery.outcomes[index].status) ? 'uncertain' : 'failed';
        saveOutcome(index, {status, reason: error.delivery ? 'Unverified delivery; inspect receipt.' : error.code ? 'Local receipt or IO failed.' : error.message});
        if (status === 'uncertain' && operation.relation) return result(roots, state, plan);
      }
    }
    return result(roots, state, plan);
  } finally {release();}
}

function hasNativeDispatch(roots, receipts, sourceFingerprint) {
  const progress = deliveryProgress(roots, receipts, {sourceFingerprint, kind: 'case-design'});
  return [...progress.values()].some(row => row.confirmed || row.dispatched && !row.rejected);
}
function nativeReceiptIdentity(roots, outcome, operation, approval) {
  const events = receiptEvents(roots, outcome.receipt);
  requireThat(events[0]?.event === 'authorized' && events[0].sourceFingerprint === approval && events[0].kind === 'case-design', 'Receipt does not match this approved delivery.');
  if (operation.nativePlan) {
    const expected = operation.nativePlan.requests.map(request => nativeRequestFingerprint(`${request.channel}/${request.route}`, request.method, request.body));
    requireThat(events.some(event => event.event === 'prepared' && expected.includes(event.requestFingerprint)), 'Receipt request fingerprint differs from approved native intent.');
    return events.find(event => event.event === 'acknowledged' && expected.includes(event.requestFingerprint) && typeof event.identity?.externalId === 'string' && /-[A-Z]*[1-9]\d*$/.test(event.identity.externalId))?.identity.externalId ?? outcome.externalId;
  }
}
function receiptIdentity(client, outcome, operation, approval) {
  if (!outcome.receipt) return null;
  const events = client.receiptEvents(outcome.receipt);
  if (!events.length || events.every(event => ['incomplete', 'verification-incomplete'].includes(event.event))) return null;
  requireThat(events[0]?.event === 'authorized' && events[0].sourceFingerprint === approval && events[0].kind === 'case-design', 'Receipt does not match this approved delivery.');
  const expected = adoRequestFingerprint(operation.request.route, operation.request.method, operation.request.body);
  requireThat(events.some(event => event.event === 'prepared' && event.requestFingerprint === expected) && events.filter(event => event.requestFingerprint).every(event => event.requestFingerprint === expected), 'Receipt request fingerprint differs from approved intent.');
  return events.find(event => event.event === 'acknowledged' && event.operation === (operation.adoId ? 'edit-case' : 'create-case'))?.identity?.workItemId;
}
export async function reconcileDesign(roots, designId, options = {}) {
  const release = lockDesign(roots, designId);
  try {
    let state = readDesign(roots, designId); requireThat(state?.delivery, 'No design delivery to reconcile.');
    const plan = readPlan(roots, designId, state.delivery.approval); requireBinding(state, plan);
    const target = await createDesignTarget(roots, state.evidence.requirements.origin, options);
    destination(target, plan);
    const {client, project} = target;
    requireThat(!options.execute || (plan.destination.provider === 'jira' && options.approval === plan.fingerprint), 'Native recovery requires the original exact approval.');
    const confirmation = options.confirmation;
    if (confirmation !== undefined) {
      keys(confirmation, ['approval', 'caseId', 'adoId'], 'case recovery confirmation');
      const operation = plan.operations.find(row => row.caseId === confirmation.caseId), outcome = state.delivery.outcomes.find(row => row.caseId === confirmation.caseId);
      requireThat(confirmation.approval === plan.fingerprint && operation?.request?.method === 'POST' && outcome && !outcome.adoId && ['uncertain', 'dispatching'].includes(outcome.status), 'Confirm an unresolved creation for this exact approval.');
      const confirmedId = adoId(confirmation.adoId);
      requireThat(!Object.values(state.created).includes(confirmedId) && !state.delivery.outcomes.some(row => row.adoId === confirmedId), 'The confirmed ADO ID is already bound to another case.');
    }
    let candidateSearch;
    for (const [index, operation] of plan.operations.entries()) {
      const outcome = state.delivery.outcomes[index];
      if (['pending', 'failed'].includes(outcome.status)) continue;
      try {
        if (operation.provider) {
          if (target.local) continue;
          if (operation.nativePlan && ['dispatching', 'uncertain'].includes(outcome.status) && (!outcome.externalId || outcome.externalId === operation.externalId)
            && !hasNativeDispatch(roots, [outcome.receipt, ...(outcome.recoveryReceipts ?? [])], outcome.approval ?? plan.fingerprint)) {
            state.delivery.outcomes[index] = {...outcome, status: 'failed', reason: 'No native request took effect. Revalidate the approved plan before retrying.'};
            state = saveDesignState(roots, designId, state);
            continue;
          }
          let candidates = outcomeId(outcome) ? [outcomeId(outcome)] : [];
          if (operation.request && outcome.receipt) {const found = nativeReceiptIdentity(roots, outcome, operation, outcome.approval ?? plan.fingerprint); if (found) {requireThat(!candidates.length || candidates[0] === found, 'Native acknowledgement conflicts with saved case ID.'); candidates = [found];}}
          if (!candidates.length) {
            candidates = await target.candidates(operation);
          }
          const matched = [];
          for (const candidate of candidates) {
            try {matched.push(await target.verify(operation, candidate, {historical: true}));} catch { /* An unproven candidate cannot establish an operation identity. */ }
          }
          if (!matched.length && operation.nativePlan && candidates.length === 1 && options.execute === true) {
            requireThat(options.approval === plan.fingerprint, 'Completing missing native operations requires the original exact approval.');
            requireReviewed(state, [operation.caseId], roots);
            await requireFreshDesign(roots, state, {...options, selected: [operation.caseId]});
            const completion = await target.completion(operation, candidates[0]);
            const receipts = [outcome.receipt, ...(outcome.recoveryReceipts ?? [])];
            const progress = deliveryProgress(roots, receipts, {sourceFingerprint: plan.fingerprint, kind: 'case-design'});
            requireUndispatched(completion.requests, progress);
            if (completion.requests.length) {
              const delivery = target.delivery(plan.fingerprint);
              outcome.recoveryReceipts = [...(outcome.recoveryReceipts ?? []), delivery.receipt]; outcome.externalId = candidates[0];
              state.delivery.outcomes[index] = outcome; state = saveDesignState(roots, designId, state);
              const verified = await target.complete(operation, candidates[0], completion.requests, delivery);
              delivery.verified(target.verified(verified)); delivery.finish(); matched.push(verified);
            } else matched.push(await target.verify(operation, candidates[0], {historical: true}));
          }
          requireThat(matched.length === 1, 'No unique exact operation/history/payload match. Preserve uncertainty; never recreate by title.');
          const item = matched[0]; state.delivery.outcomes[index] = {...outcome, status: operation.request ? 'applied' : 'unchanged', ...target.outcome(item), reconciled: true};
          if (operation.request && outcome.caseId.startsWith('NEW-') && !operationId(operation)) state.created[outcome.caseId] = item.id;
        } else {
          const acknowledged = operation.request ? receiptIdentity(client, outcome, operation, outcome.approval ?? plan.fingerprint) : undefined;
          const selected = confirmation?.caseId === operation.caseId ? adoId(confirmation.adoId) : undefined;
          requireThat(!acknowledged || [outcome.adoId, selected].every(value => !value || value === acknowledged), 'The selected or saved ADO ID conflicts with the acknowledged ID.');
          const known = outcome.adoId || acknowledged || operation.adoId;
          if (!known && !selected && !candidateSearch) {
            let related = [];
            try {
              const story = await client.read(`wit/workitems/${plan.destination.storyId}?$expand=relations&api-version=7.1`); await client.requireWorkItemProject(story);
              related = (story.relations ?? []).filter(row => row.rel === 'Microsoft.VSTS.Common.TestedBy-Forward').map(row => workItemLinkId(row.url, client.configuration.organizationUrl, project)).filter(Boolean).reverse();
            } catch { /* The title lookup still supplies advisory candidates. */ }
            candidateSearch = {caseId: operation.caseId, ...await discoverWorkItems(client, {queries: [[operation.fields['System.Title'].replace(/[\x00-\x1f]/g, ' ').slice(0, 100)]]}, {types: [operation.type], fields: {}, related})};
          }
          requireThat(known || selected, 'Creation ID is unknown. Confirm the ADO ID for this case and approval before resuming.');
          const item = await verifyCaseOperation(client, operation, adoId(known || selected), {historical: true});
          state.delivery.outcomes[index] = {...outcome, status: operation.request ? 'applied' : 'unchanged', ...(operation.request && operation.relation ? {linkedStory: true} : {}), adoId: item.id, revision: item.rev, url: `${plan.destination.organizationUrl}/${encodeURIComponent(plan.destination.project)}/_workitems/edit/${item.id}`, reconciled: true, ...(!known && selected ? {confirmation: {source: 'user', adoId: item.id}} : {})};
          delete state.delivery.outcomes[index].reason;
          if (operation.request && outcome.caseId.startsWith('NEW-')) state.created[outcome.caseId] = item.id;
        }
      } catch (error) {state.delivery.outcomes[index] = {...outcome, status: 'uncertain', reason: error.code ? 'Recovery read failed.' : error.message};}
      state = saveDesignState(roots, designId, state);
    }
    // Recovery proves past effects even when referenced rules now require revalidation.
    const referenceFreshness = [];
    for (const reference of state.evidence.references?.items ?? []) {
      if (reference.classification === 'incidental' || !reference.source || !reference.requirementIds.length) continue;
      try {await requireFreshReferences(roots, {...state, evidence: {...state.evidence, references: {...state.evidence.references, items: [reference]}}}, {client});}
      catch (error) {referenceFreshness.push({referenceId: reference.id, requirementIds: reference.requirementIds, caseIds: state.draft.cases.filter(row => row.coverageReferences.some(ref => reference.requirementIds.includes(ref.requirementId))).map(row => row.id), status: 'stale-or-unavailable', reason: error.code ? 'Referenced evidence is unavailable; refresh and revalidate.' : error.message});}
    }
    state = saveDesignState(roots, designId, {...state, referenceFreshness});
    return {...result(roots, state, plan), ...(candidateSearch ? {candidateSearch} : {})};
  } finally {release();}
}
