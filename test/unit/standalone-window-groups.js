// Exercise actual native routing with more than nine groups and equal user-supplied titles.
// No app, daemon, compiler, network or model is launched.
const assert=require('assert'),Module=require('module');
const groups=Array.from({length:12},(_,i)=>({viewColumn:i+1,tabs:[]})),events=[];
const tabGroups={all:groups,activeTabGroup:groups[0]};
let onCommand=()=>{};
const vscode={window:{tabGroups},commands:{async executeCommand(name,arg){
 events.push(name);
 if(name==='workbench.action.focusFirstEditorGroup')tabGroups.activeTabGroup=groups[0];
 if(name==='workbench.action.focusNextGroup')tabGroups.activeTabGroup=groups[(groups.indexOf(tabGroups.activeTabGroup)+1)%groups.length];
 return onCommand(name,arg);
}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype);
 const group=groups[9],makeTab=()=>({label:'Agent: same',group,input:{viewType:'overseer.review'}});
 const a=makeTab(),b=makeTab();group.tabs=[a,b];group.activeTab=b;
 const sa={overseer:{runId:'a'}},sb={overseer:{runId:'b'}};
 const pa={viewColumn:10,title:a.label,active:false,visible:true},pb={viewColumn:10,title:b.label,active:true,visible:true};
 const panels=new Map([[sa,pa],[sb,pb]]);
 controller.review={manager:{panels,panelFor:id=>{const p=[...panels].find(([s])=>s.overseer.runId===id)?.[1];return p&&{panel:p};}}};controller.model={run:()=>({title:'same'})};
 pb.reveal=column=>{assert.strictEqual(column,group.viewColumn);group.activeTab=b;pa.active=false;pb.active=true;};
 assert.strictEqual(controller.roleForTab(a),undefined,'an inactive equal title is not an actor identifier');
 assert.strictEqual(controller.roleForTab(b),'agent:b','the actual active panel identifies the selected actor');
 await controller.focusGroup(groups[9]);assert.strictEqual(tabGroups.activeTabGroup,groups[9]);
 assert.strictEqual(events.filter(x=>x==='workbench.action.focusNextGroup').length,9);
 assert(!events.includes('workbench.action.focusLastEditorGroup'),'group10 must not be mistaken for the last of12');
 await assert.rejects(()=>controller.focusGroup({viewColumn:99}),/no longer open/);
 let transferred=false;
 Object.assign(controller,{roles:new Set(),context:{workspaceState:{async update(){}}},ensure:async()=>pb,save:async()=>{},request:async method=>method==='bind'?{detached:transferred,id:transferred?3:undefined}:{existing:false}});
 onCommand=name=>{if(name==='vscode.getEditorLayout')return{groups:[{}]};if(name==='workbench.action.moveEditorToNewWindow')transferred=true;};
 await controller.detach('agent:b');assert(transferred,'explicit actor moves independently');
 assert(!events.includes('workbench.action.moveEditorGroupToNewWindow'),'an unidentified same-title Agent must remain in its original window');
 assert.deepStrictEqual([...controller.roles],['agent:b']);
 controller.model={run:()=>undefined};assert.strictEqual(controller.roleGroup('agent:b'),group,'existing actor panel remains reachable after its model entry is removed');
 // During restart, deserialize matching saved inputs until their REAL actor is known.
 const restored=Object.create(StandaloneWindows.prototype),restoredPanels=new Map(),ready=new Set();
 const ga=groups[2],gb=groups[10];for(const g of groups)g.tabs=[];
 ga.tabs=[{label:'Agent: same',input:{viewType:'overseer.review'},group:ga}];
 gb.tabs=[{label:'Agent: same',input:{viewType:'overseer.review'},group:gb}];
 Object.assign(restored,{model:{run:()=>({title:'same'})},review:{manager:{panels:restoredPanels,panelFor:id=>[...restoredPanels].find(([s])=>s.overseer.runId===id)?.[1],identityReady:ready}},panel:StandaloneWindows.prototype.panel});
 // The real manager's panelFor returns a session wrapper with its actual WebviewPanel.
 restored.review.manager.panelFor=id=>{const p=[...restoredPanels].find(([s])=>s.overseer.runId===id)?.[1];return p&&{panel:p};};
 onCommand=name=>{if(name==='workbench.action.openEditorAtIndex'){
  const g=tabGroups.activeTabGroup,id=g===ga?'a':'b',p={title:'Agent: same',viewColumn:g.viewColumn,visible:true};
  restoredPanels.set({overseer:{runId:id}},p);ready.add(p);
 }};
 const result=await restored.ensure('agent:b');assert.strictEqual(result.viewColumn,11);
 assert.strictEqual(restoredPanels.size,2,'both real saved actors hydrate; no duplicate Agent is opened');
 console.log('standalone arbitrary group focus and same-title actor routing: all passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
