// Cdp.webview prefers its own window's frame when two windows hold the same webview; no browser starts.
const assert=require('assert'),{Cdp}=require('../ui/cdp');
(async()=>{
 let receive;const cdp=new Cdp({addEventListener:(name,fn)=>{if(name==='message')receive=value=>fn({data:JSON.stringify(value)});}});
 // Two windows, each with Overseer's composer at the same origin; the other window's was created last.
 const targets=[{targetId:'main',type:'page',url:'workbench'},{targetId:'other',type:'page',url:'workbench'},
  {targetId:'main-composer',type:'iframe',url:'vscode-webview://composer',parentId:'main'},{targetId:'other-composer',type:'iframe',url:'vscode-webview://composer',parentId:'other'}];
 const sessions=new Map();let next=0,matching=new Set(['main-composer','other-composer']);
 cdp.call=async(method,args={},sessionId)=>{
  if(method==='Target.getTargets')return{targetInfos:targets};
  if(method==='Target.getTargetInfo')return{targetInfo:targets.find(t=>t.targetId===sessions.get(sessionId))};
  if(method==='Target.attachToTarget'){const id='s'+(++next);sessions.set(id,args.targetId);return{sessionId:id};}
  if(method==='Runtime.enable'){receive({method:'Runtime.executionContextCreated',sessionId,params:{context:{id:1,origin:sessions.get(sessionId)}}});return{};}
  if(method==='Emulation.setFocusEmulationEnabled'||method==='Page.enable')return{};
  if(method==='Runtime.evaluate')return{result:{value:matching.has(sessions.get(sessionId))}};
  throw Error('Unexpected protocol command '+method);
 };
 cdp.workbench='s0';sessions.set('s0','main');
 let frame=await cdp.webview('composer',2000);
 assert.strictEqual(sessions.get(frame.context.sessionId),'main-composer','the window this connection drives wins over a newer copy in another window');
 matching=new Set(['other-composer']);
 frame=await cdp.webview('only elsewhere',2000);
 assert.strictEqual(sessions.get(frame.context.sessionId),'other-composer','a frame only another window holds is still found');
 // A standalone second window (Session.secondWindow) never reads another window's views.
 cdp.ownWindowOnly=true;
 await assert.rejects(cdp.webview('only elsewhere',1200),/Webview not found/,'an own-window-only connection does not fall back to another window');
 matching=new Set(['main-composer','other-composer']);
 frame=await cdp.webview('composer',2000);
 assert.strictEqual(sessions.get(frame.context.sessionId),'main-composer','an own-window-only connection still finds its own frame');
 console.log('CDP webview lookup prefers its own window and still reaches other windows; own-window-only stays inside PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
