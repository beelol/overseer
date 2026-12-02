// Actual bounded driver role wait, with separate observed-window/role readiness phases.
const assert=require('assert'),{waitOwnedRole}=require('../standalone/visible-reset-support'),{strictUntil}=require('../standalone/scenario-editor');
(async()=>{
 let clock=0,calls=0;const role='agent:synthetic-alpha',main={id:1,role:'main'},pending={id:2},ready={id:2,role};
 const get=async()=>{calls++;return calls<3?[main,pending]:[main,ready];};
 assert.strictEqual((await get()).length,2);assert.strictEqual((await get()).find(w=>w.role===role),undefined,'actual old immediate lookup fails before bind');calls=0;
 const poll=async(get,ok,ms)=>{assert.strictEqual(ms,15000);for(let i=0;i<4;i++){clock+=10;const v=await get();if(ok(v))return v;}return await get();};
 assert.deepStrictEqual(await waitOwnedRole(get,role,2,(...args)=>strictUntil(poll,...args),15000,()=>clock),ready);assert.strictEqual(calls,3);
 const once=(...args)=>strictUntil(async get=>get(),...args);
 for(const list of [[main,pending],[main,{id:2,role:'agent:other'}],[main,ready,{id:3,role}],[main,{id:3,role}]])await assert.rejects(()=>waitOwnedRole(async()=>list,role,2,once,15000,()=>0),/required native editor observation/);
 await assert.rejects(()=>waitOwnedRole(async()=>[main,ready],role,2,once,0,()=>1),/shared15s/);
 let tick=0;await assert.rejects(()=>waitOwnedRole(async()=>[main,ready],role,2,once,15000,()=>tick++?15001:0),/shared15s/);
 console.log('actual detach driver waits exact owned role after native shell creation within same15s; foreign/duplicate/expired refuse: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
