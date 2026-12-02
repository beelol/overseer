// Real daemon admission lease + orphaned actual system exchange process.
// No app windows, provider calls or owner daemon/configuration are involved.
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),assert=require('assert');
const moduleRoot=process.env.OVERSEER_UPDATE_MODULE_ROOT;
const moduleFile=name=>moduleRoot?path.join(moduleRoot,name):path.resolve(__dirname,'../../standalone',name);
const leaseFile=moduleRoot?path.join(moduleRoot,'deploy-lease.cjs'):path.resolve(__dirname,'../../scripts/deploy-lease.js');
const atomic=require(moduleFile('atomic-update.cjs')),leaseApi=require(leaseFile);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(test,why){const end=Date.now()+15000;while(true){const value=await test();if(value)return value;if(Date.now()>end)throw Error(why);await sleep(20);}}
if(process.argv[2]==='child'){
 const plan=JSON.parse(fs.readFileSync(process.argv[3],'utf8')),phase=process.argv[4],control=process.argv[5];
 const run=cp.execFileSync;
 cp.execFileSync=function(command,args,options){
  if(command==='/usr/bin/osascript'){
   args=[...args];const needle=phase==='before-parent'&&args[3].includes('if ($.getppid()')?'if ($.getppid()':'if ($.renamex_np';assert(args[3].includes(needle));
   const gate='ObjC.import("unistd"); ObjC.import("Foundation"); $(String($.getpid())).writeToFileAtomicallyEncodingError('+JSON.stringify(plan.entered)+',true,$.NSUTF8StringEncoding,null); while (!$.NSFileManager.defaultManager.fileExistsAtPath('+JSON.stringify(plan.releaseGate)+')) { $.NSThread.sleepForTimeInterval(0.01); } ';
   args[3]=args[3].replace(needle,gate+needle);
  }
  return run(command,args,options);
 };
 const options={socket:plan.socket,leaseModule:leaseFile,validate:()=>true,isRunning:async()=>false,launch:async()=>{}};
 if(control)options.exchange=(a,b,options)=>require(control).exchange(a,b,options);
 require(moduleFile('update.cjs')).install(plan,options).then(()=>process.exit(0),error=>{console.error(error);process.exit(1);});
}else{
 (async()=>{
  const binary=process.env.OVERSEER_INFLIGHT_DAEMON;assert(binary&&path.isAbsolute(binary),'exact private fixture daemon binary required');
  const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-inflight-'))),home=path.join(top,'daemon'),systemHome=path.join(top,'system-home'),temp=path.join(top,'temp'),socket=path.join(top,'daemon.sock');for(const dir of [home,systemHome,temp])fs.mkdirSync(dir);
  const env={PATH:path.dirname(process.execPath)+':/usr/bin:/bin:/usr/sbin:/sbin',HOME:systemHome,TMPDIR:temp,OVERSEER_HOME:home,OVERSEER_SOCKET:socket,OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_PUBLIC_STATUS:'off',OVERSEER_CLAUDE_PATH:'/nonexistent/inflight-fixture',OVERSEER_CODEX_PATH:'/nonexistent/inflight-fixture',OVERSEER_OPENCODE_PATH:'/nonexistent/inflight-fixture',OVERSEER_NOTIFY_COMMAND:'/usr/bin/true',OVERSEER_TEST_RUN:'private-inflight-update',...(moduleRoot?{OVERSEER_UPDATE_MODULE_ROOT:moduleRoot}:{})};
  fs.writeFileSync(path.join(top,'.ovs-test-run'),JSON.stringify({pid:process.pid,run:env.OVERSEER_TEST_RUN}));
  const log=fs.openSync(path.join(top,'daemon.log'),'w'),daemon=cp.spawn(binary,['serve'],{env,stdio:['ignore',log,log]});const children=[],gates=[],helpers=[],checks=[];
  function content(dir,value){fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'content'),value);}
  async function admitted(){try{return await leaseApi.prepare(socket,{required:true});}catch(error){if(error.code==='deployment_in_progress')return false;throw error;}}
  async function example(name,phase,control){
   const root=path.join(top,name);fs.mkdirSync(root);const app=path.join(root,'Overseer.app'),staged=path.join(root,'staged.app'),previous=path.join(root,'previous.app'),entered=path.join(root,'entered'),releaseGate=path.join(root,'release');gates.push(releaseGate);content(app,'old');content(staged,'new');
   const plan={root,app,staged,previous,entered,releaseGate,socket,release:{version:'0.2.0',dataMin:27,dataMax:27}},file=path.join(root,'plan.json');fs.writeFileSync(file,JSON.stringify(plan));
   const child=cp.spawn(process.execPath,[__filename,'child',file,phase,control||''],{env,stdio:['ignore','pipe','pipe']});children.push(child);let stderr='';child.stderr.on('data',data=>{stderr=(stderr+data).slice(-32768)});
   await until(()=>{if(child.exitCode!==null||child.signalCode)throw Error('updater exited before exchange gate: '+stderr);return fs.existsSync(entered)},'system bridge never reached inherited-lease gate');
   const helper=Number(fs.readFileSync(entered,'utf8'));assert(Number.isInteger(helper)&&helper>1);helpers.push(helper);
   assert(atomic.pending(root));child.kill('SIGKILL');await until(()=>child.signalCode,'updater did not exit after fixture SIGKILL');
   let next;
   if(control){
    next=await until(admitted,'old backend did not reproduce released-lease interval');
    assert.equal(atomic.recover(root).status,'not-swapped','new lease can prematurely clear old intent');
    fs.writeFileSync(releaseGate,'');await until(()=>fs.readFileSync(path.join(app,'content'),'utf8')==='new','old orphan did not reproduce late publication');
    checks.push({name,oldVulnerabilityReproduced:true,leaseReleasedBeforeChild:true,journalClearedBeforeLatePublication:true});
   }else{
    await assert.rejects(()=>leaseApi.prepare(socket,{required:true}),error=>error.code==='deployment_in_progress','orphaned bridge must keep admission excluded');
    assert(atomic.pending(root),'a new updater cannot clear live exchange intent');
    fs.writeFileSync(releaseGate,'');next=await until(admitted,'bridge did not release inherited lease on exit');
    const recovered=atomic.recover(root),expected=phase==='before-parent'?'old':'new';assert.equal(fs.readFileSync(path.join(app,'content'),'utf8'),expected);
    assert(!atomic.pending(root));if(expected==='new')assert.equal(fs.readFileSync(path.join(previous,'content'),'utf8'),'old');
    checks.push({name,leaseHeldUntilChildExit:true,recovery:recovered.status,app:expected});
   }
   await next.cancel();next.close();
   await until(()=>{try{process.kill(helper,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},'owned system bridge did not exit');
  }
  try{
   await until(()=>{if(daemon.exitCode!==null)throw Error('private daemon exited');return fs.existsSync(socket)},'private daemon did not listen');
   const ready=await until(admitted,'private daemon did not admit an idle update');await ready.cancel();ready.close();
   const control=process.env.OVERSEER_INFLIGHT_CONTROL_MODULE;if(control)await example('old-control','before-rename',control);
   await example('parent-dies-before-check','before-parent');await example('parent-dies-after-check','before-rename');
   console.log(JSON.stringify({checks,daemonBinary:binary,moduleRoot:moduleRoot||'source',limits:['Actual private daemon admission and system bridge, synthetic app dirs.','Fixture gates instrument only the test subprocess script. No app GUI or physical power failure.']},null,2));
  }finally{
   for(const gate of gates)fs.writeFileSync(gate,'');
   for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
   for(const helper of helpers)await until(()=>{try{process.kill(helper,0);return false;}catch{return true;}},'fixture bridge remained alive during cleanup');
   daemon.kill('SIGTERM');await until(()=>daemon.exitCode!==null||daemon.signalCode,'fixture daemon remained alive');fs.closeSync(log);fs.rmSync(top,{recursive:true,force:true});
  }
 })().catch(error=>{console.error(error);process.exitCode=1});
}
