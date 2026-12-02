// Actual lifecycle+checked inventory; system tools and process signals are inert doubles.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),vm=require('vm');
const {finishPhase,retirePrograms}=require('../standalone/editor-lifecycle');
const root=fs.mkdtempSync('/private/tmp/ovs-ui-lifecycle-'),workspace=path.join(root,'program');fs.mkdirSync(workspace);
const env={HOME:root+'/private-home'},spawn=cp.spawnSync,kill=process.kill;
let records=[],signals=[],tableCount=0,transform,termExits=true,inventoryError=false,escapeAfterTerm=false;
const child={pid:900001,ppid:process.pid,pgid:900001,start:'Fri Oct 30 14:00:00 2026',cmd:'zsh fixture',cwd:workspace};
cp.spawnSync=(file,args,options)=>{
 assert(['/bin/ps','/usr/sbin/lsof'].includes(file));assert.strictEqual(options.env.HOME,env.HOME);assert.strictEqual(options.env.PATH,'/usr/bin:/bin');assert.strictEqual(options.timeout,30000);
 if(inventoryError)return{status:null,error:Error('EPERM'),stdout:'',stderr:''};
 if(file==='/bin/ps')tableCount++;
 const items=transform?transform(records,tableCount):records;
 const self={pid:process.pid,ppid:process.ppid,pgid:process.pid,start:'Fri Oct 30 13:00:00 2026',cmd:'node actual-lifecycle-unit',cwd:process.cwd()};
 const all=[self,...items],stdout=file==='/bin/ps'?all.map(p=>`${p.pid} ${p.ppid} ${p.pgid} ${process.getuid()} ${p.start} ${p.cmd}`).join('\n'):all.map(p=>`p${p.pid}\nn${p.cwd}`).join('\n');
 return{status:0,signal:null,stdout:stdout+'\n',stderr:''};
};
process.kill=(pid,signal)=>{signals.push({pid,signal});assert(records.some(p=>p.pid===pid));if(escapeAfterTerm&&signal==='SIGTERM'){records=records.map(p=>p.pid===pid?{...p,cwd:'/private/tmp/escaped'}:p);return;}
 if(signal==='SIGKILL'||(typeof termExits==='function'?termExits(pid):termExits)){records=records.filter(p=>p.pid!==pid).map(p=>p.ppid===pid?{...p,ppid:1}:p);}};
const until=async(get,predicate)=>{const value=await get();if(!predicate(value)){const error=Error('expired');error.code='EDITOR_OBSERVATION_TIMEOUT';throw error;}return value;};
const reset=()=>{records=[{...child}];signals=[];tableCount=0;transform=undefined;termExits=true;inventoryError=false;escapeAfterTerm=false;};
(async()=>{try{
 const body=Error('original body cause'),cleanup=Error('cleanup cause'),order=[];
 await assert.rejects(()=>finishPhase(body,async()=>{order.push('cleanup');throw cleanup;},(stage,error)=>order.push([stage,error])),error=>error instanceof AggregateError&&error.errors[0]===body&&error.errors[1]===cleanup);
 assert.deepStrictEqual(order,[['body',body],'cleanup',['cleanup',cleanup]],'body cause must be recorded before cleanup starts');
 await assert.rejects(()=>finishPhase(body,async()=>{},()=>{}),error=>error===body);await assert.rejects(()=>finishPhase(undefined,async()=>{throw cleanup;},()=>{}),error=>error===cleanup);await finishPhase(undefined,async()=>{},()=>{});
 reset();records.push({...child,pid:900002,ppid:child.pid,cmd:'sleep fixture'});await retirePrograms({root,editorPrograms:[workspace]},env,until);assert.deepStrictEqual(signals,[{pid:900002,signal:'SIGTERM'},{pid:900001,signal:'SIGTERM'}]);assert.strictEqual(records.length,0);
 const report=Error('report write failed');let cleanupRan=false;await assert.rejects(()=>finishPhase(body,async()=>{cleanupRan=true;throw cleanup;},()=>{throw report;}),error=>error.errors[0]===body&&error.errors.includes(cleanup)&&error.errors.filter(item=>item===report).length===2);assert(cleanupRan,'throwing evidence writer cannot skip cleanup');
 reset();records.push({...child,pid:900002,ppid:child.pid,cmd:'sleep fixture'});termExits=pid=>pid===900001;await retirePrograms({root,editorPrograms:[workspace]},env,until);assert.deepStrictEqual(signals,[{pid:900002,signal:'SIGTERM'},{pid:900001,signal:'SIGTERM'},{pid:900002,signal:'SIGKILL'}]);assert.strictEqual(records.length,0,'certified child reparent after parent TERM is safely retired');
 reset();escapeAfterTerm=true;await assert.rejects(()=>retirePrograms({root,editorPrograms:[workspace]},env,until),/left its certified workspace/);assert.deepStrictEqual(signals,[{pid:900001,signal:'SIGTERM'}],'escaped live child must not be reported retired or receive outside-scope KILL');
 reset();termExits=false;await retirePrograms({root,editorPrograms:[workspace]},env,until);assert.deepStrictEqual(signals.map(s=>s.signal),['SIGTERM','SIGKILL']);assert.strictEqual(records.length,0);
 reset();transform=(items,n)=>n>1?items.map(p=>({...p,start:'Fri Oct 30 14:01:00 2026'})):items;await assert.rejects(()=>retirePrograms({root,editorPrograms:[workspace]},env,until),/identity changed/);assert.strictEqual(signals.length,0);
 reset();transform=(items,n)=>n>1?items.map(p=>({...p,cwd:'/private/tmp/unrelated'})):items;await assert.rejects(()=>retirePrograms({root,editorPrograms:[workspace]},env,until),/left its certified workspace/);assert.strictEqual(signals.length,0);
 reset();inventoryError=true;await assert.rejects(()=>retirePrograms({root,editorPrograms:[workspace]},env,until),/inventory failed/);assert.strictEqual(signals.length,0);
 // Execute the actual production poller shape which swallowed getter errors in36578.
 const harness=fs.readFileSync(path.join(__dirname,'../ui/harness.js'),'utf8'),at=harness.indexOf('async function until('),end=harness.indexOf('\n}',at)+2;
 const actualPoll=vm.runInNewContext('('+harness.slice(at,end)+')',{Date,delay:async()=>{}});
 reset();termExits=()=>{inventoryError=true;return true;};await assert.rejects(()=>retirePrograms({root,editorPrograms:[workspace]},env,actualPoll),error=>/checked fixture inventory failed/.test(error.message)&&!error.message.includes('length'));assert.deepStrictEqual(signals,[{pid:900001,signal:'SIGTERM'}]);
 reset();await assert.rejects(()=>retirePrograms({root,editorPrograms:['/private/tmp/foreign']},env,until),/workspace must remain canonical/);assert.strictEqual(signals.length,0);
 console.log('actual lifecycle preserves first+cleanup errors and safely retires checked owned Program identities: PASS');
}finally{cp.spawnSync=spawn;process.kill=kill;fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
