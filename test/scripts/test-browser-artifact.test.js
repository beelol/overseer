const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os');
const {runTranscript,installedRoot,needed}=require('../../scripts/test-browser-artifact');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'browser-stage-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,'extension'));fs.writeFileSync(path.join(root,'extension/package.json'),JSON.stringify({version:'test'}));return root;}
test('mapped transcript scopes are required and unrelated scopes do not launch a browser',async t=>{const root=fixture(t);assert(needed(['chat']));assert(needed(['narrow-chat']));assert(!needed(['audit']));await runTranscript({names:['audit'],root,env:{},run:()=>assert.fail('unrelated browser scope')});});
test('actual packaged seed is reused and the explicit transcript stage cannot silently fail',async t=>{
 const root=fixture(t),seed=path.join(root,'seed'),installed=path.join(seed,'beelol.overseer-test');fs.mkdirSync(path.join(installed,'branch-diff/dist'),{recursive:true});fs.writeFileSync(path.join(installed,'branch-diff/dist/review.js'),'actual packaged fixture');fs.writeFileSync(path.join(installed,'package.json'),JSON.stringify({publisher:'beelol',name:'overseer'}));
 const calls=[];const ok=await runTranscript({names:['chat'],root,env:{OVERSEER_TEST_UI_EXTENSION_SEED:seed,OVERSEER_TEST_RUN:'ta-1-fixture'},run:async(...args)=>{calls.push(args);return false;}});
 assert.equal(ok,false);assert.equal(calls.length,1);assert.deepEqual(calls[0][2],['test/ui/automatic-accounts.js','--transcripts-only']);assert.equal(calls[0][3].env.OVERSEER_BROWSER_EXTENSION_ROOT,installed);assert(calls[0][3].okText.test('Shipped Agent transcript contracts T01-T07 PASS (12 isolated theme/width contexts)'));
});
test('no prepared seed extracts the consumed VSIX and extraction failure never skips green',async t=>{
 const root=fixture(t),calls=[];let extracted;
 const ok=await runTranscript({names:['narrow-chat'],root,env:{OVERSEER_TEST_UI_VSIX:'/private/input/exact.vsix',OVERSEER_TEST_RUN:'ta-1-fixture'},run:async(name,cmd,args,opts)=>{calls.push({name,cmd,args,opts});if(cmd==='unzip'){extracted=args.at(-1);return false;}return assert.fail('must not execute without packaged assets');}});
 assert.equal(ok,false);assert.equal(calls.length,1);assert.equal(calls[0].args[1],'/private/input/exact.vsix');assert.equal(fs.existsSync(extracted),false,'owned temporary assets cleaned on failure');
});
test('ambiguous installed artifacts are refused',t=>{const root=fixture(t),seed=path.join(root,'seed');for(const name of ['a','b']){const dir=path.join(seed,name);fs.mkdirSync(path.join(dir,'branch-diff/dist'),{recursive:true});fs.writeFileSync(path.join(dir,'branch-diff/dist/review.js'),'fixture');fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({publisher:'beelol',name:'overseer'}));}assert.throws(()=>installedRoot(seed),/one exact/);});

const noticeProof=require('../../scripts/test-agent-notices-proof');
function noticeFixture(t){
 const root=fixture(t),runId='ta-123-notices',sourceCommit='a'.repeat(40),runDir=path.join(root,'.test-all-logs',runId);
 fs.mkdirSync(path.join(runDir,'browser-agent-notices'),{recursive:true});
 const assets=Object.fromEntries(noticeProof.ASSETS.map((name,i)=>[name,String(i+1).repeat(64)]));
 const artifact={containerSha256:'b'.repeat(64),members:noticeProof.ASSETS.map(name=>({path:'extension/'+name,sha256:assets[name]}))};
 const observed={results:Array.from({length:7},(_,i)=>({id:'B01-0'+(i+1),ok:true})),negatives:Array.from({length:7},(_,i)=>({id:'B01-0'+(i+1),detected:true})),contexts:2,cleanup:{contextsClosed:true},errors:[],assets};
 const file=path.join(runDir,noticeProof.relative),write=()=>fs.writeFileSync(file,JSON.stringify(observed));write();
 const input={runDir,runId,sourceCommit,artifact,startedMs:Date.now()-1000,finishedMs:Date.now()+1000};
 return {root,file,observed,input,write};
}
test('B01 replacement is limited to defaults with the retained native Grid; explicit and serial remain native',()=>{
 const names=['agent-notices','agent-grid'];
 assert(noticeProof.replacement(names,{jobs:4,serial:false}));
 assert(!noticeProof.replacement(names,{jobs:1,serial:true}));
 assert(!noticeProof.replacement(names,{jobs:4,serial:false},['agent-notices']));
 assert(!noticeProof.replacement(['agent-notices'],{jobs:4,serial:false}));
});
test('actual B01 consumer binds and reads back complete source/run/VSIX evidence, not a marker',t=>{
 const f=noticeFixture(t);noticeProof.bind(f.input);
 assert.equal(noticeProof.consume({...f.input,stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs}).results.length,7);
 assert.throws(()=>noticeProof.consume({...f.input,sourceCommit:'c'.repeat(40),stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs}),/binding mismatch/);
 assert.throws(()=>noticeProof.consume({...f.input,runId:'ta-999-another',stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs}),/binding mismatch/);
 assert.throws(()=>noticeProof.consume({...f.input,artifact:{...f.input.artifact,containerSha256:'c'.repeat(64)},stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs}),/binding mismatch/);
 fs.appendFileSync(f.file,'\n');
 assert.throws(()=>noticeProof.consume({...f.input,stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs}),/tampered/);
});
test('B01 refuses missing, stale, partial, duplicated, failed-negative, wrong-asset or unclosed receipts',t=>{
 const mutations=[f=>fs.unlinkSync(f.file),f=>fs.utimesSync(f.file,0,0),f=>{f.observed.results.pop();f.write();},f=>{f.observed.negatives[6].id='B01-01';f.write();},f=>{f.observed.negatives[0].detected=false;f.write();},f=>{f.observed.assets[noticeProof.ASSETS[0]]='0'.repeat(64);f.write();},f=>{f.observed.cleanup.contextsClosed=false;f.write();}];
 for(const mutate of mutations){const f=noticeFixture(t);mutate(f);assert.throws(()=>noticeProof.bind(f.input));}
});

test('release collector requires the B01 receipt and retained actual native smoke',t=>{
 const producer=require('../../scripts/test-release-reporter'),f=noticeFixture(t);
 const context={inventory:{stages:[noticeProof.STAGE]},runDir:f.input.runDir,sourceCommit:f.input.sourceCommit,artifact:f.input.artifact,stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs};
 assert.throws(()=>producer.collectCoverage(noticeProof.STAGE,noticeProof.MARKER,'',context),/ENOENT/);
 noticeProof.bind(f.input);
 const observed=producer.collectCoverage(noticeProof.STAGE,noticeProof.MARKER,'',context);
 assert.deepEqual(observed.coverage.cases.map(c=>[c.kind,c.id]),[['browser',noticeProof.ID],['ui','agent-notices']]);
 assert.throws(()=>producer.collectCoverage(noticeProof.STAGE,'process exited green without cohort marker','',context),/marker missing/);
 const result=path.join(f.input.runDir,'ui/agent-grid/result.json'),manifests=path.join(f.input.runDir,'stage-manifests');fs.mkdirSync(path.dirname(result),{recursive:true});fs.mkdirSync(manifests);
 fs.writeFileSync(path.join(manifests,'grid.json'),JSON.stringify({stage:'UI agent-grid',sourceCommit:f.input.sourceCommit,result}));
 fs.writeFileSync(result,JSON.stringify({checks:[{name:'unrelated successful native check',ok:true}]}));
 assert.throws(()=>producer.collectCoverage('UI agent-grid','SCENARIO PASSED','',context),/retained native embedding smoke missing/);
 fs.writeFileSync(result,JSON.stringify({checks:[{name:noticeProof.SMOKE,ok:true}]}));
 assert.equal(producer.collectCoverage('UI agent-grid','SCENARIO PASSED','',context).coverage.cases[0].id,'agent-grid');
});
test('normal release inventory maps the old native case to B01, while one-worker diagnosis retains its window',()=>{
 const producer=require('../../scripts/test-release-reporter'),root=path.resolve(__dirname,'../..');
 const normal=producer.plan(root,{jobs:4,overlap:true});
 assert(normal.stages.includes(noticeProof.STAGE));assert(normal.stages.includes('Prepare Agent notice browser assets'));
 assert(!normal.stages.includes('UI agent-notices'));assert(normal.cases.ui.includes('agent-notices'));assert(normal.cases.browser.includes(noticeProof.ID));
 const serial=producer.plan(root,{jobs:1,overlap:false,serial:true});
 assert(serial.stages.includes('UI agent-notices'));assert(!serial.stages.includes(noticeProof.STAGE));
});

test('actual B01 artifact launcher consumes fresh receipt before permitting native replacement',async t=>{
 const root=fixture(t),cp=require('node:child_process'),yazl=require('../../extension/tooling/vsce/node_modules/yazl');
 fs.mkdirSync(path.join(root,'test/ui'),{recursive:true});fs.copyFileSync(path.resolve(__dirname,'../ui/scenario-agent-notices.js'),path.join(root,'test/ui/scenario-agent-notices.js'));
 fs.writeFileSync(path.join(root,'.gitignore'),'.test-all-logs/\n*.vsix\n');
 cp.execFileSync('git',['init','-q'],{cwd:root});cp.execFileSync('git',['add','.'],{cwd:root});cp.execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','fixture source'],{cwd:root});
 const source=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),vsix=path.join(root,'actual.vsix'),assets={};
 await new Promise(resolve=>{const zip=new yazl.ZipFile(),out=fs.createWriteStream(vsix);zip.outputStream.pipe(out);out.on('close',resolve);zip.addBuffer(Buffer.from('{}'),'extension/package.json');for(const name of noticeProof.ASSETS){const bytes=Buffer.from('actual ZIP member '+name);assets[name]=require('crypto').createHash('sha256').update(bytes).digest('hex');zip.addBuffer(bytes,'extension/'+name);}zip.end();});
 const runId='ta-123-artifact-launcher',runDir=path.join(root,'.test-all-logs',runId),calls=[];
 const ok=await require('../../scripts/test-browser-artifact').runAgentNotices({names:['agent-notices','agent-grid'],options:{jobs:4},root,env:{OVERSEER_TEST_SOURCE:source,OVERSEER_TEST_RUN:runId,OVERSEER_TEST_UI_VSIX:vsix},run:async(name,_command,args,options)=>{
  calls.push(name);if(name==='Prepare Agent notice browser assets'){assert.equal(args[1],vsix);return true;}
  assert.equal(name,noticeProof.STAGE);assert.deepEqual(args,['test/ui/automatic-accounts.js','--agent-notices-only']);
  const startedMs=Date.now()-10;
  const observed={results:Array.from({length:7},(_,i)=>({id:'B01-0'+(i+1),ok:true})),negatives:Array.from({length:7},(_,i)=>({id:'B01-0'+(i+1),detected:true})),contexts:2,cleanup:{contextsClosed:true},errors:[],assets};
  fs.writeFileSync(path.join(options.env.OVERSEER_AGENT_NOTICES_EVIDENCE,'agent-notices-result.json'),JSON.stringify(observed));
  return options.verifyResult({startedMs,finishedMs:Date.now()+1,status:0,stdout:noticeProof.MARKER});
 }});
 assert.equal(ok,true);assert.deepEqual(calls,['Prepare Agent notice browser assets',noticeProof.STAGE]);
 const binding=JSON.parse(fs.readFileSync(path.join(runDir,noticeProof.binding)));assert.equal(binding.sourceCommit,source);assert.equal(binding.runId,runId);
});


test('mapped B01 consumer rejects changed legacy scenario bytes while explicit native paths remain usable',async t=>{
 const root=fixture(t),legacy=path.join(root,'test/ui/scenario-agent-notices.js');fs.mkdirSync(path.dirname(legacy),{recursive:true});fs.copyFileSync(path.resolve(__dirname,'../ui/scenario-agent-notices.js'),legacy);
 assert.equal(noticeProof.validateLegacySource(root),true,'the exactly mapped legacy source is accepted');
 fs.appendFileSync(legacy,'\n// A newly added legacy assertion cannot disappear behind the old map.\n');
 assert.throws(()=>noticeProof.validateLegacySource(root),/legacy scenario changed/);
 const input={names:['agent-notices','agent-grid'],options:{jobs:4},root,env:{},run:()=>assert.fail('drift must reject before replacement stages')};
 await assert.rejects(require('../../scripts/test-browser-artifact').runAgentNotices(input),/legacy scenario changed/);
 assert.equal(await require('../../scripts/test-browser-artifact').runAgentNotices({...input,only:['agent-notices']}),false,'explicit old native check does not consume a stale migration');
 assert.equal(await require('../../scripts/test-browser-artifact').runAgentNotices({...input,options:{jobs:1,serial:true}}),false,'serial diagnosis keeps its original native path');
 const producer=require('../../scripts/test-release-reporter');
 // Exercise actual planner with a private copy of only the discovery inputs.
 for(const dir of ['test/unit','extension/tooling/vsce','phone','phone/model','phone/core','test/browser'])fs.mkdirSync(path.join(root,dir),{recursive:true});
 for(const name of ['agent-grid','composer','composer-responsive'])fs.writeFileSync(path.join(root,'test/ui/scenario-'+name+'.js'),'// fixture discovery only\n');
 assert.throws(()=>producer.plan(root,{jobs:4,overlap:true}),/legacy scenario changed/,'normal release planning cannot qualify a stale migration map');
 assert(producer.plan(root,{jobs:1,serial:true}).stages.includes('UI agent-notices'));
});

const widthProof=require('../../scripts/test-review-width-proof');
function widthFixture(t) {
 const root=fixture(t),runId='ta-123-width',sourceCommit='a'.repeat(40),runDir=path.join(root,'.test-all-logs',runId);
 fs.mkdirSync(path.join(runDir,'browser-review-width'),{recursive:true});
 const assets=Object.fromEntries(widthProof.ASSETS.map((name,i)=>[name,String(i+1).repeat(64)]));
 const artifact={containerSha256:'b'.repeat(64),members:widthProof.ASSETS.map(name=>({path:'extension/'+name,sha256:assets[name]}))};
 const map=require('../../test/browser/review-width-map.json');
 const audits=map.geometry.map(g=>({theme:g.theme,window:g.window,width:g.pane,height:g.height,toolbar:{ok:true,height:48},headers:[{ok:true,height:42}],hunks:4,overlaps:[],overflow:false,rowsWithoutIcon:[],card:['800 changed lines. Load Diff']}));
 const results=require('../../test/ui/review-width-contract').evaluateAudits(audits).map((r,i)=>({id:map.records[i].id,...r}));
 const observed={results,negatives:map.records.map(r=>({id:r.id,detected:true})),audits,contexts:2,cleanup:{contextsClosed:true},errors:[],assets};
 const file=path.join(runDir,widthProof.relative),write=()=>fs.writeFileSync(file,JSON.stringify(observed));write();
 return {root,file,observed,write,input:{runDir,runId,sourceCommit,artifact,startedMs:Date.now()-1000,finishedMs:Date.now()+1000}};
}
test('B02 only replaces the default renderer journey with real native companions retained',()=>{
 const names=['review-width','hunks','review','review-files'];
 assert(widthProof.replacement(names,{jobs:4,serial:false}));
 for(const missing of names)assert(!widthProof.replacement(names.filter(n=>n!==missing),{jobs:4,serial:false}));
 assert(!widthProof.replacement(names,{jobs:1,serial:true}));
 assert(!widthProof.replacement(names,{jobs:4,serial:false},['review-width']));
 const plan=require('../../scripts/test-release-reporter').plan(path.resolve(__dirname,'../..'),{jobs:4,overlap:true});
 assert(plan.stages.includes(widthProof.STAGE));assert(!plan.stages.includes('UI review-width'));
 for(const name of names.slice(1))assert(plan.stages.includes('UI '+name));
 assert(plan.cases.ui.includes('review-width'));assert(plan.cases.browser.includes(widthProof.ID));
});
test('B02 consumes fresh source/VSIX evidence and recomputes the original geometry predicates',t=>{
 const f=widthFixture(t);widthProof.bind(f.input);
 const context={...f.input,stageStartedMs:f.input.startedMs,stageFinishedMs:f.input.finishedMs};
 assert.equal(widthProof.consume(context).results.length,6);
 assert.throws(()=>widthProof.consume({...context,sourceCommit:'c'.repeat(40)}),/binding mismatch/);
 assert.throws(()=>widthProof.consume({...context,artifact:{...f.input.artifact,containerSha256:'c'.repeat(64)}}),/binding mismatch/);
 const producer=require('../../scripts/test-release-reporter');
 const coverage=producer.collectCoverage(widthProof.STAGE,widthProof.MARKER,'',{inventory:{stages:[widthProof.STAGE]},...context});
 assert.deepEqual(coverage.coverage.cases.map(r=>[r.kind,r.id]),[['browser',widthProof.ID],['ui','review-width']]);
 assert.throws(()=>producer.collectCoverage(widthProof.STAGE,'exit zero without original assertions','',{inventory:{stages:[widthProof.STAGE]},...context}),/marker missing/);
 fs.appendFileSync(f.file,'\n');assert.throws(()=>widthProof.consume(context),/tampered/);
});
test('B02 refuses missing viewports, fake passing flags, omitted checks, stale or wrong assets and unclosed contexts',t=>{
 const mutations=[f=>fs.unlinkSync(f.file),f=>fs.utimesSync(f.file,0,0),f=>f.observed.audits.pop(),f=>f.observed.audits[0].width++,f=>f.observed.audits[0].overlaps.push({file:'a.txt'}),f=>f.observed.results.pop(),f=>f.observed.negatives[0].detected=false,f=>f.observed.assets[widthProof.ASSETS[0]]='0'.repeat(64),f=>f.observed.cleanup.contextsClosed=false];
 for(const mutate of mutations) {const f=widthFixture(t);mutate(f);if(fs.existsSync(f.file)&&fs.statSync(f.file).mtimeMs>1000)f.write();assert.throws(()=>widthProof.bind(f.input));}
});
