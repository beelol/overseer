// A lazy native Agent tab must hydrate before open() can create a replacement.
const assert=require('assert'),Module=require('module');
const commands=[];let manager,created=0,hydrate;
const restored={reveal(){},webview:{postMessage:async()=>true}};
const session={overseer:{runId:'a'}},target={repo:{rootUri:{toString:()=>'/fixture'}}};
const group={viewColumn:1,tabs:[{input:{viewType:'mainThreadWebview-overseer.grid'}},{input:{viewType:'mainThreadWebview-overseer.review'}}]};
const vscode={window:{tabGroups:{all:[group]},createWebviewPanel(){created++;return {webview:{}};}},commands:{executeCommand:async(name,arg)=>{commands.push([name,arg]);if(name==='workbench.action.openEditorAtIndex')hydrate();}},ViewColumn:{One:1}};
const original=Module._load;Module._load=function(name,...args){if(name==='vscode')return vscode;return original.call(this,name,...args);};
const {ReviewManager}=require('../../extension/branch-diff/review/panel');const {Arrangement}=require('../../extension/src/arrangement');Module._load=original;
function make(host={}){const value=Object.create(ReviewManager.prototype);Object.assign(value,{host,panels:new Map(),shells:new Map(),sessionFor:()=>session,postOverseer(){},attach:async(_,panel)=>{value.panels.set(session,panel);return panel;}});return value;}
(async()=>{
 manager=make();hydrate=()=>manager.panels.set(session,restored);
 assert.strictEqual(await manager.open(target),restored,'restores the existing native Agent rather than creating a duplicate');
 assert.strictEqual(created,0);assert(commands.some(([id,index])=>id==='workbench.action.openEditorAtIndex'&&index===1),'selects the Agent tab, not the neighboring grid');
 const count=commands.length;await manager.open(target);assert.equal(commands.length,count,'loaded Agent reuse does not re-focus a native tab');
 manager=make({sessionKey:()=> 'tile-a'});await manager.open(target);assert.equal(created,1,'embedded Agent lifecycle never adopts or focuses a native tab');assert.equal(commands.length,count);
 manager=make({restore:async()=>{await new Promise(r=>setTimeout(r,25));return target;}});
 hydrate=()=>{manager.deserializeWebviewPanel(restored,{repository:'/fixture'}).catch(error=>{throw error;});};
 assert.strictEqual(await manager.open(target),restored,'waits for the serializer actual completion before creating anything');
 assert.equal(created,1,'a slow valid restoration must not create another native Agent');
 assert.equal(manager.nativeRestorations.size,0);
 manager=make();let disposedOther=false;
 const otherSession={overseer:{runId:'other'}},otherPanel={dispose(){disposedOther=true;manager.panels.delete(otherSession);}};
 hydrate=()=>manager.panels.set(otherSession,otherPanel);
 const arrangement=Object.create(Arrangement.prototype);Object.assign(arrangement,{review:{manager},quiet:0});
 await arrangement.closeReviews('a');
 assert(disposedOther,'switching to another agent hydrates before disposing the previous work view');
 const beforeSwitch=commands.length,beforeCreate=created;
 await manager.open(target);
 assert.equal(commands.length,beforeSwitch,'an asynchronously closing restored tab is not adopted again');
 assert.equal(created,beforeCreate+1,'the requested other agent gets one new native view');
 manager=make({restore:async()=>({...target,runId:'a'}),view:()=> 'follow'});delete session.followShown;
 await manager.deserializeWebviewPanel(restored,{repository:'/fixture',runId:'a',followPresentation:{runId:'a',path:'b.txt',source:'agent',inferred:false}});
 assert.deepEqual(session.followShown,{runId:'a',path:'b.txt',source:'agent',inferred:false,paused:true},'actual native serializer restores the saved file paused');
 console.log('Native lazy Agent reuse, serializer completion, cross-agent navigation and embedded isolation PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
