// Actual restore + actual ready-event wiring: a refused first lazy Agent cannot hide later roles, and
// a lazy Agent whose restored tab is there keeps its window (it is adopted once its page is ready).
const assert=require('assert'),Module=require('module');
// Both Agents' restored tabs are there, not yet loaded (lazy): the native window of each is restored.
const lazy={viewColumn:2,tabs:[{label:'Agent: Agent',input:{viewType:'mainThreadWebview-overseer.review'}}]};
const vscode={window:{tabGroups:{all:[lazy]}},commands:{executeCommand(){throw Error('adoption must not issue editor/focus commands');}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION||'../../extension/src/standalone-windows');
const {CommandCenter}=require('../../extension/src/command-center');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype),roles=['agent:a','agent:b','grid','overseer'],ready=new Set(['grid','overseer']),owned=new Set(),events=[];
 const center={},grid=Object.create(CommandCenter.prototype),manager={};
 Object.assign(grid,{gridOnly:true,handlers:{surfaces:{hide(){}}},push:async()=>{}});
 Object.assign(controller,{roles:new Set(roles),center,grid,review:{manager},context:{subscriptions:[]},model:{run:()=>({title:'Agent'})},panel:()=>undefined,roleGroup:()=>undefined,save:async()=>{},operation:Promise.resolve(),log(){},
  restoreWaitMs:0,lateRestoreMs:1e9,ensure:async()=>{throw Error('first lazy Agent cannot receive focus');},
  request:async(method,args={})=>{events.push(method+':'+(args.role||''));if(method==='bind'){if(ready.has(args.role)){owned.add(args.role);return{present:true,detached:true,id:roles.indexOf(args.role)+2};}return{present:false,detached:false};}return true;}});
 // Baseline must demonstrate the early-first-role problem before testing newly added wiring.
 await controller.restore();
 assert.deepStrictEqual([...owned],['grid','overseer'],'later actual ready roles bind before any refused lazy hydration');
 assert.strictEqual(controller.roles.size,4,'all persisted Agent/dirty ownership survives refusal while its restored tab is loading');
 assert(!events.some(event=>event.startsWith('focus:')),'read-only adoption never focuses a native window');
 controller.watchIdentityReady();
 ready.add('agent:b');manager.onNativeIdentityReady('b');await controller.operation;
 await grid.receive({type:'ready'});await controller.operation;assert.strictEqual(events.at(-1),'bind:grid','the actual shared ready handler releases native adoption');
 assert(owned.has('agent:b'),'a delayed real Agent ready event adopts after initial restore failure');
 const count=events.length;manager.onNativeIdentityReady('foreign');await controller.operation;assert.strictEqual(events.length,count+1);assert.strictEqual(events.at(-1),'register:agent:foreign','an unrequested actor may register its real main, never bind an auxiliary role');assert(!owned.has('agent:foreign'));
 ready.delete('agent:a');manager.onNativeIdentityReady('a');await controller.operation;assert(!owned.has('agent:a'),'an absent actual identity is never manufactured by an event');
 for(const subscription of controller.context.subscriptions)subscription.dispose();
 assert.strictEqual(manager.onNativeIdentityReady,undefined);assert.strictEqual(center.onNativeIdentityReady,undefined);assert.strictEqual(grid.onNativeIdentityReady,undefined);
 console.log('restore reconciles all ready roles; delayed real readiness survives first-role refusal: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
