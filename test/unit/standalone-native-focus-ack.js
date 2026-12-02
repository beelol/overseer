// Actual private native dispatch/focus body: ack real focus before the next active-part command.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),{EventEmitter}=require('events');
const source=fs.readFileSync(process.env.OVERSEER_NATIVE_COORDINATOR_IMPLEMENTATION || path.join(__dirname,'../../standalone/native/coordinator.mjs'),'utf8');
const begin=source.indexOf('async function dispatch(m)'),end=source.indexOf('const server = net.createServer');
const helper=source.indexOf('async function focusOwned(win'),repair=source.indexOf('function repair()',helper);
const documentEvents=new EventEmitter(),windowEvents=new EventEmitter();let focused=false,allow=true,showCalls=0,otherFocused=false;
const document={hasFocus:()=>focused,addEventListener:(name,fn)=>documentEvents.on(name,fn),removeEventListener:(name,fn)=>documentEvents.off(name,fn)};
const window={addEventListener:(name,fn)=>windowEvents.on(name,fn),removeEventListener:(name,fn)=>windowEvents.off(name,fn)};
const win={id:2,overseerOwner:'workspace',isDestroyed:()=>false,show(){showCalls++;},focus(){if(allow&&!focused)setImmediate(()=>{focused=true;documentEvents.emit('focusin');});},webContents:{async executeJavaScript(expression){return vm.runInNewContext(expression,{document,window,setTimeout:(fn,ms)=>{assert.strictEqual(ms,500);return setImmediate(fn);},clearTimeout:clearImmediate});}}};
const otherWindowEvents=new EventEmitter(),otherDocumentEvents=new EventEmitter();
const otherDocument={hasFocus:()=>otherFocused,addEventListener:(name,fn)=>otherDocumentEvents.on(name,fn),removeEventListener:(name,fn)=>otherDocumentEvents.off(name,fn)};
const otherWindow={addEventListener:(name,fn)=>otherWindowEvents.on(name,fn),removeEventListener:(name,fn)=>otherWindowEvents.off(name,fn)};
const main={id:1,webContents:{async executeJavaScript(expression){return vm.runInNewContext(expression,{document:otherDocument,window:otherWindow,setTimeout:(fn,ms)=>{assert.strictEqual(ms,500);return setImmediate(fn)},clearTimeout:clearImmediate});}}};
const context=vm.createContext({windows:()=>[main,win],scopeAuthority:()=>({scope:[main,win],assertCurrent(){}}),scopedWindows:()=>[main,win],mainId:1,token:'private-fixture',BrowserWindow:{getFocusedWindow:()=>undefined},ownerWindow:()=>win});
vm.runInContext((helper>=0?source.slice(helper,repair):'')+source.slice(begin,end)+';globalThis.dispatch=dispatch;',context);
(async()=>{
 const message={token:'private-fixture',owner:'workspace',method:'focus',role:'agent:a'};
 assert.strictEqual(await context.dispatch(message),true);assert.strictEqual(focused,true,'native reply must wait for actual renderer document focus acknowledgement');
 assert.strictEqual(documentEvents.listenerCount('focusin'),0);assert.strictEqual(windowEvents.listenerCount('focus'),0);
 // Target focus can arrive before the previous part's blur IPC. Wait for the
 // real blur event, then require the same exclusive observation before transfer.
 otherFocused=true;setImmediate(()=>{otherFocused=false;otherWindowEvents.emit('blur');});
 assert.strictEqual(await context.dispatch(message),true,'normal delayed old-part blur must complete before deciding focus is duplicated');
 assert.strictEqual(otherWindowEvents.listenerCount('blur'),0);assert.strictEqual(otherDocumentEvents.listenerCount('focusout'),0);
 otherFocused=true;setImmediate(()=>{otherFocused=false;focused=false;otherWindowEvents.emit('blur');});
 await assert.rejects(()=>context.dispatch(message),/exclusive document focus/,'target focus must be rechecked after other documents settle');focused=true;
 otherFocused=true;await assert.rejects(()=>context.dispatch(message),/exclusive document focus/);otherFocused=false;
 focused=false;allow=false;await assert.rejects(()=>context.dispatch(message),/did not receive focus/);
 const prior=showCalls;await assert.rejects(()=>context.dispatch({...message,token:'wrong'}),/authentication/);
 win.overseerOwner='another-workspace';await assert.rejects(()=>context.dispatch(message),/no longer open/);assert.strictEqual(showCalls,prior,'auth/owner refusal must precede native focus');
 console.log('native owner focus acknowledges actual document events and refuses missing/unauthorized focus: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
