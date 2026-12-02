// Actual lifecycle helpers with fake startup/OS transport. No real SDK, server,
// child process or signal. No timing/performance claim is made by these cases.
const assert=require('assert'),fs=require('fs'),cp=require('child_process'),path=require('path');
const {createNativeProofCleanup,stopOwnedProcessGroups}=require('../ui/phone-dev-instance-lifecycle');
(async()=>{
 const {startRegisteredAndroid}=await import('../ui/phone-dev-android.mjs');
 const root=fs.mkdtempSync('/private/tmp/ovs-android-ac210-startup-unit-');
 fs.writeFileSync(path.join(root,'android-target.json'),'owned fixture');
 let selected=null,simulator=null,cleanupCalls=0,pending;
 const resource={target:{serial:'emulator-5680'},cleanup:()=>pending||(pending=(async()=>{cleanupCalls++;throw Error('fixture uncertain process-group cleanup');})())};
 try{
  await assert.rejects(startRegisteredAndroid(resource,value=>{selected=value;simulator=value.target.serial;},async()=>{assert.strictEqual(selected,resource,'ownership is published before boot work');throw Error('fixture boot failure');}),/startup and owned cleanup failed/);
  const cleanup=createNativeProofCleanup({cleanDev:async()=>{},children:()=>[],simulator:()=>simulator,deleteSimulator:async()=>selected.cleanup(),generatedPaths:[],writeLog:async()=>{},temp:root,keepTempOnCleanupError:true,note:()=>{}});
  await assert.rejects(cleanup,/cleanup failed/);
  assert.equal(cleanupCalls,1,'failed inner cleanup remains visible without another signal attempt');
  assert(fs.existsSync(path.join(root,'android-target.json')),'uncertain boot cleanup retains ownership state');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
 const originalSpawn=cp.spawnSync,originalKill=process.kill,group={pid:90001,processGroup:90001,runner:'/fixture/runner'};
 let leader=false,alive=true,killWorks=false,signals=[];
 try{
  cp.spawnSync=(program,args)=>{assert.equal(program,'ps');const pid=Number(args[1]);if(pid===process.pid)return {status:0,stdout:`${pid} 99001 scenario`,stderr:''};if(!leader)return {status:1,stdout:'',stderr:''};return {status:0,stdout:'90001 90001 /fixture/runner',stderr:''};};
  process.kill=(pid,sig)=>{assert.equal(pid,-90001);if(sig===0){if(alive)return true;const e=Error('gone');e.code='ESRCH';throw e;}signals.push(sig);if(sig==='SIGKILL'&&killWorks)alive=false;return true;};
  await assert.rejects(stopOwnedProcessGroups([group],()=>{},0),/without a verifiable leader/);assert.deepEqual(signals,[],'leaderless unknown group never gains signal authority');
  leader=true;signals=[];
  await assert.rejects(stopOwnedProcessGroups([group],()=>{},0),/remains after escalation/);assert.deepEqual(signals,['SIGTERM','SIGKILL']);
  signals=[];killWorks=true;
  assert.equal(await stopOwnedProcessGroups([group],()=>{},0),1);assert.deepEqual(signals,['SIGTERM','SIGKILL']);
 }finally{cp.spawnSync=originalSpawn;process.kill=originalKill;}
 console.log('Actual registered-startup uncertainty retention and verified process-group cleanup guards PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
