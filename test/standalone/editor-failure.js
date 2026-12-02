// Bounded, nonqualifying read-only failure evidence, only for this marked private editor fixture.
const fs=require('fs'),path=require('path'),{fileURLToPath}=require('url');
function findFailureDom(){
 const descriptor=node=>node?{tag:String(node.tagName||'').slice(0,24),id:String(node.id||'').slice(0,80),role:String(node.getAttribute?.('role')||'').slice(0,40),label:String(node.getAttribute?.('aria-label')||'').slice(0,120)}:null;
 const rect=node=>{if(!node)return null;const r=node.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height};};
 const style=node=>{if(!node)return null;const s=getComputedStyle(node);return{display:s.display,visibility:s.visibility,opacity:s.opacity,pointerEvents:s.pointerEvents};};
 const widget=document.querySelector('.editor-group-container.active .find-widget'),active=document.activeElement;
 const fields=widget?[...widget.querySelectorAll('input,textarea')].filter(n=>/^(Find|Replace)/.test(n.getAttribute('aria-label')||'')&&!['checkbox','radio','hidden','button','submit'].includes(n.type)).slice(0,4).map(n=>{const r=n.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return{...descriptor(n),value:String(n.value||'').slice(0,120),connected:n.isConnected,disabled:n.disabled,focused:n===active,rect:rect(n),style:style(n),hit:descriptor(hit),hitSelf:hit===n||n.contains(hit)};}):[];
 const counter=widget?.querySelector('.matchesCount');
 return{documentFocused:document.hasFocus(),active:descriptor(active),activeInsideFind:!!widget?.contains(active),widget:widget?{className:String(widget.className).slice(0,160),ariaHidden:widget.getAttribute('aria-hidden'),rect:rect(widget),style:style(widget)}:null,fields,counter:counter?{text:String(counter.textContent).slice(0,80),rect:rect(counter),style:style(counter)}:null,options:widget?[...widget.querySelectorAll('[aria-pressed],[role="checkbox"]')].slice(0,8).map(n=>({...descriptor(n),pressed:n.getAttribute('aria-pressed'),checked:n.getAttribute('aria-checked')})):[]};
}
function readProof(root){const p=path.join(root,'editor-proof.json');let stat;try{stat=fs.lstatSync(p);}catch{return null;}if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>65536)return null;return JSON.parse(fs.readFileSync(p,'utf8'));}
function modelScope(root,proof,observerPid){
 if(!proof||proof.observerPid!==observerPid||!Number.isSafeInteger(proof.seq)||proof.seq<1||!['edit.txt','config.yaml','debug.js'].includes(proof.activeFile)||typeof proof.activeUri!=='string')throw Error('owned active model authority unavailable');
 const u=new URL(proof.activeUri);if(u.protocol!=='file:'||u.hostname||u.search||u.hash)throw Error('owned active model URI refused');
 const expected=path.join(root,'repo',proof.activeFile);if(fileURLToPath(u)!==expected)throw Error('owned active model URI refused');
 const stat=fs.lstatSync(expected);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||fs.realpathSync(expected)!==expected)throw Error('owned active model file refused');
 const doc=proof.docs?.find(doc=>doc.file===proof.activeFile);if(!doc||!/^[a-f0-9]{64}$/.test(doc.sha256))throw Error('owned active model hash unavailable');
 return{activeUri:proof.activeUri,file:proof.activeFile,sha256:doc.sha256,dirty:!!doc.dirty,seq:proof.seq,observerPid:proof.observerPid};
}
function safeGitSnapshot(git){
 if(!git?.configured)return{configured:false};const result={configured:true,refused:!!git.refusal};if(result.refused)return result;
 for(const role of ['main','companion']){result[role]={};for(const key of ['workingTree','index','untracked']){const values=git[role]?.[key];if(!Array.isArray(values)||values.length>8)return{configured:true,refused:true};if(values.some(item=>!['edit.txt','config.yaml','debug.js','agent.txt'].includes(item.file)||!Number.isInteger(item.status)||item.status<0||item.status>20))return{configured:true,refused:true};result[role][key]=values.map(item=>({file:item.file,status:item.status}));}}return result;
}
async function captureEditorFailure({s,cdp,built,authority,now=Date.now}){
 const started=now(),deadline=started+1800,remaining=()=>{const ms=deadline-now();if(ms<=0)throw Error('readonly failure capture deadline');return ms;};
 const evidence={readOnly:true,qualification:false,captured:false};
 try{
  if(!authority||!(built.officialReference===true?authority.client==='official-vscode'&&authority.owner==='':/^[a-f0-9]{24}$/.test(authority.owner||''))||!Number.isSafeInteger(authority.observerPid))throw Error('owned editor authority not established');
  const root=path.resolve(s.root);if(!/^\/private\/tmp\/ovs-ui-[A-Za-z0-9-]+$/.test(root)||fs.lstatSync(root).isSymbolicLink()||fs.realpathSync(root)!==root)throw Error('marked private fixture root refused');
  const marker=path.join(root,'.ovs-test-run'),stat=fs.lstatSync(marker);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>256||JSON.parse(fs.readFileSync(marker)).pid!==process.pid)throw Error('private fixture marker refused');
  if(path.resolve(s.profile)!==path.join(root,'profile')||fs.realpathSync(s.profile)!==path.join(root,'profile'))throw Error('private profile refused');
  const app=path.resolve(built.app);if(built.officialReference===true){if(app!=='/Applications/Visual Studio Code.app'||s.standalone)throw Error('official reference identity refused');}else if(!app.startsWith('/private/tmp/standalone-')||path.basename(app)!=='Overseer Dev.app')throw Error('private app identity refused');
  const evaluate=async(expression,context)=>{const r=await cdp.call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,...(context?{contextId:context.id}:{})},context?.sessionId||cdp.workbench,remaining());if(r.exceptionDetails)throw Error('readonly editor inspection failed');return r.result?.value;};
  const location=await evaluate('location.href'),url=new URL(location);if(url.protocol!=='vscode-file:'||url.hostname!=='vscode-app'||decodeURIComponent(url.pathname)!==path.join(app,'Contents/Resources/app/out/vs/code/electron-browser/workbench/workbench.html'))throw Error('owned workbench frame refused');
  const previous=readProof(root);if(!previous||previous.observerPid!==authority.observerPid)throw Error('owned observer unavailable');
  const centers=new Map(),groups=new Map();for(const context of cdp.contexts.values()){
   if(typeof context.origin!=='string'||!/^vscode-webview:\/\/[a-z0-9-]{1,128}$/i.test(context.origin))continue;
   const list=groups.get(context.origin)||[];list.push(context);groups.set(context.origin,list);
  }
  for(const[origin,list]of [...groups].slice(-8))for(const context of list.slice(-8).reverse()){
   let valid=false;try{valid=await evaluate(`location.origin===${JSON.stringify(origin)}&&document.body?.dataset.gridOnly===''&&document.body.dataset.ready==='1'&&document.body.dataset.standaloneOwner===${JSON.stringify(authority.owner)}&&typeof window.overseerApi?.postMessage==='function'`,context);}catch{remaining();}
   if(valid){centers.set(origin,context);break;}
  }
  if(centers.size!==1)throw Error('unique owned orchestration document unavailable');
  const center=[...centers.values()][0];await evaluate("window.overseerApi.postMessage({type:'command',command:'overseer.nativeEditor.snapshot'})",center);
  let proof;for(;;){proof=readProof(root);if(proof?.observerPid===authority.observerPid&&proof.seq>previous.seq)break;await new Promise(resolve=>setTimeout(resolve,Math.min(40,remaining())));}
  evidence.hostFocused=typeof proof.hostFocused==='boolean'?proof.hostFocused:null;evidence.git=safeGitSnapshot(proof.git);
  evidence.model=modelScope(root,proof,authority.observerPid);
  // Only after an exact fresh owned file/URI/hash is proven may field values be inspected.
  evidence.find=await evaluate('('+findFailureDom.toString()+')()');
  const text=(value,max)=>String(value??'').slice(0,max);evidence.observer={tasks:(proof.tasks||[]).slice(-8).map(item=>({name:text(item.name,80),exitCode:Number.isFinite(item.exitCode)?item.exitCode:null})),debug:(proof.debug||[]).slice(-8).map(item=>({event:text(item.event,40),reason:text(item.reason,80)})),diagnostics:(proof.diagnostics||[]).slice(0,8).map(item=>({file:['edit.txt','config.yaml','debug.js'].includes(item.file)?item.file:null,source:text(item.source,40),message:text(item.message,300),severity:Number.isFinite(item.severity)?item.severity:null})),languageExtension:proof.languageExtension?{id:text(proof.languageExtension.id,80),version:text(proof.languageExtension.version,40),active:proof.languageExtension.active===true}:null};
  if(Buffer.byteLength(JSON.stringify(evidence))>16384)throw Error('readonly failure evidence exceeded16KB bound');
  remaining();evidence.captured=true;
 }catch(error){evidence.refusal=String(error.message).slice(0,180);}
 if(Buffer.byteLength(JSON.stringify(evidence))>16384){delete evidence.find;delete evidence.observer;evidence.captured=false;evidence.refusal='readonly failure evidence exceeded16KB bound';}
 evidence.elapsedMs=now()-started;return evidence;
}
module.exports={captureEditorFailure,findFailureDom,modelScope};
