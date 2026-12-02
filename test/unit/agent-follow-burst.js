// Live writes share the selected surface comparison and one initial base read per file.
const assert=require('assert'),Module=require('module');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
const {Review}=require('../../extension/src/review');Module._load=load;
(async()=>{
 const r=Object.create(Review.prototype),run={id:'a',workspace_id:'w'};
 let options=0,reads=0,finish;const pending=new Promise(resolve=>finish=resolve);
 Object.assign(r,{embedded:true,observed:new Map(),observing:new Map(),lastReveal:new Map(),follow:new Map(),followNotes:new Map(),
  model:{run:()=>run,rootRun:()=>run,workspace:()=>({path:'/fixture'})},
  manager:{panelFor:()=>({session:{overseer:{comparison:{base:'selected-base'}}}})},
  currentComparison:async()=>{options++;return{base:'wrong-base'};},
  baseText:async(_,base)=>{reads++;return pending;},
  readText:async()=> 'updated',changedLine:()=>2,followAgent(){},
 });
 const writes=Array.from({length:20},()=>r.onEvent({kind:'file_activity',run_id:'a',payload:{paths:['a.txt']}}));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(options,0,'live file updates reuse the open surface base rather than rerun comparison discovery');
 assert.equal(reads,1,'a burst shares one initial base read');
 finish('before');await Promise.all(writes);
 assert.equal(r.observed.get('/fixture/a.txt'),'updated');
 assert.equal(r.observing.size,0,'completed initial reads leave no pending entries');
 console.log('Follow burst reuses selected comparison and shares initial base read PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
