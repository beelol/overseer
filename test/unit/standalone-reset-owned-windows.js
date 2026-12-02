// Real host contract: Restore merges the active PART, including all main splits if main is active.
// Exercise actual reset(), retry ownership and opaque dirty editor inputs without an app/daemon.
const assert=require('assert'),Module=require('module');
let active,windows,panels,locations,contents,blocked,commands,mainSplits,mainRestores;
const vscode={commands:{async executeCommand(command){
 commands.push(command);
 if(command==='workbench.action.restoreEditorsToMainWindow'){
  if(active==='main'){mainRestores++;mainSplits=[{tabs:mainSplits.flatMap(group=>group.tabs)}];}
  else if(active!==blocked){contents.get('main').push(...contents.get(active));contents.delete(active);windows.delete(active);locations.set(active,'main');active='main';}
 }
 // setEditorLayout restores geometry; it does NOT restore an editor's previous group.
}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
const originalTimer=global.setTimeout;
global.setTimeout=(fn,ms)=>{assert.strictEqual(ms,100,'the existing one-shot settle budget stays unchanged');return setImmediate(fn);};
function fixture(unassigned=false,changeDuringLayout=false){
 const roles=['agent:a','agent:b','grid','overseer'];active='main';blocked=null;commands=[];mainRestores=0;
 mainSplits=[{tabs:[{label:'own-left.txt'}]},{tabs:[{label:'own-right.txt'}]}];const originalSplits=[...mainSplits];
 windows=new Map(roles.map((role,index)=>[role,{id:index+2,role}]));if(unassigned)windows.set('unassigned',{id:99});
 const dirty={label:'portrait.txt',dirty:true,text:'unsaved portrait buffer',disk:'original\n'};
 contents=new Map([['main',[]],...roles.map(role=>[role,[{role},...(role==='agent:a'?[dirty]:[])]])]);
 panels=new Map(roles.map(role=>[role,{title:role,reveal(){}}]));locations=new Map(roles.map(role=>[role,role]));
 const controller=Object.create(StandaloneWindows.prototype),focused=[];
 Object.assign(controller,{roles:new Set(roles),originalLayout:{groups:[{},{}]},arrangement:{async workspaceLayout(options){assert.deepStrictEqual(options,{reset:true});if(changeDuringLayout){controller.center.primaryChatIntent='new-primary-conversation';controller.center.pendingTarget='new-agent';}}},center:{panel:panels.get('overseer'),primaryChatIntent:'primary-conversation',pendingTarget:'agent',draft:'keep primary draft',scroll:417,setMode(mode){if(mode==='composer')this.primaryChatIntent=false;},composerTarget(target){this.pendingTarget=target;},async reveal(column,preserveFocus){assert.strictEqual(preserveFocus,false);}},context:{workspaceState:{async update(){}}},save:async()=>{},
  panel:role=>panels.get(role),ensure:async()=>{throw Error('a live archived panel must not require a model run');},
  focusPanel:async(role,panel)=>{assert.strictEqual(panel,panels.get(role));focused.push(role);active=locations.get(role);},
  request:async(method,args)=>{
   if(method==='bind')return{present:true,detached:locations.get(args.role)!=='main',id:locations.get(args.role)==='main'?1:windows.get(args.role)?.id};
   if(method==='list')return[{id:1,role:'main'},...windows.values()];
   if(method==='focus'){assert(windows.has(args.role),'focus must resolve a real owned auxiliary part');focused.push(args.role);active=args.role;return true;}
   return method==='forget'?!windows.has(args.role):true;
  }});
 const intact=()=>{assert.strictEqual(controller.center.primaryChatIntent,changeDuringLayout?'new-primary-conversation':'primary-conversation','native Reset must preserve the independent primary conversation');assert.strictEqual(controller.center.pendingTarget,changeDuringLayout?'new-agent':'agent','native Reset cannot change a pending composer destination');assert.strictEqual(controller.center.draft,'keep primary draft');assert.strictEqual(controller.center.scroll,417);assert.strictEqual(mainRestores,0,'Reset must never merge the main part, including on retry');assert.strictEqual(mainSplits[0],originalSplits[0]);assert.strictEqual(mainSplits[1],originalSplits[1]);};
 const returned=()=>{assert.strictEqual(contents.get('main').find(editor=>editor===dirty),dirty);assert.strictEqual(dirty.text,'unsaved portrait buffer');assert.strictEqual(dirty.disk,'original\n');};
 return{controller,roles,focused,intact,returned};
}
(async()=>{
 let f=fixture();await f.controller.reset();assert.strictEqual(windows.size,0);assert.strictEqual(f.controller.roles.size,0);assert.deepStrictEqual(f.focused,f.roles);f.intact();f.returned();
 f=fixture();blocked='agent:b';await assert.rejects(()=>f.controller.reset(),/Some windows could not return safely/);assert.strictEqual(f.controller.roles.size,4);f.intact();
 blocked=null;await f.controller.reset();f.intact();assert.deepStrictEqual(f.focused,[...f.roles,'agent:b'],'retry restores only the remaining real native part');f.returned();
 f=fixture();const actor=contents.get('agent:a').shift();contents.get('main').push(actor);locations.set('agent:a','main');
 await f.controller.reset();f.intact();f.returned();assert.strictEqual(windows.size,0,'owned code-only residual part must return even when its Agent pane is already main');
 f=fixture(false,true);await f.controller.reset();f.intact();f.returned();
 f=fixture(true);await assert.rejects(()=>f.controller.reset(),/Unassigned editor window/);assert.strictEqual(f.controller.roles.size,4);assert(!commands.includes('vscode.setEditorLayout'));f.intact();
 console.log('Reset returns actual owned parts/dirty inputs and retries without collapsing main splits: PASS');
})().finally(()=>{global.setTimeout=originalTimer;}).catch(error=>{console.error(error);process.exitCode=1;});
