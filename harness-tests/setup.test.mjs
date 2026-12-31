import test from 'node:test';
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import fs, {rmdirSync, chmodSync, mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, cpSync, symlinkSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, dirname, relative, isAbsolute} from 'node:path';
import {spawnSync} from 'node:child_process';
import {packageRoot, consumerRoots} from '../scripts/lib/consumer-paths.mjs';
import {archiveManifest, integrity} from '../scripts/lib/archive.mjs';
import {adoptProject} from '../scripts/lib/adoption.mjs';
import {discoveryEntry, createSkillLink, removeSkillLink} from '../scripts/lib/skill-roots.mjs';
import {openJournal, startJournal} from '../scripts/lib/setup-journal.mjs';
import {VERSION, POSTINSTALL, locateArchive, setupFromArchive, planInstalled, configureInstalled, restoreLastRun, verifyInstallation, restoreLinks, unlinkHarness, upgradeActions} from '../scripts/lib/setup.mjs';
import {compareStarter, starterEvidence, history} from '../scripts/lib/assessment.mjs';
import {allureLinkTemplates} from '../scripts/lib/convention-source.mjs';
import {runCheck} from '../scripts/lib/check.mjs';
import {legacyAutomationFiles} from './fixtures/legacy-automate-suite.mjs';

// Offline: npm and the stage-2 handoff are replaced, and archives are built in memory.
function project(t) {
 const base=realpathSync(tmpdir()),root=mkdtempSync(join(base,'pom-setup-'));
 t.after(()=>{const rel=relative(base,realpathSync(root));assert(!isAbsolute(rel)&&rel.startsWith('pom-setup-'));rmSync(root,{recursive:true,force:true});});return root;
}
function put(root,path,text){const file=join(root,path);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,text);}
/** Minimal npm JSON entries in a gzipped ustar stream; no files are extracted. */
function archive(file,manifest={name:'itestflow-harness',version:VERSION},files={}) {
 const entries=Object.entries({'package.json':manifest,...files}).flatMap(([name,value])=>{
  const body=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value)),header=Buffer.alloc(512);
  header.write(`package/${name}`,0);header.write('0000644\0',100);header.write(`${body.length.toString(8).padStart(11,'0')}\0`,124);header.write('ustar\0',257);
  return [header,body,Buffer.alloc((512-body.length%512)%512)];
 });
 mkdirSync(dirname(file),{recursive:true});writeFileSync(file,gzipSync(Buffer.concat([...entries,Buffer.alloc(1024)])));return file;
}
const archiveName=`itestflow-harness-${VERSION}.tgz`;
test('starter comparisons use known copies, introduction and prior requirements without evaluating project files',t=>{
 const root=project(t), current=starterEvidence(), previous=starterEvidence(), api='src/utils/ApiActions.ts';
 const earlier=[api,'src/utils/UiActions.ts','src/utils/DbActions.ts'];
 for(const path of ['playwright.config.ts',...earlier,'src/utils/Expects.ts','src/utils/Evidence.ts','src/utils/Logger.ts']){
  current.collect(path,Buffer.from('new\n'));
  if(path!=='src/utils/Evidence.ts')previous.collect(path,Buffer.from('old\n'));
 }
 const outcomes=(prior,seeded)=>Object.fromEntries(compareStarter(root,{},{},current.values,prior,seeded).items.map(item=>[item.path,item.outcome]));
 assert.equal(outcomes()[api],'unrelated framework');
 put(root,api,'independent');assert.equal(outcomes()[api],'unrelated framework');
 put(root,'src/utils/Expects.ts','new\r\n');assert.equal(outcomes()[api],'unrelated framework');
 for(const path of earlier)put(root,path,'old\r\n');
 put(root,'playwright.config.ts',"throw new Error('never run this config')");
 put(root,'src/utils/Expects.ts','new\r\n');
 const actual=outcomes(previous.values,['src/utils/Logger.ts']);
 for(const path of earlier)assert.equal(actual[path],'verified prior match');
 assert.equal(actual['src/utils/Expects.ts'],'current match');
 assert.equal(actual['src/utils/Evidence.ts'],'newly available');
 assert.equal(actual['src/utils/Logger.ts'],'previously required but missing');
 assert.equal(actual['playwright.config.ts'],'customized/different');
 put(root,'src/utils/UiActions.ts','new\n');
 assert.equal(outcomes()['src/utils/Evidence.ts'],'unknown/insufficient evidence');
 assert.equal(outcomes()[api],'customized/different');
 put(root,api,'x'.repeat(1024*1024+1));assert.equal(outcomes(previous.values)[api],'unknown/insufficient evidence');
});

test('starter dependencies require matching installed metadata, separate from independent consumer versions',t=>{
 const root=project(t), dep='playwright', path='node_modules/'+dep, manifest={dependencies:{playwright:'1.63.0'}};
 const target=new Map([[dep,'1.66.1']]),lock={packages:{'':{dependencies:{playwright:'1.63.0'}},[path]:{version:'1.63.0'}}};
 const outcome=()=>compareStarter(root,manifest,lock,target,undefined,[dep]).items.find(x=>x.path==='package.json#playwright').outcome;
 assert.equal(outcome(),'previously required but missing');
 put(root,path+'/package.json',JSON.stringify({name:dep,version:'1.63.0'}));
 lock.packages[path].version='1.66.1';
 assert.equal(outcome(),'unknown/insufficient evidence');
 lock.packages[path].version='1.63.0';assert.equal(outcome(),'customized/different');
 manifest.dependencies.playwright='^1.63.0';lock.packages[''].dependencies.playwright='^1.63.0';
 assert.equal(outcome(),'customized/different');
 manifest.dependencies.playwright='1.66.1';assert.equal(outcome(),'unknown/insufficient evidence');
 delete manifest.dependencies.playwright;delete lock.packages[''].dependencies.playwright;
 assert.equal(outcome(),'previously required but missing');
});

test('legacy starter proof binds a matching journal and receipt to direct starter dependencies only',t=>{
 const root=project(t),name='playwright-pom-harness',version='5.1.0',file='src/utils/ApiActions.ts';
 const evidence=starterEvidence();
 evidence.collect(file,Buffer.from('api'));
 evidence.collect('package-lock.json',Buffer.from(JSON.stringify({packages:{'':{devDependencies:{playwright:'1.63.0'}},
   'node_modules/playwright':{version:'1.63.0'},'node_modules/pngjs':{version:'7.0.0'}}})));
 const target={name,version,values:evidence.values,integrity:'verified-legacy'};
 const journal=startJournal(consumerRoots(root,packageRoot),{newVersion:version,starter:true});
 journal.file(file,null);journal.file('package-lock.json',null);journal.file('.harness/vendor/'+name+'-'+version+'.tgz',null);
 put(root,'.harness/state/setup/'+journal.run+'/result.json',JSON.stringify({journal:journal.run,status:'DONE',version,starter:[file]}));
 assert.deepEqual(history(root,target).seeded,[file,'playwright']);
 assert.deepEqual(history(root,{...target,name:'itestflow-harness'}).seeded,[]);
});

function installedAssessment(t){
 const root=project(t),name='itestflow-harness',location='node_modules/'+name,installed=join(root,location);
 for(const file of ['VERSION','CHANGELOG.md','scripts/managed-digests.json','scripts/legacy-skill-hashes.json','scripts/redirect-skill-hashes.json','.agents/skills/ROOTS.md','.agents/skills/test-data/SKILL.md','.claude-plugin/plugin.json'])put(installed,file,readFileSync(join(packageRoot,file)));
 const path='.harness/vendor/'+archiveName,spec='file:'+path,dep='node_modules/synthetic-runtime';
 const pkg={name,version:VERSION,bin:{[name]:'scripts/cli.mjs'},dependencies:{'synthetic-runtime':'1.0.0'}};
 const file=archive(join(root,path),pkg,{'.agents/skills/test-data/SKILL.md':'expected','examples/playwright.config.ts':readFileSync(join(packageRoot,'examples/playwright.config.ts')),
  'examples/src/utils/AllureReport.ts':readFileSync(join(packageRoot,'examples/src/utils/AllureReport.ts'))});
 const manifest={devDependencies:{[name]:spec}},entry={version:VERSION,resolved:spec,integrity:integrity(file)};
 const lock={packages:{'':manifest,[location]:entry,[dep]:{version:'2.0.0'},[location+'/'+dep]:{version:'1.0.0'}}};
 const save=()=>put(root,'package-lock.json',JSON.stringify(lock));
 put(root,'package.json',JSON.stringify(manifest));save();
 put(installed,'package.json',JSON.stringify(pkg));put(installed,'scripts/cli.mjs','fixture');put(installed,'scripts/postinstall.mjs','fixture');
 for(const [base,version] of [[root,'2.0.0'],[installed,'1.0.0']]){
  put(base,dep+'/package.json',JSON.stringify({name:'synthetic-runtime',version}));put(base,dep+'/index.js','throw Error("never execute")');
 }
 const check=(options={})=>runCheck({projectRoot:root,packageRoot:installed,...options});
 for(const [dep,version] of Object.entries({allure:'3.19.1','allure-playwright':'3.13.0','allure-js-commons':'3.13.0'})){
  manifest.devDependencies[dep]=version;lock.packages['node_modules/'+dep]={version};
  put(root,'node_modules/'+dep+'/package.json',JSON.stringify({name:dep,version}));
 }
 put(root,'package.json',JSON.stringify(manifest));save();
 return {root,installed,check,entry,lock,manifest,save,file,dep,location};
}

test('installed check never creates or appends environment keys after fatal diagnostics',t=>{
 const {root,check,entry,save}=installedAssessment(t),env=join(root,'.env');
 put(root,'.harness/project.json',JSON.stringify({version:1,defaultEnvironment:'qa',environments:{qa:{environmentMode:'test',apiTargets:['api'],databaseTargets:[]}}}));
 put(root,'.harness/targets.json',JSON.stringify({api:{api:{baseUrl:'https://api.example.test',credentialRef:'env:SYN_H229_TOKEN'}},databases:{}}));
 const add=()=>check({addEnvKeys:true});
 const verifyBlocked=()=>{
  const result=add();assert.equal(result.health.status,'broken');assert(result.errors.length);assert.deepEqual(result.envKeysAdded,[]);
 };
 const original=Buffer.from('# team\r\nSYN_EXISTING=kept');
 for(const [key,bad] of [['version','0.0.1'],['integrity','sha512-wrong']]){
  const good=entry[key];entry[key]=bad;save();verifyBlocked();assert(!existsSync(env));
  put(root,'.env',original);verifyBlocked();assert.deepEqual(readFileSync(env),original);rmSync(env);
  entry[key]=good;save();
 }
 for(const name of ['package.json','package-lock.json']){
  const bytes=readFileSync(join(root,name));put(root,name,'{invalid');verifyBlocked();assert(!existsSync(env));put(root,name,bytes);
 }
 assert.equal(check().health.status,'healthy');check({reassess:true});assert(!existsSync(env));
 put(root,'.env',original);assert.deepEqual(add().envKeysAdded,['SYN_H229_TOKEN']);assert.deepEqual(add().envKeysAdded,[]);
 assert.equal(readFileSync(env,'utf8'),original.toString()+'\nSYN_H229_TOKEN=\n');
 rmSync(env);assert.deepEqual(add().envKeysAdded,['SYN_H229_TOKEN']);assert.equal(readFileSync(env,'utf8'),'SYN_H229_TOKEN=\n');
});

test('reporter prerequisites apply only to the configured, recognized starter',t=>{
 const {root,check}=installedAssessment(t);
 const reporter=()=>check().features.find(item=>item.name==='Allure reporting');
 put(root,'playwright.config.ts',readFileSync(join(packageRoot,'examples/playwright.config.ts')));
 assert.equal(reporter().status,'unavailable');assert.match(reporter().detail,/AllureReport/);
 const literal="reporter: [['./src/utils/AllureReport.ts']]";
 for(const config of ['throw Error("independent config")','// '+literal+'\nexport default {};',
  'export default {reporter: custom};','export default {'+literal+', ...overrides};']){
  put(root,'playwright.config.ts',config);assert.equal(reporter().status,'ready',config);
 }
 put(root,'playwright.config.ts','// team settings\n'+readFileSync(join(packageRoot,'examples/playwright.config.ts'),'utf8'));
 assert.equal(reporter().status,'unavailable');
 mkdirSync(join(root,'src/utils/AllureReport.ts'),{recursive:true});
 assert.equal(reporter().status,'unavailable');assert.deepEqual(check().errors,[]);
 rmdirSync(join(root,'src/utils/AllureReport.ts'));
 const single="export default {reporter: './src/utils/AllureReport.ts'};";
 put(root,'playwright.config.ts',single);
 assert.equal(reporter().status,'unavailable');assert.deepEqual(check().errors,[]);
 assert.deepEqual(allureLinkTemplates(single),{state:'UNRESOLVED'});
 const copy=path=>put(root,path,readFileSync(join(packageRoot,'examples',path)));
 put(root,'src/utils/AllureReport.ts','export default class CustomReporter {}');assert.equal(reporter().status,'ready');
 copy('src/utils/AllureReport.ts');
 const required=['src/utils/Evidence.ts','src/utils/Logger.ts','src/config/reporting.ts'];
 for(const path of required)copy(path);
 assert.equal(reporter().status,'ready');
 for(const path of required){
  rmSync(join(root,path));const feature=reporter();assert.equal(feature.status,'unavailable');assert(feature.detail.includes(path));
  assert.deepEqual(check().errors,[]);copy(path);assert.equal(reporter().status,'ready');
 }
 put(root,'playwright.config.ts',readFileSync(join(packageRoot,'examples/playwright.config.ts')));
 assert.equal(reporter().status,'ready');

 rmSync(join(root,required[0]));assert.equal(reporter().status,'unavailable');
 for(const config of ['// '+literal+'\nexport default {};','export default {reporter: custom};']){
  put(root,'playwright.config.ts',config);assert.equal(reporter().status,'ready');
 }
});

test('installed assessment distinguishes runtime integrity from archive-backed skill coverage and edited instructions',t=>{
 const {root,installed,check:assess,entry,lock,manifest,save,file,dep,location}=installedAssessment(t);
 const check=()=>assess({reassess:true});
 const readiness=(prefix)=>check().features.find(item=>item.name.startsWith(prefix))?.status;
 const links=['.agents/skills/test-data','.claude/skills/test-data'];
 const register=paths=>put(root,'.harness/links.json',JSON.stringify({version:1,links:paths}));
 assert.deepEqual(check().errors,[]);assert.equal(readiness('skills'),'unavailable');
 register([]);assert.equal(readiness('skills'),'unavailable');
 for(const link of links)createSkillLink(join(installed,links[0]),join(root,link));
 register(links);assert.equal(readiness('skills'),'ready');
 put(root,'.harness/vendor/playwright-pom-harness-5.1.0.tgz','historical backup');
 for(const path of ['node_modules/playwright-pom-harness',...['','.cmd','.ps1'].map(ext=>'node_modules/.bin/pom-harness'+ext)]){
  if(path.includes('.bin'))put(root,path,'orphan');else mkdirSync(join(root,path));
  assert.match(check().errors.join(' '),/Mixed Harness/);
  assert.equal(planInstalled({projectRoot:root,packageRoot:installed}).status,'STOPPED');
  if(path.includes('.bin'))rmSync(join(root,path));else rmdirSync(join(root,path));
  assert.equal(check().health.status,'healthy');
 }
 const plugin='.claude-plugin/plugin.json',metadata=JSON.parse(readFileSync(join(packageRoot,plugin)));
 for(const change of [{name:'wrong'},{version:'0.0.0'},{skills:['./wrong/']}]){
  put(installed,plugin,JSON.stringify({...metadata,...change}));
  assert.equal(check().health.status,'broken');assert.equal(readiness('skills'),'unavailable');
 }
 put(installed,plugin,JSON.stringify(metadata));
 lock.packages['']={devDependencies:{...manifest.devDependencies,'playwright-pom-harness':'stale'}};save();
 assert.equal(check().health.status,'broken');lock.packages['']=manifest;save();
 put(installed,'.agents/skills/unexpected/SKILL.md','unexpected');
 assert.deepEqual(check().registration.unexpected,['unexpected']);assert.equal(readiness('skills'),'unavailable');
 rmSync(join(installed,'.agents/skills/unexpected/SKILL.md'));assert.equal(readiness('skills'),'ready');
 register(links.slice(1));assert.equal(readiness('skills'),'unavailable');
 rmSync(join(installed,links[0],'SKILL.md'));register([]);
 const result=check();assert.deepEqual(result.registration.missing,links);assert.equal(result.health.status,'healthy');
 put(root,'AGENTS.md','edited by team');assert.equal(readiness('managed instructions'),'unavailable');
 assert.equal(readFileSync(join(root,'AGENTS.md'),'utf8'),'edited by team');
 put(installed,dep+'/package.json',JSON.stringify({name:'synthetic-runtime',version:'2.0.0'}));
 lock.packages['node_modules/unrelated/'+dep]={version:'1.0.0'};save();
 assert.match(check().errors.join(' '),/synthetic-runtime/);
 entry.integrity='sha512-wrong';save();assert.equal(check().health.status,'broken');
 entry.integrity=integrity(file);entry.resolved='file:elsewhere.tgz';save();assert.equal(check().health.status,'broken');
 put(root,'package-lock.json','{secret sample');assert.doesNotMatch(JSON.stringify(check()),/secret sample/);
});

function upgradeReceipt(root,target){
 const roots=consumerRoots(root,packageRoot),name='itestflow-harness',version='3.1.0';
 const path='.harness/vendor/'+name+'-'+version+'.tgz',spec='file:'+path;
 const old=archive(join(root,path),{name,version},{'examples/src/utils/ApiActions.ts':'previous'});
 const manifest={devDependencies:{[name]:spec}};
 const lock={packages:{'':manifest,['node_modules/'+name]:{version,resolved:spec,integrity:integrity(old)}}};
 const journal=startJournal(roots,{previousPackage:name,previousVersion:version,newVersion:VERSION,prior:[{name,version,archive:path}]});
 journal.file('package.json',Buffer.from(JSON.stringify(manifest)));
 journal.file('package-lock.json',Buffer.from(JSON.stringify(lock)));
 journal.moved(path,old);
 const directory='.harness/state/setup/'+journal.run;
 const finish=status=>put(root,directory+'/result.json',JSON.stringify({status,journal:journal.run,version:VERSION,health:target}));
 return {roots,name,version,journal,directory,finish};
}

test('combined environment request waits for successful upgrade reassessment',t=>{
 const {root,installed,check,entry}=installedAssessment(t),env=join(root,'.env');
 upgradeReceipt(root,{version:VERSION,integrity:entry.integrity}).finish('DONE');
 put(root,'.harness/integrations.json',JSON.stringify({version:1,ado:{organizationUrl:'https://dev.azure.com/example-org',project:'Synthetic',credentialRef:'SYN_H229_PAT'}}));
 const combined=()=>check({reassess:true,addEnvKeys:true});
 const original=fs.readFileSync, changelog=join(installed,'CHANGELOG.md');
 t.mock.method(fs,'readFileSync',(file,...args)=>{
  if(file===changelog)throw Object.assign(new Error('Injected CHANGELOG read failure'),{code:'EACCES'});
  return original(file,...args);
 });
 try {
  syncBuiltinESMExports();
  const failed=combined();
  assert.equal(failed.health.status,'broken');assert.match(failed.errors[0],/Injected CHANGELOG/);
  assert.deepEqual(failed.envKeysAdded,[]);assert(!existsSync(env));
 } finally {t.mock.restoreAll();syncBuiltinESMExports();}
 assert.deepEqual(combined().envKeysAdded,['SYN_H229_PAT']);assert.deepEqual(combined().envKeysAdded,[]);
 assert.equal(readFileSync(env,'utf8'),'SYN_H229_PAT=\n');
});

test('reassessment binds successful upgrade to both archives, skips repairs and rejects missing, failed or restored evidence',t=>{
 const root=project(t),target={version:VERSION,integrity:'verified-current'};
 const {roots,name,version,journal,directory,finish}=upgradeReceipt(root,target);
 const previous=()=>history(root,target).previous;
 assert.equal(previous(),undefined);
 finish('FAILED');assert.equal(previous(),undefined);
 finish('DONE');assert.equal(previous().version,version);
 assert.equal(history(root,{...target,integrity:'other'}).previous,undefined);
 startJournal(roots,{previousPackage:name,previousVersion:VERSION,newVersion:VERSION});
 assert.equal(previous().version,version);
 // A committed rollback to this version can leave later, unrelated runs on disk.
 const later='.harness/state/setup/2999-01-01T00-00-00-000Z-';
 put(root,later+'aaaaaaa1/journal.json','{invalid');
 for(const [id,newVersion] of [['aaaaaaa2','99.0.0'],['aaaaaaa3',VERSION]]){
  const run=(later+id).split('/').pop();
  put(root,later+id+'/journal.json',JSON.stringify({version:1,run,newVersion,starter:true,entries:[{kind:'file',path:'src/utils/Logger.ts',existed:false}]}));
  put(root,later+id+'/result.json',JSON.stringify({status:'DONE',journal:run,version:newVersion,starter:['src/utils/Logger.ts'],health:{integrity:'unrelated'}}));
 }
 assert.equal(previous().version,version);assert.deepEqual(history(root,target).seeded,[]);
 const before=readFileSync(join(root,directory,'journal.json'),'utf8');
 assert(history(root,target).values.has('src/utils/ApiActions.ts'));
 assert.equal(readFileSync(join(root,directory,'journal.json'),'utf8'),before);
 journal.set({restored:true});assert.equal(previous(),undefined);
 journal.set({restored:false});writeFileSync(journal.blob(journal.record.entries[2]),'unrelated');
 assert.equal(previous(),undefined);
});

// A 3.0.x redirect that legacy projects kept in .claude/skills; its digest is a recognized released file.
const legacyRedirect='---\nname: test-data\ndescription: Compatibility entrypoint for test-data; use the canonical skill.\n---\n\n# test-data — compatibility reference\n\nRead [the canonical content](../../../.agents/skills/test-data/SKILL.md) and its linked references.\nNo separate rules or mutable project state are maintained here.\n';
function installShim(root,name,status='ready'){
 const bin=name==='itestflow-harness'?name:'pom-harness',cli=join(root,'node_modules',name,'scripts/cli.mjs');
 const shim=join(root,'node_modules/.bin',bin+(process.platform==='win32'?'.cmd':''));
 put(root,'node_modules/'+name+'/scripts/cli.mjs',"#!/usr/bin/env node\nconsole.log(JSON.stringify({errors:[],features:[{name:'skills',status:'"+status+"'}]}))");
 chmodSync(cli,0o755);mkdirSync(dirname(shim),{recursive:true});
 if(process.platform==='win32')writeFileSync(shim,'@echo off\r\n@set "dp0=%~dp0"\r\n@node "%dp0%\\..\\'+name+'\\scripts\\cli.mjs" %*\r\n');
 else if(!existsSync(shim))symlinkSync(cli,shim);
}
const npmStub=(root,status=0)=>{
 const calls=[],scriptRuns=[],npm=args=>{
  calls.push(args);const exit=Array.isArray(status)?status[calls.length-1]??0:status;
  if(exit)return {status:exit,output:'npm ERR! synthetic failure'};
  const manifest=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
  if(args[0]==='install'){
   const spec=args.find(value=>value.startsWith('file:'));assert(spec,'The offline install needs an archive.');
   const packaged=archiveManifest(join(root,spec.slice(5)));
   manifest.devDependencies={...manifest.devDependencies,[packaged.name]:spec};
   for(const item of args.slice(args.indexOf(spec)+1)){const at=item.lastIndexOf('@');assert(at>0);manifest.devDependencies[item.slice(0,at)]=item.slice(at+1);}
   const lock=existsSync(join(root,'package-lock.json'))?JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')):{};
   lock.lockfileVersion=3;lock.packages={...lock.packages,'':{...lock.packages?.[''],name:manifest.name,devDependencies:manifest.devDependencies},
    'node_modules/itestflow-harness':{version:packaged.version,resolved:spec,integrity:integrity(join(root,spec.slice(5)))}};
   put(root,'package.json',JSON.stringify(manifest,null,2)+'\n');put(root,'package-lock.json',JSON.stringify(lock,null,2)+'\n');
  }else if(args[0]==='ci'){
   assert(existsSync(join(root,'package-lock.json')),'npm ci requires a lockfile.');
   const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')),entry=lock.packages?.['node_modules/itestflow-harness'];
   if(entry){
    assert.equal(manifest.devDependencies?.['itestflow-harness'],entry.resolved);
    const file=join(root,entry.resolved.slice(5)),packaged=archiveManifest(file);
    assert.equal(packaged.version,entry.version);assert.equal(integrity(file),entry.integrity);
    put(root,'node_modules/itestflow-harness/package.json',JSON.stringify(packaged));
    installShim(root,'itestflow-harness');
   }
  }
  if(!args.includes('--ignore-scripts'))scriptRuns.push({command:args[0],scripts:manifest.scripts});
  return {status:0,output:''};
 };npm.calls=calls;npm.scriptRuns=scriptRuns;return npm;
};
const handoff=({projectRoot,run,starter,download,checksum,warnings,kept})=>configureInstalled({projectRoot,run,skipBrowsers:true,starter,download,carried:{checksum,warnings,kept},packageRoot});
const setup=(root,options={})=>setupFromArchive({projectRoot:root,npm:npmStub(root),handoff,packageRoot,...options});

test('numbered release includes the coordinated actions once without changing production version', t => {
 const root = project(t), changelog = readFileSync(join(packageRoot,'CHANGELOG.md'),'utf8');
 const file = join(root,'CHANGELOG.md');
 writeFileSync(file,changelog.replace('## Unreleased','## 6.0.0'));
 const actions = upgradeActions('5.1.0','6.0.0',file);
 for (const issue of [212,223,213,214,221]) assert.equal(actions.filter(line=>line.includes('#'+issue)).length,1);
 for(const label of ['Required','Recommended','Optional']) assert(actions.some(line=>line.includes('**'+label+'**')));
 assert(!actions.some(line=>line.includes('**Automatic**')));
 assert.match(actions.join(' '),/clickUntilRevealed.*ensureExpanded/);
 assert.deepEqual(upgradeActions('6.0.0','6.0.0',file),[]);
});

function installedFixture(root){
 const installed=join(root,'node_modules/itestflow-harness');
 for(const file of ['VERSION','scripts/managed-digests.json','scripts/legacy-skill-hashes.json','scripts/redirect-skill-hashes.json','CHANGELOG.md'])
  put(installed,file,readFileSync(join(packageRoot,file)));
 cpSync(join(packageRoot,'.agents/skills'),join(installed,'.agents/skills'),{recursive:true});
 for(const file of ['resources/Queries/README.md','resources/apisCollections/README.md'])put(installed,file,readFileSync(join(packageRoot,file)));
 return installed;
}

test('legacy ownership, mixed install, recognized hook boundaries and protected consumer files', t => {
 const root=project(t), legacy='playwright-pom-harness', active='itestflow-harness';
 const devDependencies={'@playwright/test':'1.63.0'}, packages={'':{devDependencies}};
 const hook=POSTINSTALL.replace(active,legacy), scripts={postinstall:'node first.js && '+hook+' && node last.js',team:'node team.js'};
 for(const name of [legacy,active]){
  const version=name===legacy?'5.1.0':'4.8.0', path='.harness/vendor/'+name+'-'+version+'.tgz';
  const file=archive(join(root,path),{name,version});
  devDependencies[name]='file:'+path;
  packages['node_modules/'+name]={version,integrity:integrity(file),resolved:devDependencies[name]};
 }
 const save=()=>{put(root,'package.json',JSON.stringify({name:'custom',scripts,devDependencies}));put(root,'package-lock.json',JSON.stringify({lockfileVersion:3,packages}));};
 save(); archive(join(root,archiveName));
 const lock=packages['node_modules/'+legacy], value=lock.integrity;
 lock.integrity='wrong';save();assert.equal(setup(root,{dryRun:true}).status,'STOPPED');
 lock.integrity=value;const original=scripts.postinstall;
 scripts.postinstall='echo '+hook;save();assert.equal(setup(root).status,'STOPPED');
 scripts.postinstall=original;save();
 scripts.postinstall='node first.js';save();assert.equal(setup(root,{dryRun:true}).status,'STOPPED');
 scripts.postinstall=original.replace(legacy,active);save();
 const mixed={projectRoot:root,packageRoot:installedFixture(root),skipBrowsers:true};
 for(const result of [planInstalled(mixed),configureInstalled(mixed)]) {
  assert.equal(result.status,'STOPPED');assert.match(result.stops[0],/verified target archive/);
 }
 assert.equal(setup(root,{dryRun:true}).previousPackage,active);
 scripts.postinstall=original;save();
 const skill='element-locators',source=join(root,'node_modules',legacy,'.agents/skills',skill);
 put(root,'node_modules/'+legacy+'/package.json',JSON.stringify({name:legacy,version:'5.1.0'}));
 put(source,'SKILL.md','legacy');
 const links=['.agents/skills/'+skill,'.claude/skills/'+skill];
 put(root,'.harness/links.json',JSON.stringify({version:1,links}));
 for(const rel of links)createSkillLink(source,join(root,rel));
 scripts.postinstall=original.replace(legacy,active);save();
 assert.equal(setup(root,{dryRun:true}).status,'STOPPED','mixed hook and verified link ownership disagree');
 scripts.postinstall=original;save();
 const plan=setup(root,{dryRun:true});
 assert.equal(plan.status,'PLANNED');assert.equal(plan.previousPackage,legacy);assert.equal(plan.previousVersion,'5.1.0');
 put(root,'.harness/vendor/itestflow-harness-foreign.tgz','team');
 const installer=npmStub(root);
 const result=setup(root,{npm:args=>{
  const response=installer(args);
  if(args[0]==='ci'){
   assert.equal(installer.scriptRuns[0].scripts.postinstall,original.replace(legacy,active));
   const installed=installedFixture(root);
   assert.deepEqual(restoreLinks(root,installed,true).restored,links);
   for(const rel of links)assert.equal(realpathSync(join(root,rel)),join(installed,'.agents/skills',skill));
  }
  return response;
 },handoff:({run})=>configureInstalled({projectRoot:root,run,packageRoot:join(root,'node_modules',active),skipBrowsers:true})});
 assert.equal(result.status,'DONE',JSON.stringify(result.stops));
 assert.deepEqual(result.links,plan.links);
 assert.deepEqual(result.migration,plan.migration);
 const updated=JSON.parse(readFileSync(join(root,'package.json')));
 assert.deepEqual(updated.scripts,{...scripts,postinstall:original.replace(legacy,active)});
 assert(!updated.devDependencies[legacy]);assert.equal(updated.devDependencies['@playwright/test'],'1.63.0');
 assert(existsSync(join(root,devDependencies[legacy].slice(5))));
 assert.equal(readFileSync(join(root,'.harness/vendor/itestflow-harness-foreign.tgz'),'utf8'),'team');
 const stub=npmStub(root);
 const restore=()=>restoreLastRun(root,{packageRoot,npm:args=>{
  const response=stub(args);
  put(root,'node_modules/'+legacy+'/package.json',JSON.stringify({name:legacy,version:'5.1.0'}));
  installShim(root,legacy);
  put(root,'node_modules/'+active+'/scripts/cli.mjs','process.exit(1)');
  return response;
 }});
 const restored=restore();assert.equal(restored.status,'RESTORED',JSON.stringify(restored.stops));
 for(const rel of links)assert.equal(realpathSync(join(root,rel)),realpathSync(source));
 assert.equal(JSON.parse(readFileSync(join(root,'package.json'))).scripts.postinstall,original);
 const interrupted=setup(root,{handoff:({run})=>({status:'FAILED',run})});
 assert.equal(interrupted.status,'FAILED');
 assert.equal(planInstalled({projectRoot:root,packageRoot}).status,'STOPPED');
 const repair=configureInstalled({projectRoot:root,packageRoot,skipBrowsers:true});
 assert.equal(repair.status,'STOPPED');assert.match(repair.stops.join(' '),/setup --restore/);
 assert.equal(setup(root,{dryRun:true}).status,'STOPPED');
 const resumed=restore();assert.equal(resumed.journal,interrupted.run);assert.equal(resumed.status,'RESTORED');

});

function catalogSkillNames(){
 return readdirSync(join(packageRoot,'.agents/skills')).filter(n=>existsSync(join(packageRoot,'.agents/skills',n,'SKILL.md')));
}
function assertCurrentSkillLinks(links){
 const expected=['.agents','.claude'].flatMap(host=>catalogSkillNames().map(name=>host+'/skills/'+name));
 assert.deepEqual([...links].sort(),expected.sort());
}
function catalogArchive(root){
 return archive(join(root,archiveName),undefined,Object.fromEntries(catalogSkillNames().map(n=>['.agents/skills/'+n+'/SKILL.md',n])));
}

test('archive catalog missing from the verified repeat archive stops before npm or journal writes',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const runs=join(root,'.harness/state/setup'),before=readdirSync(runs),npm=npmStub(root);
 const result=setup(root,{archive:join(root,'.harness/vendor',archiveName),npm});
 assert.equal(result.status,'STOPPED');assert.match(result.stops[0],/catalog/);
 assert.deepEqual(npm.calls,[]);assert.deepEqual(readdirSync(runs),before);
});

for(const mode of ['clean partial','clean absent','clean complete','incomplete skill'])
test('archive catalog restores required coverage: '+mode,t=>{
 const root=project(t);catalogArchive(root);assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root),file=join(root,'.harness/links.json'),record=JSON.parse(readFileSync(file));
 const rel=(mode==='incomplete skill'?'.claude':'.agents')+'/skills/test-data';
 unlinkHarness(root,packageRoot);
 if(mode==='incomplete skill'){
  restoreLinks(root,installed);removeSkillLink(join(root,rel));rmSync(join(installed,'.agents/skills/test-data/SKILL.md'));
 }else rmSync(join(root,'node_modules'),{recursive:true});
 if(mode==='clean absent')rmSync(file);
 else{
  record.team='retain';if(mode!=='clean complete')record.links=record.links.filter(path=>path!==rel);
  writeFileSync(file,JSON.stringify(record));
 }
 const options={archive:join(root,'.harness/vendor',archiveName),handoff:({run})=>configureInstalled({projectRoot:root,packageRoot:installedFixture(root),run,skipBrowsers:true})};
 assert.equal(setup(root,{...options,dryRun:true}).status,'PLANNED');
 const result=setup(root,options);assert.equal(result.status,'DONE',JSON.stringify(result.stops));
 assertCurrentSkillLinks(JSON.parse(readFileSync(file)).links);
 const restore=()=>restoreLastRun(root,{packageRoot:installed,npm:args=>{
  const response=npmStub(root)(args);if(existsSync(file))restoreLinks(root,installed);return response;
 }});
 const restored=restore();assert.equal(restored.status,'RESTORED',JSON.stringify(restored.stops));
 const after=JSON.parse(readFileSync(file));assertCurrentSkillLinks(after.links);
 if(mode!=='clean absent')assert.equal(after.team,'retain');
 for(const path of after.links)assert.equal(realpathSync(join(root,path)),join(installed,'.agents/skills',path.split('/').pop()));
 assert.equal(restore().status,'STOPPED');
});

for(const [dir,phase] of [['.agents','install'],['.claude','ci']])
test('archive catalog survives interrupted npm '+phase+' before registration adoption',t=>{
 const root=project(t);catalogArchive(root);assert.equal(setup(root).status,'DONE');
 const file=join(root,'.harness/links.json'),record=JSON.parse(readFileSync(file));
 unlinkHarness(root,packageRoot);rmSync(join(root,'node_modules'),{recursive:true});
 record.team='retain';record.links=record.links.filter(path=>path!==dir+'/skills/test-data');
 const original=phase==='install'?null:JSON.stringify(record);
 if(original)writeFileSync(file,original);else rmSync(file);
 const archive=join(root,'.harness/vendor',archiveName),npm=npmStub(root);
 assert.throws(()=>setup(root,{archive,npm:args=>{
  if(args[0]===phase)throw Error('interrupt');
  return npm(args);
 }}),/interrupt/);
 assert.equal(setup(root,{archive,dryRun:true}).status,'STOPPED');
 const restore=()=>restoreLastRun(root,{packageRoot,npm:args=>{
  const response=npm(args),installed=installedFixture(root);
  if(existsSync(file))restoreLinks(root,installed);
  return response;
 }});
 writeFileSync(file,'{"team":"later edit"}');
 const blocked=restore();assert.equal(blocked.status,'FAILED');assert.match(blocked.stops[0],/links\.json/);
 assert.equal(readFileSync(file,'utf8'),'{"team":"later edit"}');
 assert.equal(existsSync(join(root,'node_modules')),false);
 if(original)writeFileSync(file,original);else rmSync(file);
 const restored=restore();assert.equal(restored.journal,blocked.journal);assert.equal(restored.status,'RESTORED',JSON.stringify(restored.stops));
 const after=JSON.parse(readFileSync(file));assertCurrentSkillLinks(after.links);
 if(original)assert.equal(after.team,'retain');
 for(const path of after.links)assert.equal(realpathSync(join(root,path)),join(root,'node_modules/itestflow-harness/.agents/skills',path.split('/').pop()));
 assert.equal(restore().status,'STOPPED');
 assert.equal(setup(root,{archive,dryRun:true}).status,'PLANNED');
});

test('archive catalog protects registration edits made by a successful npm hook',t=>{
 const root=project(t);catalogArchive(root);assert.equal(setup(root).status,'DONE');
 const file=join(root,'.harness/links.json'),record=JSON.parse(readFileSync(file)),stub=npmStub(root);
 record.links.pop();writeFileSync(file,JSON.stringify(record));
 const edit=JSON.stringify({...record,team:'later edit'});
 const result=setup(root,{archive:join(root,'.harness/vendor',archiveName),npm:args=>{
  const response=stub(args);if(args[0]==='ci')writeFileSync(file,edit);return response;
 }});
 assert.equal(result.status,'FAILED');assert.match(result.stops[0],/links\.json/);
 assert.equal(readFileSync(file,'utf8'),edit);
});

for(const repeat of [false,true])
for(const [mode,dir] of [['absent','.agents'],['partial','.agents'],['missing','.agents'],['missing','.claude']])
test('registration repair survives restore and retry: '+(repeat?'archive ':'installed ')+mode+' '+dir,t=>{
 const root=project(t);catalogArchive(root);assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root);unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const file=join(root,'.harness/links.json'),record=JSON.parse(readFileSync(file)),rel=dir+'/skills/test-data';
 if(mode==='absent')rmSync(file);
 else {
  record.team='retain';record.links=record.links.filter(link=>link!==rel);writeFileSync(file,JSON.stringify(record));
  if(mode==='missing')removeSkillLink(join(root,rel));
 }
 const repair=({run}={})=>configureInstalled({projectRoot:root,packageRoot:installed,run,skipBrowsers:true});
 const result=repeat?setup(root,{archive:join(root,'.harness/vendor',archiveName),handoff:repair}):repair();
 assert.equal(result.status,'DONE',JSON.stringify(result.stops));
 const repaired=readFileSync(file),restore=()=>restoreLastRun(root,{packageRoot:installed,npm:npmStub(root)});
 assertCurrentSkillLinks(JSON.parse(repaired).links);
 if(mode!=='absent')assert.equal(JSON.parse(repaired).team,'retain');
 writeFileSync(file,Buffer.concat([repaired,Buffer.from(' ')]));
 assert.equal(restore().status,'FAILED');assert.equal(readFileSync(file,'utf8'),repaired.toString()+' ');
 assert(existsSync(join(root,'.harness/state/setup',result.journal,'journal.json')));
 writeFileSync(file,repaired);
 let restored;
 if(repeat&&mode==='missing'){
  // A failed npm ci can leave node_modules incomplete until the next retry.
  const skill=join(installed,'.agents/skills/test-data/SKILL.md'),bytes=readFileSync(skill);
  const failed=restoreLastRun(root,{packageRoot:installed,npm:()=>{rmSync(skill);return {status:1};}});
  assert.equal(failed.status,'FAILED');assert.match(failed.stops[0],/npm ci/);
  assertCurrentSkillLinks(JSON.parse(readFileSync(file)).links);
  restored=restoreLastRun(root,{packageRoot:installed,npm:args=>{writeFileSync(skill,bytes);return npmStub(root)(args);}});
 }else restored=restore();
 assert.equal(restored.status,'RESTORED',JSON.stringify(restored.stops));
 const after=JSON.parse(readFileSync(file));assertCurrentSkillLinks(after.links);
 if(mode!=='absent')assert.equal(after.team,'retain');
 for(const path of after.links)assert.equal(realpathSync(join(root,path)),join(installed,'.agents/skills',path.split('/').pop()));
 assert.equal(restore().status,'STOPPED');
});

test('interrupted registration repair retains recovery through a failed readiness check',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root),name='itestflow-harness';
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const file=join(root,'.harness/links.json'),records=JSON.parse(readFileSync(file)),rel='.claude/skills/test-data';
 records.links=records.links.filter(path=>path!==rel);writeFileSync(file,JSON.stringify(records));
 removeSkillLink(join(root,rel));
 const prior=[{name,version:VERSION,archive:'.harness/vendor/'+archiveName,skills:['test-data']}];
 const journal=startJournal(consumerRoots(root,installed),{previousPackage:name,previousVersion:VERSION,newVersion:VERSION,prior});
 assert.throws(()=>adoptProject({projectRoot:root,installedRoot:installed,journal:{...journal,link(...args){
  journal.link(...args);throw Error('interrupted');
 }}}),/interrupted/);
 const shim=join(root,'node_modules/.bin/itestflow-harness'+(process.platform==='win32'?'.cmd':''));
 rmSync(shim);
 assert.equal(restoreLastRun(root,{packageRoot:installed}).status,'FAILED');
 assertCurrentSkillLinks(JSON.parse(readFileSync(file)).links);
 assert.equal(realpathSync(join(root,rel)),join(installed,'.agents/skills/test-data'));
 installShim(root,name);
 assert.equal(restoreLastRun(root,{packageRoot:installed}).status,'RESTORED');
});

test('a stopped repair before link capture keeps the registration usable for retry',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root),name='itestflow-harness';
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const file=join(root,'.harness/links.json'),records=JSON.parse(readFileSync(file)),rel='.agents/skills/test-data';
 records.links=records.links.filter(path=>path!==rel);writeFileSync(file,JSON.stringify(records));
 removeSkillLink(join(root,rel));
 const prior=[{name,version:VERSION,archive:'.harness/vendor/'+archiveName,skills:['test-data']}];
 const journal=startJournal(consumerRoots(root,installed),{previousPackage:name,previousVersion:VERSION,newVersion:VERSION,prior});
 assert.throws(()=>adoptProject({projectRoot:root,installedRoot:installed,journal:{...journal,link(){throw Error('before capture');}}}),/before capture/);
 const failed=restoreLastRun(root,{packageRoot:installed});assert.equal(failed.status,'FAILED');
 assert.match(failed.stops.join(' '),/npm ci/);
 assertCurrentSkillLinks(JSON.parse(readFileSync(file)).links);
 assert(restoreLinks(root,installed).restored.includes(rel));
 assert.equal(restoreLastRun(root,{packageRoot:installed}).status,'RESTORED');
});

test('restore retains required repairs for both discovery roots',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root);
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const links=['.agents','.claude'].map(dir=>join(root,dir,'skills/test-data'));
 for(const path of links)removeSkillLink(path);
 const config={projectRoot:root,packageRoot:installed,skipBrowsers:true};
 assert.equal(configureInstalled(config).status,'DONE');
 const result=restoreLastRun(root,{packageRoot:installed});
 assert.equal(result.status,'RESTORED',JSON.stringify(result.stops));
 for(const path of links)assert.equal(discoveryEntry(path).target,join(installed,'.agents/skills/test-data'));
});

for(const moved of (process.platform==='win32'?[false,true]:[false]))test('stale registered repair restores usable links, moved='+moved,t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root);
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const paths=['.agents','.claude'].map(dir=>join(root,dir,'skills/test-data'));
 const old=join(root,moved?'former':'','node_modules',moved?'itestflow-harness':'playwright-pom-harness','.agents/skills/test-data');
 for(const path of paths){removeSkillLink(path);createSkillLink(old,path);}
 const record=join(root,'.harness/links.json');
 const original=JSON.stringify(JSON.parse(readFileSync(record)));
 if(moved)writeFileSync(record,original); // Reformatting journals the previous registration.
 const config={projectRoot:root,packageRoot:installed,skipBrowsers:true};
 assert.equal(configureInstalled(config).status,'DONE');
 const foreign=join(root,'team');put(root,'team/notes','mine');
 removeSkillLink(paths[0]);createSkillLink(foreign,paths[0]);
 assert.equal(restoreLastRun(root,{packageRoot:installed}).status,'FAILED');
 assert.equal(discoveryEntry(paths[0]).target,foreign);
 removeSkillLink(paths[0]);createSkillLink(join(installed,'.agents/skills/test-data'),paths[0]);
 const result=restoreLastRun(root,{packageRoot:installed});
 assert.equal(result.status,'RESTORED',JSON.stringify(result.stops));
 for(const path of paths)assert.equal(discoveryEntry(path).target,join(installed,'.agents/skills/test-data'));
 if(moved)assert.equal(readFileSync(record,'utf8'),original);
 assert.equal(readFileSync(join(foreign,'notes'),'utf8'),'mine');
});

for(const scenario of ['live previous installation','interrupted link replacement'])test('restore after repair of '+scenario,t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root),name='itestflow-harness';
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const path=join(root,'.agents/skills/test-data'),canonical=join(installed,'.agents/skills/test-data');
 removeSkillLink(path);
 if(scenario==='live previous installation'){
  const other=project(t);archive(join(other,archiveName));assert.equal(setup(other).status,'DONE');
  const live=join(installedFixture(other),'.agents/skills/test-data');
  createSkillLink(live,path);
  assert.equal(configureInstalled({projectRoot:root,packageRoot:installed,skipBrowsers:true}).status,'DONE');
  assert.equal(discoveryEntry(path).target,canonical);
 }else{
  const old=join(root,'node_modules/playwright-pom-harness/.agents/skills/test-data');
  createSkillLink(old,path);
  const prior=[{name,version:VERSION,archive:'.harness/vendor/'+archiveName,skills:['test-data']}];
  const journal=startJournal(consumerRoots(root,installed),{previousPackage:name,previousVersion:VERSION,newVersion:VERSION,prior});
  assert.throws(()=>adoptProject({projectRoot:root,installedRoot:installed,journal:{...journal,link(...args){
   journal.link(...args);throw Error('interrupted after capture');
  }}}),/interrupted after capture/);
  assert.equal(discoveryEntry(path).target,old);
 }
 const result=restoreLastRun(root,{packageRoot:installed});
 assert.equal(result.status,'RESTORED',JSON.stringify(result.stops));
 assert.equal(discoveryEntry(path).target,canonical);
});

test('preview lists a tracking exception and adoption in the same file once',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 assert.equal(spawnSync('git',['init','-q'],{cwd:root}).status,0);
 put(root,'.gitignore','*.tgz\n');
 const preview=planInstalled({projectRoot:root,packageRoot});
 assert.equal(preview.changes.filter(path=>path==='.gitignore').length,1);
 assert.equal(readFileSync(join(root,'.gitignore'),'utf8'),'*.tgz\n');
});

test('repair rollback requires the active package bin and every applicable skill even with a ready check',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const installed=installedFixture(root);
 unlinkHarness(root,packageRoot);restoreLinks(root,installed);
 const repair=configureInstalled({projectRoot:root,packageRoot:installed,skipBrowsers:true});
 assert.equal(repair.status,'DONE',JSON.stringify(repair.stops));
 const bin=join(root,'node_modules/.bin/itestflow-harness'+(process.platform==='win32'?'.cmd':''));
 const restore=()=>restoreLastRun(root,{packageRoot:installed});
 rmSync(bin);assert.equal(restore().status,'FAILED');writeFileSync(bin,'fixture');
 assert.equal(restore().status,'FAILED');rmSync(bin);installShim(root,'itestflow-harness');
 if(process.platform==='win32')writeFileSync(bin,'@exit /b 1\r\n'+readFileSync(bin,'utf8'));
 else chmodSync(bin,0o644);
 assert.equal(restore().status,'FAILED');installShim(root,'itestflow-harness');
 const path=join(root,'.harness/links.json'),original=readFileSync(path),record=JSON.parse(original);
 record.links.pop();writeFileSync(path,JSON.stringify(record));
 assert.equal(restore().status,'FAILED');writeFileSync(path,original);
 const link=join(root,record.links[0]);rmSync(link,{recursive:true});
 assert.equal(restore().status,'FAILED');restoreLinks(root,installed);
 assert.equal(restore().status,'RESTORED');
});

for(const point of ['before removal','after copy'])test('interrupted folder recovery '+point+' requires exact original contents',t=>{
 const root=project(t),rel='.claude/skills/test-data',dir=join(root,rel),journal=startJournal(consumerRoots(root,packageRoot));
 put(dir,'references/team.md','saved\r\n');mkdirSync(join(dir,'empty'));
 journal.folder(rel,dir);
 if(point==='after copy'){
  rmSync(dir,{recursive:true});
  cpSync(join(root,'.harness/state/setup',journal.run,'blobs','0'),dir,{recursive:true});
 }
 const restore=()=>restoreLastRun(root,{packageRoot});
 put(dir,'references/team.md','later edit');assert.equal(restore().status,'FAILED');
 assert.equal(readFileSync(join(dir,'references/team.md'),'utf8'),'later edit');
 put(dir,'references/team.md','saved\r\n');rmSync(join(dir,'empty'),{recursive:true});
 assert.equal(restore().status,'FAILED');mkdirSync(join(dir,'empty'));
 assert.equal(restore().status,'RESTORED');assert.equal(readFileSync(join(dir,'references/team.md'),'utf8'),'saved\r\n');
});

test('a recorded path cannot authorize repair or unlink of a foreign dangling link',t=>{
 const root=project(t),rel='.agents/skills/test-data',path=join(root,rel),installed=installedFixture(root);
 put(installed,'package.json',JSON.stringify({name:'itestflow-harness',version:VERSION}));
 adoptProject({projectRoot:root,installedRoot:installed});
 removeSkillLink(path);
 const foreign=join(root,'team/.agents/skills/test-data');
 mkdirSync(foreign,{recursive:true});createSkillLink(foreign,path);rmSync(foreign,{recursive:true});
 assert.throws(()=>adoptProject({projectRoot:root,installedRoot:installed}),/review or remove/);
 assert(restoreLinks(root,installed).problems.includes(rel));
 assert(unlinkHarness(root,installed).kept.includes(rel));
 assert.equal(discoveryEntry(path).target,foreign);mkdirSync(foreign);removeSkillLink(path);
 const legacy=join(root,'node_modules/playwright-pom-harness/.agents/skills/test-data');
 mkdirSync(legacy,{recursive:true});createSkillLink(legacy,path);rmSync(legacy,{recursive:true});
 assert(restoreLinks(root,installed).restored.includes(rel));
 assert.equal(realpathSync(path),join(installed,rel));
});

test('setup preflights linked attributes and starter destinations before npm or managed writes',t=>{
 for(const file of ['.gitattributes','src/utils']){
  const root=project(t),outside=project(t),npm=npmStub(root);archive(join(root,archiveName));
  put(outside,'team','keep');
  if(file==='.gitattributes')symlinkSync(join(outside,'team'),join(root,file),'file');
  else createSkillLink(outside,join(root,file));
  for(const dryRun of [true,false]){
   const result=setup(root,{npm,dryRun});assert.equal(result.status,'STOPPED');
   assert(result.stops.some(message=>message.includes(file)),JSON.stringify(result.stops));
  }
  assert.equal(configureInstalled({projectRoot:root,packageRoot,starter:true,skipBrowsers:true}).status,'STOPPED');
  assert.deepEqual(npm.calls,[]);assert(!existsSync(join(root,'.harness')));assert(!existsSync(join(root,'package.json')));
  assert.deepEqual(readdirSync(outside),['team']);assert.equal(readFileSync(join(outside,'team'),'utf8'),'keep');
 }
});

test('restore stops before a v3.1.0 hook can replace a preserved foreign retired junction',t=>{
 const root=project(t),name='playwright-pom-harness',version='3.1.0',path='.harness/vendor/'+name+'-'+version+'.tgz';
 const old=archive(join(root,path),{name,version}),spec='file:'+path;
 put(root,'package.json',JSON.stringify({scripts:{postinstall:POSTINSTALL.replace('itestflow-harness',name)},devDependencies:{[name]:spec}}));
 put(root,'package-lock.json',JSON.stringify({packages:{['node_modules/'+name]:{version,resolved:spec,integrity:integrity(old)}}}));
 const links=['.agents/skills/automate-suite','.claude/skills/automate-suite'],source=join(root,'node_modules',name,links[0]);
 put(root,'node_modules/'+name+'/package.json',JSON.stringify({name,version}));put(source,'SKILL.md','old');
 put(root,'.harness/links.json',JSON.stringify({version:1,links}));
 const foreign=join(root,'team/automate-suite'),link=join(root,links[0]);
 mkdirSync(foreign,{recursive:true});createSkillLink(foreign,link);rmSync(foreign,{recursive:true});
 createSkillLink(source,join(root,links[1]));
 archive(join(root,archiveName));const applied=setup(root);assert.equal(applied.status,'DONE',JSON.stringify(applied.stops));
 assert.equal(discoveryEntry(link).target,foreign);
 let calls=0;
 const npm=()=>{
  calls++;installShim(root,name);
  // The released hook replaces every recorded dangling link.
  for(const rel of links){
   const target=join(root,rel),entry=discoveryEntry(target);
   if(entry.kind==='link'&&!entry.live)removeSkillLink(target);
   if(!existsSync(target))createSkillLink(source,target);
  }
  return {status:0};
 };
 const failed=restoreLastRun(root,{packageRoot,npm});
 assert.equal(failed.status,'FAILED');assert(failed.stops[0].includes(links[0]),failed.stops[0]);
 assert.equal(calls,0);assert.equal(discoveryEntry(link).target,foreign);
 assert(existsSync(join(root,'.harness/state/setup',applied.journal,'journal.json')));
 mkdirSync(foreign);removeSkillLink(link);createSkillLink(source,link);
 const retry=restoreLastRun(root,{packageRoot,npm});assert.equal(retry.status,'RESTORED',JSON.stringify(retry.stops));
 assert.equal(calls,1);for(const rel of links)assert.equal(realpathSync(join(root,rel)),realpathSync(source));
});

test('restore never falls through to an older run and preserves the first installation',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const result=configureInstalled({projectRoot:root,packageRoot,skipBrowsers:true});
 assert.equal(result.status,'DONE');
 assert.equal(restoreLastRun(root,{packageRoot}).status,'RESTORED');
 assert.equal(restoreLastRun(root,{packageRoot}).status,'STOPPED');
 assert(existsSync(join(root,'package.json')));
});

test('interrupted adoption accepts its expected write but refuses a later edit',t=>{
 const root=project(t),journal=startJournal(consumerRoots(root,packageRoot));
 let path,bytes;
 assert.throws(()=>adoptProject({projectRoot:root,installedRoot:packageRoot,journal:{...journal,checkpoint(file){
  path=join(root,file);bytes=readFileSync(path);throw Error('interrupted');
 }}}),/interrupted/);
 writeFileSync(path,'later edit');
 assert.equal(restoreLastRun(root,{packageRoot}).status,'FAILED');
 writeFileSync(path,bytes);
 assert.equal(restoreLastRun(root,{packageRoot}).status,'RESTORED');
});

test('interrupted npm with unknown bytes requires explicit reconciliation',t=>{
 const root=project(t);archive(join(root,archiveName));
 assert.throws(()=>setup(root,{npm:()=>{put(root,'package.json','unknown');throw Error('interrupt');}}),/interrupt/);
 const result=restoreLastRun(root,{packageRoot});
 assert.equal(result.status,'FAILED');assert.match(result.recovery.join(' '),/journal blobs/);
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),'unknown');
});

test('Claude hook migration notes expose paths only and keep configured hooks intact',t=>{
 const root=project(t),paths=['.claude/settings.json','.claude/settings.local.json'];
 const text=JSON.stringify({hooks:{PreToolUse:[{command:'node node_modules/playwright-pom-harness/scripts/guard.mjs PRIVATE_SENTINEL'}]}});
 for(const file of paths)put(root,file,text);
 archive(join(root,archiveName));const preview=setup(root,{dryRun:true}),result=setup(root);
 for(const file of paths){
  assert(preview.reports.some(note=>note.includes(file)));assert(result.reports.some(note=>note.includes(file)));
  assert.equal(readFileSync(join(root,file),'utf8'),text);
 }
 assert(!JSON.stringify([preview,result]).includes('PRIVATE_SENTINEL'));
});

test('restore protects later edits and retains evidence across npm failure and retry', t => {
 const root=project(t), manifest='{"name":"app","devDependencies":{"@playwright/test":"1.63.0"}}';
 put(root,'package.json',manifest);put(root,'package-lock.json','{"lockfileVersion":3,"packages":{}}');
 archive(join(root,archiveName));const result=setup(root);
 const file=join(root,'AGENTS.md'),before=readFileSync(file,'utf8'),evidence=join(root,'.harness/state/setup',result.journal,'journal.json');
 const restore=npm=>restoreLastRun(root,{npm,packageRoot});
 writeFileSync(file,before+'later');const failed=npmStub(root,1);
 assert.equal(restore(failed).status,'FAILED');assert.deepEqual(failed.calls,[]);assert(existsSync(evidence));
 assert.equal(readFileSync(file,'utf8'),before+'later');writeFileSync(file,before);
 const incomplete=restore(failed);assert.equal(incomplete.status,'FAILED');assert.match(incomplete.stops[0],/npm ci/);assert(existsSync(evidence));
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);
 assert.equal(restore(npmStub(root)).status,'RESTORED');assert(!existsSync(evidence));
});

test('failed npm ci leaves no dangling prior junction and restore retries only after the source returns',t=>{
 const root=project(t),old=project(t),source=join(old,'.agents/skills/test-data'),link=join(root,'.agents/skills/test-data');
 put(old,'package.json','{"name":"playwright-pom-harness","version":"5.1.0"}');put(source,'SKILL.md','old');
 createSkillLink(source,link);
 put(root,'package.json','{"devDependencies":{"@playwright/test":"1.63.0"}}');
 put(root,'package-lock.json','{"packages":{}}');archive(join(root,archiveName));
 assert.equal(setup(root).status,'DONE');
 rmSync(join(source,'SKILL.md'));
 const failed=restoreLastRun(root,{packageRoot,npm:()=>({status:1})});
 assert.equal(failed.status,'FAILED');assert.equal(discoveryEntry(link).kind,'missing');
 const retry=restoreLastRun(root,{packageRoot,npm:()=>{put(source,'SKILL.md','old');return {status:0}}});
 assert.equal(retry.status,'RESTORED');assert.equal(realpathSync(link),realpathSync(source));
});

test('zero check exit with unavailable required skills keeps the journal until recovery', t => {
 const root=project(t),name='itestflow-harness',version='4.8.0',path='.harness/vendor/'+name+'-'+version+'.tgz';
 const old=archive(join(root,path),{name,version});
 put(root,'package.json',JSON.stringify({devDependencies:{[name]:'file:'+path,'@playwright/test':'1.63.0'}}));
 put(root,'package-lock.json',JSON.stringify({packages:{['node_modules/'+name]:{version,resolved:'file:'+path,integrity:integrity(old)}}}));
 archive(join(root,archiveName));const installed=setup(root);assert.equal(installed.status,'DONE');
 const npm=npmStub(root),result=restoreLastRun(root,{packageRoot,npm:args=>{
  const response=npm(args);installShim(root,name,'unavailable');
  return response;
 }});
 assert.equal(result.status,'FAILED');assert.match(result.stops[0],/skills/);
 assert(existsSync(join(root,'.harness/state/setup',installed.journal,'journal.json')));
 assert.equal(restoreLastRun(root,{npm,packageRoot}).status,'RESTORED');
});

test('setup freezes the archive before handoff and runs consumer install hooks once',t=>{
 const root=project(t),manifest={name:'app',dependencies:{tslib:'2.9.1','@azure/identity':'4.13.3'},devDependencies:{'@playwright/test':'1.66.1'},
  overrides:{tslib:'$tslib',unrelated:{nested:'1.0.0'},'itestflow-harness':{'consumer-rule':'1.0.0'}},scripts:{postinstall:'node native-build.js'}};
 const original=JSON.stringify(manifest);put(root,'package.json',original);const file=archive(join(root,archiveName)),stub=npmStub(root);let initial=true;
 const npm=args=>{if(initial){assert.equal(readFileSync(join(root,'package.json'),'utf8'),original);initial=false;}return stub(args);};
 const result=setup(root,{npm,handoff:()=>{
  assert.equal(stub.calls.length,2);assert.equal(stub.calls[1][0],'ci');
  const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')),entry=lock.packages['node_modules/itestflow-harness'];
  assert.deepEqual(entry,{version:VERSION,resolved:`file:.harness/vendor/${archiveName}`,integrity:integrity(file)});
  assert.equal(JSON.parse(readFileSync(join(root,'node_modules/itestflow-harness/package.json'),'utf8')).version,VERSION);
  return {status:'DONE'};
 }});
 assert.equal(result.status,'DONE');assert.equal(stub.calls[0][0],'install');assert(stub.calls[0].includes('--ignore-scripts'));
 assert.deepEqual(stub.calls[1],['ci','--no-audit','--no-fund','--ignore-scripts=false']);assert.deepEqual(stub.scriptRuns,[{command:'ci',scripts:manifest.scripts}]);
 const installed=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
 assert.deepEqual(installed.dependencies,manifest.dependencies);assert.equal(installed.devDependencies['@playwright/test'],manifest.devDependencies['@playwright/test']);
 assert.deepEqual(installed.overrides,manifest.overrides);assert.deepEqual(installed.scripts,manifest.scripts);
});

test('a dry run preserves the consumer manifest and records no npm phase',t=>{
 const root=project(t),manifest='{\r\n\t"name":"app",\r\n\t"devDependencies":{"@playwright/test":"1.66.1"},\r\n\t"overrides":{"tslib":"$tslib"}\r\n}\r\n',npm=npmStub(root);
 put(root,'package.json',manifest);archive(join(root,archiveName));const preview=setup(root,{npm,dryRun:true});
 assert.equal(preview.status,'PLANNED');assert.deepEqual(npm.calls,[]);assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);
 assert(!existsSync(join(root,'.harness')));assert(!existsSync(join(root,'package-lock.json')));assert(!existsSync(join(root,'node_modules')));
});

for(const modules of [false,true])test(`an update freezes the new archive before handoff with ${modules?'an installed':'a clean-checkout'} consumer graph`,t=>{
 const root=project(t),oldVersion='4.0.0',oldSpec=`file:.harness/vendor/itestflow-harness-${oldVersion}.tgz`,manifest={name:'app',dependencies:{tslib:'2.9.1'},
  devDependencies:{'@playwright/test':'1.66.1','itestflow-harness':oldSpec},overrides:{tslib:'$tslib','itestflow-harness':{'consumer-rule':'1.0.0'}}};
 const oldArchive=archive(join(root,oldSpec.slice(5)),{name:'itestflow-harness',version:oldVersion}),original=JSON.stringify(manifest);
 put(root,'package.json',original);put(root,'package-lock.json',JSON.stringify({lockfileVersion:3,packages:{'node_modules/itestflow-harness':{version:oldVersion,resolved:oldSpec,integrity:integrity(oldArchive)}}}));
 if(modules)put(root,'node_modules/itestflow-harness/package.json',JSON.stringify({name:'itestflow-harness',version:oldVersion}));
 archive(join(root,archiveName));const stub=npmStub(root);let seen=false;
 const result=setup(root,{npm:args=>{if(!seen){assert.equal(readFileSync(join(root,'package.json'),'utf8'),original);seen=true;}return stub(args);},handoff:({run})=>{
  const lock=JSON.parse(readFileSync(join(root,'package-lock.json'),'utf8')),installed=JSON.parse(readFileSync(join(root,'node_modules/itestflow-harness/package.json'),'utf8'));
  assert.equal(lock.packages['node_modules/itestflow-harness'].version,VERSION);assert.equal(installed.version,VERSION);
  assert.equal(openJournal(consumerRoots(root,packageRoot),run).record.previousVersion,oldVersion);assert.equal(stub.calls.at(-1)[0],'ci');return {status:'DONE'};
 }});
 assert.equal(result.status,'DONE');const after=JSON.parse(readFileSync(join(root,'package.json'),'utf8'));
 assert.deepEqual(after.overrides,manifest.overrides);assert.deepEqual(after.dependencies,manifest.dependencies);assert.equal(after.devDependencies['@playwright/test'],'1.66.1');
 assert.equal(after.devDependencies['itestflow-harness'],`file:.harness/vendor/${archiveName}`);
});

test('the archive is found by version; missing, wrong, ambiguous and explicit-wrong archives stop',t=>{
 const root=project(t);assert.match(setup(root,{dryRun:true}).stops[0],/Cannot find the itestflow-harness/);
 archive(join(root,'itestflow-harness-0.0.1.tgz'),{name:'itestflow-harness',version:'0.0.1'});
 assert.match(setup(root,{dryRun:true}).stops[0],/Cannot find/);
 assert.match(setup(root,{dryRun:true,archive:join(root,'itestflow-harness-0.0.1.tgz')}).stops[0],/npx --yes --package/);
 archive(join(root,archiveName));assert.equal(setup(root,{dryRun:true}).status,'PLANNED');
 archive(join(root,`itestflow-harness-${VERSION}-copy.tgz`));assert.match(setup(root,{dryRun:true}).stops[0],/Several itestflow-harness/);
});
test('only an npx install reads the archive spec npx recorded',t=>{
 // A project installation also records a file: spec; it must never pick that archive for a different project.
 const root=project(t),other=join(root,'other'),installed=join(root,'node_modules/itestflow-harness');mkdirSync(other);mkdirSync(installed,{recursive:true});
 archive(join(root,archiveName));put(root,'package.json',JSON.stringify({dependencies:{'itestflow-harness':`file:${archiveName}`}}));
 assert.throws(()=>locateArchive(other,undefined,installed),/Cannot find the itestflow-harness/);
 const cache=join(root,'cache/_npx/0123abcd'),npxInstalled=join(cache,'node_modules/itestflow-harness');mkdirSync(npxInstalled,{recursive:true});
 put(cache,'package.json',JSON.stringify({dependencies:{'itestflow-harness':`file:${join(root,archiveName)}`}}));
 assert.equal(locateArchive(other,undefined,npxInstalled),join(root,archiveName));
});
test('a published checksum is verified before anything is written',t=>{
 const root=project(t),file=archive(join(root,archiveName));
 put(root,`${archiveName}.sha256`,`${'0'.repeat(64)}  ${archiveName}\n`);
 assert.match(setup(root,{dryRun:true}).stops[0],/does not match/);
 put(root,`${archiveName}.sha256`,`${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${archiveName}\n`);
 assert.equal(setup(root,{dryRun:true}).checksum,true);
});
test('preconditions stop under a parent package, a workspace or another package manager',t=>{
 const parent=project(t),child=join(parent,'child');mkdirSync(child);archive(join(child,archiveName));put(parent,'package.json','{"name":"parent"}');
 assert.match(setup(child,{dryRun:true}).stops[0],/Pass --project-root \./);
 assert.equal(setup(child,{dryRun:true,explicitRoot:true}).status,'PLANNED');
 put(parent,'package.json','{"name":"parent","workspaces":["child"]}');assert.match(setup(child,{dryRun:true,explicitRoot:true}).stops[0],/workspace/);
 const other=project(t);archive(join(other,archiveName));put(other,'pnpm-lock.yaml','');assert.match(setup(other,{dryRun:true}).stops[0],/npm only/);
});
test('the starter is planned only where no Playwright framework exists',t=>{
 const plan=files=>{const root=project(t);archive(join(root,archiveName));for(const [file,text] of Object.entries(files))put(root,file,text);return setup(root,{dryRun:true}).starter;};
 assert.equal(plan({}),true);assert.equal(plan({'package.json':'{"name":"app","devDependencies":{"vite":"1.0.0"}}'}),true);
 assert.equal(plan({'package.json':'{"name":"app","devDependencies":{"@playwright/test":"1.66.1"}}'}),false);
 assert.equal(plan({'playwright.config.ts':'export default {};'}),false);
});
for(const phase of ['install','ci'])test(`a failed npm ${phase} restores package.json, the lockfile and the archive copy byte for byte`,t=>{
 const root=project(t),manifest='{\n  "name": "app",\n  "version": "1.0.0",\n  "dependencies": {"local-change": "1.0.0"},\n  "overrides": {"consumer-rule": "1.0.0"}\n}\n',lock='{"lockfileVersion":3,"packages":{}}\n';
 put(root,'package.json',manifest);put(root,'package-lock.json',lock);archive(join(root,archiveName));
 const stub=npmStub(root,phase==='install'?[1]:[0,1]);let handedOff=false;
 const result=setup(root,{npm:args=>{
  const runs=join(root,'.harness/state/setup'),run=readdirSync(runs)[0],journal=openJournal(consumerRoots(root,packageRoot),run);
  for(const [path,bytes] of [['package.json',manifest],['package-lock.json',lock]]){
   const entry=journal.record.entries.find(item=>item.kind==='file'&&item.path===path);assert(entry?.existed);
   assert.equal(readFileSync(join(runs,run,'blobs',entry.blob),'utf8'),bytes);
  }
  assert(journal.record.entries.some(item=>item.kind==='file'&&item.path===`.harness/vendor/${archiveName}`));
  const installed=stub(args);
  return installed;
 },handoff:()=>{handedOff=true;return {status:'DONE'};}});
 assert.equal(result.status,'FAILED');assert.match(result.stops[0],new RegExp(`npm ${phase} did not complete`));assert.match(result.output,/synthetic failure/);
 assert.equal(handedOff,false);assert.equal(stub.calls.at(-1)[0],phase);assert.equal(stub.scriptRuns.length,0,'Recovery must not rerun install hooks.');
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);assert.equal(readFileSync(join(root,'package-lock.json'),'utf8'),lock);
 assert(!existsSync(join(root,`.harness/vendor/${archiveName}`)));assert(!existsSync(join(root,'.harness/links.json')));
 const fresh=project(t);archive(join(fresh,archiveName));assert.equal(setup(fresh,{npm:npmStub(fresh,phase==='install'?[1]:[0,1])}).status,'FAILED');
 assert(!existsSync(join(fresh,'package.json')));assert(!existsSync(join(fresh,'package-lock.json')));assert(!existsSync(join(fresh,`.harness/vendor/${archiveName}`)));
 assert.equal(setup(fresh,{dryRun:true}).status,'PLANNED');
});
for(const phase of ['install','ci'])for(const current of [false,true])
test('pending npm '+phase+' conflict protects '+(current?'installed':'fresh')+' recovery until restored',t=>{
 const root=project(t);catalogArchive(root);put(root,'package.json','{"name":"consumer"}');
 let installed;
 if(current){
  assert.equal(setup(root).status,'DONE');installed=installedFixture(root);
  unlinkHarness(root,packageRoot);restoreLinks(root,installed);
  if(!existsSync(join(root,archiveName)))catalogArchive(root);
 }
 const file=join(root,'package.json'),original=readFileSync(file),stub=npmStub(root);
 const failed=setup(root,{npm:args=>{
  if(args[0]!==phase)return stub(args);
  writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(file)),description:'concurrent edit'}));
  return {status:1,output:'failed'};
 }});
 assert.equal(failed.status,'FAILED',JSON.stringify(failed.stops));
 const runs=join(root,'.harness/state/setup'),entries=readdirSync(runs),journal=join(runs,failed.journal,'journal.json'),before=readFileSync(journal);
 const options={projectRoot:root,packageRoot:installed,skipBrowsers:true};
 const attempts=[()=>setup(root,{dryRun:true}),()=>setup(root)];
 if(current)attempts.push(()=>planInstalled(options),()=>configureInstalled(options));
 for(const attempt of attempts){
  const result=attempt();assert.equal(result.status,'STOPPED');assert.match(result.stops.join(' '),/setup --restore/);
  assert.deepEqual(readdirSync(runs),entries);assert.deepEqual(readFileSync(journal),before);
  assert.equal(JSON.parse(readFileSync(file)).description,'concurrent edit');
 }
 writeFileSync(file,original);
 const restored=restoreLastRun(root,{packageRoot:installed??packageRoot,npm:stub});
 assert.equal(restored.journal,failed.journal);assert.equal(restored.status,'RESTORED',JSON.stringify(restored.stops));
 assert.equal(setup(root,{dryRun:true}).status,'PLANNED');
 if(current)assert.equal(configureInstalled(options).status,'DONE');
});
test('pending npm interruption stops a new run even with a valid manifest',t=>{
 const root=project(t);archive(join(root,archiveName));
 assert.throws(()=>setup(root,{npm:()=>{throw Error('interrupt');}}),/interrupt/);
 assert.equal(setup(root,{dryRun:true}).status,'STOPPED');
 assert.equal(restoreLastRun(root).status,'RESTORED');
 assert.equal(setup(root,{dryRun:true}).status,'PLANNED');
});
test('unknown partial install output is retained for reconciliation',t=>{
 const root=project(t);archive(join(root,archiveName));
 const result=setup(root,{npm:()=>{
  put(root,'package.json','partially written manifest');put(root,'package-lock.json','partially written lock');
  return {status:1,output:'partial installation'};
 }});
 assert.equal(result.status,'FAILED');assert.match(result.recovery.join(' '),/pre-install/);
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),'partially written manifest');
 assert.equal(readFileSync(join(root,'package-lock.json'),'utf8'),'partially written lock');
 assert(existsSync(join(root,'.harness/state/setup',result.journal,'journal.json')));
 rmSync(join(root,'package.json'));rmSync(join(root,'package-lock.json'));
 assert.equal(restoreLastRun(root).status,'RESTORED');
});
for(const files of [['package.json'],['package-lock.json'],['package.json','package-lock.json']])
test('failed install keeps independent edits to '+files.join(' and '),t=>{
 const root=project(t);archive(join(root,archiveName));
 const original={'package.json':'{"name":"app"}','package-lock.json':'{"lockfileVersion":3,"packages":{}}'};
 for(const [name,bytes] of Object.entries(original))put(root,name,bytes);
 const result=setup(root,{npm:args=>{
  assert.equal(args[0],'install');
  const edit=spawnSync(process.execPath,['-e',"for(const file of process.argv.slice(1))require('fs').writeFileSync(file,JSON.stringify({description:'team'}))",...files],{cwd:root});
  assert.equal(edit.status,0);return {status:1,output:'missing local dependency'};
 }});
 assert.equal(result.status,'FAILED');assert(result.journal);assert.match(result.stops.join(' '),/intervening/);
 assert(existsSync(join(root,'.harness/vendor',archiveName)));
 assert.equal(restoreLastRun(root).status,'FAILED');
 for(const file of files){assert.equal(JSON.parse(readFileSync(join(root,file))).description,'team');put(root,file,original[file]);}
 assert.equal(restoreLastRun(root,{npm:npmStub(root)}).status,'RESTORED');
 for(const [name,bytes] of Object.entries(original))assert.equal(readFileSync(join(root,name),'utf8'),bytes);
});
for(const file of ['package.json','package-lock.json'])test('failed ci preserves independent edits to '+file,t=>{
 const root=project(t);archive(join(root,archiveName));const stub=npmStub(root,[0,1]);
 let before,edited;
 const result=setup(root,{npm:args=>{
  if(args[0]==='ci'){
   before=readFileSync(join(root,file));
   const edit=spawnSync(process.execPath,['-e',"const fs=require('fs'),f=process.argv[1];fs.writeFileSync(f,JSON.stringify({...JSON.parse(fs.readFileSync(f)),description:'team edit'}))",file],{cwd:root});
   assert.equal(edit.status,0);edited=readFileSync(join(root,file));
  }
  return stub(args);
 }});
 assert.equal(result.status,'FAILED');assert.match(result.stops.join(' '),/intervening/);
 assert(result.journal);assert.deepEqual(readFileSync(join(root,file)),edited);
 for(const path of ['package.json','package-lock.json','.harness/vendor/'+archiveName])assert(existsSync(join(root,path)));
 assert.equal(restoreLastRun(root).status,'FAILED');put(root,file,before);
 assert.equal(restoreLastRun(root).status,'RESTORED');
});

test('restore and dry-run cannot be combined in either order',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const bytes=readFileSync(join(root,'package.json'));
 for(const flags of [['--restore','--dry-run'],['--dry-run','--restore'],['--configure','fake','--dry-run']]){
  const child=spawnSync(process.execPath,[join(packageRoot,'scripts/cli.mjs'),'setup',...flags,'--json'],{cwd:root,encoding:'utf8'});
  assert.equal(child.status,1);assert.equal(JSON.parse(child.stdout).status,'STOPPED');
  assert.deepEqual(readFileSync(join(root,'package.json')),bytes);
 }
 assert.equal(restoreLastRun(root).status,'RESTORED');
});

test('installed preview shares managed hook and tracking changes without writing',t=>{
 const root=project(t);archive(join(root,archiveName));assert.equal(setup(root).status,'DONE');
 const path=join(root,'package.json'),manifest=JSON.parse(readFileSync(path));
 rmSync(join(root,'.gitattributes'));
 const invalid=[POSTINSTALL+' && '+POSTINSTALL,'echo '+POSTINSTALL,POSTINSTALL+' && ', 'echo "import(\'itestflow-harness/scripts/postinstall.mjs\')"'];
 for(const current of [undefined,'node custom.js',POSTINSTALL,'node a && '+POSTINSTALL+' && node b',...invalid]){
  manifest.scripts.postinstall=current;const bytes=JSON.stringify(manifest);put(root,'package.json',bytes);
  const result=planInstalled({projectRoot:root,packageRoot});
  const notes=runCheck({projectRoot:root,packageRoot,installed:true}).notes.join(' ');
  assert.equal(/postinstall/.test(notes),invalid.includes(current)||!current?.includes(POSTINSTALL));
  if(invalid.includes(current))assert.equal(result.status,'STOPPED');
  else assert.deepEqual(result.changes,[...(!current?.includes(POSTINSTALL)?['package.json']:[]),'.gitattributes']);
  assert.equal(readFileSync(path,'utf8'),bytes);assert(!existsSync(join(root,'.gitattributes')));
 }
});

test('setup adopts, vendors the archive, chains an existing postinstall and reruns without changes',t=>{
 const root=project(t);put(root,'package.json','{\n  "name": "app",\n  "scripts": {"postinstall": "node prepare.js"},\n  "devDependencies": {"@playwright/test": "1.66.1"}\n}\n');archive(join(root,archiveName));
 const npm=npmStub(root),result=setup(root,{npm});
 assert.equal(result.status,'DONE',JSON.stringify(result.stops));assert.deepEqual(npm.calls[0].slice(0,2),['install','--save-dev']);assert(npm.calls[0].includes(`file:.harness/vendor/${archiveName}`));
 assert(existsSync(join(root,`.harness/vendor/${archiveName}`)));assert(!existsSync(join(root,archiveName)),'The downloaded copy moves into the journal.');
 assert.equal(JSON.parse(readFileSync(join(root,'package.json'),'utf8')).scripts.postinstall,`${POSTINSTALL} && node prepare.js`);
 assert.match(readFileSync(join(root,'.gitattributes'),'utf8'),/\/\.harness\/vendor\/\*\.tgz binary/);
 assert.equal(result.starter,undefined);assert(result.readiness.some(item=>item.name.startsWith('skills') && item.status==='ready'));
 const rerun=configureInstalled({projectRoot:root,skipBrowsers:true,packageRoot});assert.deepEqual(rerun.changed,[]);
 assert.equal(JSON.parse(readFileSync(join(root,'package.json'),'utf8')).scripts.postinstall,`${POSTINSTALL} && node prepare.js`);
 // A fresh clone has none of the git-ignored machine state; recreating it is nothing to review or commit.
 for(const path of ['.harness/installation.json','.harness/state','.claude/skills/ROOTS.md','.agents/skills/ROOTS.md'])rmSync(join(root,path),{recursive:true});
 const clone=configureInstalled({projectRoot:root,skipBrowsers:true,packageRoot});
 assert.equal(clone.status,'DONE');assert.deepEqual(clone.changed,[]);assert(existsSync(join(root,'.harness/state/review/class-ledger.md')));
});
for(const ignoredParent of [false,true])test(`setup preserves team rules and ${ignoredParent?'diagnoses a blanket harness ignore':'repairs a broad archive ignore'} on rerun`,t=>{
 const root=project(t),git=(...args)=>spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});
 const ignore=`# Team rule\n/team-cache/\n${ignoredParent?'/.harness/':'*.tgz'}\n`,vendored=`.harness/vendor/${archiveName}`;
 put(root,'package.json',JSON.stringify({name:'app',devDependencies:{'@playwright/test':'1.66.1'}}));put(root,'.gitignore',ignore);archive(join(root,archiveName));
 assert.equal(git('init','-q').status,0);const result=setup(root);assert.equal(result.status,ignoredParent?'INCOMPLETE':'DONE',JSON.stringify(result));
 assert(readFileSync(join(root,'.gitignore'),'utf8').startsWith(ignore));assert.equal(git('check-ignore','--quiet',vendored).status,ignoredParent?0:1);
 if(ignoredParent)assert.match(result.notes.join(' '),/still git-ignored.*folder/);
 else assert.match(readFileSync(join(root,'.gitignore'),'utf8'),/!\/\.harness\/vendor\/\*\.tgz/);
 const rerun=configureInstalled({projectRoot:root,skipBrowsers:true,packageRoot});assert.equal(rerun.status,ignoredParent?'INCOMPLETE':'DONE');assert.deepEqual(rerun.changed,[]);
});
test('the installed copy previews a repair or a new environment without writing',t=>{
 const root=project(t);put(root,'package.json','{"name":"app","devDependencies":{"@playwright/test":"1.66.1"}}\n');archive(join(root,archiveName));
 assert.equal(setup(root).status,'DONE');assert.deepEqual(planInstalled({projectRoot:root,packageRoot}).changes,[]);
 const preview=planInstalled({projectRoot:root,environment:'qa',mode:'test',packageRoot});
 assert.equal(preview.status,'PLANNED');assert.deepEqual(preview.changes.sort(),['.harness/project.json','.harness/targets.json']);assert(!existsSync(join(root,'.harness/project.json')));
 assert.match(planInstalled({projectRoot:root,environment:'qa',packageRoot}).stops[0],/Choose test, protected or custom/);
});
test('restore returns a project with a lockfile to its exact pre-setup bytes, uncommitted changes included, and runs npm ci',t=>{
 const root=project(t),manifest='{\n  "name": "app",\n  "devDependencies": {"@playwright/test": "1.66.1", "uncommitted-change": "1.0.0"}\n}\n',lock='{"lockfileVersion":3,"packages":{}}\n';
 put(root,'package.json',manifest);put(root,'package-lock.json',lock);put(root,'AGENTS.md','Team rules\n');archive(join(root,archiveName));
 assert.equal(setup(root).status,'DONE');assert(existsSync(join(root,'.claude/skills/test-data/SKILL.md')));
 const npm=npmStub(root),restored=restoreLastRun(root,{npm,packageRoot});
 assert.equal(restored.status,'RESTORED');assert.deepEqual(npm.calls,[['ci','--no-audit','--no-fund']]);
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);assert.equal(readFileSync(join(root,'package-lock.json'),'utf8'),lock);
 assert.equal(readFileSync(join(root,'AGENTS.md'),'utf8'),'Team rules\n');assert(existsSync(join(root,archiveName)),'The downloaded archive comes back.');
 for(const path of ['.claude','.agents','.harness','.gitignore'])assert(!existsSync(join(root,path)),path);
});
test('restore after a crashed stage 2 brings back a replaced legacy folder and the previous link target',t=>{
 const root=project(t),old=join(project(t),'old-clone'),legacy=join(root,'.claude/skills/test-data'),relinked=join(root,'.agents/skills/test-classes'),manifest='{"name":"app","devDependencies":{"@playwright/test":"1.66.1"}}\n';
 // An old sibling clone the project's link used to point at, and a legacy redirect folder.
 put(old,'package.json','{"name":"itestflow-harness","version":"3.0.0"}');put(old,'.agents/skills/test-classes/SKILL.md','old skill\n');
 mkdirSync(dirname(relinked),{recursive:true});createSkillLink(join(old,'.agents/skills/test-classes'),relinked);
 put(legacy,'SKILL.md',legacyRedirect);put(root,'package.json',manifest);archive(join(root,archiveName));
 // The installed copy dies right after adoption, before the rest of stage 2.
 const crashed=({projectRoot,run})=>{adoptProject({projectRoot,installedRoot:packageRoot,journal:openJournal(consumerRoots(projectRoot,packageRoot),run)});return {status:'FAILED',stops:['crashed']};};
 assert.equal(setupFromArchive({projectRoot:root,npm:npmStub(root),handoff:crashed,packageRoot}).status,'FAILED');
 assert.equal(discoveryEntry(legacy).kind,'link');assert.equal(realpathSync(relinked),realpathSync(join(packageRoot,'.agents/skills/test-classes')));
 assert.equal(restoreLastRun(root,{npm:npmStub(root),packageRoot}).status,'RESTORED');
 assert.equal(discoveryEntry(legacy).kind,'directory');
 assert.deepEqual(readdirSync(legacy),['SKILL.md']);assert.equal(readFileSync(join(legacy,'SKILL.md'),'utf8'),legacyRedirect);
 assert.equal(realpathSync(relinked),realpathSync(join(old,'.agents/skills/test-classes')));
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);assert.deepEqual(readdirSync(join(root,'.agents/skills')),['test-classes']);
 assert.deepEqual(readdirSync(join(root,'.claude/skills')),['test-data']);assert(!existsSync(join(root,'.harness')));
});
test('restore on a fresh project removes what setup created instead of running npm ci',t=>{
 const root=project(t);archive(join(root,archiveName));
 const result=setup(root);assert.equal(result.status,'DONE');assert(result.starter.includes('playwright.config.ts'));
 assert(result.starter.includes('src/utils/AllureReport.ts'));
 const apiFile='src/utils/ApiActions.ts';
 assert(result.starter.includes(apiFile));
 assert.deepEqual(readFileSync(join(root,apiFile)),readFileSync(join(packageRoot,'examples',apiFile)));
 assert(result.starter.includes('src/utils/DbActions.ts'));
 assert(result.starter.includes('src/utils/Logger.ts'));
 assert(result.starter.includes('src/config/logging.ts'));
 const ui='src/utils/UiActions.ts';
 assert(result.starter.includes(ui));
 assert.deepEqual(readFileSync(join(root,ui)),readFileSync(join(packageRoot,'examples',ui)));
 assert.match(readFileSync(join(root,ui),'utf8'),/clickAndWaitForPopup/);
 const config = readFileSync(join(root,'playwright.config.ts'),'utf8');
 assert.equal((config.match(/\.\/src\/utils\/AllureReport\.ts/g) ?? []).length, 1);
 assert(!config.includes("['allure-playwright'"));
 const npm=npmStub(root);assert.equal(restoreLastRun(root,{npm,packageRoot}).status,'RESTORED');
 assert.deepEqual(npm.calls,[]);assert.deepEqual(readdirSync(root),[archiveName]);
});

test('API and UI guidance upgrade independently of customized consumer code and survives interrupted setup and rollback',t=>{
 const root=project(t),previous='5.1.0',oldFile='.harness/vendor/previous-'+previous+'.tgz';
 const old=archive(join(root,oldFile),{name:'itestflow-harness',version:previous});
 const manifest=JSON.stringify({name:'custom',devDependencies:{'@playwright/test':'1.66.1','itestflow-harness':'file:'+oldFile}});
 const lock=JSON.stringify({lockfileVersion:3,packages:{'node_modules/itestflow-harness':{version:previous,resolved:'file:'+oldFile,integrity:integrity(old)}}});
 const helper='src/utils/ApiActions.ts',config='src/config/logging.ts';
 const custom="export const customHeader = 'x-fixture';\n",settings='export const loggingDefaults = {api: true};\n';
 // v5.1.0:examples/src/utils/ApiActions.ts (git blob e687b28e5387bce3643dabc238788e9875aa836d).
 const legacy=custom+readFileSync(join(packageRoot,'harness-tests/fixtures/ApiActions-v5.1.0.txt'),'utf8');
 const read=file=>readFileSync(join(root,file),'utf8');
 const shipped=file=>readFileSync(join(packageRoot,'examples',file),'utf8');
 const original=shipped(helper);
 const ui='src/utils/UiActions.ts',timing='src/config/timeouts.ts';
 const ownedUi='export class UiActions { gotoInteractive() { return "custom"; } }';
 const ownedTiming='export const ACTION_DEFAULT_MS = 7000;';
 const db='src/utils/DbActions.ts';
 put(root,db,'export class DbActions { query() { return 42; } }');
 put(root,ui,ownedUi);put(root,timing,ownedTiming);
 for(const file of ['src/utils/Evidence.ts','src/config/reporting.ts']) put(root,file,shipped(file));
 function checkOwnedUi() {
  assert.equal(read(ui),ownedUi);assert.equal(read(timing),ownedTiming);
 }
 put(root,'package.json',manifest);put(root,'package-lock.json',lock);put(root,helper,legacy);put(root,'src/utils/Logger.ts',shipped('src/utils/Logger.ts'));put(root,config,settings);
 archive(join(root,archiveName));
 const interrupted=setup(root,{handoff:()=>({status:'FAILED',stops:['interrupted after install']})});
 assert.equal(interrupted.status,'FAILED',JSON.stringify(interrupted.stops));assert.equal(read(helper),legacy);checkOwnedUi();
 assert.equal(restoreLastRun(root,{npm:npmStub(root),packageRoot}).status,'RESTORED');
 assert.equal(read('package-lock.json'),lock);
 const upgraded=setup(root);
 assert.equal(upgraded.status,'DONE',JSON.stringify(upgraded.stops));assert.equal(upgraded.previousVersion,previous);
 assert.equal(read(helper),legacy);assert.equal(read(config),settings);checkOwnedUi();
 const deps=join(packageRoot,'examples/node_modules');
 for(const name of ['@types','@playwright','playwright','playwright-core']) {
  symlinkSync(join(deps,name),join(root,'node_modules',name),process.platform==='win32'?'junction':'dir');
 }
 const scopedHashes=()=>[ui,db,timing,config,'src/utils/Evidence.ts','src/utils/Logger.ts','src/config/reporting.ts']
   .map(file=>createHash('sha256').update(read(file)).digest('hex'));
 const protectedFiles=scopedHashes();
 function exercise(merged) {
  assert.deepEqual(scopedHashes(),protectedFiles);
  put(root,'caller.ts',`import {ApiActions, customHeader} from './src/utils/ApiActions';
    import type {APIRequestContext} from '@playwright/test';
    import {UiActions} from './src/utils/UiActions';
    import {DbActions} from './src/utils/DbActions';
    if(new UiActions().gotoInteractive()!=='custom'||new DbActions().query()!==42)throw Error('Unapproved behavior changed');
    let sends = 0;
    const context = {fetch: async (_:string, options:{headers: Record<string,string>}) => {
      if (options.headers[customHeader] !== 'preserved') throw Error('Lost the customization');
      const status = ++sends === 1 ? 401 : 200;
      return {status: () => status, headers: () => ({}), statusText: () => String(status)};
    }} as unknown as APIRequestContext;
    const api = new ApiActions(context, {bearerTokenProvider: async () => 'synthetic'});
    api.post('/orders', {headers:{[customHeader]:'preserved'}}).then(r => console.log(JSON.stringify([sends,r.status()])));`);
  const compile=spawnSync(process.execPath,[join(deps,'typescript/bin/tsc'),'--module','NodeNext','--target','ES2021',
    '--types','node','--skipLibCheck','--outDir','out','caller.ts'],{cwd:root,encoding:'utf8'});
  assert.equal(compile.status,0,compile.stdout+compile.stderr);
  const run=spawnSync(process.execPath,['out/caller.js'],{cwd:root,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim().split(/\r?\n/).at(-1)),merged?[1,401]:[2,200]);
 }
 exercise(false);
 const canonical=realpathSync(join(packageRoot,'docs/reference/api-replay.md'));
 for(const host of ['.agents','.claude']) {
  const skill=realpathSync(join(root,host,'skills/utility-classes/SKILL.md'));
  const link=readFileSync(skill,'utf8').match(/\[consumer API guide\]\(([^)]+)\)/);
  assert.equal(realpathSync(join(dirname(skill),link[1])),canonical);
 }
 // Setup rollback restores package state. A later human merge is outside the setup journal.
 put(root,helper,custom+original);
 exercise(true);
 assert.equal(restoreLastRun(root,{npm:npmStub(root),packageRoot}).status,'RESTORED');
 assert.equal(read('package-lock.json'),lock);assert.equal(read(helper),custom+original);assert.equal(read(config),settings);checkOwnedUi();
 assert.equal(setup(root).status,'DONE');
 assert.deepEqual(configureInstalled({projectRoot:root,skipBrowsers:true,packageRoot}).changed,[]);
 assert.equal(read(helper),custom+original);assert.equal(read(config),settings);checkOwnedUi();
 assert.equal(shipped(helper),original);assert.deepEqual(scopedHashes(),protectedFiles);
});

test('automate-test rename rollback restores the old folder, link target and prerequisite bytes',t=>{
 const root=project(t),old=project(t),legacy='.claude/skills/automate-suite',linked='.agents/skills/automate-suite',knowledge='# Team prerequisite\r\n\r\n- A synthetic owned resource exists.\r\n';
 put(old,'package.json','{"name":"itestflow-harness","version":"3.1.0"}');put(old,'.agents/skills/automate-suite/SKILL.md','Old harness instructions\n');
 createSkillLink(join(old,'.agents/skills/automate-suite'),join(root,linked));
 for(const[file,content]of Object.entries(legacyAutomationFiles))put(root,file,content);
 put(root,`${legacy}/references/prerequisite-dictionary.md`,knowledge);
 const manifest='{"name":"app","devDependencies":{"@playwright/test":"1.66.1"}}\n';put(root,'package.json',manifest);archive(join(root,archiveName));
 assert.equal(setup(root).status,'DONE');
 for(const dir of ['.agents/skills','.claude/skills']) {assert.equal(discoveryEntry(join(root,dir,'automate-suite')).kind,'missing');assert.equal(discoveryEntry(join(root,dir,'automate-test')).kind,'link');}
 assert.equal(readFileSync(join(root,'.harness/knowledge/prerequisites.md'),'utf8'),knowledge);
 assert.equal(restoreLastRun(root,{npm:npmStub(root),packageRoot}).status,'RESTORED');
 assert.equal(discoveryEntry(join(root,legacy)).kind,'directory');assert.equal(realpathSync(join(root,linked)),realpathSync(join(old,'.agents/skills/automate-suite')));
 for(const[file,content]of Object.entries(legacyAutomationFiles))assert.equal(readFileSync(join(root,file),'utf8'),content);
 assert.equal(readFileSync(join(root,legacy,'references/prerequisite-dictionary.md'),'utf8'),knowledge);
 assert.equal(readFileSync(join(root,'package.json'),'utf8'),manifest);
 for(const dir of ['.agents/skills','.claude/skills'])assert.equal(discoveryEntry(join(root,dir,'automate-test')).kind,'missing');
 assert(!existsSync(join(root,'.harness')));
});
test('commands refuse to act from a copy that is not the project installation the lockfile records',t=>{
 const root=project(t),installed=join(root,'node_modules/itestflow-harness');mkdirSync(installed,{recursive:true});
 assert.throws(()=>verifyInstallation(join(root,'checkout/itestflow-harness')),/not installed in a project/);
 put(root,'package-lock.json',JSON.stringify({packages:{'node_modules/itestflow-harness':{version:'0.0.1'}}}));
 assert.throws(()=>verifyInstallation(installed),/records itestflow-harness 0\.0\.1/);
 put(root,'package-lock.json',JSON.stringify({packages:{'node_modules/itestflow-harness':{version:VERSION}}}));
 assert.equal(verifyInstallation(installed),root);
});
test('the postinstall guard exits cleanly when dev dependencies were omitted',t=>{
 const root=project(t),code=POSTINSTALL.match(/^node -e "(.*)"$/)[1];
 const result=spawnSync(process.execPath,['-e',code],{cwd:root,encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
test('linked ROOTS.md stays consumer-owned while repair and unlink process the other host',t=>{
 const root=project(t),installed=installedFixture(root);
 put(installed,'package.json',JSON.stringify({name:'itestflow-harness',version:VERSION}));
 adoptProject({projectRoot:root,installedRoot:installed});
 const alias='.agents/skills/ROOTS.md',peer='.claude/skills/ROOTS.md',path=join(root,alias),other=join(root,peer);
 const bytes=readFileSync(path,'utf8'),expected=readFileSync(other,'utf8'),target=join(root,'docs/team/pointer.md');
 put(root,'docs/team/pointer.md',bytes);rmSync(path);symlinkSync(target,path,'file');
 assert.deepEqual(adoptProject({projectRoot:root,installedRoot:installed,dryRun:true}).changes,[]);
 for(const content of [bytes,bytes.replace('itestflow-harness','playwright-pom-harness')]){
  writeFileSync(target,content);rmSync(other);
  const repair=restoreLinks(root,installed);
  assert.deepEqual(repair.problems,[alias]);assert.deepEqual(repair.restored,[peer]);
  assert.equal(readFileSync(other,'utf8'),expected);assert.equal(realpathSync(path),target);
  assert.equal(readFileSync(target,'utf8'),content);
 }
 writeFileSync(target,bytes);
 const result=unlinkHarness(root,installed);
 assert.deepEqual(result.kept,[alias]);assert(result.removed.includes(peer));assert(!existsSync(other));
 for(const host of ['.agents','.claude'])assert(!existsSync(join(root,host,'skills/test-data')));
 assert.equal(realpathSync(path),target);assert.equal(readFileSync(target,'utf8'),bytes);
});

test('installed links are restored after npm ci and removed by unlink; team content is kept',t=>{
 const root=project(t),installed=join(root,'node_modules/itestflow-harness');
 for(const dir of ['.agents/skills','resources'])cpSync(join(packageRoot,dir),join(installed,dir),{recursive:true});
 for(const file of ['VERSION','package.json','scripts/legacy-skill-hashes.json','scripts/redirect-skill-hashes.json','scripts/managed-digests.json'])cpSync(join(packageRoot,file),join(installed,file));
 adoptProject({projectRoot:root,installedRoot:installed});
 rmSync(join(root,'.claude/skills/test-data'));rmSync(join(root,'.agents/skills/ROOTS.md'));
 const restored=restoreLinks(root,installed);assert.deepEqual(restored.restored.sort(),['.agents/skills/ROOTS.md','.claude/skills/test-data']);
 rmSync(join(root,'.claude/skills/test-classes'));put(root,'.claude/skills/test-classes/SKILL.md','team skill');
 assert.deepEqual(restoreLinks(root,installed).problems,['.claude/skills/test-classes']);
 const unlinked=unlinkHarness(root,installed);assert.deepEqual(unlinked.kept,['.claude/skills/test-classes']);
 assert(!existsSync(join(root,'.agents/skills/test-data')));assert(!existsSync(join(root,'.agents/skills/ROOTS.md')));
 assert.equal(readFileSync(join(root,'.claude/skills/test-classes/SKILL.md'),'utf8'),'team skill');assert(existsSync(join(installed,'.agents/skills/test-data/SKILL.md')));
});
test('upgrade actions are collected for every version after the previous one; a first setup has none',t=>{
 const root=project(t),changelog=join(root,'CHANGELOG.md');
 put(root,'CHANGELOG.md','## Unreleased\n\n### Upgrade actions\n- not yet\n\n## 3.2.0 — Later\n\n### Upgrade actions\n- rerun setup\n\n## 3.1.0 — First\n\n- feature\n\n### Upgrade actions\n- re-verify suites\n- stop using --plugin-dir\n\n## 3.0.17 — Old\n\n### Upgrade actions\n- old action\n');
 assert.deepEqual(upgradeActions('3.0.17','3.2.0',changelog),['3.2.0: rerun setup','3.1.0: re-verify suites','3.1.0: stop using --plugin-dir']);
 assert.deepEqual(upgradeActions('3.1.0','3.1.0',changelog),[]);
 assert.deepEqual(upgradeActions(undefined,'3.2.0',changelog),[]);
});
test('an interrupted stage 2 is reported with its recovery and completes on a rerun',t=>{
 const root=project(t);archive(join(root,archiveName));
 const interrupted=({projectRoot,run})=>{put(projectRoot,'.claude/skills/ROOTS.md','Appeared after the preflight\n');return configureInstalled({projectRoot,run,skipBrowsers:true,starter:true,packageRoot});};
 const result=setupFromArchive({projectRoot:root,npm:npmStub(root),handoff:interrupted,packageRoot});
 assert.equal(result.status,'FAILED');assert.match(result.stops.join('\n'),/Review \.claude\/skills\/ROOTS\.md/);assert.match(result.recovery.join('\n'),/setup --restore/);
 rmSync(join(root,'.claude/skills/ROOTS.md'));
 assert.equal(configureInstalled({projectRoot:root,skipBrowsers:true,starter:true,packageRoot}).status,'DONE');
});
test('the starter config reads destinations from .harness/targets.json, with per-machine overrides and credentials from the environment',t=>{
 // Loaded the way specs load it: through Playwright's TypeScript transform, in a CommonJS project.
 const root=project(t),cli=join(packageRoot,'examples/node_modules/@playwright/test/cli.js'),out=join(root,'config.json');
 for(const name of ['targets','databases','applications'])cpSync(join(packageRoot,`examples/src/config/${name}.ts`),join(root,`src/config/${name}.ts`));
 put(root,'package.json','{"type":"commonjs"}');symlinkSync(join(packageRoot,'examples/node_modules'),join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
 // Type-only imports (DBConnectionConfig) are erased, so DbActions is not needed.
 put(root,'config.spec.ts',["import {writeFileSync} from 'node:fs';","import {test} from '@playwright/test';","import {databases} from './src/config/databases';",
  "import {applications} from './src/config/applications';","import {appUrl} from './src/config/targets';","writeFileSync(process.env.CONFIG_OUT ?? '', JSON.stringify({databases, applications, exact:appUrl('app')}));","test('loads', () => {});",""].join('\n'));
 const load=environment=>{
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^(APP_|OTHER_|DB_)/.test(name)));
  const result=spawnSync(process.execPath,[cli,'test','--list'],{cwd:root,encoding:'utf8',env:{...env,CONFIG_OUT:out,...environment}});
  assert.equal(result.status,0,result.stdout+result.stderr);return JSON.parse(readFileSync(out,'utf8'));
 };
 assert.equal(load({}).applications.app.url,'');
 assert.deepEqual(load({DB_USER:'<shared-user>',DB_PASSWORD:'<shared>'}).databases.appDb,{name:'appDb',server:'',database:'',user:'<shared-user>',password:'<shared>'},'Without targets the shared keys apply.');
 put(root,'.harness/targets.json',JSON.stringify({api:{},databases:{appDb:{engine:'sqlserver',connectionRef:'env:APP_DB',server:'db.example.test',port:1433,database:'App',encrypt:false}},browser:{app:{origins:['https://app.example.test']}}}));
 const configured=load({APP_DB:JSON.stringify({user:'<user>',password:'<synthetic>'}),APP_DB_PORT:'',DB_USER:'<shared-user>'});
 assert.deepEqual(configured.databases.appDb,{name:'appDb',server:'db.example.test',port:1433,database:'App',user:'<user>',password:'<synthetic>',encrypt:false});
 assert.equal(configured.databases.otherDb.user,'<shared-user>');assert.equal(configured.applications.app.url,'https://app.example.test');
 const base='https://staging.example.test/gateway/v1';
 for(const suffix of ['', '/', '///', '?next=/', '#section/']){
  const {applications,exact}=load({APP_URL:base+suffix,OTHER_APP_URL:base+'///'});
  assert.equal(exact,base+suffix);
  assert.equal(applications.app.url,/[?#]/.test(suffix)?exact:base);
  assert.equal(applications.otherApp.url,base+'/login');
 }
 const overridden=load({APP_DB_SERVER:'override.example.test',APP_URL:'https://staging.example.test'});
 assert.equal(overridden.databases.appDb.server,'override.example.test');assert.equal(overridden.databases.appDb.user,'');assert.equal(overridden.applications.app.url,'https://staging.example.test');
});
