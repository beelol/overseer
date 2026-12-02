'use strict';
// Signal cleanup uses fresh process ancestry and exact run markers. An unavailable census fails
// closed; it never turns an unknown process into a target or a successful empty cleanup.
const fs=require('fs'),path=require('path');
function descendants(procs,{pid,baseline,since}){
 const hit=new Set([pid]);let grew=true;
 while(grew){grew=false;for(const p of procs)if(p.pid!==pid&&!baseline.has(p.pid)&&p.start>=since-2000&&hit.has(p.ppid)&&!hit.has(p.pid)){hit.add(p.pid);grew=true;}}
 return procs.filter(p=>p.pid!==pid&&hit.has(p.pid));
}
function cancel({processes,before,run,checkout,pid=process.pid,output,signal,now=Date.now}){
 const report={schema:1,kind:'cancelled-process-census',signal,run,startedMs:now(),stopped:[],ownedProcesses:[],others:[],uncertain:[],censuses:[],complete:false};
 const save=()=>{if(output){fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2),{mode:0o600});}};
 try{
  if(!before){report.beforeBaseline=true;return report;}
  const identified=new Map();
  const census=()=>{
   const procs=processes.list(),dirs=processes.cwds();
   if(!procs.some(p=>p.pid===pid)||!dirs.has(pid))throw Error('Cancellation census did not observe runner');
   report.censuses.push({checkedAtMs:now(),ps:{status:0,selfObserved:true,count:procs.length},lsof:{status:0,selfObserved:true,count:dirs.size}});
   const live=descendants(procs,{pid,...before});
   const survivors=procs.filter(p=>{const old=identified.get(p.pid);return old&&old.start===p.start&&old.cmd===p.cmd&&!before.baseline.has(p.pid)});
   const leftover=processes.leftovers({...before,run,checkout});
   // Generic leftovers accepts disappeared roots for ordinary leak detection. Cancellation only
   // stops reparented roots with our exact run marker, or rootless fixtures in this private checkout.
   const orphans=leftover.ours.filter(p=>p.sourceOwned===true|| (p.root?processes.folderMark(p.root)?.run===run:p.cwd===checkout||p.cwd?.startsWith(checkout+'/')));
   report.others=leftover.others;
   const found=[...new Map([...live,...orphans,...survivors].map(p=>[p.pid,p])).values()];
   const selected=new Set(found.map(p=>p.pid));
   report.uncertain=leftover.ours.filter(p=>!selected.has(p.pid));
   for(const p of found)identified.set(p.pid,p);
   return found;
  };
  for(let round=0;round<3;round++){
   const found=census();if(!found.length)break;
   report.stopped.push(...found);processes.stop(found,500);
  }
  report.ownedProcesses=census();report.complete=report.ownedProcesses.length===0&&report.uncertain.length===0;
 }catch(error){report.error=error.message;}
 finally{report.finishedMs=now();save();}
 return report;
}
module.exports={cancel,descendants};
