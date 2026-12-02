// Code OSS can renumber the old/new groups to the same column during successful native transfer.
const assert=require('assert'),Module=require('module');let moved=false,allowMove=true;
const group={viewColumn:1,tabs:[{input:{viewType:'overseer.review'}}]};
const vscode={window:{tabGroups:{all:[group]}},commands:{async executeCommand(name){if(name==='vscode.getEditorLayout')return{groups:[{}]};moved=allowMove;}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype),panel={title:'Agent: A',viewColumn:1,active:true,reveal(){moved=false;}};
 Object.assign(controller,{roles:new Set(),context:{workspaceState:{async update(){}}},ensure:async()=>panel,focusPanel:async()=>group,save:async()=>{},roleForTab:()=> 'agent:a',request:async method=>method==='bind'?{detached:moved,id:moved?2:undefined}:{existing:false}});
 await controller.detach('agent:a');assert.ok(controller.roles.has('agent:a'),'actual detached native Agent must stay protected even when its column number is unchanged');
 assert.strictEqual(moved,true,'a redundant stale-column reveal must not pull the Agent back out of its native window');
 moved=false;allowMove=false;controller.roles.clear();
 await assert.rejects(()=>controller.detach('agent:a'),/could not move to its own native window/);assert.strictEqual(controller.roles.size,0,'refused transfer cannot manufacture detached state');
 console.log('standalone native identity accepts renumbering and refuses failed transfer: all passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
