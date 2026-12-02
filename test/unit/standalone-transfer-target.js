// Exact regression: an initially active grid panel must not move the previous Agent's group.
const assert=require('assert'),Module=require('module');
const beta={viewColumn:2,tabs:[{label:'Agent: Beta',input:{viewType:'overseer.review'}}]},grid={viewColumn:3,tabs:[{label:'Agent grid',input:{viewType:'overseer.grid'}}]};
for(const g of [beta,grid]){g.activeTab=g.tabs[0];for(const tab of g.tabs)tab.group=g;}
const groups={all:[beta,grid],activeTabGroup:beta},calls=[];
const vscode={ViewColumn:{Beside:-2},window:{tabGroups:groups},commands:{async executeCommand(command,index){
 calls.push(command);
 if(command==='workbench.action.focusFirstEditorGroup')groups.activeTabGroup=beta;
 if(command==='workbench.action.focusNextGroup')groups.activeTabGroup=groups.activeTabGroup===beta?grid:beta;
 if(command==='workbench.action.openEditorAtIndex')groups.activeTabGroup.activeTab=groups.activeTabGroup.tabs[index];
 if(/moveEditor(?:Group)?ToNewWindow$/.test(command)){
  assert.strictEqual(groups.activeTabGroup,grid,'grid detach must not transfer the previously active Beta window');
  assert(calls.includes('workbench.action.keepEditor'),'the actual target input must be pinned');
  moved=true;
 }
}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
const {StandaloneWindows}=require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows');Module._load=load;
let moved=false;
(async()=>{
 const controller=Object.create(StandaloneWindows.prototype);
 // New panels initially report active=true, and their column may still name the prior group.
 const panel={title:'Agent grid',active:true,visible:true,viewColumn:2,reveal(){throw Error('a stale positional reveal must not retarget the panel');}};
 Object.assign(controller,{grid:{panel,identityReady:true,setMode(){},open:async()=>panel},review:{manager:{panels:new Map([[{overseer:{runId:'b'}},{viewColumn:2,title:'Agent: Beta'}]])}},roles:new Set(['agent:a','agent:b']),save:async()=>{},request:async method=>method==='bind'?{detached:moved,id:moved?4:undefined}:{existing:false}});
 await controller.detach('grid');
 assert(moved);assert.deepStrictEqual([...controller.roles],['agent:a','agent:b','grid']);
 assert.strictEqual(beta.tabs[0].label,'Agent: Beta');
 console.log('actual grid input is selected and pinned before native transfer; Beta retained: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
