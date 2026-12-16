import {lstatSync, opendirSync, readFileSync} from 'node:fs';
import {relative, resolve, join} from 'node:path';
import {digest, fingerprint, requireThat} from './execution-core/data.mjs';
import {parseMarkdown, SourceError} from './markdown-source.mjs';
import {consumerPath} from './consumer-paths.mjs';
import {within} from './skill-roots.mjs';
import {identifier,keys} from './project-config.mjs';
import {secretFindings} from './package-validation.mjs';

const nonempty=value=>typeof value==='string' && value.trim().length>0;
export function validateLocalSource(input) {
  keys(input,['version','id','title','scenarios'],'local source');
  if(input.version!==1 || !identifier(input.id) || !nonempty(input.title))throw new Error('Local source needs version 1, an identifier and title.');
  if(!Array.isArray(input.scenarios) || !input.scenarios.length || input.scenarios.length>500)throw new Error('Local source needs 1–500 scenarios.');
  const ids=new Set();
  for(const scenario of input.scenarios) {
    keys(scenario,['id','title','steps','externalReferences'],'scenario');
    if(!identifier(scenario.id) || ids.has(scenario.id) || !nonempty(scenario.title))throw new Error('Scenario identifiers must be unique and titles nonempty.');
    ids.add(scenario.id);
    if(!Array.isArray(scenario.steps) || !scenario.steps.length || scenario.steps.length>1000)throw new Error('Scenario needs 1–1000 steps.');
    for(const step of scenario.steps) {
      keys(step,['action','expected'],'step');
      if(!nonempty(step.action) || !Array.isArray(step.expected) || step.expected.some(v=>!nonempty(v)))throw new Error('Each step needs an action and an expected-results array.');
    }
    if(!scenario.steps.some(step=>step.expected.length))throw new Error('A scenario without an expectation is incomplete.');
    if(scenario.externalReferences!==undefined) {
      if(!Array.isArray(scenario.externalReferences))throw new Error('External references must be an array.');
      for(const ref of scenario.externalReferences) {
        keys(ref,['system','id'],'external reference');
        if(!nonempty(ref.system) || !nonempty(ref.id))throw new Error('External references need system and id.');
      }
    }
  }
  if(secretFindings('local-source.json',JSON.stringify(input,null,2)).length)throw new Error('Local source contains a credential-like literal; use secret references.');
  return structuredClone(input);
}
export function selectedIds(value) {
  if (value === undefined) return;
  const ids = typeof value === 'string' ? value.split(',') : value;
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every(identifier) || new Set(ids).size !== ids.length || secretFindings('selection.txt', ids.join('\n')).length)
    throw new SourceError('Select distinct, nonempty exact case IDs.');
  return ids;
}

const maximum = 2 * 1024 * 1024;
const portable = (roots, file) => relative(roots.projectRoot, file).replaceAll('\\', '/');
export function selectionSummary(source) {
  return source.selection?.map(({id, path, line, contentSha256}) => ({id, path, line, contentSha256}));
}

function inventory(roots, path) {
  requireThat(typeof path === 'string' && path.trim() && !/[\0\r\n]/.test(path) && !path.split(/[\\/]/).includes('..'), 'Use a consumer-local source path without traversal.');
  const absolute = resolve(roots.projectRoot, path);
  requireThat(within(roots.projectRoot, absolute), 'Source must stay in consumer storage.');
  const file = consumerPath(roots, absolute);
  requireThat(relative(absolute, file) === '', 'Linked local sources are unsupported.');
  const files = [], excluded = [];
  let entries = 0, size = 0;
  function visit(file, depth) {
    const name = portable(roots, file), stat = lstatSync(file);
    requireThat(!stat.isSymbolicLink() && consumerPath(roots, file) === file, 'Linked local sources are unsupported.');
    if (stat.isDirectory()) {
      requireThat(depth <= 8, 'Local suite exceeds eight directory levels.');
      const directory = opendirSync(file);
      try {
        for (let child; (child = directory.readSync());) {
          requireThat(++entries <= 512, 'Local suite exceeds 512 entries.');
          visit(join(file, child.name), depth + 1);
        }
      } finally {directory.closeSync();}
    } else {
      requireThat(stat.isFile(), 'Local sources must be ordinary files.');
      if (depth && !/\.md$/i.test(name)) {excluded.push({path: name, reason: 'not-markdown'}); return;}
      size += stat.size;
      requireThat(files.length < 100 && size <= maximum, 'Local source exceeds 100 files or 2 MiB.');
      files.push(name);
    }
  }
  visit(file, 0);
  requireThat(files.length, 'No Markdown files in the selected directory.');
  return {path: portable(roots, file), files: files.sort(), excluded: excluded.sort((a, b) => a.path < b.path ? -1 : 1)};
}

function select(rows, requested, excluded, path) {
  const byId = new Map();
  const optional = new Map(excluded.filter(row => row.reason === 'optional-draft').map(row => [row.id, row]));
  for (const row of rows) {
    if (byId.has(row.id) || optional.has(row.id)) throw new SourceError(row.path + ':' + row.line + ' Duplicate case ID ' + row.id + '.');
    byId.set(row.id, row);
  }
  if (!requested) return rows;
  for (const {scenario, details, ...location} of rows) if (!requested.includes(location.id)) excluded.push({...location, reason: 'not-selected'});
  return requested.map(id => {
    if (!byId.has(id)) {
      const draft = optional.get(id);
      throw new SourceError((draft ? draft.path + ':' + draft.line : path) + ' Unknown or unaccepted case ID ' + id + '.');
    }
    return byId.get(id);
  });
}

/** JSON retains its synchronous API. Await Markdown to revalidate any saved design under its lock. */
export function loadLocalSource(roots, path, options = {}) {
  const requested = selectedIds(options.selected), scope = inventory(roots, path);
  const source = {kind: 'local', path: scope.path, ...(requested ? {requested} : {})};
  let remaining = maximum;
  function read(name) {
    const file = consumerPath(roots, name), stat = lstatSync(file);
    requireThat(portable(roots, file) === name && stat.isFile() && stat.size <= remaining, 'Local source changed or exceeds 2 MiB.');
    const bytes = readFileSync(file);
    remaining -= bytes.length;
    requireThat(remaining >= 0, 'Local source exceeds 2 MiB.');
    return bytes;
  }
  if (scope.files[0] === scope.path && !/\.md$/i.test(scope.path)) {
    const bytes = read(scope.path);
    let parsed;
    try {parsed = JSON.parse(bytes.toString('utf8'));} catch {throw new Error('Local source must be readable JSON.');}
    const input = validateLocalSource(parsed);
    if (requested) {
      source.excluded = [];
      const rows = input.scenarios.map(scenario => ({id: scenario.id, path: scope.path, scenario}));
      input.scenarios = select(rows, requested, source.excluded, scope.path).map(row => row.scenario);
      source.selection = requested.map(id => ({id, path: scope.path}));
    }
    return {...input, source: {...source, sha256: digest(bytes)}};
  }
  const files = [], documents = scope.files.map(path => {
    const bytes = read(path);
    files.push({path, sha256: digest(bytes)});
    return parseMarkdown(path, new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  });
  const rows = documents.flatMap(doc => doc.cases), excluded = [...scope.excluded, ...documents.flatMap(doc => doc.excluded)];
  requireThat(rows.length <= 500, 'Local suite exceeds 500 cases.');
  const selected = select(rows, requested, excluded, scope.path);
  const sha256 = files[0].path === scope.path ? files[0].sha256 : fingerprint(files);
  return markdownSelection(roots, documents, selected, {...source, sha256, files, excluded}, options);
}

async function markdownSelection(roots, documents, selected, source, options) {
  let id = 'markdown-' + fingerprint(source.path).slice(0, 24), title = source.path;
  for (const doc of documents.filter(doc => doc.design)) {
    const rows = selected.filter(row => row.path === doc.path);
    if (!rows.length) continue;
    const {designHandoff} = await import('./test-case-design/index.mjs');
    const handoff = await designHandoff(roots, doc.design.id, {selected: rows.map(row => row.id),
      reviewMarkdown: {markdown: doc.design.markdown, locations: rows}, client: options.client});
    if (doc.path === source.path) ({id, title} = handoff.source);
    for (const row of rows) {
      row.scenario = handoff.source.scenarios.find(scenario => scenario.id === row.id);
      row.handoff = handoff.path;
      row.details.mappings = handoff.mappings.filter(mapping => mapping.caseId === row.id);
    }
  }
  const input = validateLocalSource({version: 1, id, title, scenarios: selected.map(row => row.scenario)});
  const selection = selected.map(({scenario, ...row}) => ({...row, contentSha256: fingerprint({path: row.path, scenario, details: row.details})}));
  return {...input, source: {...source, selection}};
}
