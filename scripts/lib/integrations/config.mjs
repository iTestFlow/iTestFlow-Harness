import {existsSync, readFileSync} from 'node:fs';
import {consumerPath} from '../consumer-paths.mjs';
import {consumerEnvironment} from '../consumer-env.mjs';
import {keys} from '../project-config.mjs';
import {validateAdoContextConfiguration} from './context-policy.mjs';

export function requireValue(condition, message) { if (!condition) throw new Error(message); }
export const adoGuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
export function adoId(value) {
  requireValue(/^[1-9]\d{0,9}$/.test(String(value)) && Number(value) <= 2147483647, 'ADO IDs must be positive int32 values.');
  return Number(value);
}
/** Relation target ID only in the configured collection's URL forms (as relink matches them); otherwise undefined. */
export function workItemLinkId(url, organizationUrl, project) {
  const value = typeof url === 'string' ? url.replace(/\/$/, '').toLowerCase() : '';
  for (const scope of ['', ...[project.id, project.name].map(part => `/${encodeURIComponent(part)}`)]) {
    const prefix = `${organizationUrl}${scope}/_apis/wit/workitems/`.toLowerCase(), rest = value.slice(prefix.length);
    if (value.startsWith(prefix) && /^[1-9]\d{0,9}$/.test(rest) && Number(rest) <= 2147483647) return Number(rest);
  }
}
export function readConsumerJson(roots, path, optional = false) {
  const file = consumerPath(roots, path);
  if (optional && !existsSync(file)) return undefined;
  const bytes = readFileSync(file);
  requireValue(bytes.length <= 2 * 1024 * 1024, 'Consumer JSON exceeds 2 MiB.');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Error('Consumer configuration/input must be valid JSON.'); }
}
function adoCoordinates(organizationUrl, project) {
  let url; try { url = new URL(organizationUrl); } catch { throw new Error('Configure an explicit HTTPS ADO collection URL.'); }
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && !/%|\\/.test(url.pathname), 'ADO collection URL must be HTTPS without credentials, escapes, query or fragment.');
  requireValue(typeof project === 'string' && /^[^/\\?#%\x00-\x1f]{1,150}$/.test(project) && !['.', '..'].includes(project), 'Configure an explicit ADO project name or ID.');
  return url.href.replace(/\/+$/, '');
}

/** Format known work-item coordinates locally; credentials and network access are unnecessary. */
export function workItemUrlTemplate(organizationUrl, project) {
  return `${adoCoordinates(organizationUrl, project)}/${encodeURIComponent(project)}/_workitems/edit/%s`;
}

export function validateAdoConfiguration(input) {
  keys(input, ['organizationUrl', 'project', 'credentialRef', 'repository', 'planId', 'automationField', 'timeoutMs', 'maxResponseBytes', 'bugs', 'testCases', 'testingFields', 'context'], 'ADO configuration');
  const organizationUrl = adoCoordinates(input.organizationUrl, input.project);
  if (input.context !== undefined) validateAdoContextConfiguration(input.context);
  requireValue(typeof input.credentialRef === 'string' && /^[A-Z_][A-Z0-9_]{0,99}$/.test(input.credentialRef), 'ADO credentials must use an environment-variable reference.');
  if (input.repository !== undefined) requireValue(typeof input.repository === 'string' && /^[^/\\?#%\x00-\x1f]{1,150}$/.test(input.repository) && !['.', '..'].includes(input.repository), 'Invalid configured repository.');
  if (input.testingFields !== undefined) requireValue(Array.isArray(input.testingFields) && input.testingFields.length <= 32 &&
    input.testingFields.every(id => typeof id === 'string' && /^Custom\.[A-Za-z][A-Za-z0-9_.]{0,149}$/.test(id) && id !== input.automationField),
    'Select existing custom testing fields.');
  if (input.automationField !== undefined) requireValue(/^Custom\.[A-Za-z][A-Za-z0-9_]*$/.test(input.automationField), 'Optional automation field must be a Custom field reference.');
  if (input.planId !== undefined) adoId(input.planId);
  if (input.testCases !== undefined) {
    keys(input.testCases, ['fields'], 'ADO Test Case configuration');
    if (input.testCases.fields !== undefined) validateCaseFieldValues(input.testCases.fields);
  }
  if (input.bugs !== undefined) {
    keys(input.bugs, ['areaPath', 'iterationPath', 'pathsFrom', 'assignedTo', 'tags', 'storyLink', 'fields', 'maxAttachmentBytes', 'workItemType', 'fieldMap'], 'ADO bug configuration');
    if (input.bugs.workItemType !== undefined) requireValue(typeof input.bugs.workItemType === 'string' && input.bugs.workItemType.trim() && input.bugs.workItemType.length <= 150 && !/[\/\\?#\r\n\0]/.test(input.bugs.workItemType), 'Invalid defect work-item type.');
    if (input.bugs.fieldMap !== undefined) {
      keys(input.bugs.fieldMap, ['title', 'description', 'reproSteps', 'expected', 'actual', 'prerequisites', 'role', 'data', 'configuration', 'environment', 'build', 'fix', 'resolution'], 'ADO bug field mapping');
      requireValue(Object.values(input.bugs.fieldMap).every(value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,199}$/.test(value)), 'Bug field mappings require stable field references.');
    }
    for (const name of ['areaPath', 'iterationPath', 'assignedTo']) if (input.bugs[name] !== undefined) requireValue(typeof input.bugs[name] === 'string' && input.bugs[name].trim() && input.bugs[name].length <= 512 && !/[\r\n\0]/.test(input.bugs[name]), 'Invalid bug field default.');
    if (input.bugs.pathsFrom !== undefined) requireValue(['case', 'story'].includes(input.bugs.pathsFrom), 'Bug pathsFrom must be case or story.');
    if (input.bugs.storyLink !== undefined) requireValue(['parent', 'related', true, false].includes(input.bugs.storyLink), 'Bug storyLink must be parent, related, true or false.');
    if (input.bugs.tags !== undefined) requireValue(Array.isArray(input.bugs.tags) && input.bugs.tags.length <= 30 && input.bugs.tags.every(tag => typeof tag === 'string' && tag.trim() && tag.length <= 100 && !/[;\r\n]/.test(tag)), 'Invalid bug tags.');
    if (input.bugs.fields !== undefined) requireValue(input.bugs.fields && !Array.isArray(input.bugs.fields) && Object.keys(input.bugs.fields).length <= 200 && Object.entries(input.bugs.fields).every(([name, value]) => /^[A-Za-z][A-Za-z0-9_.]{0,199}$/.test(name) && (typeof value === 'string' && value.length <= 32768 && !value.includes('\0') || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean')), 'Bug fields must be bounded scalar field defaults.');
    if (input.bugs.maxAttachmentBytes !== undefined) requireValue(Number.isSafeInteger(input.bugs.maxAttachmentBytes) && input.bugs.maxAttachmentBytes > 0 && input.bugs.maxAttachmentBytes <= 8 * 1024 * 1024, 'Bug attachments must be bounded to 8 MiB.');
  }
  const timeoutMs = input.timeoutMs ?? 30000, maxResponseBytes = input.maxResponseBytes ?? 2 * 1024 * 1024;
  requireValue(Number.isInteger(timeoutMs) && timeoutMs >= 10 && timeoutMs <= 60000, 'ADO timeout must be 10–60000 ms.');
  requireValue(Number.isInteger(maxResponseBytes) && maxResponseBytes >= 128 && maxResponseBytes <= 8 * 1024 * 1024, 'Invalid ADO response bound.');
  return Object.freeze({...input, organizationUrl, timeoutMs, maxResponseBytes});
}

/** Native field choices are bounded scalar inputs; server metadata decides permitted fields. */
export function validateCaseFieldValues(fields) {
  requireValue(fields && typeof fields === 'object' && !Array.isArray(fields) && Object.keys(fields).length <= 200 && Object.entries(fields).every(([name, value]) => /^[A-Za-z][A-Za-z0-9_.]{0,199}$/.test(name) && (typeof value === 'string' && value.length <= 32768 && !value.includes('\0') || typeof value === 'number' && Number.isFinite(value) || typeof value === 'boolean')), 'Test Case fields must be bounded scalar field values.');
  return fields;
}

/** Opt-in only. Never read this file, credentials or legacy configuration for a local source. */
export function loadAdoConfiguration(roots, overrides = {}, shellEnvironment = process.env) {
  const environment = consumerEnvironment(roots, shellEnvironment);
  const modern = readConsumerJson(roots, '.harness/integrations.json', true);
  let input;
  if (modern !== undefined) {
    keys(modern, ['version', 'ado', 'jira', 'defaultProvider'], 'integrations'); requireValue(modern.version === 1 && modern.ado, 'Integrations need version 1 and an explicit ado section.');
    requireValue(modern.defaultProvider === undefined || ['ado', 'jira'].includes(modern.defaultProvider), 'Unknown default integration provider.');
    // Modern configuration is authoritative; legacy flags cannot silently rebind a credential.
    requireValue(Object.values(overrides).every(value => value === undefined), 'Use the configured ADO destination; do not combine it with legacy destination overrides.');
    input = modern.ado;
  } else {
    const legacy = readConsumerJson(roots, 'config/project.json', true)?.azure ?? {};
    const org = overrides.org ?? legacy.org ?? environment.AZURE_ORG ?? environment.AZURE_URL;
    const organizationUrl = overrides.organizationUrl ?? legacy.orgUrl ?? (/^https:\/\//i.test(org ?? '') ? org : org ? `https://dev.azure.com/${org}` : undefined);
    input = {organizationUrl, project: overrides.project ?? legacy.project ?? environment.AZURE_PROJECT,
      credentialRef: environment.AZURE_DEVOPS_EXT_PAT ? 'AZURE_DEVOPS_EXT_PAT' : 'AZURE_PAT',
      ...(legacy.repository ? {repository: legacy.repository} : {}), ...(legacy.testPlanId ? {planId: adoId(legacy.testPlanId)} : {}), ...(legacy.automationField ? {automationField: legacy.automationField} : {})};
  }
  const configuration = validateAdoConfiguration(input);
  return {configuration, resolveCredential: () => environment[configuration.credentialRef]};
}
