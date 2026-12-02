// Actual restart/Reset methods: restored documents are adopted before focus-dependent hydration.
// Models the retained12537 failure: native ownership starts empty while all four shells exist.
const assert=require('assert'),Module=require('module');
const commands=[],vscode={window:{tabGroups:{all:[]}},commands:{async executeCommand(name){commands.push(name);}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
const roles=['agent:a','agent:b','grid','overseer'];
function fixture(missing){
 const controller=Object.create(StandaloneWindows.prototype),owned=new Map(),events=[];
 Object.assign(controller,{roles:new Set(roles),restoring:true,center:{},model:{run:()=>({title:'Agent'})},panel:()=>undefined,
  save:async()=>events.push('save'),context:{workspaceState:{async update(){events.push('update');}}},
  ensure:async()=>{throw Error('hydration focus must not precede observed native ownership');},
  request:async(method,args={})=>{
   events.push(method+':'+(args.role||''));
   if(method==='bind'){
    if(args.role===missing)return{present:false,detached:false};
    const id=roles.indexOf(args.role)+2;owned.set(args.role,{id,role:args.role});return{present:true,detached:true,id};
   }
   if(method==='list')return[{id:1,role:'main'},...owned.values()];
   if(method==='focus'){owned.delete(args.role);return true;}
   return true;
  }});
 return{controller,owned,events};
}
(async()=>{
 let f=fixture();for(const role of roles)await f.controller.detach(role);
 assert.strictEqual(f.owned.size,4,'exact actual native documents must be adopted before any focus/hydration');
 assert(!f.events.some(event=>event.startsWith('focus:')),'startup adoption must not steal selected editor/caret focus');
 f=fixture();f.controller.model={run:()=>undefined};f.controller.roleGroup=()=>undefined;
 await f.controller.restore();assert.strictEqual(f.owned.size,4,'a disconnected/archived actor still owns its actual restored native document');assert.strictEqual(f.controller.roles.size,4);
 f=fixture('agent:a');await f.controller.reset().catch(()=>{});
 assert(!f.controller.roles.has('agent:a'),'a pop-out whose window never came back is forgotten by Reset, so the owner is never stuck');
 assert(f.events.includes('save'),'Reset saves the layout without the missing window');
 console.log('restart adopts actual restored documents before hydration; Reset forgets a pop-out that never came back: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
