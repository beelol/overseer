// Execute the actual injected quiet patch. Document focus is read back, never monkey-patched.
const assert=require('assert'),vm=require('vm'),Module=require('module'),fs=require('fs'),path=require('path'),{EventEmitter}=require('events');
const file=require.resolve('../ui/quiet-launch'),candidate=new Module(file,module);candidate.filename=file;candidate.paths=Module._nodeModulePaths(path.dirname(file));
const load=Module._load;Module._load=function(name,parent,...args){if(name==='./native-window-focus'&&parent?.filename===file&&process.env.OVERSEER_NATIVE_FOCUS_IMPLEMENTATION)return load.call(this,process.env.OVERSEER_NATIVE_FOCUS_IMPLEMENTATION,parent,...args);return load.call(this,name,parent,...args);};
try{candidate._compile(fs.readFileSync(process.env.OVERSEER_QUIET_IMPLEMENTATION||file,'utf8'),file);}finally{Module._load=load;}
const quiet=candidate.exports;
async function fixture(enabled){
 const app=new EventEmitter(),windows=[],protocol=[];let osActivation=0,focusedFrame=0;
 class Base extends EventEmitter{
  constructor(){super();this.id=windows.length+1;focusedFrame=this.id;this.visible=false;for(const w of windows)w.doc.native=false;this.doc={id:this.id,emulated:true,native:true,hasFocus(){return !!this.stuck||((this.emulated||this.native)&&focusedFrame===this.id);}};
   const doc=this.doc,wc=this.webContents=new EventEmitter();let attached=false;
   const metadata=(node,width,height,tabIndex=-1,attribute=false)=>Object.assign(node,{id:'',tabIndex,isConnected:true,hasAttribute:name=>name==='tabindex'&&attribute,getBoundingClientRect:()=>({width,height})});
   doc.body=metadata({tagName:'BODY',focus(){}},1280,900);doc.documentElement=metadata({tagName:'HTML'},1280,900);doc.activeElement=doc.body;
   // Exact72442 shape: BODY active; visible editor group has NO tabindex; two real lists do.
   const group=metadata({tagName:'DIV',focus(){}},932,843);
   const focus=function(options){assert.strictEqual(options.preventScroll,true);doc.activeElement=this;focusedFrame=doc.id;};
   const sidebar=metadata({tagName:'DIV',focus},299,580,0,true),otherSidebar=metadata({tagName:'DIV',focus},299,162,0,true),link=metadata({tagName:'A',focus},48,48,0);
   doc.querySelectorAll=selector=>{
    if(doc.empty||selector==='.editor-group-container.active[tabindex]')return[];
    if(selector.includes('.editor-group-container.active'))return[group];
    if(selector==='.part.sidebar .monaco-list[tabindex]')return[sidebar,otherSidebar];
    if(selector==='.part.activitybar .action-item.checked a')return[link];
    return selector==='.part.activitybar .action-item a'?Array(20).fill(link):[];
   };
   doc.querySelector=selector=>doc.querySelectorAll(selector)[0]||null;
   doc.makeInput=()=>{const input=metadata({tagName:'TEXTAREA',focusCalls:0,selectionStart:3,selectionEnd:6,focus(options){this.focusCalls++;focus.call(this,options);}},100,20,0,true);Object.defineProperty(input,'value',{get(){throw Error('Input values must never be read.');}});return input;};
   Object.assign(wc,{isFocused:()=>doc.native,focusedFrame:{routingId:this.id+100,processId:this.id+1000},setBackgroundThrottling(){},focus(){for(const w of windows)w.doc.native=false;doc.native=true;},debugger:{isAttached:()=>attached,attach(){attached=true;},async sendCommand(method,args){
    if(method==='Target.getTargetInfo')return{targetInfo:{targetId:'target-'+thisWindow.id}};
    if(method==='Page.getFrameTree')return{frameTree:{frame:{id:'frame-'+thisWindow.id}}};
    assert.strictEqual(method,'Emulation.setFocusEmulationEnabled');protocol.push({id:windows.indexOf(thisWindow)+1,enabled:args.enabled});doc.emulated=args.enabled;
   }},async executeJavaScript(expression){return vm.runInNewContext(expression,{document:doc,getComputedStyle:()=>({display:'block',visibility:'visible'})});}});
   const thisWindow=this;windows.push(this);
  }
  focus(){osActivation++;}showInactive(){this.visible=true;}isVisible(){return this.visible;}isDestroyed(){return false;}setOpacity(value){this.opacity=value;}setIgnoreMouseEvents(value){this.ignore=value;}
 }
 class BrowserWindow extends Base{static getAllWindows(){return windows;}}
 app.focus=()=>osActivation++;
 // Electron's app: ready already, and its activation policy is recorded (a strict hidden launch is an accessory app).
 const policies=[];app.whenReady=()=>Promise.resolve();app.setActivationPolicy=policy=>policies.push(policy);
 const context=vm.createContext({require:name=>{assert.strictEqual(name,'electron');return{app,BrowserWindow};},process:{env:enabled?{OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'}:{}},setImmediate});
 vm.runInContext(quiet.quietMainPatch,context);
 const a=new BrowserWindow(),b=new BrowserWindow(),original=[a.doc.hasFocus,b.doc.hasFocus];
 for(const win of windows){app.emit('browser-window-created',{},win);win.webContents.emit('dom-ready');}
 await context.__overseerNativeFocus?.settled;
 if(enabled)assert.deepStrictEqual(windows.filter(w=>w.doc.hasFocus()).map(w=>w.id),[1],'observed BODY/no-editor-tabindex must recover via the actual visible sidebar');
 b.focus();await context.__overseerNativeFocus?.settled;
 if(enabled){
  assert.deepStrictEqual(windows.filter(w=>w.doc.hasFocus()).map(w=>w.id),[2],'only intended native document owns focus, not a permanently focused primary');
  assert.strictEqual(context.__overseerNativeFocus.latest.available,true);
  assert.strictEqual(context.__overseerNativeFocus.latest.documents.find(doc=>doc.id===2).targetId,'target-2');
  assert(protocol.some(c=>c.id===1&&!c.enabled));assert(protocol.some(c=>c.id===2&&c.enabled));
  const input=b.doc.makeInput();b.doc.activeElement=input;b.focus();await context.__overseerNativeFocus.settled;
  assert.strictEqual(context.__overseerNativeFocus.latest.available,true);assert.strictEqual(context.__overseerNativeFocus.latest.element.unchanged,true);
  assert.strictEqual(b.doc.activeElement,input);assert.strictEqual(input.focusCalls,0,'already-focused input must not be retargeted');assert.strictEqual(input.selectionStart,3);assert.strictEqual(input.selectionEnd,6);
  a.doc.stuck=true;b.focus();await context.__overseerNativeFocus.settled;
  const failed=context.__overseerNativeFocus.latest;
  assert.strictEqual(failed.available,false);assert.strictEqual(failed.requested,2);
  assert.deepStrictEqual(Array.from(failed.documents,doc=>({id:doc.id,focused:doc.focused})),[{id:1,focused:true},{id:2,focused:true}],'strict refusal must retain the actual failed focus values');
  assert.strictEqual(failed.nativeDocuments.length,2,'failure captures both actual documents, not only the requested candidate');
  assert.strictEqual(failed.nativeDocuments[1].webContentsFocused,true);assert.strictEqual(failed.nativeDocuments[1].focusedFrame.routingId,102);
  assert.strictEqual(failed.nativeDocuments[1].active.tag,'TEXTAREA');assert.strictEqual(failed.nativeDocuments[1].active.tabindex,0);
  assert(!JSON.stringify(failed.nativeDocuments).includes('value'),'no input values or content enter native failure metadata');
  assert(failed.candidates,'strict refusal must retain observed DOM candidate metadata');
  assert.strictEqual(failed.candidates.active.tag,'TEXTAREA');assert.strictEqual(failed.candidates.active.tabindex,0);
  const bounded=failed.candidates.selectors.find(item=>item.selector==='.part.activitybar .action-item a');
  assert.strictEqual(bounded.count,20);assert.strictEqual(bounded.nodes.length,8,'candidate capture is bounded per selector');
  assert.strictEqual(bounded.nodes[0].visible,true);assert(!JSON.stringify(failed.candidates).includes('value'),'no input values or page text are captured');
  a.doc.stuck=false;b.doc.empty=true;b.doc.activeElement=b.doc.body;focusedFrame=0;b.focus();await context.__overseerNativeFocus.settled;
  const empty=context.__overseerNativeFocus.latest;assert.strictEqual(empty.available,false);assert(empty.documents.every(doc=>!doc.focused),'no real target must retain zero-authority refusal');
  assert(empty.candidates.selectors.every(item=>item.count===0));assert.strictEqual(empty.candidates.active.tag,'BODY');
 }else{assert.strictEqual(context.__overseerNativeFocus,undefined);assert.strictEqual(protocol.length,0);}
 assert.deepStrictEqual([a.doc.hasFocus,b.doc.hasFocus],original,'document authority must be actual CDP read-back, never a replaced hasFocus function');
 assert.deepStrictEqual(policies,enabled?['accessory','accessory']:[],'a strict hidden launch has no Dock icon, before and after ready');
 assert.strictEqual(osActivation,0);assert(windows.every(w=>w.opacity===0&&w.ignore),'hidden protections stay installed');
}
(async()=>{await fixture(true);await fixture(false);console.log('opt-in native document focus changes actual authority; legacy/OS/identity unchanged: PASS');})().catch(error=>{console.error(error);process.exitCode=1;});
