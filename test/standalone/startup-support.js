const assert=require('assert'),path=require('path'),fs=require('fs'),crypto=require('crypto'),os=require('os'),net=require('net');
function startupMode(env){
 const build=env.OVERSEER_STANDALONE_TEST_BUILD||env.OVERSEER_STANDALONE_ROOT;
 if(!build)throw Error('Supply an isolated standalone startup candidate.');
 if(env.OVERSEER_STANDALONE_TEST_BUILD&&env.OVERSEER_STANDALONE_ROOT&&path.resolve(env.OVERSEER_STANDALONE_TEST_BUILD)!==path.resolve(env.OVERSEER_STANDALONE_ROOT))throw Error('Standalone artifact flags disagree.');
 if(env.OVERSEER_UI_FOREGROUND==='1'||env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS==='1')throw Error('Startup qualification requires its quiet fixture without native-focus adaptation.');
 return{build};
}
function primaryOrigins(frames,visible=true){
 return frames.filter(frame=>!visible||frame.visible).flatMap(frame=>{
  try{const url=new URL(frame.src);return url.protocol==='vscode-webview:'&&/^[a-z0-9-]+$/i.test(url.host)&&!url.username&&!url.password?[url.protocol+'//'+url.host]:[];}catch{return[];}
 });
}
async function bindObservedWorkbench(cdp,targetId){
 assert(cdp.nativeWindowFocus===false&&!cdp.focusWorkbenchWindow,'startup target binding never installs native-focus adaptation');
 assert(typeof targetId==='string'&&targetId.length>0&&targetId.length<=256,'observed exact target ID required');
 const {targetInfos}=await cdp.call('Target.getTargets');
 const matches=targetInfos.filter(info=>info.targetId===targetId&&info.type==='page');
 assert.strictEqual(matches.length,1,'observed new workbench target must still exist uniquely');
 const url=new URL(matches[0].url);
 assert(url.protocol==='vscode-file:'&&url.hostname==='vscode-app'&&url.pathname.endsWith('/out/vs/code/electron-browser/workbench/workbench.html'),'observed target must be an actual pinned workbench document');
 const previous=cdp.workbench;
 cdp.workbenchTargetId=targetId;
 // Existing actual readiness probe, pinned to observed target; no focus/identity spoof or fallback.
 await cdp.attachWorkbench();
 assert.strictEqual(cdp.attachedWorkbenchTargetId,targetId,'CDP must acknowledge the exact observed new workbench');
 if(previous&&previous!==cdp.workbench){
  await cdp.call('Target.detachFromTarget',{sessionId:previous}).catch(()=>{});
  for(const [key,context]of cdp.contexts)if(context.sessionId===previous)cdp.contexts.delete(key);
 }
 return targetId;
}
function assertHome(snapshot,expectedOwner){
 if(expectedOwner!==undefined)assert.strictEqual(snapshot.owner,expectedOwner,'home must belong to the observed native window owner');
 assert(snapshot.homeVisible===true,'the actual primary must be visible in this workbench, not a retained foreign/hidden frame');
 assert(snapshot.sidebarVisible===true&&snapshot.sidebarTitle?.trim().toLowerCase()==='overseer','the selected visible sidebar must be Overseer');
 assert(snapshot.ready===true&&snapshot.owner&&/^[a-f0-9]{24}$/.test(snapshot.owner),'the actual primary must be ready and owner-marked');return true;
}
function assertSeparateMains(windows,lists){
 assert.strictEqual(windows.length,2,'exactly two actual new-window workbenches required');
 assert.strictEqual(new Set(windows.map(w=>w.id)).size,2);assert.strictEqual(new Set(windows.map(w=>w.owner)).size,2,'empty windows need independent persistent owners');
 for(const win of windows){assert(/^[a-f0-9]{24}$/.test(win.owner||''));assert.strictEqual(win.opacity,0,'test window must stay hidden');const list=lists[win.owner];assert(Array.isArray(list)&&list.length===1&&list[0].id===win.id&&list[0].role==='main','native owner list must identify only its actual real main');}return true;
}
function descriptorPath(profile){return path.join(os.tmpdir(),`overseer-windows-${process.getuid?.()??'user'}-${crypto.createHash('sha256').update(path.resolve(profile)).digest('hex').slice(0,16)}`,'bridge.json');}
async function nativeLists(s,owners){
 // Read ONLY this fresh Session's canonical native descriptor. The token never enters evidence.
 const requested=await s.quiet.main('process.env.OVERSEER_NATIVE_BRIDGE');
 assert.strictEqual(requested,descriptorPath(s.profile),'native descriptor must belong to the exact private fixture profile before reading');
 const descriptor=JSON.parse(fs.readFileSync(requested,'utf8')),out={};
 for(const owner of owners){assert(/^[a-f0-9]{24}$/.test(owner));out[owner]=await new Promise((resolve,reject)=>{
  const socket=net.createConnection(descriptor.socket);let text='',done=false;
  const finish=(error,value)=>{if(done)return;done=true;socket.destroy();error?reject(error):resolve(value);};
  socket.setEncoding('utf8');socket.setTimeout(5000,()=>finish(Error('Private native list timeout')));socket.on('error',finish);
  socket.on('connect',()=>socket.write(JSON.stringify({method:'list',owner,token:descriptor.token})+'\n'));
  socket.on('data',chunk=>{text+=chunk;if(text.length>65536)return finish(Error('Oversized native list'));if(!text.includes('\n'))return;try{const reply=JSON.parse(text.slice(0,text.indexOf('\n')));finish(reply.error?Error(reply.error):null,reply.result);}catch(error){finish(error);}});
  socket.on('end',()=>{if(!done)finish(Error('Private native list closed'));});
 });}return out;
}
module.exports={startupMode,primaryOrigins,bindObservedWorkbench,assertHome,assertSeparateMains,descriptorPath,nativeLists};
