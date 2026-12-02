// Focused native Agent/file commands must not inherit another window's global tree selection.
const assert=require('assert'),Module=require('module');
const vscode={window:{tabGroups:{activeTabGroup:null},activeTextEditor:undefined}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require('../../extension/src/standalone-windows');Module._load=load;
const a={overseer:{runId:'a'},repo:{rootUri:{fsPath:'/fixture/a'}}},b={overseer:{runId:'b'},repo:{rootUri:{fsPath:'/fixture/b'}}};
const controller=Object.create(StandaloneWindows.prototype);
controller.review={manager:{panels:new Map([[a,{viewColumn:4,title:'Agent: A',active:true}],[b,{viewColumn:5,title:'Agent: B',active:true}]]),panelFor:id=>{const entry=[...controller.review.manager.panels].find(([session])=>session.overseer.runId===id);return entry&&{session:entry[0],panel:entry[1]};}}};
const focus=(column,viewType,label)=>{const activeTab={label,input:{viewType}},group={viewColumn:column,activeTab,tabs:[activeTab]};activeTab.group=group;vscode.window.tabGroups.activeTabGroup=group;vscode.window.tabGroups.all=[group];};
focus(4,'overseer.review','Agent: A');assert.strictEqual(controller.focusedAgent(),'a');
focus(5,'overseer.review','Agent: B');assert.strictEqual(controller.focusedAgent(),'b');
focus(4,undefined,'file.txt');vscode.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:'/fixture/a/file.txt'}}};assert.strictEqual(controller.focusedAgent(),'a');
vscode.window.activeTextEditor={document:{uri:{scheme:'file',fsPath:'/fixture/b/file.txt'}}};assert.strictEqual(controller.focusedAgent(),undefined);
focus(2,'overseer.grid','Agent grid');vscode.window.activeTextEditor=undefined;assert.strictEqual(controller.focusedAgent(),undefined);
console.log('standalone focused Agent and dirty-editor command ownership: all passed');
// The named ellipsis command must offer all agents, even while a different detached Agent is active.
vscode.window.showQuickPick=async items=>{assert.ok(items.some(x=>x.id==='b'));return items.find(x=>x.id==='b');};
controller.model={all:{tasks:[],runs:[{id:'a',title:'A'},{id:'b',title:'B',parent_run_id:'a'}]}};
controller.current=()=> 'agent:a';let detached;
controller.detach=async role=>{detached=role;};
controller.detachAgent().then(()=>{assert.strictEqual(detached,'agent:b');console.log('named Agent picker remains explicit across native focus: all passed');}).catch(error=>{console.error(error);process.exitCode=1;});
