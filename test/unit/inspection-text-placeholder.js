// STANDALONE-AC-10: the empty Agent inspection is a read-only text tab, never a web view (each web
// view is its own renderer process). An unavailable Agent still gets the branded web view.
const assert=require('assert'),Module=require('module');
const calls=[],tabs=[];let provider;
const group={viewColumn:1,get tabs(){return tabs;}};
const vscode={
 Uri:{from:value=>({...value,toString:()=>`${value.scheme}:${value.path}`}),joinPath:()=>'/fixture/mark'},
 EventEmitter:class{constructor(){this.event=()=>({dispose(){}});}dispose(){}},
 FileType:{File:1},FileSystemError:{NoPermissions:message=>Object.assign(Error(message),{code:'NoPermissions'})},
 workspace:{registerTextDocumentContentProvider:(scheme,value)=>{provider={scheme,value};return{dispose(){}};},
  registerFileSystemProvider:scheme=>{throw Error('no file system provider for '+scheme+': VS Code would show breadcrumbs above the placeholder');}},
 window:{tabGroups:{all:[group],close:async tab=>{calls.push(['close',tab.label]);tabs.splice(tabs.indexOf(tab),1);}},
  showTextDocument:async(uri,options)=>{calls.push(['text',uri.scheme,uri.path,options]);tabs.push({label:'Agent inspection',input:{uri}});},
  createWebviewPanel:()=>{calls.push(['webview']);return{webview:{onDidReceiveMessage(){},html:''},onDidDispose(){},reveal(){},dispose(){calls.push(['webview-dispose']);}};}},
 commands:{executeCommand(){}}};
const load=Module._load;Module._load=function(name,...args){if(name==='vscode')return vscode;if(name==='./webview-html')return{localRoots:()=>[],page:()=>''};return load.call(this,name,...args);};
let InspectionEmpty,isOurs;
try{({InspectionEmpty}=require('../../extension/src/inspection-empty'));({isOurs}=require('../../extension/src/layout'));}finally{Module._load=load;}
(async()=>{
 const view=new InspectionEmpty({extensionUri:'/fixture',subscriptions:[]});
 // A virtual document (read-only by construction) without a file system provider, so VS Code
 // draws no breadcrumbs row above it; the owner's own files keep theirs.
 assert.equal(provider.scheme,'overseer-inspection');assert.equal(typeof provider.value.writeFile,'undefined','the placeholder is read-only');
 assert.strictEqual(provider.value.provideTextDocumentContent(),'','AC-66: the empty Agent inspection has no words; it is never shown in the standalone app');
 await view.open(1);
 assert.deepEqual(calls[0].slice(0,3),['text','overseer-inspection','/Agent inspection'],'the empty region opens the text tab');
 assert.equal(calls[0][3].preserveFocus,true);assert(!calls.some(c=>c[0]==='webview'),'no web view for the empty region');
 assert.equal(view.panel.viewColumn,1,'the region reports its column');
 assert(InspectionEmpty.isTab(tabs[0])&&isOurs(tabs[0]),'the text tab is Overseer\'s own inspection tab');
 assert(!isOurs({input:{uri:{scheme:'file',path:'/repo/a.txt'}}}),'an owner file is not Overseer\'s');
 await view.open(2,{id:'r-gone',title:'Removed worktree',status:'completed'},'The worktree was removed.');
 assert(calls.some(c=>c[0]==='close')&&calls.some(c=>c[0]==='webview'),'an unavailable Agent replaces the text tab with the branded web view');
 assert.equal(tabs.length,0);
 console.log('empty Agent inspection is a read-only text tab; unavailable Agent keeps its web view PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
