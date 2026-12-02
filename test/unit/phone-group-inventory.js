// Exercise the actual shared helper with inert OS transports. Never send a signal.
const assert=require('assert'),cp=require('child_process');
const {stopOwnedProcessGroups}=require('../ui/phone-dev-instance-lifecycle');
(async()=>{
 const originalSpawn=cp.spawnSync,originalKill=process.kill;
 const group={pid:90001,processGroup:90001,runner:'/fixture/private-runner'};
 const empty=`${process.pid} 99001\n90002 90002\n`;
 let table={status:0,stdout:empty,stderr:''},signals=[],inventories=0;
 try{
  cp.spawnSync=(program,args,options)=>{
   if(program==='/bin/ps'){if(args[0]==='-p'){assert.deepEqual(args,['-p','90003','-o','pid=,pgid=,stat=']);return {status:0,stdout:'90003 90001 Z\n',stderr:''};}assert.deepEqual(args,['-axo','pid=,pgid=']);assert.equal(options.timeout,5000);assert.equal(options.maxBuffer,1024*1024);inventories++;return table;}
   assert.equal(program,'ps');const pid=Number(args[1]);return {status:0,stderr:'',stdout:pid===process.pid?`${pid} 99001 scenario\n`:'90001 90001 /fixture/private-runner\n'};
  };
  process.kill=(pid,signal)=>{assert.equal(pid,-90001);if(signal===0){const error=Error('fixture probe permission denied');error.code='EPERM';throw error;}signals.push(signal);return true;};
  assert.equal(await stopOwnedProcessGroups([group],()=>{},0),1,'complete numeric inventory independently proves the signalled group empty');
  assert.deepEqual(signals,['SIGTERM'],'empty inventory never adds signal authority');assert(inventories>0);
  let reaped=false;signals=[];table={status:0,get stdout(){return reaped?empty:empty+'90003 90001\n';},stderr:''};
  setImmediate(()=>{reaped=true;});
  assert.equal(await stopOwnedProcessGroups([group],()=>{},250),1,'a complete present census conservatively waits for the pending reaper');assert(reaped);assert.deepEqual(signals,['SIGTERM'],'waiting for checked empty never grants escalation');
  for(const bad of [
   {status:1,stdout:empty,stderr:''},
   {status:0,stdout:empty,stderr:'partial inventory warning'},
   {status:0,stdout:empty,stderr:'',error:Error('maxBuffer exceeded')},
   {status:0,stdout:empty,stderr:'',signal:'SIGTERM'},
   {status:0,stdout:empty.trimEnd(),stderr:''},
   {status:0,stdout:`${process.pid} 99001\nmalformed\n`,stderr:''},
   {status:0,stdout:'90002 90002\n',stderr:''},
   {status:0,stdout:`${process.pid} 99001\n${process.pid} 99001\n`,stderr:''},
   {status:0,stdout:`${process.pid} 99001\n90002 999999999999999999\n`,stderr:''},
   {status:0,stdout:empty+'90003 90001\n',stderr:''},
  ]){
   table=bad;signals=[];
   await assert.rejects(stopOwnedProcessGroups([group],()=>{},0),error=>error.code==='EPERM'&&error.cleanupGroupProbe.stage==='probe-zero'&&!!error.cleanupGroupProbe.census.reason,'failed/partial/malformed/live inventories remain uncertain');
   assert.deepEqual(signals,['SIGTERM'],'an uncertain inventory never grants escalation');
  }
  table={status:0,stdout:empty,stderr:''};inventories=0;
  process.kill=(pid,signal)=>{assert.equal(pid,-90001);const error=Error('fixture initial TERM denied');error.code='EPERM';throw error;};
  await assert.rejects(stopOwnedProcessGroups([group],()=>{},0),error=>error.code==='EPERM'&&error.cleanupGroupProbe.stage==='SIGTERM','initial TERM EPERM remains a distinct refusal, even with an empty census');
  inventories=0;
  process.kill=(pid,signal)=>{assert.equal(pid,-90001);if(signal===0){const error=Error('other permission failure');error.code='EACCES';throw error;}return true;};
  await assert.rejects(stopOwnedProcessGroups([group],()=>{},0),error=>error.code==='EACCES');assert.equal(inventories,0,'other unknown errors are not reclassified');
 }finally{cp.spawnSync=originalSpawn;process.kill=originalKill;}
 console.log('Actual shared group-probe EPERM census fallback, complete-empty proof and uncertain/live refusal PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
