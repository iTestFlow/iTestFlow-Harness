#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectArgument, consumerPath} from './lib/consumer-paths.mjs';
import {requireThat, fingerprint} from './lib/execution-core/data.mjs';
import {prepareExecution, prepareFrozenRerun, prepareLocalExecution} from './lib/execute/prepare.mjs';
import {freezeExecution, scopedReadiness} from './lib/execute/refinement.mjs';
import {readExecution, readFrozen, readBounded, readOptional, ownedFile, publishExclusive} from './lib/execute/storage.mjs';
import {startScenario, runHostedScenario, deleteLogin, importLogin} from './lib/execute/host.mjs';
import {controlDirectory, sendCommand, delay} from './lib/execute/mailbox.mjs';
import {isSnapshotRef} from './lib/browser/snapshot.mjs';
import {lockStatus} from './lib/execute/lock.mjs';
import {consumerEnvironment} from './lib/consumer-env.mjs';
import {collectExecution, writeExecutionReport} from './lib/execute/report.mjs';

function options(args, values = [], flags = []) {
  const positional = [], opt = {};
  for (let index = 0; index < args.length; index++) {
    if (!args[index].startsWith('--')) {positional.push(args[index]); continue;}
    const name = args[index].slice(2); requireThat(!Object.hasOwn(opt, name), 'Duplicate option.');
    if (flags.includes(name)) opt[name] = true;
    else {requireThat(values.includes(name) && args[index + 1] && !args[index + 1].startsWith('--'), 'Unknown or incomplete option.'); opt[name] = args[++index];}
  }
  return {positional, opt};
}
export async function executeMain(roots, args, dependencies = {}) {
  const [command, ...rest] = args;
  if (command === '_host') {await runHostedScenario(roots, ...rest); return undefined;}
  if (command === 'inspect-bug') {
    const {positional, opt} = options(rest, ['provider', 'environment', 'input']);
    requireThat(positional.length === 1, 'inspect-bug <key> [--environment <name>] [--input <details.json>]');
    const {inspectBug} = await import('./lib/execute/bug-source.mjs');
    return inspectBug(roots, positional[0], opt, opt.input ? readBounded(consumerPath(roots, opt.input)) : {}, dependencies);
  }
  if (command === 'prepare') {
    const {positional, opt} = options(rest, ['provider', 'plan', 'environment', 'diagnostics', 'from-snapshot', 'selected', 'capture', 'input'], ['checkpoint']);
    const [kind, selected] = positional;
    if (kind === 'bug') {
      requireThat(positional.length === 2 && !opt.plan && !opt.selected && ['end', 'per-step', 'off'].includes(opt.diagnostics ?? 'end'), 'prepare bug <key> [--capture <digest>] [--input <scope.json>] [--environment <name>]');
      if (opt['from-snapshot']) {
        requireThat(!opt.capture && !opt.input, 'A frozen defect rerun cannot change scope.');
        return prepareFrozenRerun(roots, kind, selected, opt);
      }
      const {prepareBug} = await import('./lib/execute/bug-source.mjs');
      return prepareBug(roots, selected, opt, opt.input ? readBounded(consumerPath(roots, opt.input)) : {}, dependencies);
    }
    requireThat(!opt.capture && !opt.input, 'Intake options require bug scope.');
    requireThat(positional.length === 2 && ['suite', 'story', 'case', 'plan', 'execution', 'folder', 'local'].includes(kind) && ['end', 'per-step', 'off'].includes(opt.diagnostics ?? 'end'), 'prepare suite|story|case|plan|execution|folder <id> [--provider ado|jira] [--plan <id>] or prepare local <path> [--selected <ids>] [--environment <name>] [--checkpoint] [--diagnostics end|per-step|off] [--from-snapshot <exec>]');
    if (kind === 'local') {
      requireThat(!opt.plan && !opt.provider, 'Local sources do not select a remote provider or plan.');
      return opt['from-snapshot'] ? prepareFrozenRerun(roots, kind, selected, opt) : prepareLocalExecution(roots, selected, opt);
    }
    requireThat(!opt.selected, '--selected requires local scope.');
    if (opt['from-snapshot']) return prepareFrozenRerun(roots, kind, selected, opt);
    return prepareExecution(roots, kind, selected, opt, dependencies);
  }
  const executionId = rest[0]; requireThat(executionId, 'An execution ID is required.');
  if (command === 'verify-bug' || command === 'update-bug') {
    const update = command === 'update-bug';
    const {opt, positional} = options(rest.slice(1), update ? ['input', 'approval'] : ['input'], update ? ['execute'] : []);
    requireThat(!positional.length && (!update || opt.input), 'Select an execution and one explicit update input.');
    const input = opt.input ? readBounded(consumerPath(roots, opt.input), 256 * 1024) : undefined;
    if (update) {
      const {updateBug} = await import('./lib/execute/bug-update.mjs');
      return updateBug(roots, executionId, input, opt, dependencies);
    }
    const {verifyBug} = await import('./lib/execute/bug-verification.mjs');
    return verifyBug(roots, collectExecution(roots, executionId), input);
  }
  if (command === 'freeze') return freezeExecution(roots, executionId);
  if (command === 'next' || command === 'resume') {
    const {opt, positional} = options(rest.slice(1), ['rerun'], ['foreground']); requireThat(!positional.length, 'Unexpected next argument.');
    let rerun = opt.rerun;
    if (command === 'resume' && !rerun) {const view = collectExecution(roots, executionId); rerun = view.scenarios.find(row => ['INTERRUPTED', 'INTEGRITY_FAILURE'].includes(row.state))?.id;}
    return startScenario(roots, executionId, {rerun, foreground: opt.foreground});
  }
  if (command === 'status') {
    const execution = readBounded(ownedFile(roots, executionId, 'execution.json')), current = await lockStatus(roots), latest = execution.runs.at(-1), path = latest && join(controlDirectory(roots, executionId, latest.runId), 'host.json'), host = path ? readOptional(path) : null;
    requireThat(execution.id === executionId && execution.version === 1, 'Wrong execution identity.');
    return {executionId, frozen: Boolean(execution.freezeFingerprint), checkpoint: execution.checkpoint, startUrl: host?.startUrl ?? null, lock: current?.executionId === executionId ? current : null, host,
      ...(rest.includes('--readiness') && execution.freezeFingerprint ? {readiness: scopedReadiness(roots, readFrozen(roots, executionId).freeze)} : {})};
  }
  if (command === 'do' || command === 'stop') {
    const execution = readBounded(ownedFile(roots, executionId, 'execution.json')), selected = execution.runs.at(-1); requireThat(selected && execution.id === executionId, 'Start a scenario first.');
    const tail = rest.slice(1), protocol = {}; let runId = selected.runId;
    while (tail[0]?.startsWith('--') && ['--request-id', '--await', '--run'].includes(tail[0])) {const name = tail.shift(), value = tail.shift(); requireThat(value, 'Incomplete protocol option.'); if (name === '--run') runId = value; else protocol[name === '--await' ? 'awaitSeq' : 'requestId'] = name === '--await' ? Number(value) : value;}
    const directory = controlDirectory(roots, executionId, runId), host = readBounded(join(directory, 'host.json'));
    requireThat(host.runId === runId, 'WRONG_RUN');
    if (command === 'stop') {
      const terminal = new Set(['FINISHED', 'INTERRUPTED', 'INTEGRITY_FAILURE']); let current = host;
      if (!terminal.has(current.state)) {
        try {publishExclusive(join(directory, 'stop.request'), JSON.stringify({runId, channel: host.channel}));} catch (error) {if (error.code !== 'EEXIST') throw error;}
        const deadline = performance.now() + 5000;
        while (performance.now() < deadline && !terminal.has(current.state)) {await delay(100); current = readBounded(join(directory, 'host.json'));}
      }
      if (terminal.has(current.state) && !tail.includes('--keep-login')) deleteLogin(roots, executionId);
      return {status: terminal.has(current.state) ? current.state : 'STOP_REQUESTED', runId};
    }
    const environment = consumerEnvironment(roots);
    let secretRefs;
    if (execution.guardRefs && host.guardRefsFingerprint && !['FINISHED', 'INTERRUPTED', 'INTEGRITY_FAILURE'].includes(host.state)) {
      const owner = await lockStatus(roots);
      requireThat(execution.runs.some(item => item.runId === runId) && owner?.executionId === executionId && owner.runId === runId && owner.nonce === host.channel && owner.host?.pid === host.pid, 'Password guard cache has no matching host ownership.');
      requireThat(host.freezeFingerprint === execution.freezeFingerprint && host.guardRefsFingerprint === fingerprint(execution.guardRefs), 'Password guard cache differs from the verified host.'); secretRefs = execution.guardRefs;
    } else {const loaded = readFrozen(roots, executionId); secretRefs = loaded.freeze.scenarios.flatMap(scenario => scenario.steps.filter(step => step.login).map(step => loaded.freeze.environment.targets.browser[step.target].users[step.login.user].passwordRef));}
    const referenceArgument = index => tail[0] === 'native' && ['click', 'dblclick', 'fill', 'select', 'check', 'uncheck', 'hover', 'drag'].includes(tail[1]) && (index === 2 || tail[1] === 'drag' && index === 3) && isSnapshotRef(tail[index]);
    for (const reference of secretRefs) {const value = environment[reference.slice(4)]; requireThat(!value || !tail.some((arg, index) => arg.includes(value) && !referenceArgument(index)), 'Use the configured native secret name; raw login values cannot enter the mailbox.');}
    return ['FINISHED', 'INTERRUPTED', 'INTEGRITY_FAILURE'].includes(host.state) && tail[0] === 'finish-scenario' ? {status: host.state, runId} : sendCommand(directory, runId, tail, protocol);
  }
  if (command === 'report') {
    const {opt, positional} = options(rest.slice(1), ['input'], ['keep-login']); requireThat(!positional.length, 'Unexpected report argument.');
    try {return writeExecutionReport(roots, executionId, {keepLogin: opt['keep-login'], ...(opt.input ? {notes: readBounded(consumerPath(roots, opt.input))} : {})});}
    catch {return {status: 'FAILED', executionId, reason: 'Report input, integrity validation or delivery failed; recorded case outcomes are unchanged.'};}
  }
  if (command === 'login-state') {const {positional} = options(rest.slice(1)); requireThat(positional[0] === 'import' && positional.length === 4, 'login-state <exec> import <target> <user> <file>'); return importLogin(roots, executionId, ...positional.slice(1));}
  if (command === 'file-bugs' || command === 'publish-results') {
    const bugs = command === 'file-bugs';
    const {opt, positional} = options(rest.slice(1), ['provider', 'approval', ...(bugs ? ['story', 'drafts', 'include', 'confirmation'] : ['group', 'statuses', 'step-statuses', 'point-map'])],
      ['execute', 'include-changed', bugs ? 'reconcile' : 'new-run']);
    requireThat(!positional.length, 'Unexpected delivery argument.');
    if (command === 'publish-results') requireThat(readExecution(roots, executionId).source.provider !== 'local', 'Local executions have no tracker destination. Results stay in local history and reports.');
    if (opt.confirmation) opt.confirmation = readBounded(consumerPath(roots, opt.confirmation));
    const {deliverExecution} = await import('./lib/execute/delivery.mjs'); return deliverExecution(roots, executionId, command, opt, dependencies);
  }
  throw new Error('Use execute inspect-bug, prepare, verify-bug, update-bug, freeze, next, do, status, resume, stop, report, login-state, file-bugs or publish-results.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {const {roots, args} = projectArgument(); const result = await executeMain(roots, args); if (result) console.log(JSON.stringify(result, null, 2)); if (['reconciliation-required', 'incomplete'].includes(result?.mode) || args[0] === 'report' && result?.status === 'FAILED' || args[0] === 'file-bugs' && result?.bugs?.some(row => ['UNCERTAIN', 'ATTACHMENTS_PENDING', 'DISPATCHING'].includes(row.state))) process.exitCode = 1;}
  catch (error) {console.error(JSON.stringify({status: 'ERROR', reason: String(error.message).slice(0, 4000), ...(error.requestId ? {requestId: error.requestId, seq: error.seq ?? null} : {})})); process.exitCode = 1;}
}
