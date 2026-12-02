const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const producer=require('../../scripts/test-release-reporter'),shared=require('../../scripts/release-receipt');
const yazl=require('../../extension/tooling/vsce/node_modules/yazl');
const options={jobs:4,rustJobs:8,overlap:true,fixtureWorkers:'2'};
function fixture(t,{realGit=false,change}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'release-producer-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files=['scripts/test-ui-hosts.js','scripts/standalone','standalone/shell.js','extension/tooling/vsce/package-lock.json','extension/branch-diff/tooling/review/package-lock.json','phone/package-lock.json','phone/model/package-lock.json','phone/core/package-lock.json','.gitignore','Cargo.toml','extension/branch-diff/tooling/review/bundle-inputs.json','.config/nextest.toml','daemon/src/lib.rs','scripts/test-all','scripts/test-inventory.js','scripts/test-inventory-cache.js','scripts/test-rust-stdio.js','scripts/check-links','scripts/test-browser-artifact.js','extension/package.json','extension/scripts/package.js','extension/scripts/package-provenance.js','test/standalone/fetch-yaml-pin.js','scripts/fetch-test-pnpm','test/unit/run.js','test/unit/a.js','test/dev/run.js','test/dev/guided.js','test/deploy/run.js','phone/package.json','phone/model/package.json','phone/core/package.json','test/browser/package-lock.json','test/ui/automatic-accounts.js','test/browser/transcript-rendering.js','test/ui/harness.js','test/processes.js','test/ui/scenario-audit.js','test/ui/scenario-composer.js','test/ui/scenario-composer-responsive.js','test/ui/composer-responsive-check.js'];
 for(const f of files){fs.mkdirSync(path.dirname(path.join(root,f)),{recursive:true});fs.writeFileSync(path.join(root,f),'fixture source\n')}
 for(const dir of ['extension/tooling/vsce','phone','phone/model','phone/core','test/browser'])fs.mkdirSync(path.join(root,dir,'node_modules'),{recursive:true});
 fs.writeFileSync(path.join(root,'.gitignore'),'.test-all-logs/\nnode_modules/\n');
 if(realGit){const exec=require('child_process').execFileSync;exec('git',['init','-q'],{cwd:root});exec('git',['add','.'],{cwd:root});exec('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','source'],{cwd:root});if(change)fs.appendFileSync(path.join(root,change),'changed source');}
 const invoke=(_root,cmd,args)=>realGit&&cmd==='git'?require('child_process').execFileSync('git',args,{cwd:root,encoding:'utf8'}):cmd==='git'?(args[0]==='rev-parse'?'a'.repeat(40):args[0]==='ls-files'&&!args.includes('--others')?files.join('\0')+'\0':''):'fixture toolchain';
 let exit;const api=producer.create({root,args:[],options,startedMs:Date.now()-50,invoke,attachExit:fn=>{exit=fn}}),inventory=producer.plan(root,options);
 const runDir=path.join(root,'.test-all-logs/ta-123-fixture');fs.mkdirSync(runDir,{recursive:true});
 const rust={source:'a'.repeat(40),toolchain:'fixture',nextest:'fixture',stable:{runnable:['fixture::binary ordinary','fixture::binary exclusive','fixture::binary stdio'],ignored:['fixture::binary ignored'],partitions:{ordinary:['fixture::binary ordinary'],exclusive:['fixture::binary exclusive','fixture::binary stdio']}}};
 const inventoryFile=path.join(runDir,'inventory.json');fs.writeFileSync(inventoryFile,JSON.stringify(rust));
 return{root,api,inventory,runDir,rust,inventoryFile,exit,invoke};
}
function stages(f,{omitUnit=false,wrongMarker=false,omitInline=false,badStage=false,omitStdio=false}={}){
 const {inventory,runDir}=f;let n=0;
 for(const stage of inventory.stages){
  const dir=path.join(runDir,String(++n).padStart(3,'0')+'-stage');fs.mkdirSync(dir);
  let stdout=(inventory.contracts[stage].marker?.includes||'')+'\n',stderr='';
  if(stage.startsWith('Phone '))stdout+='Tests: 1 passed\n';
  if(['Dev daemons (test/dev)','Guided owner tests (test/dev/guided.js)','Deploy (test/deploy)'].includes(stage))stdout+='1 of 1 passed\n';
  if(stage==='Unit (test/unit)')stdout+=omitUnit?'1 of 1 passed\n':'ok a.js (1ms)\n1 of 1 passed\n';
  if(stage==='Rust (cargo nextest run --workspace)')stderr='PASS [ 0.001s] ( 1/1) fixture::binary ordinary\nSummary\n';
  if(stage==='Rust (isolated timing checks)')stderr='PASS [ 0.001s] ( 1/1) fixture::binary exclusive\nSummary\n';
  if(stage==='Rust (isolated subprocess stdio checks)')stderr=omitStdio?'Summary\n':'PASS [ 0.001s] ( 1/1) fixture::binary stdio\nSummary\n';
  if(stage.startsWith('Browser UI'))stdout=Object.values(producer.browserMarkers).join('\n');
  if(stage==='Browser Agent transcripts (T01-T07)'){
   const d=path.join(runDir,'browser-transcript');fs.mkdirSync(d);fs.writeFileSync(path.join(d,'transcript-result.json'),JSON.stringify({results:producer.transcriptRecords(),negatives:Array.from({length:7},(_,i)=>({id:'T0'+(i+1),detected:true}))}));
  }
  if(stage.startsWith('UI ')){
   const result=path.join(runDir,'ui',stage.slice(3),'result.json');fs.mkdirSync(path.dirname(result),{recursive:true});
   const checks=[{name:'actual fixture control',passed:true}];
   if(stage==='UI composer'&&!omitInline)for(const name of ['Overseer Dark home choices at editor 640px','Overseer Light home choices at editor 360px'])checks.push({name,ok:true});
   const payload={checks};if(stage==='UI audit')payload.presentationMatrix=Array.from({length:32},(_,i)=>({name:'fixture',key:String(i),values:[{overflow:[],longRuns:[],unnamed:[]}]}));
   fs.writeFileSync(result,JSON.stringify(payload));const manifests=path.join(runDir,'stage-manifests');fs.mkdirSync(manifests,{recursive:true});fs.writeFileSync(path.join(manifests,n+'.json'),JSON.stringify({stage,sourceCommit:'a'.repeat(40),result}));
  }
  if(wrongMarker&&stage==='UI audit')stdout='runner exited without success marker\n';
  const result={stage:badStage&&n===1?'unknown stage':stage,status:0,signal:null,spawn_error:null,capture_complete:true,started_ms:Date.now(),finished_ms:Date.now(),stdout_bytes:Buffer.byteLength(stdout),stderr_bytes:Buffer.byteLength(stderr)};
  fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result));fs.writeFileSync(path.join(dir,'stdout.log'),stdout);fs.writeFileSync(path.join(dir,'stderr.log'),stderr);
 }
 const cleanup=path.join(runDir,'cleanup.json');fs.writeFileSync(cleanup,JSON.stringify({schema:1,kind:'checked-process-census',ps:{status:0,selfObserved:true,captureComplete:true},lsof:{status:0,selfObserved:true,captureComplete:true},ownedProcesses:[],checkedAtMs:Date.now()}));return cleanup;
}
async function artifact(f){const file=path.join(f.root,'fixture.vsix');await new Promise(resolve=>{const zip=new yazl.ZipFile(),out=fs.createWriteStream(file);zip.outputStream.pipe(out);out.on('close',resolve);zip.addBuffer(Buffer.from('{}'),'extension/package.json');zip.end()});await f.api.artifact(file)}
test('real producer reserves before prep, seals inventories and retains complete observed stage/case evidence',async t=>{
 const f=fixture(t);assert(fs.existsSync(path.join(f.api.dir,'pending.json')));assert(!fs.existsSync(path.join(f.api.dir,'start.json')));
 f.api.seal(f.inventoryFile);await artifact(f);const cleanupPath=stages(f);const result=await f.api.finish({runDir:f.runDir,cleanupPath,exitCode:0});assert.equal(result.completeGreen,true,result.failure);await shared.validateRun(result.path);
});
for(const [name,flags]of [['omitted actual unit case',{omitUnit:true}],['missing raw success marker',{wrongMarker:true}],['missing inline native geometry',{omitInline:true}],['unknown actual stage',{badStage:true}],['missing inherited-stdio case',{omitStdio:true}]])test(name+' cannot produce a green release receipt',async t=>{
 const f=fixture(t);f.api.seal(f.inventoryFile);await artifact(f);const cleanupPath=stages(f,flags);const result=await f.api.finish({runDir:f.runDir,cleanupPath,exitCode:0});assert.equal(result.completeGreen,false);
});
test('failed process status and cancelled pre-preparation attempts remain unqualified',async t=>{
 const f=fixture(t);f.exit(130);assert(fs.existsSync(path.join(f.api.dir,'pending.json')));assert(fs.existsSync(path.join(f.api.dir,'preparation-failure.json')));assert(!fs.existsSync(path.join(f.api.dir,'start.json')));
 const g=fixture(t);g.api.seal(g.inventoryFile);await artifact(g);const cleanupPath=stages(g);assert.equal((await g.api.finish({runDir:g.runDir,cleanupPath,exitCode:1})).completeGreen,false);
});
test('diagnostic arguments stay usable without reserving a normal release attempt',async()=>{
 const api=producer.create({root:'.',args:['--only=chat'],options,startedMs:Date.now(),attachExit:false});assert.equal(api.eligible,false);assert.equal((await api.finish({exitCode:0})).diagnostic,true);
});

test('actual Rust orchestration seals required inventory before ordinary execution and refuses execution after missing preparation proof',async()=>{
 const vm=require('vm'),source=fs.readFileSync(path.resolve(__dirname,'../../scripts/test-all'),'utf8');
 const begin=source.indexOf('async function rustChecks()'),end=source.indexOf('// Scoped packaged checks',begin);
 for(const valid of [true,false]){
  const calls=[],context={root:'.',path,env:{OVERSEER_TEST_RUN:'ta-123-fixture'},options:{fixtureWorkers:'2'},rustJobs:8,rustBinaries:'prepared.json',rustPrepared:false,rustPreparation:undefined,rustInventoryReady:false,overlap:true,process:{execPath:'node'},results:[],console:{error(){}},
   releaseReporter:{eligible:true,seal(){calls.push('sealed')},failedPreparation(){calls.push('failed preparation')}},
   runAsync:async name=>{calls.push(name);return name.startsWith('Rust inventory')?valid:true},
   nextest:async()=>{assert(calls.includes('sealed'));calls.push('ordinary execution')},isolatedRust:async()=>{throw Error('overlapped timing must stay deferred')},rustSummary:()=>''};
  await vm.runInNewContext(source.slice(begin,end)+'\nrustChecks()',context);
  assert.equal(calls.includes('ordinary execution'),valid);
  assert(calls.includes(valid?'sealed':'failed preparation'));
 }
});

test('fresh dependency inventory predicts only actually required top-level bootstrap branches',t=>{
 const f=fixture(t);for(const dir of ['extension/tooling/vsce','phone','phone/model','phone/core','test/browser'])fs.rmSync(path.join(f.root,dir,'node_modules'),{recursive:true});
 const fast=producer.plan(f.root,options),serialCap=producer.plan(f.root,{...options,jobs:1,overlap:false});
 assert(fast.stages.includes('VSIX packaging tool (extension/tooling/vsce): install extension/tooling/vsce'));
 assert(fast.stages.includes('Unit and phone app dependencies (phone): install phone'));
 for(const plan of [fast,serialCap]){
  assert(plan.stages.includes('Build the VSIX'),'the UI checks consume a test build of the checkout, never the deploy test release VSIX');
  assert(plan.stages.includes('Review build tool (extension/branch-diff/tooling/review): install extension/branch-diff/tooling/review'));
  assert(plan.stages.includes('Pinned pnpm release (Rust and UI tests)'));
 }
});
test('artifact is copied before temporary input deletion and declared generated output is not immutable source drift',async t=>{
 const f=fixture(t);f.api.seal(f.inventoryFile);await artifact(f);fs.unlinkSync(path.join(f.root,'fixture.vsix'));
 fs.writeFileSync(path.join(f.root,'extension/branch-diff/tooling/review/bundle-inputs.json'),'generated after packaging');
 const cleanupPath=stages(f),result=await f.api.finish({runDir:f.runDir,cleanupPath,exitCode:0});assert.equal(result.completeGreen,true,result.failure);await shared.validateRun(result.path);
 const outputs=JSON.parse(fs.readFileSync(path.join(f.api.dir,'generated-output-hashes.json')));assert.notEqual(outputs.before[0].sha256,outputs.after[0].sha256);
});
test('ordinary immutable source drift still rejects otherwise complete evidence',async t=>{
 const f=fixture(t);f.api.seal(f.inventoryFile);await artifact(f);fs.writeFileSync(path.join(f.root,'daemon/src/lib.rs'),'concurrent edit');
 const cleanupPath=stages(f),result=await f.api.finish({runDir:f.runDir,cleanupPath,exitCode:0});assert.equal(result.completeGreen,false);assert.match(result.failure,/source inputs changed/);
});

test('actual committed-source guard allows only the exact declared generated path, never its generator',t=>{
 const allowed=fixture(t,{realGit:true,change:'extension/branch-diff/tooling/review/bundle-inputs.json'});
 assert(fs.existsSync(path.join(allowed.api.dir,'pending.json')));
 assert.equal(producer.cleanRevision(allowed.root,allowed.invoke),JSON.parse(fs.readFileSync(path.join(allowed.api.dir,'pending.json'))).sourceCommit);
 fs.appendFileSync(path.join(allowed.root,'extension/scripts/package.js'),'ordinary source drift');
 assert.equal(producer.cleanRevision(allowed.root,allowed.invoke),null);
 assert.throws(()=>fixture(t,{realGit:true,change:'extension/scripts/package-provenance.js'}),/committed immutable source/);
});

test('actual Session manifest block binds only owned stage result paths and source identity',t=>{
 const f=fixture(t),vm=require('vm'),source=fs.readFileSync(path.resolve(__dirname,'../ui/harness.js'),'utf8');
 const begin=source.indexOf("    if(process.env.OVERSEER_TEST_STAGE_MANIFEST==='1')"),end=source.indexOf('    this.log = [];',begin);
 const env={OVERSEER_TEST_STAGE_MANIFEST:'1',OVERSEER_TEST_STAGE:'UI fixture',OVERSEER_TEST_SOURCE:'b'.repeat(40),OVERSEER_TEST_RUN:'ta-123-fixture'};
 const owner={evidence:path.join(f.runDir,'ui/fixture')},context={fs,path,require,repoRoot:f.root,process:{env},name:'fixture',owner};
 vm.runInNewContext('(function(){'+source.slice(begin,end)+'}).call(owner)',context);
 const dir=path.join(f.runDir,'stage-manifests'),manifest=JSON.parse(fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0])));
 assert.equal(manifest.stage,'UI fixture');assert.equal(manifest.sourceCommit,'b'.repeat(40));assert.equal(manifest.result,path.join(owner.evidence,'result.json'));
 context.owner={evidence:'/unowned/owner/path'};assert.throws(()=>vm.runInNewContext('(function(){'+source.slice(begin,end)+'}).call(owner)',context),/escaped owned/);
});

test('multi-window scenario retains its actual shared failures for every owned session',t=>{
 const f=fixture(t),vm=require('vm'),source=fs.readFileSync(path.resolve(__dirname,'../ui/harness.js'),'utf8');
 const begin=source.indexOf('  writeScenarioResult('),end=source.indexOf('  writeLog()',begin);
 const owner={name:'primary',root:'/fixture/a',evidence:path.join(f.runDir,'ui/primary')};
 const companion={name:'secondary',root:'/fixture/b',evidence:path.join(f.runDir,'ui/secondary')};
 for(const session of [owner,companion])fs.mkdirSync(session.evidence,{recursive:true});
 const context={fs,path,sessions:new Set([owner,companion])};
 const write=vm.runInNewContext('({'+source.slice(begin,end)+'}).writeScenarioResult',context);
 const result={checks:[{name:'first window control',passed:true},{name:'second window control',passed:false}],error:'actual shared failure'};
 write.call(owner,result,[companion]);
 for(const session of [owner,companion]){
  const saved=JSON.parse(fs.readFileSync(path.join(session.evidence,'result.json')));
  assert.deepEqual(saved.checks,result.checks);assert.equal(saved.error,result.error);
  assert.equal(saved.scenarioResult.session,session.name);assert.equal(saved.scenarioResult.owner,owner.name);
  assert.deepEqual(saved.scenarioResult.participants.map(p=>p.name),['primary','secondary']);
 }
 assert.throws(()=>write.call(owner,result,[owner]),/distinct owned sessions/);
 assert.throws(()=>write.call(owner,result,[{name:'unknown',evidence:'/unowned'}]),/distinct owned sessions/);
});
for(const missing of [true,false])test((missing?'missing':'failed')+' companion proof cannot hide behind a passing primary',async t=>{
 const f=fixture(t);f.api.seal(f.inventoryFile);await artifact(f);const cleanupPath=stages(f);
 const result=path.join(f.runDir,'ui/companion/result.json');fs.mkdirSync(path.dirname(result),{recursive:true});
 if(!missing)fs.writeFileSync(result,JSON.stringify({checks:[{name:'second window assertion',passed:false}]}));
 fs.writeFileSync(path.join(f.runDir,'stage-manifests','companion.json'),JSON.stringify({stage:'UI composer',sourceCommit:'a'.repeat(40),result}));
 assert.equal((await f.api.finish({runDir:f.runDir,cleanupPath,exitCode:0})).completeGreen,false);
});

test('actual qualified transcript report shape retains all12contexts and its separate T05scrollcase',()=>{
 const rows=producer.transcriptRecords();assert.equal(rows.length,19);assert.equal(new Set(rows.map(r=>r.key)).size,13);
 assert.equal(rows.filter(r=>r.ids.includes('T05')).length,1);
});

test('explicit Cargo fallback remains usable but cannot reserve a Nextest release receipt',()=>{
 const result=producer.create({root:'/unused',args:['--rust-jobs=0'],options:{...options,rustJobs:0},startedMs:Date.now(),invoke:()=>{throw Error('diagnostic must not fingerprint/reserve')}});
 assert.equal(result.eligible,false);
});

test('missing required source entrypoint fails before expensive release preparation',t=>{
 const f=fixture(t);fs.unlinkSync(path.join(f.root,'test/browser/transcript-rendering.js'));
 assert.throws(()=>producer.validateSourcePlan(f.root,producer.plan(f.root,options)),/Required stage source entrypoint missing before release preparation:.*transcript-rendering/);
});


test('a sealed run retains its exact-input catalog origin after the reusable cache is removed',t=>{
 const f=fixture(t),cache=require('../../scripts/test-inventory-cache'),binary=path.join(f.root,'daemon/src/lib.rs');
 const binding={source:f.rust.source,binaries:cache.binaryInputs([{file:binary,id:'fixture::binary'}])};
 const rust={...f.rust,compiled_inputs:binding,binary_count:1,all:4,runnable:3,ignored:1,ordinary:1,exclusive:2,
  cases:['ordinary','exclusive','stdio','ignored'].map((name,i)=>JSON.stringify([binary,name,i===3]))};
 const store=path.join(f.root,'.test-all-logs/rust-inventory-cache'),origin=cache.write(store,binding,rust);
 fs.writeFileSync(f.inventoryFile,JSON.stringify(rust));f.api.seal(f.inventoryFile);
 const archived=path.join(f.api.dir,'rust-inventory-origin.json');assert.deepEqual(JSON.parse(fs.readFileSync(archived)).receipt,rust);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.api.dir,'rust-inventory.json'))),rust);
 fs.rmSync(store,{recursive:true});assert(fs.readFileSync(archived).length>0,'run receipt is independent of cache lifetime');
 const missing=fixture(t);fs.writeFileSync(missing.inventoryFile,JSON.stringify(rust));assert.throws(()=>missing.api.seal(missing.inventoryFile),/catalog origin missing/);
});
test('phone coverage reads only the runner summary lines and skips dependency installs',()=>{
 const ctx={inventory:{cases:{}},runDir:os.tmpdir()};
 const vitest='  1 working · 3 failed  [pulse]\n Test Files  18 passed (18)\n      Tests  183 passed (183)\n';
 assert.deepEqual(producer.collectCoverage('Phone model (phone/model: types, vitest)',vitest,'',ctx).coverage.observed.summary,[' Test Files  18 passed (18)','      Tests  183 passed (183)']);
 producer.collectCoverage('Phone app (phone: generated files, lint, types, jest)','Tests:       583 passed, 583 total\n','',ctx);
 assert.throws(()=>producer.collectCoverage('Phone app (phone: generated files, lint, types, jest)','Tests:       2 failed, 581 passed, 583 total\n','',ctx),/phone test summary/);
 assert.throws(()=>producer.collectCoverage('Phone core (phone/core: types, vitest)','3 failed fixture\n','',ctx),/phone test summary/);
 producer.collectCoverage('Phone model (phone/model): install phone/model','added 87 packages in 559ms\n','',ctx);
});
