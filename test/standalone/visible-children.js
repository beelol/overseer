// Retained ChildProcess lifecycle: attach error handling immediately, before any asynchronous event.
const assert=require('assert'),{requireRetiredDaemon}=require('./scenario-editor');
const states=new WeakMap();
function observeVisibleChild(child,label){
 assert(child&&typeof child.once==='function'&&typeof child.on==='function','actual retained ChildProcess event API required');
 const state={label,started:false,spawnFailed:false,errors:[]};states.set(child,state);
 state.ready=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error(label+' spawn outcome was not observed within5s')),5000);
  child.on('error',error=>{if(state.errors.length<8)state.errors.push(error);if(!state.started){state.spawnFailed=true;clearTimeout(timer);reject(error);}});
  child.once('spawn',()=>{state.started=true;clearTimeout(timer);resolve(child);});
 });
 state.ready.catch(()=>{});return child;
}
function visibleSpawnReady(child){const state=states.get(child);assert(state,'unobserved child cannot enter visible startup');return state.ready;}
async function retireVisibleChild(poll,child){
 if(!child)return{started:false,absent:true};
 const state=states.get(child);assert(state,'unobserved child cannot claim visible retirement');
 try{await state.ready;}catch(error){
  if(state.spawnFailed&&!state.started&&child.pid===undefined)return{started:false,spawnFailed:true,errorCode:String(error.code||'spawn-error')};
  // A PID or later spawn event requires actual retirement, never a no-process inference.
 }
 await requireRetiredDaemon(poll,child);
 if(state.errors.length)throw new AggregateError(state.errors,'retained '+state.label+' reported process errors');
 return{started:true,pid:child.pid,exitCode:child.exitCode,signalCode:child.signalCode};
}
module.exports={observeVisibleChild,visibleSpawnReady,retireVisibleChild};
