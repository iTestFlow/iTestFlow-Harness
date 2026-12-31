import {data, fingerprint, requireThat} from '../execution-core/data.mjs';
import {capabilities, content, desiredCase, verifiedContent, automationIdentity, mappedStatus, validateResults, nativeRequest, writeRequest, testManagementDelivery} from './test-management-common.mjs';
import {nativeFieldValues, sameFieldValue, validateNativeFields} from './native-fields.mjs';
import {validateZephyrCaseFieldSchema} from './zephyr-fields.mjs';

const AUTOMATION_START = '\n[pom-harness:automation]\n', AUTOMATION_END = '\n[/pom-harness:automation]';
const AUTOMATED_LABEL = 'pom-harness-automated';
const numberId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;

export function createZephyrScaleAdapter({jira, transport, roots}) {
  const provider = 'zephyr-scale', config = jira.configuration;
  function key(value, type = 'T') {requireThat(typeof value === 'string' && new RegExp(`^${config.project}-${type}[1-9]\\d*$`).test(value), 'Zephyr key must belong to the selected project and resource type.'); return value;}
  let project;
  async function projectIdentity() {
    if (!project) project = Promise.resolve().then(async () => {
      const expected = await jira.projectIdentity(), result = await transport.read(`projects/${config.project}`);
      requireThat(numberId(result.id) && result.key === config.project && String(result.jiraProjectId) === expected.id && result.enabled === true, 'Zephyr project identity differs from selected Jira project or is disabled.');
      return {id: String(result.id), key: result.key};
    }).catch(error => {project = undefined; throw error;});
    return project;
  }
  async function owned(value) {const expected = await projectIdentity(); requireThat(String(value?.project?.id) === expected.id, 'Zephyr resource project ownership is incomplete.'); return value;}
  async function readCase(id, {allowEmpty = false} = {}) {
    key(id); await projectIdentity(); const raw = await owned(await transport.read(`testcases/${id}`));
    requireThat(raw.key === id && numberId(raw.id) && typeof raw.name === 'string' && Array.isArray(raw.labels ?? []), 'Zephyr case identity/content is incomplete.');
    const rawSteps = await transport.list(`testcases/${id}/teststeps`, {maxItems: 500});
    requireThat(allowEmpty || rawSteps.length > 0, 'Zephyr case has no executable ordered steps.');
    const steps = [];
    for (const step of rawSteps) {
      requireThat(numberId(step.id) && step.inline && !step.testCase && !step.inline.reflectRef && !step.inline.testDataRowNumber && !Object.keys(step.inline.customFields ?? {}).length && !(step.attachments?.length), 'Zephyr called, parameterized, custom or attached steps are unsupported; preserve them for native review.');
      const {attachments} = await transport.read(`testcases/${id}/teststeps/${step.id}/attachments`);
      requireThat(Array.isArray(attachments) && attachments.length === 0, 'Zephyr step attachments are unsupported for an overwrite; preserve them for native review.');
      // A newly created case starts with one empty inline placeholder.
      if (allowEmpty && rawSteps.length === 1 && [step.inline.description, step.inline.testData, step.inline.expectedResult].every(value => value == null || value === '')) continue;
      requireThat(typeof step.inline.description === 'string' && typeof step.inline.expectedResult === 'string', 'Zephyr step content is incomplete.');
      steps.push({id: String(step.id), action: step.inline.description, data: step.inline.testData ?? '', expected: step.inline.expectedResult});
    }
    const retained = data({case: raw, steps: rawSteps}, 2 * 1024 * 1024), version = fingerprint(retained);
    return {provider, siteUrl: config.siteUrl, project: config.project, id, nativeId: String(raw.id), revision: version, fingerprint: version, title: raw.name, steps,
      preconditions: raw.precondition ? [{id: `${id}-precondition`, text: raw.precondition}] : [], description: raw.objective ?? '', labels: raw.labels ?? [],
      externalReferences: [{system: provider, id: `${config.siteUrl}/projects/${config.project}?selectedItem=com.kanoah.test-manager__main-project-page#!/testCase/${id}`}], raw: retained};
  }
  async function issueLinks(id) {
    key(id);
    const links = await transport.read(`testcases/${id}/links`);
    requireThat(Array.isArray(links.issues) && links.issues.length <= 500 && links.issues.every(link => numberId(link.issueId)), 'Incomplete Zephyr issue links.');
    return links.issues.map(link => String(link.issueId));
  }
  async function storyCases(storyKey) {
    await jira.issue(storyKey); await projectIdentity(); const linked = await transport.read(`issuelinks/${storyKey}/testcases`);
    requireThat(Array.isArray(linked) && linked.length <= 500 && new Set(linked.map(item => item.key)).size === linked.length, 'Zephyr story-linked cases are incomplete.');
    const results = []; for (const item of linked) results.push(await readCase(key(item.key))); return results;
  }
  async function readCycle(id, approved) {
    const cycle = await owned(await transport.read(`testcycles/${id}`));
    key(cycle.key, 'R');
    requireThat(numberId(cycle.id) && (numberId(id) ? String(cycle.id) === String(id) : cycle.key === id), 'Zephyr cycle identity differs from the selected destination.');
    if (approved) requireThat(String(cycle.id) === approved.cycleId && approved.region === config.testManagement.region, 'Approved Zephyr cycle or region changed.');
    return cycle;
  }
  async function groupCases({kind, id}) {
    requireThat(['cycle', 'plan', 'folder'].includes(kind), 'Select a Zephyr cycle, plan or test-case folder.'); await projectIdentity();
    if (kind === 'folder') {
      requireThat(numberId(id), 'Zephyr folder identity must be positive.');
      const folder = await owned(await transport.read(`folders/${id}`)); requireThat(folder.folderType === 'TEST_CASE', 'Select a test-case folder.');
      const cases = await transport.list(`testcases?projectKey=${config.project}&folderId=${id}`, {maxItems: 500});
      const items = []; for (const item of cases) items.push(await readCase(key(item.key))); return items;
    }
    const cycles = [];
    if (kind === 'plan') {
      key(id, 'P'); const plan = await owned(await transport.read(`testplans/${id}`)), links = plan.links;
      requireThat(plan.key === id && numberId(plan.id) && Array.isArray(links?.testCycles) && links.testCycles.length <= 100
        && new Set(links.testCycles.map(link => String(link.testCycleId))).size === links.testCycles.length, 'Zephyr plan identity or cycle links are incomplete.');
      for (const link of links.testCycles) {requireThat(numberId(link.testCycleId), 'Invalid Zephyr linked cycle.'); cycles.push(String(link.testCycleId));}
    } else cycles.push(key(id, 'R'));
    const selected = new Map();
    for (const cycleId of cycles) {
      const cycle = await readCycle(cycleId);
      const executions = await transport.list(`testexecutions?projectKey=${config.project}&testCycle=${encodeURIComponent(cycle.key)}&onlyLastExecutions=true`, {maxItems: 500});
      for (const execution of executions) {
        await owned(execution);
        requireThat(String(execution.testCycle?.id) === String(cycle.id) && (!execution.testCycle.key || execution.testCycle.key === cycle.key), 'Execution belongs to a different Zephyr cycle.');
        const caseKey = caseFromLink(execution.testCase); selected.set(caseKey, caseKey); requireThat(selected.size <= 500, 'Zephyr grouping exceeds 500 cases.');
      }
    }
    const result = []; for (const id of selected.keys()) result.push(await readCase(id)); return result;
  }
  function caseFromLink(link) {
    const base = transport.base;
    requireThat(typeof link?.self === 'string' && link.self.startsWith(base + 'testcases/'), 'Zephyr case result has an unverified destination.');
    const match = /^([^/]+)\/versions\/[1-9]\d*$/.exec(link.self.slice((base + 'testcases/').length));
    requireThat(match, 'Zephyr case version identity is incomplete.'); return key(match[1]);
  }
  function metadata(before, changes) {
    const raw = structuredClone(before.raw.case);
    requireThat(numberId(raw.priority?.id) && numberId(raw.status?.id), 'Zephyr updates require priority and status identities.');
    for (const name of ['createdOn', 'testScript', 'links', 'self']) delete raw[name];
    return {...raw, ...changes};
  }
  async function activeUsers(schema, customFields, fieldReview) {
    for (const field of schema.fields.filter(field => field.type === 'User Picker')) {
      const value = customFields[field.name];
      if (value == null) continue;
      const error = () => Object.assign(new Error(`Zephyr field ${field.name} needs an exact active Jira account ID.`), {fieldProblems: [{field: field.name, code: 'active-user'}], fieldReview});
      if (typeof value !== 'string' || !/^[A-Za-z0-9:_-]{1,200}$/.test(value)) throw error();
      let user; try {user = await jira.read(`user?accountId=${encodeURIComponent(value)}`);} catch {throw error();}
      if (user?.accountId !== value || user.active !== true) throw error();
    }
  }
  async function reviewedFields(before, overrides, {steps = false} = {}) {
    const {schema, fields} = validateZephyrCaseFieldSchema(config.testManagement.caseFieldSchema, config), creating = !before;
    if (steps) requireThat(schema.requiredStepFields.length === 0, `Required Zephyr step fields need native review before writing steps: ${schema.requiredStepFields.join(', ')}.`);
    const customFields = {...nativeFieldValues(creating ? config.testManagement.caseFields ?? {} : before.raw.case.customFields ?? {}), ...nativeFieldValues(overrides ?? {})};
    if (creating) for (const [name, value] of Object.entries(customFields)) requireThat(!Array.isArray(value) || value.length > 0, `Zephyr field ${name} cannot be an empty selection on creation.`);
    if (!creating) for (const field of fields) {
      const value = customFields[field.fieldId];
      if (!field.required && (value == null || typeof value === 'string' && !value.trim() || Array.isArray(value) && !value.length)) customFields[field.fieldId] = null;
    }
    const fieldReview = validateNativeFields(fields, customFields, {creating, label: 'Zephyr case'});
    await activeUsers(schema, customFields, fieldReview);
    return {customFields, fieldReview, fieldSchemaFingerprint: fingerprint(schema)};
  }
  async function unchangedSchema(plan) {
    requireThat(plan.region === config.testManagement.region, 'Approved Zephyr region changed.');
    const {schema, fields} = validateZephyrCaseFieldSchema(config.testManagement.caseFieldSchema, config);
    requireThat(fingerprint(schema) === plan.fieldSchemaFingerprint, 'Zephyr case field schema changed after approval; review the fields and renew approval.');
    if (plan.kind === 'case' && (!plan.id || plan.requests.some(item => item.operation === 'write-case-steps'))) requireThat(schema.requiredStepFields.length === 0, 'Required Zephyr step fields need native review before writing steps.');
    const fieldReview = validateNativeFields(fields, plan.requests[0].body.customFields, {creating: plan.kind === 'case' && !plan.id, label: 'Zephyr case'});
    await activeUsers(schema, plan.requests[0].body.customFields, fieldReview);
  }
  function verifiedFields(plan, item) {
    const actual = item.raw.case.customFields ?? {}, approved = plan.requests[0].body.customFields;
    requireThat(approved && Array.isArray(plan.fieldReview) && Object.keys(actual).every(name => plan.fieldReview.some(field => field.field === name))
      && plan.fieldReview.every(field => sameFieldValue(actual[field.field], approved[field.field])), 'Zephyr custom field readback differs from the approved values.');
  }
  function stepRequests(id, desired) {
    const requests = [];
    for (let start = 0; start < desired.steps.length; start += 100) requests.push(nativeRequest('write-case-steps', `testcases/${id}/teststeps`, 'POST', {mode: start ? 'APPEND' : 'OVERWRITE', items: desired.steps.slice(start, start + 100).map(step => ({inline: {description: step.action, testData: step.data, expectedResult: step.expected}}))}));
    return requests;
  }
  async function prepareCase(input) {
    const desired = desiredCase(input), steps = !input.before || fingerprint(content(input.before).steps) !== fingerprint(desired.steps);
    const {customFields, ...fieldApproval} = await reviewedFields(input.before, input.nativeFields, {steps});
    requireThat(desired.labels.length <= 50, 'Zephyr cases support at most 50 labels.'); await projectIdentity();
    const before = input.before;
    if (before) {key(before.id); const fresh = await readCase(before.id); requireThat(before.fingerprint === fresh.fingerprint, 'Zephyr case changed; refresh and renew approval.');}
    let story; if (input.storyKey) {story = await jira.issue(input.storyKey); requireThat(numberId(story.id), 'Jira story identity is incomplete.');}
    const requests = before ? [nativeRequest('update-case', `testcases/${before.id}`, 'PUT', metadata(before, {name: desired.title, labels: desired.labels, customFields})), ...(steps ? stepRequests(before.id, desired) : [])]
      : [nativeRequest('create-case', 'testcases', 'POST', {projectKey: config.project, name: desired.title, labels: desired.labels, customFields})];
    return data({kind: 'case', provider, region: config.testManagement.region, ...fieldApproval, ...(before ? {id: before.id, beforeFingerprint: before.fingerprint, beforeCase: {metadata: metadata(before, {labels: [...before.labels].sort()}), steps: before.steps}} : {}), marker: input.marker, desired, requests,
      ...(story ? {storyKey: story.key, storyId: String(story.id)} : {})}, 4 * 1024 * 1024);
  }
  async function writeCase(plan, delivery, {onIdentity} = {}) {
    requireThat(plan.provider === provider && plan.kind === 'case', 'Invalid Zephyr case plan.');
    await unchangedSchema(plan);
    if (plan.id) requireThat((await readCase(plan.id)).fingerprint === plan.beforeFingerprint, 'Zephyr case changed after preview.');
    let id = plan.id;
    for (const request of plan.requests) {
      await unchangedSchema(plan);
      let remembered = false;
      const result = await writeRequest(delivery, request, {onIdentity: async identity => {await onIdentity?.(identity); remembered = true;}});
      if (!id) {id = key(result?.key); if (!remembered) await onIdentity?.({externalId: id});}
    }
    if (!plan.id) for (const request of stepRequests(id, plan.desired)) {await unchangedSchema(plan); await writeRequest(delivery, request);}
    if (plan.storyId) {
      const links = await transport.read(`testcases/${id}/links`); requireThat(Array.isArray(links.issues), 'Zephyr case links are incomplete.');
      if (!links.issues.some(link => String(link.issueId) === plan.storyId)) {await unchangedSchema(plan); await writeRequest(delivery, nativeRequest('link-case-story', `testcases/${id}/links/issues`, 'POST', {issueId: Number(plan.storyId)}));}
    }
    return id;
  }
  async function verifyCase(plan, id) {
    const item = verifiedContent(plan, await readCase(id));
    verifiedFields(plan, item);
    const approved = plan.requests.find(request => request.method === 'PUT' && request.route === `testcases/${id}`)?.body;
    if (approved) requireThat(fingerprint(metadata(item, {labels: [...item.labels].sort()})) === fingerprint({...approved, labels: [...approved.labels].sort()}), 'Zephyr case metadata was not preserved by the approved update.');
    if (plan.storyId) {const links = await transport.read(`testcases/${id}/links`); requireThat(links.issues?.some(link => String(link.issueId) === plan.storyId), 'Created case lacks the approved story link.');}
    return item;
  }
  async function findCase(marker) {
    requireThat(/^pom-harness-[a-z0-9-]{16,80}$/.test(marker), 'Invalid owned operation marker.');
    const values = await transport.list(`testcases?projectKey=${config.project}`, {maxItems: 10000});
    const found = values.filter(item => item.labels?.includes(marker)); requireThat(found.length <= 1, 'Operation marker matches multiple Zephyr cases; reconcile explicitly.');
    if (!found.length) return null;
    const id = key(found[0].key), item = await owned(await transport.read(`testcases/${id}`));
    requireThat(item.key === id && numberId(item.id) && item.labels?.includes(marker), 'Located Zephyr case identity or marker differs.');
    return {id, nativeId: String(item.id), title: item.name, labels: item.labels};
  }
  async function caseCompletion(plan, id) {
    requireThat((!plan.id || plan.id === id) && plan.provider === provider && plan.kind === 'case', 'Completion requires the original native case plan and identity.');
    const current = await readCase(id, {allowEmpty: !plan.id});
    let requests;
    if (plan.id) {
      requireThat(plan.beforeCase, 'Zephyr case recovery requires its original snapshot.');
      requireThat(new Set(current.steps.map(step => step.id)).size === current.steps.length, 'Zephyr current step identities are duplicated.');
      const state = structuredClone(plan.beforeCase), actualMetadata = fingerprint(metadata(current, {labels: [...current.labels].sort()}));
      const matches = () => fingerprint(state.metadata) === actualMetadata && state.steps.length === current.steps.length
        && state.steps.every((step, index) => {const actual = current.steps[index]; return (step.id === null || step.id === actual.id) && step.action === actual.action && step.data === actual.data && step.expected === actual.expected;});
      let completed = matches() ? 0 : -1;
      for (const [index, request] of plan.requests.entries()) {
        if (request.operation === 'update-case') state.metadata = {...request.body, labels: [...request.body.labels].sort()};
        else if (request.operation === 'write-case-steps') {
          requireThat(['OVERWRITE', 'APPEND'].includes(request.body.mode), 'Unknown Zephyr step recovery mode.');
          const steps = request.body.items.map(item => ({id: null, action: item.inline.description, data: item.inline.testData, expected: item.inline.expectedResult}));
          state.steps = request.body.mode === 'OVERWRITE' ? steps : [...state.steps, ...steps];
        } else throw new Error('Unsupported original Zephyr case recovery operation.');
        if (matches()) completed = index + 1;
      }
      requireThat(completed >= 0, 'Zephyr case metadata or steps differ from every approved intermediate update state; reconcile unrelated edits.');
      requests = plan.requests.slice(completed);
    } else {
      requireThat(current.title === plan.desired.title && fingerprint([...current.labels].sort()) === fingerprint([...plan.desired.labels].sort()), 'Located Zephyr case metadata differs from the approved creation.');
      verifiedFields(plan, current);
      requireThat(current.steps.length <= plan.desired.steps.length && current.steps.every((step, index) => fingerprint({action: step.action, data: step.data, expected: step.expected}) === fingerprint(plan.desired.steps[index])), 'Located Zephyr steps differ from the exact approved ordered prefix.');
      requireThat(current.steps.length === plan.desired.steps.length || current.steps.length % 100 === 0, 'Zephyr creation contains an incomplete native step batch; reconcile natively.');
      requests = current.steps.length === plan.desired.steps.length ? [] : stepRequests(id, plan.desired).slice(current.steps.length / 100);
    }
    if (plan.storyId) {
      const links = await transport.read(`testcases/${id}/links`); requireThat(Array.isArray(links.issues), 'Zephyr case links are incomplete.');
      if (!links.issues.some(link => String(link.issueId) === plan.storyId)) requests.push(nativeRequest('link-case-story', `testcases/${id}/links/issues`, 'POST', {issueId: Number(plan.storyId)}));
    }
    if (requests.length) await unchangedSchema(plan);
    return {complete: requests.length === 0, requests};
  }
  async function prepareResults(input) {
    const cycle = await readCycle(key(input.groupId, 'R'));
    requireThat(/^pom-harness-[a-z0-9-]{16,80}$/.test(input.marker ?? ''), 'Result delivery needs a stable owned marker.');
    const statuses = await transport.list(`statuses?projectKey=${config.project}&statusType=TEST_EXECUTION`, {maxItems: 1000}), results = validateResults(input.results), requests = [], desired = [];
    for (const row of results) {
      const item = await readCase(row.caseId), statusName = mappedStatus(row.outcome, input.statuses, statuses);
      requireThat(input.automated === true && row.steps === undefined || Array.isArray(row.steps) && row.steps.length === item.steps.length, 'Every Zephyr manual case step needs an explicit result.');
      const testScriptResults = row.steps?.map(step => ({statusName: mappedStatus(step.outcome, input.stepStatuses ?? input.statuses, statuses), actualResult: step.actual ?? ''}));
      const comment = `${row.comment ?? ''}\n[${input.marker}:${row.caseId}]`, body = {projectKey: config.project, testCaseKey: row.caseId, testCycleKey: input.groupId, statusName, ...(testScriptResults ? {testScriptResults} : {}), comment, automated: input.automated === true};
      requests.push(nativeRequest('create-result', 'testexecutions', 'POST', body)); desired.push({caseId: row.caseId, nativeId: item.nativeId, beforeFingerprint: item.fingerprint, stepsFingerprint: fingerprint(content(item).steps), body});
    }
    return data({kind: 'results', provider, region: config.testManagement.region, groupId: input.groupId, cycleId: String(cycle.id), marker: input.marker, desired, requests}, 4 * 1024 * 1024);
  }
  async function writeResults(plan, delivery, {onIdentity} = {}) {
    requireThat(plan.provider === provider && plan.kind === 'results', 'Invalid Zephyr results plan.'); const identities = [];
    await readCycle(key(plan.groupId, 'R'), plan);
    for (const row of plan.desired) requireThat((await readCase(row.caseId)).fingerprint === row.beforeFingerprint, 'Zephyr source case changed after results preview.');
    for (let index = 0; index < plan.requests.length; index++) {
      let acknowledged = false;
      const remember = async value => {const id = value.externalId ?? value.id; requireThat(numberId(id), 'Zephyr result creation lacks an identity.'); await onIdentity?.({caseId: plan.desired[index].caseId, id: String(id)}); acknowledged = true;};
      const result = await writeRequest(delivery, plan.requests[index], {onIdentity: remember}); requireThat(numberId(result?.id), 'Zephyr result creation lacks an identity.');
      const identity = {caseId: plan.desired[index].caseId, id: String(result.id)}; identities.push(identity); if (!acknowledged) await remember(result);
    }
    return identities;
  }
  async function verifyResults(plan, identities) {
    requireThat(Array.isArray(identities) && identities.length === plan.desired.length && new Set(identities.map(row => row.id)).size === identities.length, 'Result readback needs distinct acknowledged identities.');
    const statuses = await transport.list(`statuses?projectKey=${config.project}&statusType=TEST_EXECUTION`, {maxItems: 1000});
    const cycle = await readCycle(key(plan.groupId, 'R'), plan);
    const name = value => statuses.find(status => String(status.id) === String(value?.id))?.name;
    for (const desired of plan.desired) {
      const identity = identities.find(row => row.caseId === desired.caseId); requireThat(identity && numberId(identity.id), 'Missing acknowledged case result.');
      const value = await owned(await transport.read(`testexecutions/${identity.id}`));
      requireThat(String(value.id) === String(identity.id) && String(value.testCase?.id) === desired.nativeId && (!value.testCycle?.key || value.testCycle.key === cycle.key)
        && caseFromLink(value.testCase) === desired.caseId && String(value.testCycle?.id) === String(cycle.id) && name(value.testExecutionStatus) === desired.body.statusName && value.comment === desired.body.comment && value.automated === desired.body.automated, 'Zephyr result readback differs from the approved destination or outcome.');
      const steps = await transport.list(`testexecutions/${identity.id}/teststeps`, {maxItems: 500});
      requireThat(steps.every(step => step.inline && !step.testCase && typeof step.inline.description === 'string' && typeof step.inline.expectedResult === 'string')
        && fingerprint(steps.map(({inline}) => ({action: inline.description, data: inline.testData ?? '', expected: inline.expectedResult}))) === desired.stepsFingerprint,
      'Zephyr execution step content differs from the approved case.');
      if (desired.body.testScriptResults) {
        requireThat(steps.length === desired.body.testScriptResults.length && steps.every((step, index) => name(step.inline?.status) === desired.body.testScriptResults[index].statusName && (step.inline?.actualResult ?? '') === desired.body.testScriptResults[index].actualResult), 'Zephyr step-result readback differs from approved outcomes.');
      }
    }
    return identities;
  }
  async function findResults(plan, knownIdentities = []) {
    requireThat(plan.provider === provider && plan.kind === 'results', 'Invalid Zephyr results plan.');
    const cycle = await readCycle(key(plan.groupId, 'R'), plan);
    const rows = await transport.list(`testexecutions?projectKey=${config.project}&testCycle=${encodeURIComponent(plan.groupId)}`, {maxItems: 10000}), identities = [];
    for (const desired of plan.desired) {
      const matches = [];
      for (const row of rows) if (row.comment === desired.body.comment) {
        await owned(row);
        requireThat(String(row.testCycle?.id) === String(cycle.id) && String(row.testCase?.id) === desired.nativeId && caseFromLink(row.testCase) === desired.caseId, 'Zephyr marker belongs to a different result destination.');
        matches.push(row);
      }
      requireThat(matches.length <= 1, 'Zephyr result reconciliation is ambiguous; inspect owned remote results.');
      const known = knownIdentities.find(row => row.caseId === desired.caseId);
      if (!matches.length) {requireThat(!known, 'Acknowledged Zephyr result cannot be found by its operation marker.'); continue;}
      const identity = {caseId: desired.caseId, id: String(matches[0].id)};
      requireThat(!known || String(known.id) === identity.id, 'Acknowledged Zephyr result differs from its operation marker.'); identities.push(identity);
    }
    if (!identities.length) return [];
    return verifyResults({...plan, desired: plan.desired.filter(row => identities.some(item => item.caseId === row.caseId))}, identities);
  }
  async function reconcileResults(plan, knownIdentities = []) {
    const identities = await findResults(plan, knownIdentities);
    requireThat(identities.length === plan.desired.length, 'Zephyr result publication remains incomplete; no automatic create replay.');
    return identities;
  }
  function automationObjective(before, value) {
    const text = before.raw.case.objective ?? ''; requireThat(typeof text === 'string', 'Unsupported Zephyr objective.');
    const start = text.indexOf(AUTOMATION_START), end = text.indexOf(AUTOMATION_END);
    requireThat((start === -1) === (end === -1) && (start === -1 || end > start && text.indexOf(AUTOMATION_START, start + 1) === -1 && text.indexOf(AUTOMATION_END, end + 1) === -1), 'Owned automation metadata is ambiguous; reconcile first.');
    const clean = start === -1 ? text : text.slice(0, start) + text.slice(end + AUTOMATION_END.length);
    return clean + (value ? AUTOMATION_START + JSON.stringify(value) + AUTOMATION_END : '');
  }
  async function prepareAutomation({before, automated, identity}) {
    requireThat(typeof automated === 'boolean', 'Choose set or clear automation.'); key(before.id);
    const {customFields, ...fieldApproval} = await reviewedFields(before);
    requireThat((await readCase(before.id)).fingerprint === before.fingerprint, 'Zephyr case changed; renew automation approval.');
    const value = automated ? automationIdentity(identity) : null, labels = before.labels.filter(label => label !== AUTOMATED_LABEL); if (automated) labels.push(AUTOMATED_LABEL);
    requireThat(labels.length <= 50, 'Zephyr cases support at most 50 labels.');
    const desired = {labels, objective: automationObjective(before, value), customFields};
    return data({kind: 'automation', provider, region: config.testManagement.region, ...fieldApproval, id: before.id, beforeFingerprint: before.fingerprint, stepsFingerprint: fingerprint(before.steps), automated, identity: value, desired, requests: [nativeRequest('update-automation', `testcases/${before.id}`, 'PUT', metadata(before, desired))]});
  }
  async function writeAutomation(plan, delivery) {await unchangedSchema(plan); requireThat((await readCase(plan.id)).fingerprint === plan.beforeFingerprint, 'Zephyr case changed after automation preview.'); for (const request of plan.requests) {await unchangedSchema(plan); await writeRequest(delivery, request);} return plan.id;}
  async function verifyAutomation(plan) {
    const current = await readCase(plan.id), approved = plan.requests[0].body;
    requireThat(plan.stepsFingerprint === fingerprint(current.steps), 'Zephyr case steps changed outside the approved automation update.');
    requireThat(fingerprint(metadata(current, {labels: [...current.labels].sort()})) === fingerprint({...approved, labels: [...approved.labels].sort()}), 'Zephyr automation identity/status or preserved metadata readback differs.'); return current;
  }
  async function automationCompletion(plan) {
    const current = await readCase(plan.id), approved = plan.requests[0].body;
    requireThat(plan.stepsFingerprint === fingerprint(current.steps), 'Zephyr case steps changed outside the approved automation update.');
    if (fingerprint(metadata(current, {labels: [...current.labels].sort()})) === fingerprint({...approved, labels: [...approved.labels].sort()})) return {complete: true, requests: []};
    requireThat(current.fingerprint === plan.beforeFingerprint, 'Zephyr source changed outside the approved automation update.');
    await unchangedSchema(plan);
    return {complete: false, requests: plan.requests};
  }
  return Object.freeze({provider, capabilities, readCase, issueLinks, storyCases, groupCases, prepareCase, writeCase, verifyCase, findCase, caseCompletion, prepareResults, writeResults, verifyResults, findResults, reconcileResults, prepareAutomation, writeAutomation, verifyAutomation, automationCompletion,
    delivery: (kind, execute, sourceFingerprint) => testManagementDelivery({jira, transport, roots, provider}, kind, execute, sourceFingerprint)});
}
