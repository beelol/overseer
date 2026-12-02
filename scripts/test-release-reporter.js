'use strict';
// Producer for release-receipt's existing schema. Diagnostics never issue qualification.
const fs=require('fs'),path=require('path'),cp=require('child_process'),receipt=require('./release-receipt');
const LEGACY='Browser UI (accounts, composer widths, Home layout and Grid filters)',TRANSCRIPT='Browser Agent transcripts (T01-T07)';
const browserMarkers={
 'Automatic accounts rendered contract':'Shared automatic accounts rendered contract',
 '16 popover layouts':'16 popover layouts PASS','10 composer widths':'10 composer widths PASS',
 'AC-260 repository picker':'AC-260 browser repository picker PASS',
 'Home layout (20 messages, two sizes)':'Home layout at both sizes with 20 messages and Continuity notice PASS',
 '4 Agent Grid filters':'4 Agent Grid filter behaviors PASS',
};
const notices=require('./test-agent-notices-proof');
const widths=require('./test-review-width-proof');
const GENERATED=require('../extension/scripts/package-provenance').GENERATED;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function command(root,cmd,args){const r=cp.spawnSync(cmd,args,{cwd:root,encoding:'utf8',maxBuffer:256*1024*1024});if(r.error||r.status!==0||r.signal)throw Error(cmd+' reporter command failed: '+(r.error?.message||r.signal||r.status));return r.stdout;}
function cleanRevision(root,invoke=command){
 try{
  const status=invoke(root,'git',['status','--porcelain','-z']);
  if(status.split('\0').filter(Boolean).some(row=>!GENERATED.has(row.slice(3))))return null;
  const commit=invoke(root,'git',['rev-parse','HEAD']).trim();return /^[a-f0-9]{40,64}$/.test(commit)?commit:null;
 }catch{return null;}
}
function transcriptRecords(){
 const rows=[];
 for(const theme of ['Overseer Dark','Overseer Light','Overseer'])for(const width of [1600,900])for(const ids of [['T01','T02','T03'],['T04']])rows.push({key:theme+'@'+width,ids});
 for(const theme of ['Overseer Dark','Overseer Light'])for(const width of [640,480,360])rows.push({key:theme+'@'+width,ids:['T06','T07']});
 rows.push({key:'Overseer Dark@900x500',ids:['T05']});return rows;
}
function plan(root,options){
 const ui=fs.readdirSync(path.join(root,'test/ui')).filter(n=>/^scenario-.+\.js$/.test(n)).map(n=>n.slice(9,-3)).filter(n=>{const head=fs.readFileSync(path.join(root,'test/ui/scenario-'+n+'.js'),'utf8').split('\n')[0];return n!=='perf'&&!/LIVE|ON SCREEN/.test(head)}).sort();
 const mappedNotices=notices.replacement(ui,options);
 const mappedWidths=widths.replacement(ui,options);
 if(mappedWidths)widths.validateLegacySource(root);
 if(mappedNotices)notices.validateLegacySource(root);
 const unit=fs.readdirSync(path.join(root,'test/unit')).filter(n=>n.endsWith('.js')&&n!=='run.js').sort();
 const contracts={};const add=(id,source,marker,checks=false)=>{contracts[id]={sourcePaths:Array.isArray(source)?source:[source],...(marker?{marker:{stream:'combined',includes:marker}}:{exitOnly:true}),...(checks?{requireChecks:true}:{})}};
 add('Test-all output evidence (test/scripts)','scripts/test-all');
 for(const [id,file]of [['Prepare shared Rust test binaries','scripts/test-all'],['Rust inventory (Cargo/Nextest exact cases)',['scripts/test-inventory.js','scripts/test-inventory-cache.js']]])add(id,file,id.startsWith('Rust inventory')?'Rust inventory matched:':null);
 add('Rust (cargo nextest run --workspace)','.config/nextest.toml','Summary');add('Rust (isolated timing checks)','.config/nextest.toml','Summary');
 add(require('./test-rust-stdio').stage,['.config/nextest.toml','scripts/test-rust-stdio.js','scripts/test-all'],'Summary');
 add('Rust doctests (cargo test --workspace --doc)','Cargo.toml','test result:');
 add('Pinned YAML language VSIX (standalone editor tests)','test/standalone/fetch-yaml-pin.js');
 add('Pinned pnpm release (Rust and UI tests)','scripts/fetch-test-pnpm');
 add('Unit (test/unit)','test/unit/run.js','passed');add('Check (extension sources)','extension/package.json');add('Links (README and ledger)','scripts/check-links','0 broken');
 for(const [id,file]of [['Phone model (phone/model: types, vitest)','phone/model/package.json'],['Phone app (phone: generated files, lint, types, jest)','phone/package.json'],['Phone core (phone/core: types, vitest)','phone/core/package.json']])add(id,file,'passed');
 add('Dev daemons (test/dev)','test/dev/run.js','passed');add('Guided owner tests (test/dev/guided.js)','test/dev/guided.js','passed');add('Deploy (test/deploy)','test/deploy/run.js','passed');
 add('Prepare pinned Chromium','test/browser/package-lock.json');add(LEGACY,'test/ui/automatic-accounts.js','Shared automatic accounts rendered contract');
 add(TRANSCRIPT,['scripts/test-browser-artifact.js','test/browser/transcript-rendering.js'],'Shipped Agent transcript contracts T01-T07 PASS (12 isolated theme/width contexts)');
 if(mappedNotices){add('Prepare Agent notice browser assets','scripts/test-browser-artifact.js');add(notices.STAGE,['scripts/test-browser-artifact.js','scripts/test-agent-notices-proof.js','test/browser/agent-notices.js','test/browser/agent-notices-map.json','test/ui/agent-notices-contract.js'],notices.MARKER);}
 if(mappedWidths){add('Prepare review width browser assets','scripts/test-browser-artifact.js');add(widths.STAGE,['scripts/test-browser-artifact.js','scripts/test-review-width-proof.js','test/browser/review-width.js','test/browser/review-width-map.json','test/browser/review-width-inputs.json','test/ui/review-width-contract.js'],widths.MARKER);}
 const inline=options.overlap&&options.jobs>1;
 for(const name of ui)if(!(inline&&name==='composer-responsive')&&!(mappedNotices&&name==='agent-notices')&&!(mappedWidths&&name==='review-width'))add('UI '+name,['test/ui/scenario-'+name+'.js','test/ui/harness.js'], 'SCENARIO PASSED',true);
 if(contracts['UI continuity'])contracts['UI continuity'].sourcePaths.push('test/ui/resize-webview.js');
 if(contracts['UI agent-grid'])contracts['UI agent-grid'].sourcePaths.push('test/ui/agent-notices-native-smoke.js','test/ui/agent-notices-contract.js');
 if(inline)contracts['UI composer'].sourcePaths.push('test/ui/composer-responsive-check.js');
 // The one UI host: the hidden isolated standalone app, built once from the run's VSIX.
 add(require('./test-ui-hosts').STAGE,['scripts/test-ui-hosts.js','scripts/standalone','standalone/shell.js']);
 // Browser contracts read the packaged extension from the VSIX itself (there is no VS Code profile seed).
 add('Prepare packaged browser assets','scripts/test-browser-artifact.js');
 // The UI checks consume a test build of the checkout (package.js --test-hooks), never the deploy test's release VSIX.
 add('Build the VSIX','extension/scripts/package.js');
 add('Leftovers','test/processes.js');
 for(const [dir,label]of [['extension/tooling/vsce','VSIX packaging tool (extension/tooling/vsce)'],['phone','Unit and phone app dependencies (phone)'],['phone/model','Phone model (phone/model)'],['phone/core','Phone core (phone/core)'],['test/browser','Browser UI dependencies (test/browser)'],['extension/branch-diff/tooling/review','Review build tool (extension/branch-diff/tooling/review)']]){
  if(!fs.existsSync(path.join(root,dir,'node_modules')))add(label+': install '+dir,dir+'/package-lock.json');
 }
 return{stages:Object.keys(contracts),contracts,cases:{rust:[],rustIgnored:[],unit,ui,browser:[...Object.keys(browserMarkers),'Agent transcripts T01-T07 (12 contexts)','Audit presentation matrix (32 cases)',...(mappedNotices?[notices.ID]:[]),...(mappedWidths?[widths.ID]:[])]},partitions:{ordinary:[],exclusive:[]}};
}
function parsedRust(text,partition){const result=[];for(const line of text.replace(/\x1b\[[0-9;]*m/g,'').split('\n')){const m=line.match(/^\s*PASS \[\s*[\d.]+s\] \(\s*\d+\/\d+\) (\S+) (.+?)\s*$/);if(m)result.push({kind:'rust',id:m[1]+' '+m[2],partition,status:'passed',attempts:1});}return result;}
function caseRow(kind,id){return{kind,id,status:'passed',attempts:1};}
function collectCoverage(stage,stdout,stderr,{inventory,runDir,sourceCommit,artifact,stageStartedMs,stageFinishedMs}){
 let cases=[],checks=[],observed;
 if(['Dev daemons (test/dev)','Guided owner tests (test/dev/guided.js)','Deploy (test/deploy)'].includes(stage)){
  const summary=[...stdout.matchAll(/(\d+) of (\d+) passed/g)].at(-1);
  if(!summary||Number(summary[1])<1||summary[1]!==summary[2])throw Error('Actual full stage count missing/failed: '+stage);
  observed={passed:Number(summary[1]),total:Number(summary[2])};
 }
 if(stage.startsWith('Phone ')&&!stage.includes(': install ')){
  const text=(stdout+'\n'+stderr).replace(/\x1b\[[0-9;]*m/g,'');
  // Only the runners' own summary lines count: test output may print fixtures such as "3 failed".
  const summary=text.split('\n').filter(line=>/^\s*(Test Files|Tests):?\s/.test(line));
  if(!summary.some(line=>/^\s*Tests:?[^\n]*\b[1-9]\d* passed/.test(line))||summary.some(line=>/\b[1-9]\d* failed/.test(line)))throw Error('Actual phone test summary missing/failed');
  observed={summary};
 }
 if(stage==='Rust (cargo nextest run --workspace)'||stage==='Rust (isolated timing checks)'||stage===require('./test-rust-stdio').stage)cases=parsedRust(stderr,stage.includes('isolated')?'exclusive':'ordinary');
 if(stage==='Rust inventory (Cargo/Nextest exact cases)')cases=inventory.cases.rustIgnored.map(id=>({kind:'rustIgnored',id,status:'ignored',attempts:0}));
 if(stage==='Unit (test/unit)')for(const m of stdout.matchAll(/^ok\s+(\S+\.js) \(\d+ms\)\s*$/gm))cases.push(caseRow('unit',m[1]));
 if(stage===LEGACY)for(const[id,marker]of Object.entries(browserMarkers))if(stdout.includes(marker))cases.push(caseRow('browser',id));
 if(stage===TRANSCRIPT&&stdout.includes('Shipped Agent transcript contracts T01-T07 PASS (12 isolated theme/width contexts)')){
  observed=read(path.join(runDir,'browser-transcript/transcript-result.json'));
  const key=row=>row.key+' '+[...row.ids].sort().join(',');
  require('./test-inventory').requireSame(observed.results.map(key),transcriptRecords().map(key),'Transcript actual 12 contexts plus T05 scroll');
  require('./test-inventory').requireSame(observed.negatives.filter(n=>n.detected===true).map(n=>n.id),['T01','T02','T03','T04','T05','T06','T07'],'Transcript actual negative inventory');
  cases.push(caseRow('browser','Agent transcripts T01-T07 (12 contexts)'));
 }
 if(stage===notices.STAGE){
  if(!stdout.includes(notices.MARKER))throw Error('B01 actual success marker missing');
  observed=notices.consume({runDir,runId:path.basename(runDir),sourceCommit,artifact,stageStartedMs,stageFinishedMs});
  cases.push(caseRow('browser',notices.ID),caseRow('ui','agent-notices'));
 }
 if(stage===widths.STAGE){
  if(!stdout.includes(widths.MARKER))throw Error('B02 actual success marker missing');
  observed=widths.consume({runDir,runId:path.basename(runDir),sourceCommit,artifact,stageStartedMs,stageFinishedMs});
  cases.push(caseRow('browser',widths.ID),caseRow('ui','review-width'));
 }
 if(stage.startsWith('UI ')){
  const dir=path.join(runDir,'stage-manifests');
  const manifests=fs.existsSync(dir)?fs.readdirSync(dir).map(f=>read(path.join(dir,f))).filter(m=>m.stage===stage):[];
  if(!manifests.length)throw Error('Actual UI checks manifest missing: '+stage);
  for(const manifest of manifests){
   if(manifest.sourceCommit!==sourceCommit||!path.resolve(manifest.result).startsWith(path.resolve(runDir)+path.sep))throw Error('UI checks identity/path mismatch');
   checks.push(manifest.result);
  }
  const values=checks.map(read);if(values.some(v=>v.error||!v.checks?.length||v.checks.some(c=>!receipt.successfulCheck(c))))throw Error('UI reported incomplete/failed checks: '+stage);
  if(stage==='UI agent-grid'&&inventory.stages.includes(notices.STAGE)&&!values.flatMap(v=>v.checks).some(c=>c.name===notices.SMOKE&&receipt.successfulCheck(c)))throw Error('B01 retained native embedding smoke missing');
  cases.push(caseRow('ui',stage.slice(3)));
  if(stage==='UI composer'&&!inventory.stages.includes('UI composer-responsive')){
   const all=values.flatMap(v=>v.checks);
   for(const prefix of ['Overseer Dark home choices at editor 640px','Overseer Light home choices at editor 360px'])if(!all.some(c=>c.name.startsWith(prefix)&&receipt.successfulCheck(c)))throw Error('Inline responsive native geometry missing');
   cases.push(caseRow('ui','composer-responsive'));
  }
  if(stage==='UI audit'){
   const matrix=values.flatMap(v=>v.presentationMatrix||[]);
   if(matrix.length!==32||new Set(matrix.map(r=>r.name+' '+r.key)).size!==32||matrix.some(r=>!r.values?.length||r.values.some(v=>v.missing||v.overflow?.length||v.longRuns?.length||v.unnamed?.length)))throw Error('Audit actual 32-case renderer inventory incomplete');
   cases.push(caseRow('browser','Audit presentation matrix (32 cases)'));
  }
 }
 return{coverage:{schema:1,stageId:stage,sourceCommit,cases,...(observed?{observed}: {})},checks};
}
function validateSourcePlan(root,planned){
 for(const [stage,contract] of Object.entries(planned.contracts))for(const file of contract.sourcePaths)if(!fs.existsSync(path.join(root,file))||!fs.statSync(path.join(root,file)).isFile())throw Error('Required stage source entrypoint missing before release preparation: '+stage+' '+file);
}
function create({root,args,options,startedMs,historyDir=path.join(root,'.test-all-logs/release-history'),attachExit=true,invoke=command}){
 const diagnostic=args.some(a=>!/^--(?:jobs|rust-jobs)=/.test(a)&&!['--overlap','--no-overlap'].includes(a))||options.serial||options.rustJobs===0||process.env.OVERSEER_AUDIT_BROWSER_MATRIX==='0';
 if(diagnostic){console.log('Release receipt: UNQUALIFIED diagnostic invocation');return{eligible:false,seal(){},failedPreparation(){},artifact:async()=>{},finish:async()=>({qualified:false,diagnostic:true}),env:{}};}
 const sourceCommit=cleanRevision(root,invoke),files=invoke(root,'git',['ls-files','-z']).split('\0').filter(name=>name&&!GENERATED.has(name));
 if(!sourceCommit)throw Error('Normal release receipt requires committed immutable source');
 const runtime=files.filter(f=>/^(daemon\/src\/|tui\/src\/|extension\/|Cargo\.|[^/]+\/Cargo\.toml)/.test(f)),test=files.filter(f=>!runtime.includes(f));
 const inputs={runtime:receipt.fingerprintFiles(root,runtime),test:receipt.fingerprintFiles(root,test)};
 const config={mode:'release-full',full:true,scoped:false,noUi:false,cancelled:false,retries:0,only:[],live:false,perf:false,uiWorkers:options.jobs,rustWorkers:options.rustJobs,overlap:options.overlap,fixtureWorkers:options.fixtureWorkers};
 const planned=plan(root,options);validateSourcePlan(root,planned);
 const reserved=receipt.reserve({historyDir,sourceRoot:root,sourceCommit,inputs,config,startedMs});
 fs.writeFileSync(path.join(reserved.dir,'planned-stages.json'),JSON.stringify(planned,null,2));
 const generated=()=>[...GENERATED].map(name=>{const file=path.join(root,name);if(!fs.existsSync(file))return{path:name,sha256:null};const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Generated output is not a regular file: '+name);return{path:name,mode:stat.mode&0o777,sha256:receipt.sha(fs.readFileSync(file))};});
 const generatedBefore=generated();
 let consumedArtifact,run,done=false,readyResolve;const ready=new Promise(resolve=>{readyResolve=resolve});
 const preparationError=error=>{if(!fs.existsSync(path.join(reserved.dir,'preparation-failure.json')))fs.writeFileSync(path.join(reserved.dir,'preparation-failure.json'),JSON.stringify({error:String(error),atMs:Date.now()},null,2));readyResolve(false);};
 const api={eligible:true,dir:reserved.dir,env:{OVERSEER_TEST_SOURCE:sourceCommit,OVERSEER_TEST_STAGE_MANIFEST:'1'},
  failedPreparation:preparationError,
  seal(file){try{const rust=read(file);if(rust.source!==sourceCommit)throw Error('Compiled inventory source mismatch');
    // Preserve the original read-only comparison and freshly rebound executable
    // inputs beside each run. Cached catalogs never replace observed Rust cases.
    if(rust.compiled_inputs){
     const cache=require('./test-inventory-cache'),origin=cache.read(path.join(root,'.test-all-logs/rust-inventory-cache'),rust.compiled_inputs);
     if(!origin||rust.compiled_inputs.source!==sourceCommit)throw Error('Exact-input catalog origin missing');
     const raw=fs.readFileSync(origin.file);if(receipt.sha(raw)!==origin.sha256)throw Error('Catalog origin changed');
     fs.writeFileSync(path.join(reserved.dir,'rust-inventory-origin.json'),raw,{flag:'wx',mode:0o600});
     fs.writeFileSync(path.join(reserved.dir,'rust-inventory.json'),JSON.stringify(rust,null,2)+'\n',{flag:'wx',mode:0o600});
    }
    planned.cases.rust=rust.stable.runnable;planned.cases.rustIgnored=rust.stable.ignored;planned.partitions=rust.stable.partitions;
    const toolchain={node:process.version,rustc:rust.toolchain,cargo:invoke(root,'cargo',['--version']),nextest:rust.nextest,platform:process.platform,arch:process.arch};
    run=receipt.start({...reserved,inventory:planned,toolchain});readyResolve(true);
   }catch(error){preparationError(error);throw error;}},
  async artifact(file){if(await ready)return consumedArtifact=await run.recordArtifact(file);},
  async finish({runDir,cleanupPath,exitCode}){
   if(!run){preparationError('Required compiled inventory did not seal');done=true;return{completeGreen:false,failure:'Required compiled inventory did not seal',dir:reserved.dir};}
   const collectorErrors=[];
   for(const name of fs.readdirSync(runDir).filter(n=>/^\d+-/.test(n)).sort()){
    const dir=path.join(runDir,name),resultPath=path.join(dir,'result.json');
    try{
     const result=read(resultPath),stdout=fs.readFileSync(path.join(dir,'stdout.log'),'utf8'),stderr=fs.readFileSync(path.join(dir,'stderr.log'),'utf8');
     if(!planned.stages.includes(result.stage))throw Error('Unknown full-release stage '+result.stage);
     let proof;
     try{proof=collectCoverage(result.stage,stdout,stderr,{inventory:planned,runDir,sourceCommit,artifact:consumedArtifact,stageStartedMs:result.started_ms,stageFinishedMs:result.finished_ms});}
     catch(error){collectorErrors.push(result.stage+': '+error.message);proof={coverage:{schema:1,stageId:result.stage,sourceCommit,cases:[],observationError:error.message},checks:[]};}
     const coveragePath=path.join(dir,'release-coverage.json');fs.writeFileSync(coveragePath,JSON.stringify(proof.coverage,null,2));
     run.recordStage({id:result.stage,resultPath,coveragePath,checkPaths:proof.checks});
    }catch(error){
     collectorErrors.push(name+': '+error.message);
     // Keep unexpected/failed raw output even though it cannot satisfy a contract.
     for(const file of ['result.json','stdout.log','stderr.log']){const from=path.join(dir,file);if(fs.existsSync(from))fs.copyFileSync(from,path.join(reserved.dir,'unqualified-'+name+'-'+file));}
    }
   }
   const collectorFailure=collectorErrors.join('; ');
   if(collectorFailure){exitCode=1;fs.writeFileSync(path.join(reserved.dir,'collector-failure.json'),JSON.stringify({errors:collectorErrors},null,2));}
   fs.writeFileSync(path.join(reserved.dir,'generated-output-hashes.json'),JSON.stringify({declaredBy:'extension/scripts/package-provenance.js',before:generatedBefore,after:generated()},null,2));
   const final=run.finalize({exitCode,cleanupPath,cancelled:false});done=true;
   console.log('Release receipt: '+(final.completeGreen?'COMPLETE GREEN ':'UNQUALIFIED ')+(collectorFailure||final.failure||'')+' '+final.path);

   return final;
  },
 };
 const onExit=code=>{if(!done){if(run){run.finalize({exitCode:code||1,cancelled:true});}else preparationError('Interrupted before inventory seal (exit '+code+')');}};
 if(typeof attachExit==='function')attachExit(onExit);else if(attachExit)process.once('exit',onExit);
 return api;
}
module.exports={create,plan,validateSourcePlan,collectCoverage,parsedRust,browserMarkers,cleanRevision,transcriptRecords};

if(require.main===module){
 const [action,historyDir,output]=process.argv.slice(2);
 if(action!=='qualify'||!historyDir||!output){console.error('Usage: node scripts/test-release-reporter.js qualify HISTORY OUTPUT');process.exitCode=1;}
 else receipt.qualify({historyDir,output}).then(()=>console.log('Qualified three consecutive full runs: '+output)).catch(error=>{console.error(error.message);process.exitCode=1});
}
