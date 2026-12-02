// Actual full-form lifecycle in the standalone app: the form is a window of its own, a restored form
// is adopted instead of opening a duplicate, and opening it again shows the same one.
const assert=require('assert'),Module=require('module');
let created=0,disposedSubscriptions=0;
const panel=()=>({reveals:0,webview:{html:'',postMessage(){},onDidReceiveMessage(){}},reveal(){this.reveals++},onDidDispose(fn){this.close=fn}});
const vscode={Uri:{joinPath:(base,...parts)=>[base,...parts].join('/')},ViewColumn:{Active:1},window:{tabGroups:{all:[]},createWebviewPanel(){created++;return panel()}},workspace:{isTrusted:true}};
const original=Module._load;
Module._load=function(name,...args){if(name==='vscode')return vscode;if(name==='./webview-html')return{page:(_webview,_uri,options)=>options.body,localRoots:()=>[]};return original.call(this,name,...args)};
const {NewTaskPanel}=require('../../extension/src/new-task');Module._load=original;
const opened=[];
const windows={openTools:()=>[],async openTool(id,title,make){opened.push(id);make(1);}};
const create=()=>Object.assign(new NewTaskPanel({extensionUri:'/extension'}, {}, {onDidChange(){return{dispose(){disposedSubscriptions++}}}}, {selectRun(){},launcher:{accounts:()=>[]}}),{windows});
(async()=>{
 const form=create();await form.open();const first=form.panel;
 assert.equal(created,1);assert(first.webview.html.includes('id="close-form"'));
 await form.open();assert.equal(form.panel,first);assert.equal(first.reveals,1);assert.equal(created,1);
 const restored=create(),native=panel();await restored.deserializeWebviewPanel(native);
 assert.equal(restored.panel,native);assert.equal(native.webview.options?.enableScripts,true,'restored form scripts are explicitly enabled');assert.deepEqual(native.webview.options.localResourceRoots,[]);assert(native.webview.html.includes('id="prompt"'));assert.equal(created,1,'restoration adopts the existing native tab');
 await restored.open();assert.equal(native.reveals,1);assert.equal(created,1,'opening restored form focuses it');
 native.close();assert.equal(restored.panel,undefined);assert.equal(disposedSubscriptions,1);
 assert.deepEqual(opened,['new-agent'],'the form opened once, as the New Agent window');
 console.log('Full form opens as its own window, adopts a restored one and preserves singleton lifecycle PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
