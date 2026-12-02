// Pure actual-method fixture: no Electron, app, daemon, shell or real filesystem.
const fs=require('fs'),path=require('path'),vm=require('vm'),{EventEmitter}=require('events');
const MAIN='vscode-file://vscode-app/private/app/out/vs/code/electron-browser/workbench/workbench.html';
function fixture(){
 const source=fs.readFileSync(process.env.OVERSEER_NATIVE_COORDINATOR_IMPLEMENTATION||path.join(__dirname,'../../standalone/native/coordinator.mjs'),'utf8');
 const all=[],roles=new Map(),owners=new Map(),workspaceMains=new Map(),auxiliaryMains=new WeakMap(),saved={},app=new EventEmitter(),moved=[],writes=[];
 let focused;
 const display={id:1,workArea:{x:0,y:0,width:1800,height:1200},scaleFactor:2};
 const context=vm.createContext({app,roles,owners,workspaceMains,auxiliaryMains,workspaceMinimums:new WeakMap(),saved,mainId:1,pending:undefined,quitting:false,restorations:new Map(),restoredOwners:new Set(),launchFocus:undefined,token:'fixture',URL,JSON,Promise,Date,Map,Set,setTimeout(){},clearTimeout(){},trace(){},profile:'/fixture-only',stateFile:'/fixture-only/state',
  fs:{mkdirSync(){},writeFileSync(_p,value){writes.push(JSON.parse(value));},renameSync(){}},
  geometry:{workspaceMinimumWidth:require('../../standalone/native/geometry.cjs').workspaceMinimumWidth,restore:record=>({...record.bounds}),clamp:bounds=>({...bounds}),reachable:()=>true},screen:{getAllDisplays:()=>[display],getDisplayMatching:()=>display},primary:()=>display,
  BrowserWindow:{getFocusedWindow:()=>focused,fromId:id=>all.find(w=>w.id===id&&!w.destroyed)},windows:()=>all.filter(w=>!w.destroyed),
  roleKey:(o,r)=>o+':'+r,ownerWindow:(o,r)=>all.find(w=>w.id===owners.get(o+':'+r)&&!w.destroyed)});
 // Older RED source has no authority helpers; preserve its actual predicate/dispatch behavior.
 const start=source.includes('function isWorkbenchMain(')?source.indexOf('function isWorkbenchMain('):source.indexOf('async function presentedWindow(');
 const end=source.indexOf('const server = net.createServer');
 vm.runInContext(source.slice(start,end)+';globalThis.dispatch=dispatch;globalThis.probe=presentedWindow;'+(source.includes('function isWorkbenchMain(')?'globalThis.actualMain=actualMainFor;globalThis.rememberWindow=remember;':''),context);
 function window(id,owner,{parent,role='overseer',url=parent?'about:blank':MAIN}={}){
  const win=new EventEmitter(),wc=new EventEmitter();
  const dataset={standaloneOwner:owner,gridOnly:role==='grid'?'1':role==='overseer'?'':undefined,nativePresentation:role.startsWith('agent:')?'1':'0',runId:role.startsWith('agent:')?role.slice(6):''};
  const frame={url:'vscode-webview://actual-'+id,executeJavaScript:async expression=>vm.runInNewContext(expression,{document:{body:{dataset}}})};
  const top={processId:id+100,routingId:id+1000,framesInSubtree:[frame]};top.top=top;
  Object.assign(wc,{getURL:()=>win.url,mainFrame:top,opener:parent?.webContents.mainFrame,executeJavaScript:async expression=>{if(expression==='document.hasFocus()')return focused===win;return focused===win;}});
  Object.assign(win,{id,url,dataset,webContents:wc,destroyed:false,bounds:{x:id*10,y:20,width:1000,height:800},isDestroyed:()=>win.destroyed,isFocused:()=>focused===win,getTitle:()=>win.title||'Workbench',getBounds:()=>({...win.bounds}),getNormalBounds:()=>({...win.bounds}),isMaximized:()=>false,isFullScreen:()=>false,setTitle:value=>{win.title=value;},setBounds:value=>{win.bounds={...value};moved.push(id);},maximize(){},setFullScreen(){},show(){win.shown=(win.shown||0)+1;},focus(){focused=win;}});
  all.push(win);app.emit('browser-window-created',{},win);win.emit('ready-to-show');return win;
 }
 return{context,all,roles,owners,workspaceMains,saved,moved,writes,window,focus:win=>{focused=win;},request:(owner,method,args={})=>context.dispatch({token:'fixture',owner,method,...args})};
}
module.exports={fixture,MAIN};
