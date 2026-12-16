import {identifier} from './project-config.mjs';
import {credentialName, secretFindings} from './package-validation.mjs';
import {SCENARIO_TYPES, TEST_TYPES, preparationAction} from './test-case-design/review.mjs';

// Keep the grammar deliberately narrower than general Markdown. Decode once, after splitting.
const entities = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#124;': '|', '<br>': '\n'};
const decode = text => text.replace(/\\([\\\x60*_~\[\]{}|])/g, '$1').replace(/&(?:amp|lt|gt|quot|#39|#124);|<br>/g, token => entities[token]);
const banner = '| **1. CASE DETAILS** |  |  |  |  |';
const optional = '**Optional drafts — awaiting selection**';
const identity = '## Review identity';
const unresolved = /^(?:[-—?]+|n\/?a|tbd|todo|unknown|ambiguous|unsupported|pending)(?:\s*[:.?!-].*)?$|\bdecision needed\b/i;
const assignment = /\b([A-Za-z_][\w-]*)['"]?\s*[:=]\s*(?=([^\s|;,]+))/g;
const resolved = value => value.trim() && !unresolved.test(value.trim().replace(/\s+/g, ' ').replace(/^\*\*|\*\*$/g, ''));

function hasCredential(text) {
  if (secretFindings('source.md', text).length || /\b(?:https?:\/\/[^/:\s]+:[^/\s]+@|bearer\s+[\w.-]{8,})/i.test(text)) return true;
  for (const [, name, value] of text.matchAll(assignment)) {
    if (!credentialName(name) && !/^(?:authorization|cookie|set-cookie|connectionString)$/i.test(name)) continue;
    if (!/^(?:env:[A-Z][A-Z0-9_]*|\$\{[^}]+\}|\[REDACTED\])[.)]?$/.test(value)) return true;
  }
  return false;
}

export class SourceError extends Error {}

/** Reviewed preparation may restore actions and readiness checks absent from the visible table. */
export function checkReviewedSteps(source, locations) {
  for (const scenario of source.scenarios) {
    const {path, line, id} = locations.find(row => row.id === scenario.id);
    for (const step of scenario.steps) {
      if (hasCredential(step.action) || step.expected.some(hasCredential) || !step.expected.every(resolved))
        throw new SourceError(path + ':' + line + ' (' + id + ') Review the credential or unresolved expectation in the saved design.');
    }
  }
}

export function parseMarkdown(path, text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n'), cases = [], excluded = [];
  let index = 0, id, design;
  function check(ok, message, line = index + 1) {
    if (!ok) throw new SourceError(path + ':' + line + (id ? ' (' + id + ')' : '') + ' ' + message);
  }
  check(lines.length <= 50000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text), 'Invalid or oversized Markdown.');
  const secret = lines.findIndex(line => hasCredential(decode(line)));
  check(secret < 0, 'Credential-like literal. Use an env: reference.', secret + 1);
  function skipBlank() {while (lines[index]?.trim() === '') index++;}
  function cells() {
    const row = lines[index];
    check(row?.startsWith('|') && row.endsWith('|'), 'Expected a complete five-column row.');
    const parts = row.slice(1, -1).split(/(?<!\\)\|/).map(value => value.replace(/^ | $/g, ''));
    check(parts.length === 5, 'Expected five columns. Escape pipes with &#124;.');
    return parts;
  }
  function header(...expected) {
    check(cells().every((value, i) => value === (expected[i] ?? '')), 'Missing or unsupported case table header.');
    index++;
  }
  function field(label) {
    const [key, value, ...rest] = cells();
    check(key === label && decode(value).trim() && rest.every(item => !item), 'Missing or malformed setup field.');
    index++;
    return decode(value);
  }
  skipBlank();
  const managed = lines[index]?.startsWith('**Total cases:');
  const saved = /^\.harness\/runs\/test-case-design\/([^/]+)\/review\.md$/i.exec(path);
  check(managed || !saved, 'Missing design review identity and case summary.');
  if (managed) {
    const end = lines.indexOf(identity);
    check(end > 0, 'Design review needs its saved review identity and independent assessment.');
    const match = /^(?:Local design: |Story: .+; design: )([A-Za-z0-9_-]+)$/.exec(lines[end + 2]);
    check(identifier(match?.[1]) && (!saved || saved[1] === match[1]), 'Invalid design identity.', end + 3);
    design = {id: match[1], markdown: lines.slice(0, end).join('\n').trimEnd()};
    index = lines.indexOf(banner);
    check(index >= 0 && index < end, 'No complete main case tables.', 1);
  } else if (lines[index]?.startsWith('# ')) {index++; skipBlank();}
  while (index < lines.length) {
    if (managed && [identity, optional].includes(lines[index])) break;
    const line = index + 1;
    header('**1. CASE DETAILS**');
    header('---', '---', '---', '---', '---');
    header('**ID**', '**Title**', '**Coverage reference**', '**Test type**', '**Scenario type**');
    const [key, title, coverage, testType, scenarioType] = cells().map(decode);
    check(identifier(key), 'Missing or invalid case ID.');
    id = key;
    check(title.trim() && coverage.trim() && TEST_TYPES.includes(testType) && SCENARIO_TYPES.includes(scenarioType), 'Incomplete case details or unsupported classification.');
    index++;
    header('**2. SETUP**');
    const prerequisites = field('**Prerequisites**'), testData = field('**Test data**');
    header('**3. STEPS**', '**Step action**', '**Step expected result**');
    const steps = [];
    while (lines[index]?.startsWith('|')) {
      const [number, action, result, ...rest] = cells();
      check(rest.every(value => !value), 'Unsupported step columns.');
      const expected = decode(result);
      check(resolved(expected), 'Missing or unresolved expectation. Review the case before use.');
      if (number === '**+**') {
        check(!action && steps.at(-1)?.expected.length && result !== '**Action only**', 'Continuation needs a previous expectation and an empty action.');
        steps.at(-1).expected.push(expected);
      } else {
        check(number === '**' + (steps.length + 1) + '**' && decode(action).trim() && steps.length < 999, 'Expected consecutive numbered actions (1–999).');
        steps.push({action: decode(action), expected: result === '**Action only**' ? [] : [expected]});
      }
      index++;
    }
    check(steps.some(step => step.expected.length), 'A case needs at least one observable expectation.', line);
    const details = {prerequisites, testData, coverage, testType, scenarioType};
    const setup = preparationAction(details);
    cases.push({id, path, line, details, scenario: {id, title, steps: [{action: setup, expected: []}, ...steps]}});
    id = undefined;
    skipBlank();
  }
  check(cases.length, 'No supported case tables. Review any interpretation before use.', 1);
  if (managed && lines[index] === optional) {
    for (; index < lines.length && lines[index] !== identity; index++) {
      const match = /^### Optional draft: (.+?) — /.exec(lines[index]);
      if (match) excluded.push({path, line: index + 1, id: decode(match[1]), reason: 'optional-draft'});
    }
  }
  if (managed) check(lines[index] === identity, 'Invalid design review boundary.');
  return {path, cases, excluded, design};
}
