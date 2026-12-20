// A background refresh of the old file cannot supersede a newer Follow request.
const assert=require('assert/strict'),fs=require('fs/promises'),os=require('os'),path=require('path'),Module=require('module');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
const {Review}=require('../../extension/src/review');Module._load=load;
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'overseer-follow-poll-order-'));
 let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 try{
  await fs.writeFile(path.join(root,'b.txt'),'before b\n');await fs.writeFile(path.join(root,'c.txt'),'new c\n');
  const session={repo:{rootUri:{fsPath:root}},overseer:{comparison:{base:'fixture-base'}}},posted=[];
  const review=Object.create(Review.prototype);
  Object.assign(review,{followSeq:0,followLatest:new Map(),head:{modeFor:()=> 'follow'},model:{run:()=>({capabilities:{file_activity:'reported'}})},
   manager:{panelFor:()=>({session}),postFollow:(_run,value)=>posted.push(value)},isChanged:()=>true,followMarks:()=>({}),
   baseText:async(_root,_base,rel)=>{if(rel==='c.txt'){entered();await gate;}return 'before\n';}});
  await review.showFollow('r',{path:'b.txt',line:5});
  await fs.writeFile(path.join(root,'b.txt'),'changed b\n');session.followShown.mtimeMs=-1;
  const next=review.showFollow('r',{path:'c.txt',line:60});await started;
  await review.followPoll('r');release();await next;
  assert.equal(session.followShown.path,'c.txt','old-file refresh must not cancel the newer explicit target');
  assert.equal(posted.at(-1).path,'c.txt');assert.equal(posted.at(-1).line,60);
  assert.equal(posted.length,2,'a stale refresh cannot be presented between the two explicit targets');
  // A poll that started before the new request must also yield after its stat completes.
  await review.showFollow('r',{path:'b.txt',line:9});session.followShown.mtimeMs=-1;
  const stat=fs.stat;let continueStat,statEntered;const blocked=new Promise(r=>continueStat=r),seen=new Promise(r=>statEntered=r);let block=true;
  try {
   fs.stat=async file=>{if(file===path.join(root,'b.txt')&&block){block=false;statEntered();await blocked;}return stat(file);};
   const poll=review.followPoll('r');await seen;
   await review.showFollow('r',{path:'c.txt',line:61});const count=posted.length;
   continueStat();await poll;
   assert.equal(session.followShown.path,'c.txt','old stat completion cannot restore its stale target');
   assert.equal(posted.at(-1).line,61);assert.equal(posted.length,count);
  } finally {continueStat?.();fs.stat=stat;}
  // Selecting the displayed file is an immediate change of who controls
  // scrolling, even if an edit arrives before the selected file finishes loading.
  const selected=review.showFollow('r',{path:'c.txt',source:'user',line:7});
  const loadFile=review.showFollow.bind(review);
  let refresh;
  review.showFollow=(id,value)=>refresh=loadFile(id,value);
  review.followQueues=new Map([['r',{nextAt:0,items:[{path:'c.txt',line:90,source:'agent',edits:1}]}]]);
  review.followPump('r');
  await Promise.all([selected, refresh]);
  assert.equal(posted.at(-1).source,'user','a concurrent edit to this file must preserve manual reading');
  assert.equal(posted.at(-1).line,7);
  assert.equal(posted.at(-1).reveal,false);
  console.log('Newer Follow intent survives an in-flight old-file background refresh PASS');
 }finally{release?.();await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});
