// The actual driver wrapper must reject the historical harness poll's last mismatched value.
const assert=require('assert');
const {strictUntil,requireRetiredDaemon}=require('../standalone/scenario-editor');
(async()=>{
 const expired=async get=>get(); // Exact historical deadline behavior: returns last value, regardless of predicate.
 for(const [value,predicate] of [[false,Boolean],[undefined,Boolean],['wrong disk bytes',v=>v==='saved bytes'],[{seq:1},v=>v.seq>1],[{debug:[]},v=>v.debug.some(e=>e.event==='stopped')],[{diagnostics:[]},v=>v.diagnostics.length>0]]){
  await assert.rejects(()=>strictUntil(expired,()=>value,predicate,0),/required native editor observation/);
 }
 const ready={seq:2,debug:[{event:'stopped'}]};assert.strictEqual(await strictUntil(expired,()=>ready,v=>v.seq>1),ready);
 let observed;await assert.rejects(()=>strictUntil(async(...args)=>{observed=args;return false;},()=>false,Boolean,123,7));assert.strictEqual(observed[2],123);assert.strictEqual(observed[3],7);
 // The same actual nested snapshot sequence rejects stale freshness before the outer model assertion.
 await assert.rejects(()=>strictUntil(expired,async()=>strictUntil(expired,()=>({seq:1}),v=>v.seq>1,0),v=>v?.activeFile==='edit.txt',0),/required native editor observation/);
 const live={pid:4321,exitCode:null,signalCode:null};await assert.rejects(()=>requireRetiredDaemon(expired,live),/required native editor observation/);
 await assert.rejects(()=>requireRetiredDaemon(expired,{exitCode:0}),/child identity/);
 await requireRetiredDaemon(expired,{...live,exitCode:0});await requireRetiredDaemon(expired,{...live,signalCode:'SIGTERM'});await requireRetiredDaemon(expired,undefined);
 console.log('actual strict driver waits reject expired freshness/model/disk/debug/diagnostic observations: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
