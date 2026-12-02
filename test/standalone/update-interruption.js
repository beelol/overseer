// Real SIGKILL at filesystem transition boundaries, using the actual macOS system bridge to atomic exchange.
// Synthetic app directories and lease only; no app/daemon/provider/owner window is started.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const updater=require('../../standalone/update.cjs'),atomic=require('../../standalone/atomic-update.cjs');
if(process.argv[2]==='child'){
 const plan=JSON.parse(fs.readFileSync(process.argv[3],'utf8')),phase=process.argv[4],control=process.argv[5];
 const rm=fs.rmSync,rename=fs.renameSync;
 const stop=()=>process.kill(process.pid,'SIGKILL');
 fs.rmSync=(file,options)=>{const result=rm(file,options);if(file===(plan.kind==='install'?plan.previous:plan.failed)&&phase==='backup-removed')stop();return result;};
 fs.renameSync=(first,second)=>{const result=rename(first,second);if(phase==='old-first-rename'&&first===plan.app)stop();if(second===(plan.kind==='install'?plan.previous:plan.failed)&&phase==='backup-published')stop();return result;};
 const implementation=control?require(control):updater;
 const options={leaseModule:plan.leaseModule,validate:()=>true,isRunning:async()=>false,launch:async()=>{},checkpoint:stage=>{if(stage===phase)stop();}};
 (plan.kind==='install'?implementation.install(plan,options):implementation.rollback({...plan,...options})).then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
}else{
 (async()=>{
  assert.equal(process.platform,'darwin','this check requires actual macOS renamex_np');
  const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-update-interrupt-'))),results=[];
  function fixture(name,kind){
   const root=path.join(top,name);fs.mkdirSync(root);const app=path.join(root,'Overseer.app'),staged=path.join(root,'staged.app'),previous=path.join(root,'previous.app'),failed=path.join(root,'failed-update.app');
   const content=(folder,value,version)=>{const meta=path.join(folder,'Contents/Resources/app/overseer-native');fs.mkdirSync(meta,{recursive:true});fs.writeFileSync(path.join(folder,'content'),value);fs.writeFileSync(path.join(meta,'release.json'),JSON.stringify({version,dataMin:27,dataMax:27}));};
   content(app,'current','0.1.0');content(staged,'replacement','0.2.0');content(previous,kind==='rollback'?'prior':'older',kind==='rollback'?'0.0.9':'0.0.8');content(failed,'earlier-failure','0.0.7');
   const home=path.join(root,'private-home');fs.mkdirSync(home);fs.writeFileSync(path.join(home,'dirty-buffer'),'keep unsaved words');
   const leaseModule=path.join(root,'lease.cjs');fs.writeFileSync(leaseModule,"const fs=require('fs');exports.prepare=async()=>{const fd=fs.openSync('/dev/null','r');return{hello:{data_schema_version:27},childFd:fd,cancel:async()=>{},close:()=>fs.closeSync(fd)}}");
   const plan={root,app,staged,previous,failed,leaseModule,kind,home,release:{version:'0.2.0',dataMin:27,dataMax:27}};const planFile=path.join(root,'plan.json');fs.writeFileSync(planFile,JSON.stringify(plan));return{...plan,planFile};
  }
  try{
   const control=process.env.OVERSEER_UPDATE_CONTROL_MODULE;
   if(control){
    const plan=fixture('old-two-rename-control','install'),result=cp.spawnSync(process.execPath,[__filename,'child',plan.planFile,'old-first-rename',control],{env:{PATH:'/usr/bin:/bin',HOME:plan.home},encoding:'utf8',timeout:30000});
    assert.equal(result.signal,'SIGKILL',result.stderr);assert(!fs.existsSync(plan.app),'old exact source exposes the missing app path');assert.equal(fs.readFileSync(path.join(plan.previous,'content'),'utf8'),'current');
    results.push({kind:'old-control',appPresent:false,signal:result.signal,sourceSha256:crypto.createHash('sha256').update(fs.readFileSync(control)).digest('hex')});
   }
   for(const kind of ['install','rollback'])for(const phase of ['prepared','exchanged','backup-removed','backup-published','finalized']){
    const plan=fixture(kind+'-'+phase,kind),result=cp.spawnSync(process.execPath,[__filename,'child',plan.planFile,phase],{env:{PATH:'/usr/bin:/bin',HOME:plan.home},encoding:'utf8',timeout:30000});
    assert.equal(result.signal,'SIGKILL',`${kind}/${phase}: ${result.stderr}`);assert(fs.existsSync(plan.app),`${kind}/${phase} must leave a normal app path`);
    const expected=phase==='prepared'?'current':kind==='install'?'replacement':'prior';assert.equal(fs.readFileSync(path.join(plan.app,'content'),'utf8'),expected);
    const recovery=atomic.recover(plan.root);assert(!atomic.pending(plan.root));assert.equal(fs.readFileSync(path.join(plan.app,'content'),'utf8'),expected,'recovery never removes/replaces current app');
    if(phase!=='prepared')assert.equal(fs.readFileSync(path.join(kind==='install'?plan.previous:plan.failed,'content'),'utf8'),'current');
    assert.equal(fs.readFileSync(path.join(plan.home,'dirty-buffer'),'utf8'),'keep unsaved words');
    assert.equal(atomic.recover(plan.root).status,'none','recovery is idempotent');results.push({kind,phase,appPresent:true,signal:result.signal,recovery});
   }
   for(const kind of ['install','rollback']){
    const plan=fixture(kind+'-launch-failure',kind),options={leaseModule:plan.leaseModule,validate:()=>true,isRunning:()=>false,launch:async()=>{throw Error('fixture launch failed');}};
    await assert.rejects(()=>kind==='install'?updater.install(plan,options):updater.rollback({...plan,...options}),/fixture launch failed/);
    assert.equal(fs.readFileSync(path.join(plan.app,'content'),'utf8'),'current');assert(!atomic.pending(plan.root));results.push({kind,phase:'launch-failure',appPresent:true});
   }
   console.log(JSON.stringify({checks:results,exchangeBackend:'macOS system JXA renamex_np(RENAME_SWAP)',runtimeSha256:crypto.createHash('sha256').update(fs.readFileSync('/usr/bin/osascript')).digest('hex'),limits:['Synthetic apps and fixture lease, actual kernel atomic exchange and SIGKILL.','No physical power failure, actual app launch, signing or owner UI proof.']},null,2));
  }finally{fs.rmSync(top,{recursive:true,force:true});}
 })().catch(error=>{console.error(error);process.exitCode=1});
}
