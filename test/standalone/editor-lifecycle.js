// Exact fixture lifecycle only; never signal by app name, a PID file or an unverified old PID.
const assert=require('assert'),fs=require('fs'),path=require('path'),inventory=require('./checked-processes');
async function finishPhase(bodyError,cleanup,record){
 const errors=bodyError?[bodyError]:[];
 const report=(stage,error)=>{try{record(stage,error);}catch(reportError){errors.push(reportError);}};
 if(bodyError)report('body',bodyError); // Memory retains original cause even if evidence storage fails.
 try{await cleanup();}catch(error){errors.push(error);report('cleanup',error);}
 if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'editor body/reporting/cleanup failed');
}
async function retirePrograms(s,env,until){
 for(const workspace of s.editorPrograms||[]){
  const scope=path.resolve(workspace);assert(scope.startsWith(path.resolve(s.root)+path.sep)&&fs.realpathSync(scope)===scope,'retained Program workspace must remain canonical inside its fixture');
  const certified=new Map();
  const current=()=>{
   const {owned,procs}=inventory.scopedSnapshot(s.root,env,scope),byPid=new Map(procs.map(item=>[item.pid,item])),ownedIds=new Set(owned.map(item=>item.pid));
   // Certify actual identities across EVERY poll, including after TERM; an escaped live child is
   // never mistaken for retirement merely because no process now has its old workspace cwd.
   for(const previous of certified.values()){
    const actual=byPid.get(previous.pid);if(!actual)continue;
    assert(actual.start===previous.start&&actual.cmd===previous.cmd&&actual.pgid===previous.pgid,'retained Program process identity changed');
    assert(ownedIds.has(actual.pid),'retained Program PID left its certified workspace scope');
    if(actual.ppid!==previous.ppid)assert(certified.has(previous.ppid)&&!byPid.has(previous.ppid),'retained Program parent changed without certified parent retirement');
   }
   for(const child of owned){
    assert(Number.isSafeInteger(child.pid)&&child.pid>1&&child.pid!==process.pid&&Number.isFinite(child.start)&&typeof child.cmd==='string','retained Program process identity is incomplete');
    certified.set(child.pid,child);
   }
   return owned;
  };
  const signal=kind=>{
   const retained=current(),byPid=new Map(retained.map(item=>[item.pid,item]));
   const depth=child=>{let value=0,p=child;const seen=new Set();while(byPid.has(p.ppid)&&!seen.has(p.pid)){seen.add(p.pid);value++;p=byPid.get(p.ppid);}return value;};
   retained.sort((a,b)=>depth(b)-depth(a)||b.pid-a.pid); // Children before parents avoid ordinary reparent races.
   for(const child of retained){
    const actual=current().find(item=>item.pid===child.pid);if(!actual)continue;
    try{process.kill(actual.pid,kind);}catch(error){if(error.code!=='ESRCH')throw error;}
   }
  };
  signal('SIGTERM');
  // harness.until swallows getter errors before invoking its predicate. Carry the exact error
  // as data so checked-inventory failures cannot become undefined.length or false retirement.
  const sample=()=>{try{return{items:current()};}catch(error){return{error};}};
  const empty=packet=>{if(packet.error)throw packet.error;assert(Array.isArray(packet.items),'checked Program inventory must remain an array');return packet.items.length===0;};
  let remains=await until(sample,empty,5000).then(packet=>packet.items).catch(error=>{
   if(error.code!=='EDITOR_OBSERVATION_TIMEOUT')throw error;return current();
  });
  if(remains.length){signal('SIGKILL');await until(sample,empty,5000);}
  current(); // Final complete-table identity check, not only an empty scoped list.
 }
}
module.exports={finishPhase,retirePrograms};
