import {mkdirSync, readFileSync, writeFileSync, renameSync, lstatSync, existsSync, readdirSync, unlinkSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {consumerRoots, consumerPath} from '../consumer-paths.mjs';
import {data, fingerprint, id, requireThat} from '../execution-core/data.mjs';
import {protect} from '../generation/storage.mjs';
import {publishExclusive} from '../atomic-file.mjs';
export {publishExclusive} from '../atomic-file.mjs';

export const EXECUTION_VERSION = 1;
export const EXECUTION_DOCUMENT = Object.freeze({maximum: 64 * 1024 * 1024, maxNodes: 2000000});
const commitPause = new Int32Array(new SharedArrayBuffer(4));
export function commitFile(temporary, file, {rename = renameSync, platform = process.platform, now = () => performance.now(), pause = milliseconds => Atomics.wait(commitPause, 0, 0, milliseconds)} = {}) {
  const deadline = now() + 2000;
  for (let attempt = 0; ; attempt++) {
    try {rename(temporary, file); return;}
    catch (error) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || now() >= deadline) throw error;
      // Retry the same local atomic commit after a short reader/sharing window.
      // This never repeats a browser, API, database or ADO operation.
      pause(Math.min(100, 10 * (attempt + 1), Math.max(1, deadline - now())));
    }
  }
}
export function readOptional(file, maximum = 2 * 1024 * 1024, {read = readBounded, now = () => performance.now(), pause = milliseconds => Atomics.wait(commitPause, 0, 0, milliseconds)} = {}) {
  const deadline = now() + 250;
  while (true) {
    try {return read(file, maximum);}
    catch (error) {
      if (error.code === 'ENOENT') return null;
      if (!(error instanceof SyntaxError) && !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || now() >= deadline) throw error;
      pause(10);
    }
  }
}
export function executionDirectory(roots, executionId) {
  id(executionId); return consumerPath(consumerRoots(roots.projectRoot, roots.packageRoot), `.harness/runs/${executionId}`);
}
export function ownedFile(roots, executionId, path) {
  id(executionId);
  requireThat(typeof path === 'string' && path.length && !/[\\:\r\n\0]/.test(path) && path.split('/').every(part => part && !['.', '..'].includes(part)), 'Invalid execution file.');
  return consumerPath(consumerRoots(roots.projectRoot, roots.packageRoot), `.harness/runs/${executionId}/${path}`);
}
export function readBounded(file, maximum = 2 * 1024 * 1024) {
  const stat = lstatSync(file); requireThat(stat.isFile() && !stat.isSymbolicLink() && stat.size <= maximum, 'Execution input is missing, linked or too large.');
  const bytes = readFileSync(file); requireThat(bytes.length <= maximum, 'Execution input exceeds its byte limit.'); return JSON.parse(bytes.toString('utf8'));
}
/** Atomic owner-only records; a caller selects exclusive creation for immutable receipts. */
export function writeText(file, body, {exclusive = false} = {}) {
  mkdirSync(dirname(file), {recursive: true, mode: 0o700});
  if (exclusive) {publishExclusive(file, body); return;}
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {writeFileSync(temporary, body, {flag: 'wx', mode: 0o600, flush: true}); commitFile(temporary, file);}
  finally {if (existsSync(temporary)) unlinkSync(temporary);}
}
export function writeJson(file, value, {exclusive = false, maximum = 2 * 1024 * 1024, maxNodes = 20000, compact = false} = {}) {
  const body = JSON.stringify(data(value, maximum, {maxNodes}), null, compact ? undefined : 2) + '\n';
  requireThat(Buffer.byteLength(body) <= maximum, 'Execution data exceeds its serialized byte limit.');
  writeText(file, body, {exclusive});
}
export function bugTargetKey({item: {target: {provider, site, projectId, id}}}) {
  return fingerprint({provider, site, projectId, id});
}
export function bugHistoryKey({item: {target: {provider, site, projectId, id}}, deploymentProof, environmentFingerprint}) {
  return fingerprint({provider, site, projectId, id, deploymentProof, environmentFingerprint});
}
export function createExecution(roots, source, refinement, options = {}) {
  const executionId = options.id ?? `execute-${randomUUID()}`, directory = executionDirectory(roots, executionId);
  mkdirSync(dirname(directory), {recursive: true, mode: 0o700});
  mkdirSync(directory, {mode: 0o700, recursive: false}); protect(directory);
  requireThat(source.scenarios.length <= 500 && refinement.scenarios.length <= 500, 'Execution exceeds 500 scenarios.');
  writeJson(join(directory, 'source.json'), source, {exclusive: true, ...EXECUTION_DOCUMENT});
  writeJson(join(directory, 'refinement.json'), refinement, {exclusive: true, ...EXECUTION_DOCUMENT});
  if (options.freeze) writeJson(join(directory, 'freeze.json'), options.freeze, {exclusive: true, ...EXECUTION_DOCUMENT});
  writeJson(join(directory, 'execution.json'), {version: 1, id: executionId, createdAt: Date.now(), sourceFingerprint: fingerprint(source), runs: [], checkpoint: Boolean(options.checkpoint), diagnostics: options.diagnostics ?? 'end',
    ...(source.scope?.kind === 'bug' ? {bugTargetKey: bugTargetKey(source.scope), bugHistoryKey: bugHistoryKey(source.scope)} : {bugTargetKey: null}),
    ...(options.parentExecutionId ? {parentExecutionId: options.parentExecutionId} : {}),
    ...(options.freeze && ['local', 'jira', 'bug'].includes(source.scope.kind) ? {fromSnapshot: true} : {}),
    ...(options.freeze ? {freezeFingerprint: fingerprint(options.freeze), ...(options.guardRefs ? {guardRefs: options.guardRefs} : {})} : {})}, {exclusive: true});
  return {executionId, directory, scenarios: source.scenarios.length, exclusions: source.excluded};
}
export function readExecution(roots, executionId) {
  const directory = executionDirectory(roots, executionId);
  return validateCapture(directory, executionId, readBounded(join(directory, 'execution.json')),
    readBounded(join(directory, 'source.json'), EXECUTION_DOCUMENT.maximum));
}
export function validateCapture(directory, executionId, execution, rawSource) {
  requireThat(execution?.version === 1 && execution.id === executionId, 'Wrong execution identity.');
  const source = data(rawSource, EXECUTION_DOCUMENT.maximum, EXECUTION_DOCUMENT);
  requireThat(source.scenarios.length <= 500, 'Execution exceeds 500 scenarios.');
  requireThat(fingerprint(source) === execution.sourceFingerprint, 'Captured source changed.');
  return {directory, execution, source};
}
export function readFrozen(roots, executionId) {
  return loadFreeze(readExecution(roots, executionId));
}
export function loadFreeze(loaded) {
  const freeze = data(readBounded(join(loaded.directory, 'freeze.json'), EXECUTION_DOCUMENT.maximum), EXECUTION_DOCUMENT.maximum, EXECUTION_DOCUMENT);
  const refinement = data(readBounded(join(loaded.directory, 'refinement.json'), EXECUTION_DOCUMENT.maximum), EXECUTION_DOCUMENT.maximum, EXECUTION_DOCUMENT);
  requireThat(freeze.scenarios.length <= 500 && refinement.scenarios.length <= 500, 'Execution exceeds 500 scenarios.');
  requireThat(loaded.execution.freezeFingerprint === fingerprint(freeze), 'Frozen execution receipt changed.');
  requireThat(freeze.version === 1 && freeze.sourceFingerprint === loaded.execution.sourceFingerprint && freeze.refinementFingerprint === fingerprint(refinement), 'Frozen refinement or source changed.');
  requireThat(freeze.environmentFingerprint === fingerprint(freeze.environment), 'Frozen environment changed.');
  return {...loaded, freeze, refinement};
}
export function saveExecution(roots, executionId, execution) {writeJson(ownedFile(roots, executionId, 'execution.json'), execution);}
export function listRunRecords(roots, executionId) {
  const path = ownedFile(roots, executionId, 'snapshots');
  if (!existsSync(path)) return [];
  return readdirSync(path).filter(name => /^[A-Za-z0-9_-]+\.json$/.test(name)).map(name => readBounded(join(path, name)));
}
