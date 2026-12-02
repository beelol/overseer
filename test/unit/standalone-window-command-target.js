// Portrait code-file tabs belong to their actual native view; queued actions keep that target.
const assert=require('assert'),Module=require('module');
const vscode={window:{tabGroups:{activeTabGroup:null}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype),queue=[],requests=[],targets=[];
 const agent={label:'Agent: A',input:{viewType:'overseer.review'}},file={label:'dirty.txt',input:{uri:{scheme:'file'}}};
 const group={viewColumn:4,tabs:[agent,file],activeTab:file};for(const tab of group.tabs)tab.group=group;
 Object.assign(controller,{review:{manager:{panels:new Map([[{overseer:{runId:'a'}},{viewColumn:4,title:'Agent: A'}]])}},roles:new Set(['agent:a','grid']),request:async(method,args)=>requests.push({method,...args}),enqueue:operation=>{queue.push(operation);return Promise.resolve();}});
 vscode.window.tabGroups.activeTabGroup=group;
 assert.strictEqual(controller.current(),'agent:a');await controller.move();assert.strictEqual(requests[0].role,'agent:a','Move from its code file must move the Agent window, not main');
 controller.rejoin=async role=>targets.push(role);await controller.invoke('rejoin');
 const grid={label:'Agent grid',input:{viewType:'overseer.grid'}},gridGroup={viewColumn:5,tabs:[grid,file],activeTab:file};grid.group=gridGroup;
 vscode.window.tabGroups.activeTabGroup=gridGroup;
 assert.strictEqual(controller.current(),'grid');await queue.shift()();assert.deepStrictEqual(targets,['agent:a'],'queued window command must retain the earlier window target');
 controller.detach=async role=>targets.push(role);await controller.invoke('detach',['agent:explicit']);await queue.shift()();assert.strictEqual(targets.at(-1),'agent:explicit');
 // A second code-only split still belongs to its native Agent window. Capture native identity
 // when invoked, before any queued operation changes which OS window has focus.
 const split={viewColumn:11,tabs:[file],activeTab:file};vscode.window.tabGroups.activeTabGroup=split;
 controller.request=async method=>{assert.strictEqual(method,'current');return 'agent:a';};
 await controller.invoke('rejoin');
 controller.request=async()=> 'grid';await queue.shift()();assert.strictEqual(targets.at(-1),'agent:a');
 controller.request=async()=> 'agent:unknown';assert.strictEqual(await controller.targetRole(),undefined,'unknown native role cannot acquire this workspace authority');
 console.log('standalone code-file window ownership and queued target capture: all passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
