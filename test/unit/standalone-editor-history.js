// Actual native-history driver helper; editor/CDP/observer callbacks are inert deterministic doubles.
const assert=require('assert'),vm=require('vm'),crypto=require('crypto');
const {createHistoryBudget,undoToOriginal,redoRecorded}=require('../standalone/editor-history'),{strictUntil}=require('../standalone/scenario-editor'),legacy=require('../standalone/legacy-editor-undo.json');
const hash=text=>crypto.createHash('sha256').update(text).digest('hex'),file='edit.txt',editedSha=hash(legacy.edited),originalSha=hash(legacy.original);
function fixture(texts=[legacy.edited,legacy.observedPartial,'beta one',legacy.original]){
 let index=0,seq=0,clock=0;const events=[],budgets=[];
 const state={events,budgets,get index(){return index;},set index(value){index=value;},clock(value){clock=value;},budget:createHistoryBudget(()=>clock)};
 state.press=async direction=>{events.push(direction);clock++;index+=direction==='undo'?1:-1;};
 state.read=async(predicate,ms)=>{budgets.push(ms);assert(ms>0&&ms<=30000);clock++;const packet={file,sha:hash(texts[index]),seq:++seq,observerPid:101};assert(predicate(packet),'inert observer predicate must be satisfied');return packet;};return state;
}
const undo=f=>undoToOriginal({file,editedSha,originalSha,read:f.read,press:f.press,budget:f.budget});
(async()=>{
 // Execute the exact old one-key driver closure with the actual observed partial model.
 const old=()=>vm.runInNewContext('(async()=>{'+legacy.undo+'})()',{cdp:{key:async()=>{}},original:legacy.original,model:async(_file,text)=>strictUntil(async get=>get(),()=>hash(legacy.observedPartial),value=>value===hash(text),0)});
 if(process.env.OVERSEER_EDITOR03_SINGLE_UNDO_BASELINE==='1')await old();else await assert.rejects(old,/required native editor observation/);
 const f=fixture(),history=await undo(f);assert.deepStrictEqual(history.states.map(item=>item.sha),[editedSha,hash(legacy.observedPartial),hash('beta one'),originalSha]);assert.strictEqual(f.events.length,3);
 await redoRecorded({history,read:f.read,press:f.press,budget:f.budget});assert.deepStrictEqual(f.events,['undo','undo','undo','redo','redo','redo']);assert(f.budgets.every((ms,i)=>i===0||ms<=f.budgets[i-1]),'all events consume one original deadline');
 const badInitial=fixture();badInitial.index=1;await assert.rejects(()=>undo(badInitial),/start from the actual saved edit/);assert.strictEqual(badInitial.events.length,0);
 const unchanged=fixture();unchanged.press=async direction=>unchanged.events.push(direction);unchanged.read=async()=>({file,sha:editedSha,seq:unchanged.events.length+1,observerPid:101});await assert.rejects(()=>undo(unchanged),/must actually change/);assert.strictEqual(unchanged.events.length,1);
 const stale=fixture(),freshRead=stale.read;stale.read=async(...args)=>({...await freshRead(...args),seq:1});await assert.rejects(()=>undo(stale),/fresh same-host/);
 const foreign=fixture(),ownRead=foreign.read;foreign.read=async(...args)=>({...await ownRead(...args),file:'foreign.txt'});await assert.rejects(()=>undo(foreign),/owned active-file/);assert.strictEqual(foreign.events.length,0);
 const host=fixture(),sameRead=host.read;host.read=async(...args)=>({...await sameRead(...args),observerPid:host.events.length?202:101});await assert.rejects(()=>undo(host),/fresh same-host/);
 const cycle=fixture([legacy.edited,legacy.observedPartial,legacy.edited]);await assert.rejects(()=>undo(cycle),/cannot cycle/);assert.strictEqual(cycle.events.length,2);
 const cap=fixture([legacy.edited,...Array.from({length:16},(_,i)=>'distinct state '+i)]);await assert.rejects(()=>undo(cap),/within 16 real history events/);assert.strictEqual(cap.events.length,16);
 const expired=fixture(),readBeforeDeadline=expired.read;expired.read=async(...args)=>{const packet=await readBeforeDeadline(...args);expired.clock(30001);return packet;};await assert.rejects(()=>undo(expired),/shared 30s deadline/);assert.strictEqual(expired.events.length,0);
 const wrongRedo=fixture(),recorded=await undo(wrongRedo),redoRead=wrongRedo.read;wrongRedo.read=async(...args)=>{const packet=await redoRead(...args);return wrongRedo.events.at(-1)==='redo'?{...packet,sha:hash('unrecorded change')}:packet;};await assert.rejects(()=>redoRecorded({history:recorded,read:wrongRedo.read,press:wrongRedo.press,budget:wrongRedo.budget}),/exactly reverse/);assert.strictEqual(wrongRedo.events.filter(item=>item==='redo').length,1);
 console.log('actual bounded native history requires exact original, reverse states, freshness/authority and shared deadline: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
