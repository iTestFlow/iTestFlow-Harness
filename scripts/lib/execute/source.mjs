import {decodeEntities, parameterNames} from '../integrations/ado-steps.mjs';
export {parameterNames} from '../integrations/ado-steps.mjs';
import {sourceExpectations} from '../generation/handoff.mjs';
import {secretFindings} from '../package-validation.mjs';
import {data, fingerprint, requireThat} from '../execution-core/data.mjs';
import {EXECUTION_DOCUMENT} from './storage.mjs';
import {validateLocalSource} from '../local-source.mjs';

const sensitive = name => /password|passwd|pwd|secret|token|credential|authorization|connectionstring|api.?key|cookie/i.test(name);
/** ADO's bounded DataSet subset. Text values retain whitespace and empty cells. */
export function parseIterations(xml) {
  if (!xml || /^\s*<NewDataSet\s*\/>\s*$/i.test(xml) || /^\s*<NewDataSet>\s*<\/NewDataSet>\s*$/i.test(xml)) return [];
  requireThat(typeof xml === 'string' && xml.length <= 2 * 1024 * 1024 && !/<!DOCTYPE|<!ENTITY/i.test(xml), 'data-table-unparsable');
  const rows = [...xml.matchAll(/<Table1\b[^>]*>([\s\S]*?)<\/Table1>/g)];
  requireThat(rows.length > 0 && rows.length === (xml.match(/<Table1\b/g) ?? []).length, 'data-table-unparsable');
  return rows.map(row => {
    const value = {}, cells = [...row[1].matchAll(/<([\w.-]+)\b[^>]*?(?:\/\s*>|>([\s\S]*?)<\/\1\s*>)/g)];
    requireThat(cells.length > 0, 'data-table-unparsable');
    for (const cell of cells) {
      const name = cell[1].replace(/_x([\da-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
      requireThat(!Object.hasOwn(value, name) && !['__proto__', 'constructor', 'prototype'].includes(name) && !/<[A-Za-z]/.test(cell[2] ?? ''), 'data-table-unparsable');
      value[name] = decodeEntities((cell[2] ?? '').replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1'));
    }
    return value;
  });
}
export function substitute(text, bindings) {
  const entries = Object.entries(bindings).sort((a, b) => b[0].length - a[0].length); if (!entries.length) return String(text);
  const values = new Map(entries.map(([name, value]) => [name.toLowerCase(), value])), names = entries.map(([name]) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return String(text).replace(new RegExp(`(?<![\\w@.])@(${names})(?!\\w)`, 'gi'), (_, name) => String(values.get(name.toLowerCase())));
}
function captureScenario({id, caseId, iteration, title, bindings = {}, needsBinding = [], template, externalReferences}) {
  requireThat(!template.some(step => secretFindings('action.json', step.action).length), 'credential-in-source');
  requireThat(!template.some(step => step.expected.some(value => secretFindings('expected.json', value).length)), 'credential-in-expected');
  const scenario = {id, caseId, iteration, title, bindings, needsBinding,
    ...(externalReferences ? {externalReferences} : {}),
    steps: template.map((step, index) => ({position: index + 1, action: substitute(step.action, bindings), expected: step.expected.map(text => substitute(text, bindings)),
      actionTemplate: step.action, expectedTemplates: step.expected, verificationOnly: !step.action && step.expected.length > 0, empty: !step.action && !step.expected.length,
      ...(step.fromShared ? {fromShared: step.fromShared} : {})}))};
  if (!scenario.steps.some(step => step.expected.length)) scenario.steps.at(-1).expected.push('Source expectations are missing; manual review is required.');
  scenario.expectations = sourceExpectations({scenarios: [scenario]}).map(key => ({...key, synthetic: !template.some(step => step.expected.length), template: template[key.step - 1].expected[key.expected - 1] ?? 'missing-expectation'}));
  return data(scenario, 2 * 1024 * 1024);
}
/** Local and provider-decoded cases enter the same refinement/execution workflow. */
export function prepareNeutralSource(input, scope) {
  const source = validateLocalSource({version: input.version, id: input.id, title: input.title, scenarios: input.scenarios});
  requireThat(scope && ['local', 'jira', 'bug'].includes(scope.kind), 'Neutral execution needs an explicit local, Jira or bug scope.');
  const scenarios = source.scenarios.map(tc => captureScenario({id: tc.id.length <= 77 ? `${tc.id}-r1` : `local-${fingerprint(tc.id)}`, caseId: tc.id, iteration: 1, title: tc.title, template: tc.steps, externalReferences: tc.externalReferences}));
  const cases = source.scenarios.map((tc, i) => ({id: tc.id, contentSha256: scope.selection?.[i]?.contentSha256 ?? fingerprint(tc), sharedIds: []}));
  return data({version: 1, provider: scope.kind, scope, title: source.title, scenarios, cases, sharedSteps: {}, excluded: scope.excluded ?? []}, EXECUTION_DOCUMENT.maximum, EXECUTION_DOCUMENT);
}
/** Convert a tolerant ADO selection, retaining screened scenarios for unchanged cases. */
export function prepareSource(fetched, scope, previous) {
  const scenarios = [], excluded = [...(fetched.excluded ?? [])], cases = [], sharedSteps = {};
  const reused = new Set(fetched.reusedCaseIds);
  for (const tc of fetched.cases) {
    for (const [id, revision] of Object.entries(tc.sharedRevisions ?? {})) {
      requireThat(!Object.hasOwn(sharedSteps, id) || sharedSteps[id] === revision, 'ADO shared steps changed during preparation. Retry preparation.');
    }
    try {
      if (previous && reused.has(tc.id)) {
        const saved = previous.scenarios.filter(scenario => scenario.caseId === tc.id);
        requireThat(scenarios.length + saved.length <= 500, 'iteration-limit');
        scenarios.push(...saved);
        cases.push(previous.cases.find(item => item.id === tc.id));
        Object.assign(sharedSteps, tc.sharedRevisions);
        continue;
      }
      requireThat(tc.steps?.length > 0 && tc.steps.length <= 1000, tc.steps?.length ? 'step-limit' : 'no-steps');
      requireThat(!tc.sharedParameterSet, 'shared-parameter-set');
      const names = [...parameterNames(tc.parameters)];
      for (const name of tc.sharedParameters ?? []) if (!names.some(existing => existing.toLowerCase() === name.toLowerCase())) names.push(name);
      const rows = parseIterations(tc.dataTableXml);
      requireThat(!names.length || rows.length > 0, 'parameters-without-data');
      requireThat(rows.length <= 100, 'iteration-limit');
      const template = tc.steps.map(step => ({action: step.action, expected: step.expected ? [step.expected] : [], ...(step.fromShared ? {fromShared: step.fromShared} : {})}));
      const generated = (rows.length ? rows : [{}]).map((row, index) => {
        const values = Object.create(null), needsBinding = [];
        for (const name of names) {
          const column = Object.keys(row).find(key => key.toLowerCase() === name.toLowerCase());
          requireThat(column !== undefined, 'parameters-without-data');
          if (sensitive(name) || secretFindings('parameter.json', JSON.stringify(row[column])).length) needsBinding.push(name); else values[name] = row[column];
        }
        for (const name of tc.sharedParameters ?? []) requireThat(Object.keys(row).some(key => key.toLowerCase() === name.toLowerCase()), 'shared-step-parameters-unbound');
        return captureScenario({id: `tc-${tc.id}-r${index + 1}`, caseId: tc.id, iteration: index + 1, title: tc.title, bindings: values, needsBinding, template});
      });
      requireThat(scenarios.length + generated.length <= 500, 'iteration-limit');
      scenarios.push(...generated);
      cases.push({id: tc.id, rev: tc.rev, contentSha256: tc.contentSha256 ?? fingerprint({title: tc.title, steps: template, parameters: tc.parameters, data: tc.dataTableXml ?? null}), sharedIds: Object.keys(tc.sharedRevisions ?? {}).map(Number)});
      Object.assign(sharedSteps, tc.sharedRevisions ?? {});
    } catch (error) {
      const reasons = ['no-steps', 'step-limit', 'shared-parameter-set', 'parameters-without-data', 'iteration-limit', 'data-table-unparsable', 'shared-step-parameters-unbound', 'credential-in-expected', 'credential-in-source'];
      excluded.push({id: tc.id, reason: reasons.includes(error.message) ? error.message : 'unparsable-steps'});
    }
  }
  requireThat(scenarios.length > 0, 'No executable cases; inspect source exclusions.');
  return data({version: 1, scope, organizationUrl: fetched.organizationUrl, project: fetched.project, title: fetched.suiteName ?? fetched.storyTitle,
    scenarios, cases, sharedSteps, excluded, ...(fetched.storyRev ? {scopeRev: fetched.storyRev} : {})}, EXECUTION_DOCUMENT.maximum, EXECUTION_DOCUMENT);
}
/** Delivery-only freshness check. Shared-step changes flag every dependent case. */
export async function checkSourceRevisions(source, adoSource) {
  requireThat(!source.provider && (!source.scope || ['suite', 'story'].includes(source.scope.kind)), 'Revision lookup needs an Azure test source.');
  const ids = [...new Set([...source.cases.map(tc => tc.id), ...Object.keys(source.sharedSteps).map(Number)])];
  const current = await adoSource.revisions(ids), changes = [];
  for (const tc of source.cases) {
    const dependencies = tc.sharedIds.filter(id => current.get(id) !== source.sharedSteps[id]);
    if (current.get(tc.id) !== tc.rev || dependencies.length) changes.push({caseId: tc.id, executed: tc.rev, current: current.get(tc.id) ?? null, sharedSteps: dependencies.map(id => ({id, executed: source.sharedSteps[id], current: current.get(id) ?? null}))});
  }
  return changes;
}
