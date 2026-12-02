// Actual spawn observation with inert EventEmitter children; no native/process calls.
const assert=require('assert'),{EventEmitter}=require('events');
const {observeVisibleChild,visibleSpawnReady,retireVisibleChild}=require('../standalone/visible-children');
const poll=async(get,ok)=>{const value=await get();assert(ok(value),'retained child did not retire');return value;};
(async()=>{
 for(const code of ['EACCES','ENOEXEC']){const child=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null}),error=Object.assign(Error(code),{code});observeVisibleChild(child,'synthetic app');queueMicrotask(()=>child.emit('error',error));await assert.rejects(()=>visibleSpawnReady(child),error);assert.deepStrictEqual(await retireVisibleChild(poll,child),{started:false,spawnFailed:true,errorCode:code});}
 const child=Object.assign(new EventEmitter(),{pid:900001,exitCode:null,signalCode:null});observeVisibleChild(child,'synthetic daemon');child.emit('spawn');await visibleSpawnReady(child);await assert.rejects(()=>retireVisibleChild(poll,child),/did not retire|retained child/);child.exitCode=0;assert.strictEqual((await retireVisibleChild(poll,child)).pid,900001);
 const late=Object.assign(new EventEmitter(),{pid:900002,exitCode:0,signalCode:null});observeVisibleChild(late,'synthetic app');late.emit('spawn');late.emit('error',Error('after spawn'));await assert.rejects(()=>retireVisibleChild(poll,late),/reported process errors/);
 console.log('actual visible spawn errors stay retained: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
