// Patchset overseer-first-surface (STANDALONE-AC-10): which windows get Overseer's early first surface,
// that it is drawn from the design tokens and brand mark, and that it hands off to the real home
// (draft carried, nothing left behind) or leaves on reload/timeout. Pure: no Electron or app.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),vm=require('vm'),{EventEmitter}=require('events');
const surface=require('../../standalone/native/first-surface.cjs'),tokens=require('../../extension/design/tokens.js');

// ---- which profiles qualify
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer Dark'})),'dark');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer Light'})),'light');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer'})),'overseer');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Default Dark Modern'})),null,'other themes keep the ordinary startup');
assert.equal(surface.themeFor(JSON.stringify({})),'dark','an unset theme is the app\'s built-in Overseer Dark');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer Dark','window.autoDetectColorScheme':true})),null,'an OS-chosen theme is not decided by settings');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer Dark'}),{highContrast:true}),null,'OS high contrast picks a contrast theme');
assert.equal(surface.themeFor(JSON.stringify({'workbench.colorTheme':'Overseer Dark','window.autoDetectHighContrast':false}),{highContrast:true}),'dark');
assert.equal(surface.themeFor('{"workbench.colorTheme":"Overseer Dark",}'),null,'unparsed settings are not guessed');

// ---- colours and sizes come from the design tokens
for(const kind of ['dark','light','overseer']){
 const c=surface.config(kind,tokens,'data:image/png;base64,AA==');const p=tokens.palettes[kind];
 for(const key of Object.keys(c.color))assert.equal(c.color[key],p[key],`${kind} ${key} comes from tokens.js`);
 assert.equal(c.font.xxl,tokens.scale.font.xxl);assert.equal(c.radius.card,tokens.scale.radius.card);assert.equal(c.fade,tokens.scale.motion.fast);
 if(p.gradient)assert(c.backdrop.includes(p.gradient.backdrop[0])&&c.backdrop.includes(p.gradient.glow),'the bold theme keeps home\'s backdrop gradient');
}
const script=surface.pageScript(surface.config('dark',tokens,'data:image/png;base64,AA=='));
new vm.Script(script);
assert(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/.test(script),'the page script uses DOM methods only (the workbench enforces Trusted Types)');
assert(!/#[0-9a-f]{6}/i.test(surface.surface.toString()),'the page script hard-codes no colours');

// ---- page side, in a minimal DOM
function dom(){
 const marks=[],frames=[];let active=null;
 class Node{constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.style={};this.attributes={};this.listeners={};this.parentNode=null;this.value='';this.selectionStart=0;this.selectionEnd=0;}
  append(...nodes){for(const n of nodes){if(n.parentNode)n.parentNode.children.splice(n.parentNode.children.indexOf(n),1);n.parentNode=this;this.children.push(n);if(active===n)active=null;}}
  setAttribute(k,v){this.attributes[k]=String(v);}removeAttribute(k){delete this.attributes[k];}
  addEventListener(type,fn){(this.listeners[type]||=[]).push(fn);}
  remove(){if(this.parentNode){this.parentNode.children.splice(this.parentNode.children.indexOf(this),1);this.parentNode=null;}}
  get isConnected(){let n=this;while(n.parentNode)n=n.parentNode;return n===document.body||n===document.documentElement;}
  focus(){active=this;}blur(){if(active===this)active=null;}setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}
  getBoundingClientRect(){return this.rect||{width:0,height:0};}}
 const body=new Node('body'),workbench=new Node('div');workbench.className='monaco-workbench';
 const all=()=>{const out=[],walk=n=>{for(const c of n.children){out.push(c);walk(c);}};walk(body);return out;};
 const document={body,documentElement:body,createElement:tag=>new Node(tag),createElementNS:(_ns,tag)=>new Node(tag),get activeElement(){return active||body;},
  querySelector:sel=>sel==='.monaco-workbench'?all().find(n=>n===workbench)||null:null,querySelectorAll:()=>[],getElementById:id=>all().find(n=>n.id===id)||null};
 const observers=[];
 const context={document,innerWidth:1200,innerHeight:800,performance:{mark:name=>marks.push(name)},
  requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){},setTimeout:fn=>{fn();return 1;},
  MutationObserver:class{constructor(fn){this.fn=fn;observers.push(this);}observe(){}disconnect(){this.off=true;}},window:{}};
 context.window=context;
 const flush=()=>{for(let i=0;i<4;i++){const now=frames.splice(0);now.forEach(fn=>fn(0));}};
 return{context,document,body,workbench,marks,flush,observers,all,type:text=>{const t=all().find(n=>n.tagName==='textarea');t.value=text;t.focus();t.selectionStart=t.selectionEnd=text.length;return t;}};
}
{
 const d=dom();vm.runInNewContext(script,d.context);
 const root=d.document.getElementById('overseer-first-surface');assert(root,'the first surface is painted at once');
 const text=d.all().map(n=>n.textContent||'').join('|');
 assert(text.includes("What's next?")&&text.includes('Overseer'),'it shows home\'s empty composer heading');
 const textarea=d.all().find(n=>n.tagName==='textarea');assert.equal(textarea.placeholder,surface.PLACEHOLDER);
 assert(d.all().some(n=>n.tagName==='img'&&n.src.startsWith('data:image/png;base64,')),'it shows the canonical brand mark');
 assert.equal(d.document.activeElement,d.body,'it takes no focus');
 d.flush();assert(d.marks.includes(surface.MARKS.shown),'it marks the painted instant');
 // The workbench container arrives: the surface joins it and keeps the owner's typing and focus.
 d.type('Draft before the extension host');d.body.append(d.workbench);d.observers.forEach(o=>o.fn([]));
 assert.equal(root.parentNode,d.workbench,'it joins the workbench stacking context');assert.equal(d.document.activeElement,textarea,'focus survives the move');
 const api=d.context.__overseerFirstSurface;const taken=api.take();
 assert.deepEqual({draft:taken.draft,focused:taken.focused},{draft:'Draft before the extension host',focused:true});assert.equal(textarea.readOnly,true,'no keystroke is lost after the draft is taken');
 assert.equal(api.release('handoff'),true);assert(d.marks.includes(surface.MARKS.handoff));
 assert.equal(d.document.getElementById('overseer-first-surface'),null,'nothing is left behind');assert.equal(api.release('timeout'),false,'release happens once');
 assert.equal(vm.runInNewContext(script,d.context),false,'a second injection is refused');
}
{
 const d=dom();d.context.document.body=null;vm.runInNewContext(script,d.context);
 assert.equal(d.all().length,0,'nothing is drawn before the body exists');d.context.document.body=d.body;d.observers[0].fn([]);
 assert(d.document.getElementById('overseer-first-surface'),'it is drawn as soon as the body exists');
}

// ---- main side
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'first-surface-unit-'));
try{
 const settings=path.join(tmp,'settings.json'),mark=path.join(tmp,'mark.png');
 fs.writeFileSync(settings,JSON.stringify({'workbench.colorTheme':'Overseer Dark'}));fs.copyFileSync(path.join(__dirname,'../../docs/design/brand/exports/overseer-logo-128.png'),mark);
 const fixture=({eligible=true,home=false,frameVisible=true,sidebar=true,taken={draft:'',focused:false}}={})=>{
  const win=new EventEmitter(),wc=new EventEmitter(),scripts=[],homeScripts=[],state={eligible,home,frameVisible,sidebar,taken};
  const homeFrame={url:'vscode-webview://abc123/index.html?id=1',executeJavaScript:async code=>{homeScripts.push(code);if(code.includes("dataset.ready==='1'"))return state.home;return true;}};
  const main={url:'vscode-file://vscode-app/x/workbench.html',framesInSubtree:[],executeJavaScript:async code=>{scripts.push(code);
   if(code.includes('take?.()'))return state.taken;if(code.includes('getComputedStyle(e).display'))return{frame:state.frameVisible,sidebar:state.sidebar};return true;}};
  main.framesInSubtree=[main,homeFrame];wc.mainFrame=main;win.webContents=wc;win.isDestroyed=()=>false;
  const timers={intervals:[],timeouts:[],setInterval(fn){this.intervals.push(fn);return this.intervals.length;},clearInterval(){this.intervals.length=0;},setTimeout(fn){this.timeouts.push(fn);return this.timeouts.length;},clearTimeout(){this.timeouts.length=0;}};
  const traces=[];
  const controller=surface.attach(win,{eligible:()=>state.eligible,isWorkbench:()=>true,settingsFile:settings,markFile:mark,tokens,timers,trace:e=>traces.push(e),now:()=>0});
  return{win,wc,scripts,homeScripts,state,timers,traces,controller};
 };
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 (async()=>{
  assert.equal(fixture({eligible:false}).controller,null,'a restored or second window keeps the ordinary startup');
  fs.writeFileSync(settings,JSON.stringify({'workbench.colorTheme':'Default Dark Modern'}));assert.equal(fixture().controller,null,'a non-Overseer theme keeps the ordinary startup');
  fs.writeFileSync(settings,JSON.stringify({'workbench.colorTheme':'Overseer Light'}));
  {
   const f=fixture();assert.equal(f.controller.kind,'light');assert.equal(f.scripts.length,0,'nothing is injected before the workbench navigates');
   f.state.eligible=false;f.wc.emit('did-navigate');await settle();assert.equal(f.scripts.length,0,'a gate that closed before navigation skips the surface');assert.equal(f.controller.phase,'done');
  }
  {
   const f=fixture({taken:{draft:'Ship it',focused:true,start:7,end:7}});f.wc.emit('did-navigate');await settle();
   assert.equal(f.controller.phase,'shown');assert(f.scripts[0].includes('__overseerFirstSurface'),'the page script is injected at navigation');
   await f.controller.tick();assert.equal(f.controller.phase,'shown','it stays until the real home is ready');
   f.state.home=true;f.state.sidebar=false;await f.controller.tick();assert.equal(f.controller.phase,'shown','it waits (briefly) for the Overseer side bar');
   f.state.sidebar=true;await f.controller.tick();
   assert.equal(f.controller.phase,'done');assert(f.scripts.some(s=>s.includes('release?.("handoff")')),'it hands off to the real home');
   assert(f.homeScripts.some(s=>s.includes('"Ship it"')&&s.includes('t.focus()')),'the early draft and focus move to the real composer');
   assert(f.scripts.some(s=>s.includes('f.focus()')),'focus moves only because the owner was typing');
  }
  {
   const f=fixture({home:true});f.wc.emit('did-navigate');await settle();await f.controller.tick();
   assert(!f.homeScripts.some(s=>s.includes("getElementById('task');if(!t||t.disabled)")),'no draft, no focus: the real composer is left alone');
   assert(!f.scripts.some(s=>s.includes('f.focus()')),'no focus is taken');
  }
  {
   const f=fixture();f.wc.emit('did-navigate');await settle();f.wc.emit('did-navigate');assert.equal(f.controller.phase,'done','a reload leaves the ordinary startup');
  }
  {
   const f=fixture();f.wc.emit('did-navigate');await settle();f.timers.timeouts[0]();await settle();
   assert(f.scripts.some(s=>s.includes('release?.("timeout")')),'it never outstays a home that does not come');assert.equal(f.controller.phase,'done');
  }
  // ---- build-time drift check against the pinned workbench document's policy
  const pinned=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; require-trusted-types-for 'script';"/></head><body aria-label="">\n</body>`;
  assert.equal(surface.assertUpstream(pinned),true);
  assert.throws(()=>surface.assertUpstream(pinned.replace(" 'unsafe-inline'",'')),/inline styles/);
  assert.throws(()=>surface.assertUpstream(pinned.replace(' data:','')),/data: images/);
  assert.throws(()=>surface.assertUpstream(pinned.replace('\n</body>','<div></div></body>')),/body is no longer empty/);
  console.log('overseer-first-surface: qualifying windows, token colours, hand-off with draft, reload/timeout exits and drift refusal PASS');
 })().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>fs.rmSync(tmp,{recursive:true,force:true}));
}catch(error){fs.rmSync(tmp,{recursive:true,force:true});throw error;}
