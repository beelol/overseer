// Real CDP lookup methods against protocol responses; no browser/window/socket/process starts.
const assert=require('assert'),{Cdp}=require('../ui/cdp');
(async()=>{
 let receive;const cdp=new Cdp({addEventListener:(name,fn)=>{if(name==='message')receive=value=>fn({data:JSON.stringify(value)});}});
 let targets=[{targetId:'main',type:'page',url:'workbench'},{targetId:'agent',type:'iframe',url:'webview'}],attached=0;
 const sessions=new Map();
 cdp.call=async(method,args={},sessionId)=>{
  if(method==='Target.getTargets')return{targetInfos:targets};
  if(method==='Target.attachToTarget'){const sessionId=args.targetId+'-'+(++attached);sessions.set(sessionId,args.targetId);return{sessionId};}
  if(method==='Runtime.enable'){receive({method:'Runtime.executionContextCreated',sessionId,params:{context:{id:1,origin:sessions.get(sessionId)}}});return{};}
  if(method==='Emulation.setFocusEmulationEnabled'||method==='Page.enable')return{};
  if(method==='Runtime.evaluate')return{result:{value:args.expression.includes('__cdpDocId')?sessions.get(sessionId):true}};
  throw Error('Unexpected protocol command '+method);
 };
 await cdp.attachWorkbench();
 for(let i=0;i<24;i++)await cdp.webviews('true');
 assert.strictEqual(attached,2,'24 screenshots/lookups reuse exactly main+Agent attachments');
 assert.strictEqual(cdp.contexts.size,2,'lookup count cannot accumulate duplicate contexts');
 const agentSession=cdp.targets.get('agent');
 receive({method:'Runtime.executionContextsCleared',sessionId:agentSession,params:{}});
 assert.strictEqual(cdp.contexts.size,1);assert.strictEqual(cdp.targets.get('agent'),agentSession,'navigation clears contexts, not a live attachment');
 receive({method:'Runtime.executionContextCreated',sessionId:agentSession,params:{context:{id:2,origin:'agent'}}});
 receive({method:'Target.detachedFromTarget',params:{sessionId:agentSession}});
 assert(!cdp.targets.has('agent'));assert(![...cdp.contexts.values()].some(c=>c.sessionId===agentSession));
 await cdp.webviews('true');assert.strictEqual(attached,3,'a detached Agent gets exactly one fresh attachment');
 targets=targets.filter(t=>t.targetId!=='agent');await cdp.webviews('true');
 assert(!cdp.targets.has('agent'));assert.strictEqual(cdp.contexts.size,1,'destroyed target cannot remain in the plain-words scan');
 targets.push({targetId:'agent',type:'iframe',url:'new-webview'});await cdp.webviews('true');
 assert.strictEqual(attached,4,'recreated target is attached and inspected');
 console.log('CDP screenshot lookups reuse live targets and discard detached/destroyed contexts PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
