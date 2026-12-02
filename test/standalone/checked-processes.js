// Narrow fixture inventory: never turn failed process tools into a successful zero-process proof.
const assert=require('assert'),cp=require('child_process'),path=require('path');
const {underRoots}=require('../processes');
function output(file,args,root,env){
 const result=cp.spawnSync(file,args,{cwd:root,env:{...env,PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024});
 assert(!result.error&&result.status===0&&!result.signal,'checked fixture inventory failed: '+path.basename(file)+' '+JSON.stringify({status:result.status,signal:result.signal||null,code:result.error?.code||null}));
 assert(typeof result.stdout==='string'&&result.stdout.trim()&&typeof result.stderr==='string'&&!result.stderr.trim(),'checked fixture inventory incomplete: '+path.basename(file));
 return result.stdout;
}
function checkedInventory(root,env){
 assert(typeof env?.HOME==='string'&&path.resolve(env.HOME).startsWith(path.resolve(root)+path.sep),'inventory requires the guarded private environment');
 const procs=[];
 for(const line of output('/bin/ps',['-Ao','pid=,ppid=,pgid=,uid=,lstart=,command=','-ww'],root,env).split('\n')){
  const match=line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/);
  if(match&&Number(match[4])===process.getuid())procs.push({pid:+match[1],ppid:+match[2],pgid:+match[3],start:Date.parse(match[5]),cmd:match[6]});
 }
 assert(procs.some(entry=>entry.pid===process.pid),'checked process inventory did not observe its own process');
 const dirs=new Map();let pid;
 for(const line of output('/usr/sbin/lsof',['-a','-d','cwd','-u',String(process.getuid()),'-Fpn'],root,env).split('\n')){
  if(line[0]==='p')pid=Number(line.slice(1));else if(line[0]==='n'&&pid)dirs.set(pid,line.slice(1));
 }
 assert(dirs.has(process.pid),'checked working-directory inventory did not observe its own process');
 return{procs,dirs};
}
function ownedProcesses(root,env,scope=root){
 assert(path.resolve(scope)===path.resolve(root)||path.resolve(scope).startsWith(path.resolve(root)+path.sep),'process scope must remain inside the exact fixture');
 const{procs,dirs}=checkedInventory(root,env);return underRoots([scope],procs,dirs);
}
const countOwned=(root,env)=>ownedProcesses(root,env).length;
const processIdentity=(root,env,pid)=>checkedInventory(root,env).procs.find(item=>item.pid===pid);
function scopedSnapshot(root,env,scope){
 assert(path.resolve(scope).startsWith(path.resolve(root)+path.sep),'Program process scope must be inside the exact fixture');
 const {procs,dirs}=checkedInventory(root,env);return{owned:underRoots([scope],procs,dirs),procs};
}
module.exports={countOwned,ownedProcesses,processIdentity,scopedSnapshot};
