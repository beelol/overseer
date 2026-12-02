// Hydration must keep a real selected editor, rather than leave every auxiliary on its Agent tab.
const assert=require('assert'),Module=require('module');
const tabs=[{label:'Agent: A',input:{viewType:'overseer.review'}},{label:'dirty.txt',input:{uri:{toString:()=> 'file:///fixture/dirty.txt'}}}];
const group={viewColumn:4,tabs,activeTab:tabs[1]},events=[];
const vscode={window:{tabGroups:{all:[group],activeTabGroup:group}},commands:{async executeCommand(command,index){events.push(command);if(command==='workbench.action.openEditorAtIndex')group.activeTab=tabs[index];}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require('../../extension/src/standalone-windows');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype);
 Object.assign(controller,{roles:new Set(['agent:a']),model:{run:()=>({title:'A'})},review:{manager:{panelFor:()=>undefined}},request:async method=>events.push(method),save:async()=>{},detach:async()=>{group.activeTab=tabs[0];}});
 await controller.restore();
 assert.strictEqual(group.activeTab,tabs[1],'restoring an Agent must not replace its selected dirty editor');
 assert.strictEqual(controller.restoring,false);
 assert.strictEqual(events[0],'beginRestore');assert.strictEqual(events.at(-1),'endRestore');
 controller.request=async method=>{events.push(method);if(method==='beginRestore')throw Error('bridge unavailable');};
 await assert.rejects(()=>controller.restore(),/bridge unavailable/);assert.strictEqual(controller.restoring,false,'failed bridge must release restoration state');
 assert.strictEqual(events.at(-1),'endRestore');
 console.log('standalone restoration retains selected native editor and releases failed hydration: all passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
