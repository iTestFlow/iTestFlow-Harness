#!/usr/bin/env node
// Local generation gates. Source code is authored/reused through the canonical POM skills.
import {projectArgument} from './lib/consumer-paths.mjs';
import {readJson} from './lib/project-config.mjs';
import {requireThat, keys} from './lib/execution-core/data.mjs';
import {createGenerationHandoff, beginGeneration, registerCandidate, reviseGeneration, recordGenerationReview, generationStatus, recordGenerationReporting, finishVerifiedPageMaps, planGenerationRepair, recordRepairDecision} from './lib/generation/index.mjs';
import {generationSource, readObservedExecutions, readReportingObservations} from './lib/generation/reporting-context.mjs';
import {verifyGeneration} from './lib/generation/verify.mjs';
import {relativeFile} from './lib/generation/storage.mjs';
import {writeAutomationReport} from './lib/generation/report.mjs';
import {generationBlocker} from './lib/generation/reasons.mjs';
import {SourceError} from './lib/markdown-source.mjs';
import {stagePageMaps} from './lib/generation/page-maps.mjs';

let roots, source, sourceId, command, reportContext;
const repairCommands = new Map([['repair-plan', planGenerationRepair], ['repair-decision', recordRepairDecision]]);

try {
  const parsed = projectArgument(); roots = parsed.roots;
  const [selectedCommand, ...rest] = parsed.args; command = selectedCommand;
  const options = {};
  for (let i = 0; i < rest.length;) {
    if (rest[i] === '--allure') {requireThat(command === 'verify' && !options['--allure'], 'Allure capture is available once on verify.'); options['--allure'] = true; i++; continue;}
    requireThat((command === 'report' ? ['--input', '--id', '--source', '--selected', '--scope', '--observed'] : ['--input', '--id']).includes(rest[i]) && rest[i + 1] && !options[rest[i]], 'Use the command-specific input, source and/or id options once.'); options[rest[i]] = rest[i + 1];
    i += 2;
  }
  let result;
  sourceId = options['--id'];
  if (command === 'ui-candidates') {
    requireThat(options['--input'] && !sourceId, 'UI candidate staging requires the exploration input.');
    const input = readJson(relativeFile(roots, options['--input']));
    keys(input, ['executions'], 'UI candidate exploration');
    result = {status: 'STAGED', ...stagePageMaps(roots, readObservedExecutions(roots, input.executions))};
  } else if (command === 'page-maps') {
    requireThat(sourceId && !options['--input'], 'Page map delivery requires the generation --id.');
    const paths = await finishVerifiedPageMaps(roots, sourceId);
    result = {status: paths.length ? 'SAVED' : 'NO_VERIFIED_PAGE_MAPS', paths};
  } else if (command === 'report') {
    requireThat(sourceId || options['--source'], 'Report requires --id or --source.');
    requireThat(!options['--observed'] || (sourceId && options['--scope']), 'Reporting observations require --id and --scope.');
    requireThat(!options['--selected'] || options['--source'], '--selected requires a source.');
    if (options['--source']) ({source} = await generationSource(roots, options['--source'], options['--selected']));
    if (options['--scope']) {
      requireThat(sourceId, 'Associating requested scope requires the generation --id.');
      reportContext = {source: (await generationSource(roots, options['--scope'])).source};
      if (options['--input']) reportContext.notes = readJson(relativeFile(roots, options['--input']));
      if (options['--observed']) reportContext.observed = (await readReportingObservations(roots, options['--observed'])).assessment;
      await recordGenerationReporting(roots, sourceId, reportContext);
    }
    result = await writeAutomationReport(roots, {sourceId, source, ...(options['--input'] ? {notes: readJson(relativeFile(roots, options['--input']))} : {})});
  } else if (['prepare', 'revise'].includes(command)) {
    requireThat(options['--input'] && (command === 'revise' ? options['--id'] : !options['--id']), 'Prepare requires --input; revise also requires the existing --id.');
    const input = readJson(relativeFile(roots, options['--input'])); keys(input, ['source', 'selected', 'executions', 'bindings', 'reporting', ...(command === 'prepare' ? ['author', 'uiReview'] : ['candidate'])], 'generation preparation');
    const loaded = await generationSource(roots, input.source, input.selected);
    source = loaded.source; sourceId ??= source.id;
    if (input.reporting !== undefined) {
      keys(input.reporting, ['source', 'notes', 'observed'], 'generation reporting paths');
      reportContext = {source: (await generationSource(roots, input.reporting.source)).source};
      if (input.reporting.notes !== undefined) reportContext.notes = readJson(relativeFile(roots, input.reporting.notes));
      if (input.reporting.observed !== undefined) reportContext.observed = (await readReportingObservations(roots, input.reporting.observed)).assessment;
    }
    const executions = readObservedExecutions(roots, input.executions);
    const handoff = createGenerationHandoff(source, executions, input.bindings, loaded.provenance);
    if (command === 'prepare') {
      const state = await beginGeneration(roots, handoff, input.author, reportContext, {uiReview: input.uiReview, executions});
      result = {status: 'PREPARED', sourceId: source.id, expectations: handoff.expectations.length,
        ...(state.explorationPageMaps ? {pageMaps: state.explorationPageMaps} : {})};
    } else {
      const candidate = await reviseGeneration(roots, options['--id'], handoff, input.candidate, reportContext);
      result = {status: 'NEEDS_REVIEW', sourceId: source.id, revision: candidate.revision, sourceFingerprint: candidate.sourceFingerprint,
        repairProposalId: candidate.repairProposalId, repairCharges: candidate.repairCharges};
    }
  } else {
    requireThat(options['--id'], 'Generation command requires --id.');
    if (repairCommands.has(command)) {
      requireThat(options['--input'], 'Repair planning and decisions require --input.');
      const input = readJson(relativeFile(roots, options['--input']));
      if (command === 'repair-plan' && input.targetSource !== undefined) {
        input.targetSource = (await generationSource(roots, input.targetSource, input.selected)).source;
        delete input.selected;
      }
      result = await repairCommands.get(command)(roots, sourceId, input);
    } else if (['candidate', 'review'].includes(command)) {
      requireThat(options['--input'], 'Candidate/review requires --input.');
      const input = readJson(relativeFile(roots, options['--input']));
      result = command === 'candidate' ? await registerCandidate(roots, options['--id'], input) : await recordGenerationReview(roots, options['--id'], input);
      result = {status: command === 'candidate' ? 'NEEDS_REVIEW' : result.verdict, revision: result.revision,
        ...(result.repairCharges ? {repairProposalId: result.repairProposalId, repairCharges: result.repairCharges} : {}),
        ...(result.pageMapPlan ? {plannedPageMaps: result.pageMapPlan.map(plan => plan.path)} : {})};
    } else {
      requireThat(!options['--input'], 'This command does not accept --input.');
      if (command === 'verify') result = await verifyGeneration(roots, options['--id'], {allure: options['--allure'] ?? false});
      else {requireThat(command === 'status', 'Unknown generation command.'); result = await generationStatus(roots, options['--id']);}
    }
  }
  const reporting = repairCommands.has(command) || ['report', 'ui-candidates', 'page-maps'].includes(command) ? undefined
    : await writeAutomationReport(roots, command === 'revise' ? {sourceId} : {sourceId, source, ...(reportContext ? {reporting: reportContext} : {})});
  console.log(JSON.stringify({...result, ...(reporting ? {reporting} : {})}));
  if (result.status !== 'PASS' && command === 'verify' || command === 'report' && result.status === 'FAILED') process.exitCode = 1;
} catch (error) {
  const code = ['MAPPING_STEPS', 'MAPPING_KEYS', 'MAPPING_REFERENCES'].includes(error.code) ? error.code : undefined;
  const blocker = generationBlocker(error, (command ?? 'PREPARE').toUpperCase());
  const reporting = roots && (sourceId || source) && !repairCommands.has(command) ? await writeAutomationReport(roots, {sourceId, source, blocker, ...(reportContext ? {reporting: reportContext} : {})}) : undefined;
  console.error(JSON.stringify({status: 'BLOCKED', ...(code ? {code} : {}), reason: error instanceof SourceError ? error.message : blocker.reason, ...(reporting ? {reporting} : {})})); process.exitCode = 2;
}
