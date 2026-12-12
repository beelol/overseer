// Agent identity is known before a comparison/Git refresh finishes; label the actual native panel.
const assert=require('assert'),Module=require('module');
const copied=[];
const original=Module._load,vscode={env:{clipboard:{writeText:async value=>copied.push(value)}},Uri:{joinPath:(...parts)=>parts.join('/')}};
Module._load=function(name,...args){return name==='vscode'?vscode:original.call(this,name,...args)};
const {ReviewManager}=require('../../extension/branch-diff/review/panel');
const {PresentationCache}=require('../../extension/branch-diff/review/presentation');
(async()=>{
 const manager=Object.create(ReviewManager.prototype);Object.assign(manager,{context:{extensionUri:'/fixture'},host:{},panels:new Map(),shells:new Map(),presentations:new PresentationCache(),editing:{receive:()=>false}});
 const make=(id,title)=>({overseer:{runId:id,runTitle:title},repo:{rootUri:{toString:()=>'/fixture/'+id}},mode:'workingTree',ready:()=>new Promise(()=>{})});
 const panel=()=>{const value={title:'Agent',onDidChangeViewState:()=>({dispose(){}}),onDidDispose(){},webview:{asWebviewUri:value=>value,onDidReceiveMessage:callback=>{value.receive=callback;return {dispose(){}};},postMessage:async()=>true}};return value;};
 const first=panel(),second=panel();
 const firstSession=make('a','Swarm first'),firstIdentity=manager.presentationIdentity(firstSession);
 manager.presentations.put({...firstIdentity,selected:'b',filter:'<script>alert(1)</script>'},firstIdentity);
 await manager.attach(firstSession,first);
 assert(first.webview.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),'cached filters are escaped in the actual HTML attribute');
 assert(!first.webview.html.includes('<script>alert(1)</script>'));
 await first.receive({type:'reviewPresentation',state:{...firstIdentity,selected:'c'}});
 assert.equal(manager.presentations.get(firstIdentity).selected,'c','actual message handler retains native state');
 await first.receive({type:'copyAudit',text:'retained action details'});await first.receive({type:'copyAudit',text:'x'.repeat(8193)});assert.deepEqual(copied,['retained action details'],'copy accepts only bounded displayed text');
 assert.equal(first.title,'Agent: Swarm first','a ready Agent cannot keep a generic label while its comparison is pending');
 await manager.attach(make('b','Ordinary Beta'),second);
 assert(!second.webview.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'),'another run cannot receive the first presentation');
 manager.panels.set(firstSession,{});await first.receive({type:'copyAudit',text:'stale'});assert.equal(copied.length,1,'replaced pane cannot overwrite clipboard');await first.receive({type:'reviewPresentation',state:{...firstIdentity,selected:'stale'}});assert.equal(manager.presentations.get(firstIdentity).selected,'c','a disposed/replaced pane cannot overwrite current state');
 manager.panels.set(firstSession,first);manager.host.sessionKey=()=> 'embedded';await first.receive({type:'reviewPresentation',state:{...firstIdentity,selected:'tile'}});assert.equal(manager.presentations.get(firstIdentity).selected,'c','embedded messages do not overwrite native presentation');
 assert.equal(second.title,'Agent: Ordinary Beta');assert.equal(first.title,'Agent: Swarm first','another Agent attach cannot relabel the first');
 console.log('Native Agent titles bind immediately without waiting for comparison events PASS');
})().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{Module._load=original});
