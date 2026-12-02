// Execute the actual startup new-window sequence plus actual Cdp.attachWorkbench, no app/network.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const {Cdp}=require('../ui/cdp'),{bindObservedWorkbench}=require('../standalone/startup-support');
const source=fs.readFileSync(process.env.OVERSEER_STARTUP_IMPLEMENTATION||path.join(__dirname,'../standalone/scenario-startup.js'),'utf8');
const start=source.indexOf('  await reconnect();',source.indexOf('  const expected=')),end=source.indexOf('\n  assertSeparateMains',start);assert(start>=0&&end>start);
const url='vscode-file://vscode-app/private/app/out/vs/code/electron-browser/workbench/workbench.html';
function driver(order,{newReadyAfter=0}={}){
 let newProbes=0;const calls=[],cdp=Object.create(Cdp.prototype);Object.assign(cdp,{nativeWindowFocus:false,targets:new Map(),contexts:new Map([['old:1',{sessionId:'session-old'}]])});
 cdp.call=async(method,params={},session)=>{calls.push({method,params,session});
  if(method==='Target.getTargets')return{targetInfos:order.map(targetId=>({type:'page',targetId,url}))};
  if(method==='Target.attachToTarget')return{sessionId:'session-'+params.targetId};
  if(method==='Runtime.evaluate')return{result:{value:session!=='session-new'||++newProbes>newReadyAfter}};
  return{};
 };return{cdp,calls};
}
(async()=>{
 // Observed runtime order: default reverse scan chooses original even though new exists/ready.
 for(const order of [['new','old'],['old','new']]){
  const {cdp,calls}=driver(order);let captured=false;
  const context=vm.createContext({assert,cdp,expected:'new',existingWindows:[{id:1}],windows:async()=>{assert.strictEqual(cdp.attachedWorkbenchTargetId,'new','attach the observed new document before waiting for its owner registration');return[{id:1,owner:'b'.repeat(24)},{id:2,owner:'a'.repeat(24)}]},until:async(get,ok)=>{const value=await get();assert(ok(value));return value},bindObservedWorkbench,reconnect:async()=>{await cdp.attachWorkbench({singleAttempt:true});},home:async(label,options)=>{assert.strictEqual(cdp.attachedWorkbenchTargetId,'new');assert.strictEqual(options.owner,'a'.repeat(24));captured=true;}});
  await vm.runInContext('(async()=>{'+source.slice(start,end)+'})()',context);
  assert(captured,'only exact new workbench reaches home capture');assert.strictEqual(cdp.workbench,'session-new');
  assert(!calls.some(call=>call.method.startsWith('Input.')),'target binding is metadata/readiness only');
  if(order[1]==='old'){assert(!cdp.contexts.has('old:1'));assert(calls.some(call=>call.method==='Target.detachFromTarget'&&call.params.sessionId==='session-old'));}
 }
 const delayed=driver(['new','old'],{newReadyAfter:1});await bindObservedWorkbench(delayed.cdp,'new');assert.strictEqual(delayed.cdp.attachedWorkbenchTargetId,'new');assert.strictEqual(delayed.calls.filter(call=>call.method==='Target.attachToTarget'&&call.params.targetId==='new').length,2,'an observed but loading document is retried until its real workbench becomes ready');assert(!delayed.calls.some(call=>call.method==='Target.attachToTarget'&&call.params.targetId==='old'),'readiness polling cannot fall back to the already-ready original window');
 const missing=driver(['old']);await assert.rejects(()=>bindObservedWorkbench(missing.cdp,'new'),/must still exist/);assert(!missing.calls.some(call=>call.method==='Target.attachToTarget'),'missing observed target cannot fall back');
 const foreign=driver(['new']);foreign.cdp.call=async()=>({targetInfos:[{targetId:'new',type:'page',url:'https://foreign.example/workbench'}]});await assert.rejects(()=>bindObservedWorkbench(foreign.cdp,'new'),/actual pinned workbench/);
 const native=driver(['new']);native.cdp.nativeWindowFocus=true;await assert.rejects(()=>bindObservedWorkbench(native.cdp,'new'),/never installs/);assert.strictEqual(native.calls.length,0);
 console.log('actual startup+CDP sequence pins observed new target across ordering and refuses missing/foreign targets: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
