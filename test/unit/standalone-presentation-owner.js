// Execute the real frame identity probe with two restored, still-unowned workspaces.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const {standaloneWindowOwner,standalonePresentationOwner}=require('../../extension/src/standalone');
function context(uri){const data=new Map();return{storageUri:uri?{toString:()=>uri}:undefined,workspaceState:{get:key=>data.get(key),update:(key,value)=>data.set(key,value)}};}
const a=context('file:///isolated/workspace-a'),b=context('file:///isolated/workspace-b');
const oa=standaloneWindowOwner(a),ob=standaloneWindowOwner(b);assert.notStrictEqual(oa,ob);assert.strictEqual(standaloneWindowOwner(a),oa);
const emptyA=context(),emptyB=context();assert.notStrictEqual(standaloneWindowOwner(emptyA),standaloneWindowOwner(emptyB),'empty workspaces must not share a fallback owner');
assert.strictEqual(standaloneWindowOwner({...emptyA}),standaloneWindowOwner(emptyA),'the empty-window owner persists across extension context recreation');
const inherited=process.env.OVERSEER_NATIVE_BRIDGE;
try{delete process.env.OVERSEER_NATIVE_BRIDGE;assert.strictEqual(standalonePresentationOwner(a),'','normal VS Code has no native presentation authority');process.env.OVERSEER_NATIVE_BRIDGE='/private-fixture/bridge.json';assert.strictEqual(standalonePresentationOwner(a),oa);}
finally{if(inherited===undefined)delete process.env.OVERSEER_NATIVE_BRIDGE;else process.env.OVERSEER_NATIVE_BRIDGE=inherited;}
const source=fs.readFileSync(process.env.OVERSEER_NATIVE_COORDINATOR_IMPLEMENTATION||path.join(__dirname,'../../standalone/native/coordinator.mjs'),'utf8');
const start=source.indexOf('function isWorkbenchMain(')>=0?source.indexOf('function isWorkbenchMain('):source.indexOf('async function presentedWindow('),end=source.indexOf('function persist()',start);
let windows=[],focused;
const sandbox=vm.createContext({windows:()=>windows,BrowserWindow:{getFocusedWindow:()=>focused},setTimeout(){},URL,JSON,Promise});
vm.runInContext(source.slice(start,end)+';globalThis.probe=presentedWindow;',sandbox);
function native(id,owner,role){
 const dataset={standaloneOwner:owner,gridOnly:role==='grid'?'1':role==='overseer'?'':undefined,nativePresentation:role.startsWith('agent:')?'1':'0',runId:role.startsWith('agent:')?role.slice(6):''};
 return{id,isDestroyed:()=>false,webContents:{getURL:()=> 'vscode-file://vscode-app/private/app/out/vs/code/electron-browser/workbench/workbench.html',mainFrame:{framesInSubtree:[{url:'vscode-webview://actual-surface',executeJavaScript:async expression=>vm.runInNewContext(expression,{document:{body:{dataset}}})}]}}};
}
(async()=>{
 for(const role of ['grid','overseer','agent:same-run']){
  const own=native(2,oa,role),foreign=native(3,ob,role);windows=[own,foreign];focused=foreign;
  assert.strictEqual(await sandbox.probe(role,oa),own,'a focused unowned foreign '+role+' is not caller authority');
  assert.strictEqual(await sandbox.probe(role,ob),foreign);
  windows=[foreign];assert.strictEqual(await sandbox.probe(role,oa),undefined,'missing own '+role+' cannot adopt another workspace');
  windows=[native(4,undefined,role)];assert.strictEqual(await sandbox.probe(role,oa),undefined,'legacy/unmarked '+role+' must refuse, never infer ownership');
 }
 console.log('real native predicate rejects focused foreign/unmarked restored workspace views: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
