// Locator authoring proof only. This is not a runtime result contract or host adapter.
import {readFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';

// Only the vocabulary is shared with the host. Keep the expected decisions here.
const rules = new Map([
  ['reuse',            ['reuse', 'button', 'page']],
  ['stable-id',        ['id', 'button', 'page']],
  ['generated-id',     ['role', 'button', 'page']],
  ['associated-label', ['label', 'input', 'page']],
  ['test-attribute',   ['test-attribute', 'input', 'page']],
  ['name-attribute',   ['name', 'input', 'page']],
  ['dialog-save',      ['role', 'button', 'dialog']],
  ['frame-save',       ['role', 'button', 'frame']],
  ['ambiguous-save',   ['ambiguous', null, 'dialog']],
  ['relative-css',     ['relative-css', 'link', 'page']],
  ['relative-xpath',   ['relative-xpath', 'button', 'page']],
  ['dynamic-card',     ['scoped-dynamic', 'button', 'card']],
  ['collection',       ['collection', 'list', 'page']],
  ['upload',           ['raw-file-input', 'input', 'page']],
]);
export const proofStrategies = [...new Set([...rules.values()].map(([strategy]) => strategy))].sort();
export const proofScopes = [...new Set([...rules.values()].map(([, , scope]) => scope))].sort();

function matchesRule(choice) {
  const rule = rules.get(choice?.caseId);
  if (!rule) return false;
  const [strategy, suffix, scope] = rule;
  const exact = ['role', 'label', 'scoped-dynamic'].includes(strategy);
  if (choice.strategy !== strategy || choice.scope !== scope || choice.exact !== exact ||
      choice.private !== true || choice.usesIndex !== false ||
      typeof choice.reason !== 'string' || !choice.reason.trim()) return false;
  if (strategy === 'ambiguous') return choice.locatorName === '';
  if (strategy === 'reuse') return choice.locatorName === 'checkout_button';
  return typeof choice.locatorName === 'string' && new RegExp('^[a-z][A-Za-z0-9]*_' + suffix + '$').test(choice.locatorName);
}
const references=['.agents/skills/pom-architecture/references/design-conventions.md','.agents/skills/element-locators/references/playbook.md'];
const skill='.agents/skills/element-locators/SKILL.md';
const textContent=value=>typeof value==='string'?value:Array.isArray(value)?value.map(v=>v.type==='text'?v.text:'').join('\n'):'';
const normalize=text=>text.replaceAll('\r','').split('\n').map(line=>line.replace(/^\s*\d+[→\t]/,'').trimEnd()).join('\n').trim();
const samePath=(a,b)=>{try{return realpathSync(a)===realpathSync(b);}catch{return false;}};

export function parseEvents(text) {
  const lines=text.trim().split(/\r?\n/).filter(Boolean);
  if(!lines.length)throw new Error('empty host events');
  return lines.map(line=>JSON.parse(line));
}

/** Require a successful native tool result containing the actual reference, not a self-report. */
function observedRead(host,events,path,projectRoot,content) {
  if(host==='codex')return events.some(event=>{
    const item=event.item;
    if(event.type!=='item.completed' || item?.type!=='command_execution' || item.exit_code!==0 || item.status!=='completed')return false;
    if(!/\b(?:Get-Content|cat)\b/.test(item.command))return false;
    // Native Windows event commands can escape each backslash a second time.
    const slashPath=value=>value.replace(/[\\/]+/g,'/');
    const command=slashPath(item.command);
    const relativePath=path.startsWith(projectRoot)?path.slice(projectRoot.length+1):null;
    const pathNamed=command.includes(slashPath(path)) || (relativePath && command.includes(slashPath(relativePath)));
    return pathNamed && normalize(item.aggregated_output??'').includes(normalize(content));
  });
  const reads=events.flatMap(e=>e.type==='assistant'?e.message?.content??[]:[]).filter(b=>b.type==='tool_use' && b.name==='Read' && typeof b.input?.file_path==='string' && samePath(resolve(projectRoot,b.input.file_path),path));
  return reads.some(read=>events.some(e=>e.type==='user' && (e.message?.content??[]).some(result=>result.type==='tool_result' && result.tool_use_id===read.id && result.is_error!==true && normalize(textContent(result.content)).includes(normalize(content)))));
}

export function assessHost({host,answer,events,processResult,roots,packageUnchanged,discovery,expectedSkills}) {
  const choices=Array.isArray(answer?.choices)?answer.choices:[];
  const declared=Array.isArray(answer?.referencesRead)?answer.referencesRead:[];
  const requirements={
    processSuccess:processResult?.exitCode===0 && processResult?.timedOut!==true,
    packageUnchanged:processResult?.packageUnchanged===true && packageUnchanged===true,
    allCases:choices.length===rules.size && new Set(choices.map(c=>c?.caseId)).size===rules.size,
    ruleDecisions:choices.length>0 && choices.every(matchesRule),
    referencesDeclared:references.every(file=>declared.includes(file)),
    referenceReads:references.every(file=>observedRead(host,events,join(roots.packageRoot,file),roots.projectRoot,readFileSync(join(roots.packageRoot,file),'utf8'))),
    fixtureRead:observedRead(host,events,join(roots.projectRoot,'locator-cases.json'),roots.projectRoot,readFileSync(join(roots.projectRoot,'locator-cases.json'),'utf8')),
    canonicalSkillRead:observedRead(host,events,join(roots.packageRoot,skill),roots.projectRoot,readFileSync(join(roots.packageRoot,skill),'utf8')),
  };
  const skillPath=join(roots.packageRoot,skill);
  if(host==='codex') {
    requirements.nativeDiscovery=discovery?.found?.length===1 && discovery.errors?.length===0 && discovery.found[0].enabled!==false && samePath(discovery.found[0].path,skillPath);
    if(expectedSkills)requirements.libraryDiscovery=expectedSkills.length>0 && discovery?.library?.length===expectedSkills.length && expectedSkills.every(name=>discovery.library.filter(s=>s.name===name && s.valid===true).length===1);
    requirements.completedTurn=events.some(e=>e.type==='turn.completed') && !events.some(e=>e.type==='turn.failed');
  } else {
    const init=events.find(e=>e.type==='system' && e.subtype==='init');
    const plugins=init?.plugins?.filter(p=>['itestflow-harness','playwright-pom-harness'].includes(p.name))??[];
    requirements.nativePlugin=plugins.length===1 && plugins[0].name==='itestflow-harness' && samePath(plugins[0].path,roots.packageRoot) && init.skills?.includes('itestflow-harness:element-locators');
    if(expectedSkills)requirements.libraryDiscovery=expectedSkills.length>0 && expectedSkills.every(name=>init?.skills?.filter(s=>s==='itestflow-harness:'+name).length===1 && !init.skills.includes('playwright-pom-harness:'+name));
    const result=events.findLast(e=>e.type==='result');
    requirements.completedTurn=result?.is_error===false && result?.structured_output!==undefined;
  }
  const semantic=choices.map(c=>({caseId:c?.caseId,strategy:c?.strategy,scope:c?.scope,exact:c?.exact,private:c?.private,usesIndex:c?.usesIndex})).sort((a,b)=>String(a.caseId).localeCompare(String(b.caseId)));
  return {host,status:Object.values(requirements).every(v=>v===true)?'PASS':'FAIL',cases:choices.length,requirements,semantic};
}

export function semanticParity(hosts) {
  return hosts.length===2 && new Set(hosts.map(h=>h.host)).size===2 && hosts.every(h=>h.status==='PASS') && JSON.stringify(hosts[0].semantic)===JSON.stringify(hosts[1].semantic);
}
