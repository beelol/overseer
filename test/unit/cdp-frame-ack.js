// Real native input is sent once; the next action waits for rendered frames, not a timer.
const assert=require('assert'),vm=require('vm'),{Cdp}=require('../ui/cdp');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
 for(const [method,args,count]of [['key',['Enter'],3],['type',['hello'],1],['click',[10,20],3],['move',[10,20],1],['wheel',[10,20,100],1]]) {
  const d=Object.create(Cdp.prototype),events=[],frames=[];d.workbench='native';
  d.call=async(name,params,session)=>events.push({name,params,session});
  d.evalWorkbench=async expression=>vm.runInNewContext(expression,{requestAnimationFrame:fn=>frames.push(fn)});
  let done=false;const pending=d[method](...args).then(()=>done=true);await flush();
  assert.equal(events.length,count,method+' sends exactly the original native event sequence');
  assert(events.every(e=>e.session==='native'));assert(!done,'input cannot complete before its rendered acknowledgement');
  assert.equal(frames.length,1);frames.shift()();await flush();assert(!done,'one frame is not the completed acknowledgement');
  frames.shift()();await pending;assert(done);assert.equal(events.length,count,'acknowledgement never repeats native input');
 }
 const d=Object.create(Cdp.prototype);
 d.evalWorkbench=async()=>{throw Error('Execution context was destroyed')};await d.renderedInput();
 d.evalWorkbench=async()=>{throw Error('frame timed out')};await assert.rejects(()=>d.renderedInput(),/frame timed out/);
 console.log('Actual native input waits for two frames without repeated events and retains unrelated failures PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
