// Actual checked helper; all system-tool calls mocked, no process/network/app execution.
const assert=require('assert'),cp=require('child_process'),{countOwned}=require('../standalone/checked-processes');
const original=cp.spawnSync,root='/private/tmp/ovs-ui-mocked',env={HOME:root+'/private-home',PATH:'synthetic-not-forwarded'};
const ps=`${process.pid} ${process.ppid} ${process.pid} ${process.getuid()} Fri Oct 30 14:00:00 2026 node checked-fixture-unit\n`,cwd=`p${process.pid}\nn${process.cwd()}\n`;
let injected,stage,calls;
function mock(){stage=0;calls=[];cp.spawnSync=(file,args,options)=>{calls.push(file);assert(['/bin/ps','/usr/sbin/lsof'].includes(file));assert.strictEqual(options.env.HOME,env.HOME);assert.strictEqual(options.env.PATH,'/usr/bin:/bin');assert.strictEqual(options.timeout,30000);assert.strictEqual(options.maxBuffer,4*1024*1024);assert.strictEqual(options.cwd,root);const current=stage++;return injected?.(file,current)||{status:0,signal:null,error:undefined,stdout:current===0?ps:cwd,stderr:''};};}
try{
 mock();assert.strictEqual(countOwned(root,env),0);assert.deepStrictEqual(calls,['/bin/ps','/usr/sbin/lsof']);
 injected=()=>({status:null,error:Object.assign(Error('denied'),{code:'EPERM'}),stdout:'',stderr:''});mock();assert.throws(()=>countOwned(root,env),/inventory failed/);assert.strictEqual(calls.length,1);
 injected=()=>({status:null,signal:'SIGTERM',error:Object.assign(Error('PRIVATE_UNTRUSTED_MESSAGE'),{code:'ETIMEDOUT'}),stdout:ps,stderr:''});mock();assert.throws(()=>countOwned(root,env),error=>/ETIMEDOUT/.test(error.message)&&/SIGTERM/.test(error.message)&&!error.message.includes('PRIVATE_UNTRUSTED_MESSAGE'));
 injected=()=>({status:1,stdout:'partial',stderr:''});mock();assert.throws(()=>countOwned(root,env),/inventory failed/);
 injected=()=>({status:0,stdout:'',stderr:''});mock();assert.throws(()=>countOwned(root,env),/inventory incomplete/);
 injected=(_file,stage)=>stage===1?{status:null,error:Object.assign(Error('truncated'),{code:'ENOBUFS'}),stdout:cwd,stderr:''}:undefined;mock();assert.throws(()=>countOwned(root,env),/inventory failed/);
 injected=()=>({status:0,stdout:ps,stderr:'permission warning'});mock();assert.throws(()=>countOwned(root,env),/inventory incomplete/);
 injected=()=>({status:0,stdout:'not a valid process table',stderr:''});mock();assert.throws(()=>countOwned(root,env),/observe its own process/);
 injected=(_file,stage)=>stage===1?{status:0,stdout:'p999999\nn/private/tmp/unrelated\n',stderr:''}:undefined;mock();assert.throws(()=>countOwned(root,env),/observe its own process/);
 console.log('checked bounded guarded inventory refuses EPERM, failure, truncation, warning and missing self evidence: PASS');
}finally{cp.spawnSync=original;}
