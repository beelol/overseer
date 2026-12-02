// Observe real native undo groups; never assume an automated multiword insertion is one group.
const assert=require('assert');
function createHistoryBudget(now=Date.now){const deadline=now()+30000;return{remaining(){const ms=deadline-now();assert(ms>0,'native undo/redo history exceeded its shared 30s deadline');return ms;}};}
function valid(packet,file){assert(packet&&packet.file===file&&/^[a-f0-9]{64}$/.test(packet.sha)&&Number.isSafeInteger(packet.seq)&&packet.seq>0&&Number.isSafeInteger(packet.observerPid)&&packet.observerPid>1,'history requires a real owned active-file model snapshot');return packet;}
function changed(packet,previous,file){valid(packet,file);assert(packet.observerPid===previous.observerPid&&packet.seq>previous.seq,'every native history event requires a fresh same-host observation');assert.notStrictEqual(packet.sha,previous.sha,'native history event must actually change the model');return packet;}
async function undoToOriginal({file,originalSha,editedSha,read,press,budget}){
 assert(originalSha!==editedSha&&/^[a-f0-9]{64}$/.test(originalSha)&&/^[a-f0-9]{64}$/.test(editedSha),'distinct exact original and edited hashes required');
 const initial=valid(await read(()=>true,budget.remaining()),file);budget.remaining();assert.strictEqual(initial.sha,editedSha,'undo must start from the actual saved edit');const states=[initial];
 for(let event=0;event<16;event++){
  budget.remaining();await press('undo');const previous=states.at(-1),next=changed(await read(value=>value.sha!==previous.sha,budget.remaining()),previous,file);
  budget.remaining();assert(!states.some(item=>item.sha===next.sha),'undo history cannot cycle through prior model states');states.push(next);
  if(next.sha===originalSha)return{file,states};
 }
 throw Error('native undo history did not reach exact original within 16 real history events');
}
async function redoRecorded({history,read,press,budget}){
 assert(history.states.length>=2&&history.states.length<=17,'bounded recorded undo history required');
 const original=history.states.at(-1);let previous=valid(await read(()=>true,budget.remaining()),history.file);
 budget.remaining();assert(previous.observerPid===original.observerPid&&previous.seq>original.seq&&previous.sha===original.sha,'redo must start from a fresh observation of the exact restored original');
 for(let i=history.states.length-2;i>=0;i--){
  budget.remaining();await press('redo');const next=changed(await read(value=>value.sha!==previous.sha,budget.remaining()),previous,history.file);
  budget.remaining();assert.strictEqual(next.sha,history.states[i].sha,'every real redo group must exactly reverse the recorded undo model state');previous=next;
 }
 assert.strictEqual(previous.sha,history.states[0].sha,'redo must restore the exact saved edit');return previous;
}
module.exports={createHistoryBudget,undoToOriginal,redoRecorded};
