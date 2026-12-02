// A file link from optional Chat must reveal code in the same actor, not a hidden diff.
const assert=require('assert'),Module=require('module');
const original=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:original.call(this,name,...args);};
const {Review}=require('../../extension/src/review');Module._load=original;
(async()=>{
 for(const initial of ['chat','audit','diffs','follow']){
  let mode=initial;const calls=[],review=Object.create(Review.prototype);
  Object.assign(review,{head:{modeFor:()=>mode,setMode:async(id,next)=>{calls.push(['mode',id,next]);mode=next;}},model:{run:id=>({id,workspace_id:'ws'}),workspace:()=>({path:'/fixture/actor'})},currentComparison:async()=>undefined,open:async id=>calls.push(['open',id,mode]),showFollow:async(id,target)=>calls.push(['follow',id,target]),manager:{reveal:(id,target)=>calls.push(['reveal',id,mode,target])}});
  await review.revealEdit('selected-actor','approved.txt');
  if(initial==='follow'){
   assert(!calls.some(c=>c[0]==='mode'));assert.equal(calls.at(-1)[0],'follow');assert.equal(calls.at(-1)[1],'selected-actor');assert.equal(calls.at(-1)[2].source,'user');
  }else{
   const reveal=calls.at(-1);assert.equal(reveal[0],'reveal');assert.equal(reveal[1],'selected-actor');assert.equal(reveal[2],'diffs','file links cannot be sent while the code view is hidden');assert.deepEqual(reveal[3],{path:'approved.txt',line:1,attribution:'opened from the conversation',user:true});
   assert.equal(calls.find(c=>c[0]==='open')[2],'diffs','select code before opening/revealing');if(initial==='diffs')assert(!calls.some(c=>c[0]==='mode'));
  }
 }
 console.log('Optional Agent Chat/Audit file links reveal same-actor Diffs, preserving explicit Follow PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
