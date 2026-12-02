// A normal visible owned app, observed through its own inspector. No quiet/focus/prototype patches.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
const {fixtureAuthority}=require('./editor-support'),{readUnlockedReceipt}=require('./visible-reset-support');
const {observeVisibleChild,visibleSpawnReady,retireVisibleChild}=require('./visible-children');
const {strictUntil}=require('./scenario-editor');
const bounded=poll=>async(get,ok=Boolean,ms=30000)=>strictUntil(poll,get,ok,ms);
const observation=`(() => {
 const {app,BrowserWindow}=require('electron');
 const observations=globalThis.__overseerVisibleResetObservations=[];
 const record=(event,win)=>{if(observations.length<200)observations.push({event,id:win?.id??null,at:Date.now()});};
 app.on('browser-window-created',(_event,win)=>record('created',win));
 app.on('browser-window-focus',(_event,win)=>record('focus',win));
 app.on('did-become-active',()=>record('active'));
 return {pid:process.pid,home:process.env.HOME,profile:process.argv.find(arg=>arg.startsWith('--user-data-dir='))};
})()`;
function exclusiveVisibleFocus(sample,id){
 const all=sample?.all;if(!Number.isSafeInteger(id)||id<1||!Array.isArray(all)||!all.length)return false;
 if(all.some(w=>!Number.isSafeInteger(w.id)||w.id<1||typeof w.native!=='boolean'||typeof w.document!=='boolean')||new Set(all.map(w=>w.id)).size!==all.length)return false;
 return all.filter(w=>w.native).length===1&&all.find(w=>w.native)?.id===id&&all.filter(w=>w.document).length===1&&all.find(w=>w.document)?.id===id;
}
function mainInspector({s,child,errorFile,poll}){
 let socket,request,next=0,startupConfirmed=false;const pending=new Map(),until=bounded(poll);
 const controller={child};
 controller.ready=(async()=>{
  const url=await until(()=>{if(child.exitCode!==null||child.signalCode!==null)throw Error('Owned visible app exited before inspector readiness');const stat=fs.statSync(errorFile);assert(stat.size<=1024*1024,'visible startup log must remain bounded');return fs.readFileSync(errorFile,'utf8').match(/^Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9-]+)$/m)?.[1];},Boolean,30000);
  socket=new WebSocket(url);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Owned visible inspector connection timed out')),5000);socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('Owned visible inspector connection failed'));},{once:true});});
  let pausedResolve;const paused=new Promise(resolve=>{pausedResolve=resolve;});
  socket.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}else if(m.method==='Debugger.paused')pausedResolve(m.params);});
  socket.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Owned visible inspector closed'));}pending.clear();});
  request=(method,params={})=>new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>{pending.delete(id);reject(Error('Owned visible inspector deadline: '+method));},20000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  await request('Runtime.enable');await request('Debugger.enable');await request('Runtime.runIfWaitingForDebugger');
  await Promise.race([paused,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Owned visible app did not pause at startup')),30000);paused.then(()=>clearTimeout(timer));})]);
  const r=await request('Runtime.evaluate',{expression:observation,includeCommandLineAPI:true,returnByValue:true});assert(!r.exceptionDetails,'visible observation setup failed');
  assert(r.result?.value?.pid===child.pid&&r.result.value.home===s.baseEnv().HOME&&r.result.value.profile==='--user-data-dir='+s.profile,'inspector must belong to exact private app child/profile/home');
  await request('Debugger.resume');startupConfirmed=true;await request('Debugger.disable');return true;
 })();
 controller.ready.catch(()=>{}); // Caller still awaits the original rejection; cleanup never loses it.
 controller.main=async expression=>{await controller.ready;const r=await request('Runtime.evaluate',{expression,includeCommandLineAPI:true,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;};
 controller.activations=async()=>{try{return await controller.main('globalThis.__overseerVisibleResetObservations||[]');}catch{return[{event:'inspector unavailable'}];}};
 controller.quit=async()=>{
  const errors=[];let requestError,normal=child.exitCode!==null||child.signalCode!==null;
  if(!normal)try{await controller.main('require("electron").app.quit()');}catch(error){requestError=error;}
  // --inspect-brk Electron waits for debugger disconnect before it can finish a normal quit.
  // Drop ONLY this app's inspector BEFORE waiting; never force TERM merely to release debugger.
  try{controller.close();}catch(error){errors.push(error);}
  if(!normal&&startupConfirmed)try{await strictUntil(poll,()=>child.exitCode!==null||child.signalCode!==null,Boolean,15000);normal=true;}catch{}
  if(!normal&&child.exitCode===null&&child.signalCode===null)try{child.kill('SIGTERM');}catch(error){errors.push(error);}
  try{await retireVisibleChild(poll,child);}catch(error){errors.push(error);}
  if(requestError&&!/Owned visible inspector closed/.test(requestError.message))errors.unshift(requestError);
  if(!normal&&startupConfirmed)errors.push(Error('Owned visible app did not quit normally within15s; only its retained child was terminated.'));
  if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'visible app shutdown failed');
 };
 controller.close=()=>{socket?.close();};
 return controller;
}
function installVisibleSession(s,built,{receipt,poll,Cdp}){
 fixtureAuthority(s);assert(built.connection==='isolated'&&built.distribution==='development','visible adapter refuses owner/shared/release apps');
 const app=fs.realpathSync(built.app),executable=path.join(app,'Contents/MacOS',built.appName||'Overseer Dev');assert(app.startsWith('/private/tmp/standalone-')&&path.basename(app)==='Overseer Dev.app'&&fs.realpathSync(executable).startsWith(app+path.sep),'visible app/executable must belong to canonical isolated candidate');
 let started=false,selectedId;
 s.launch=async function(folder){
  fixtureAuthority(s);assert(typeof folder==='string'&&path.resolve(folder).startsWith(s.root+path.sep)&&fs.realpathSync(folder)===path.resolve(folder),'visible launch folder must be canonical inside its exact fixture');if(!started)readUnlockedReceipt(receipt.file);started=true;selectedId=undefined;
  const env=this.baseEnv();assert(env.HOME===this.standalone.systemHome&&process.env.HOME===env.HOME&&env.OVERSEER_UI_FOREGROUND==='1'&&env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS!=='1'&&env.OVERSEER_UI_REQUIRE_HIDDEN!=='1','real visible launch requires guarded environment and no emulation modes');
  this.customDialogs();
  if(!this.fixtureDaemon||this.fixtureDaemon.exitCode!==null||this.fixtureDaemon.signalCode!==null){fs.mkdirSync(this.standalone.socketDir,{recursive:true,mode:0o700});const out=fs.openSync(path.join(this.root,'visible-daemon.log'),'a'),err=fs.openSync(path.join(this.root,'visible-daemon-error.log'),'a');try{this.fixtureDaemon=observeVisibleChild(cp.spawn(this.daemonBinary(),['serve'],{cwd:this.root,env,stdio:['ignore',out,err]}),'visible fixture daemon');}finally{fs.closeSync(out);fs.closeSync(err);}await visibleSpawnReady(this.fixtureDaemon);this.ctl('hello');}
  fs.rmSync(path.join(this.profile,'DevToolsActivePort'),{force:true});const errorFile=path.join(this.root,'visible-code-'+Date.now()+'.log'),out=fs.openSync(path.join(this.root,'visible-code-out.log'),'a'),err=fs.openSync(errorFile,'wx');
  const args=['--inspect-brk=0','--remote-debugging-port=0','--user-data-dir='+this.profile,'--shared-data-dir='+path.join(this.profile,'shared-data'),'--extensions-dir='+this.extensions,'--use-inmemory-secretstorage','--skip-welcome','--skip-release-notes','--disable-workspace-trust',folder];
  try{this.nativeAppChild=observeVisibleChild(cp.spawn(executable,args,{cwd:this.root,env:{...env,VSCODE_CLI:'1',ELECTRON_NO_ATTACH_CONSOLE:'1',VSCODE_CWD:this.root},stdio:['ignore',out,err]}),'visible app');}finally{fs.closeSync(out);fs.closeSync(err);}
  this.child=this.nativeAppChild;await visibleSpawnReady(this.nativeAppChild);this.visibleController=mainInspector({s:this,child:this.nativeAppChild,errorFile,poll});this.quiet=this.visibleController; // Transport compatibility only; no quiet launcher/patch runs.
 };
 s.quit=async function(){
  const controller=this.visibleController,child=this.nativeAppChild,errors=[];
  try{if(controller)await controller.quit();else if(child&&child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}catch(error){errors.push(error);}
  try{this.cdp?.close();}catch(error){errors.push(error);}try{controller?.close();}catch(error){errors.push(error);}this.quiet=null;
  try{await retireVisibleChild(poll,child);}catch(error){errors.push(error);}
  if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'visible app close and child retirement failed');
 };
 s.bindVisibleWindow=async function(id){
  assert(Number.isSafeInteger(id)&&id>0,'actual owned native window ID required');
  const native=await this.visibleController.main(`(async()=>{const{BrowserWindow}=require('electron'),w=BrowserWindow.fromId(${id});if(!w||w.isDestroyed()||w.webContents.isLoadingMainFrame())throw Error('Owned visible target not ready');const debug=w.webContents.debugger;if(!debug.isAttached())debug.attach('1.3');const[identity,tree]=await Promise.all([debug.sendCommand('Target.getTargetInfo'),debug.sendCommand('Page.getFrameTree')]);return{windowId:w.id,targetId:identity?.targetInfo?.targetId,frameId:tree?.frameTree?.frame?.id};})()`);
  assert(native.windowId===id&&typeof native.targetId==='string'&&typeof native.frameId==='string','owned native target/frame metadata required');
  await this.cdp.bindWorkbenchTarget(native.targetId);const tree=await this.cdp.call('Page.getFrameTree',{},this.cdp.workbench);assert.strictEqual(tree?.frameTree?.frame?.id,native.frameId,'visible native/CDP actual frame identity must match');selectedId=id;return native;
 };
 s.connect=async function(){
  await this.visibleController.ready;this.cdp=await Cdp.connect(this.profile,{nativeWindowFocus:true});
  const ids=await this.visibleController.main(`require('electron').BrowserWindow.getAllWindows().filter(w=>{try{const u=new URL(w.webContents.getURL());return u.protocol==='vscode-file:'&&u.hostname==='vscode-app'&&u.pathname.endsWith('/out/vs/code/electron-browser/workbench/workbench.html');}catch{return false;}}).map(w=>w.id)`);assert(ids.length===1,'exactly one real workbench main required');await this.bindVisibleWindow(ids[0]);
  this.cdp.focusWorkbenchWindow=async()=>{
   const id=selectedId,focus=await this.visibleController.main(`(async()=>{const{BrowserWindow}=require('electron'),w=BrowserWindow.fromId(${id});if(!w||w.isDestroyed())throw Error('Owned visible focus window closed');require('electron').app?.focus?.({steal:true});w.show();w.focus();const ack=await w.webContents.executeJavaScript(\`new Promise(resolve=>{let done=false;const finish=value=>{if(done)return;done=true;clearTimeout(timer);window.removeEventListener('focus',check);document.removeEventListener('focusin',check,true);resolve(value);};const check=()=>{if(document.hasFocus())finish(true);};window.addEventListener('focus',check);document.addEventListener('focusin',check,true);const timer=setTimeout(()=>finish(false),500);check();})\`);const all=await Promise.all(BrowserWindow.getAllWindows().filter(v=>!v.isDestroyed()).map(async v=>({id:v.id,native:v.isFocused(),document:await v.webContents.executeJavaScript('document.hasFocus()')})));return{ack,all};})()`);
   this.lastVisibleFocus=focus;
   assert(exclusiveVisibleFocus(focus,id),'real visible input needs exclusive native/document focus');
  };
  this.verifySharedStorage();return this.cdp;
 };
 return s;
}
module.exports={installVisibleSession,mainInspector,observation,exclusiveVisibleFocus};
