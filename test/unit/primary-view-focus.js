const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),Module=require('module');
const load=Module._load,vscode={ViewColumn:{One:1}};
Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args)};
const {CommandCenter}=require('../../extension/src/command-center');Module._load=load;
(async()=>{
 const reveals=[],center=Object.create(CommandCenter.prototype);
 center.panel={viewColumn:2,visible:true,active:false,reveal:(column,preserveFocus)=>reveals.push({column,preserveFocus})};
 await center.open({column:2});assert.deepEqual(reveals,[{column:2,preserveFocus:false}],'opening a visible inactive primary/grid pane must focus it');
 center.panel.active=true;await center.open({column:2});assert.equal(reveals.length,1,'active pane is not unnecessarily revealed');
 center.panel.active=false;await center.open({column:2,reveal:false});assert.equal(reveals.length,1,'background preparation respects reveal=false');
 await center.open({column:2,preserveFocus:true});assert.equal(reveals.at(-1).preserveFocus,true,'layout callers retain their focus choice');
 center.panel.visible=false;await center.open({column:2});assert.equal(reveals.at(-1).preserveFocus,false);
 const focusEvents=[];
 center.panel={viewColumn:2,visible:true,active:true,
   reveal:(column,preserveFocus)=>focusEvents.push(['reveal',column,preserveFocus]),
   webview:{postMessage:message=>focusEvents.push(['post',message])}};
 center.focus('composer');
 assert.deepEqual(focusEvents,[['reveal',2,false],['post',{type:'focus',target:'composer'}]],
   'explicit composer focus returns the keyboard from the sidebar even when the editor tab is active');
 focusEvents.length=0;center.panel.active=false;center.focus('chat');
 assert.deepEqual(focusEvents,[['reveal',2,false],['post',{type:'focus',target:'chat'}]],
   'reply focus first transfers native keyboard ownership from the Agent review');
 focusEvents.length=0;center.focus('chat',{restoreOnly:true});
 assert.deepEqual(focusEvents,[['post',{type:'focus',target:'chat',restoreOnly:true}]],
   'background restoration must never reveal over a native picker');
 // Resource-backed primary reveal is asynchronous. Its exact attachment and
 // conversation must still belong to the request when native transfer completes.
 for(const target of ['composer','chat']){
  const resource=center.panel;const attachments=new WeakMap([[resource,{}]]);
  center.primaryEditor={owns:p=>p===resource,attachments};center.identityReady=true;center.primaryChatIntent=false;
  let finishReveal;center.reveal=()=>new Promise(resolve=>finishReveal=resolve);
  focusEvents.length=0;const handoff=center.focus(target);assert.deepEqual(focusEvents,[],'renderer focus waits for resource-backed reveal');
  finishReveal();await handoff;assert.deepEqual(focusEvents,[['post',{type:'focus',target}]]);
  for(const changed of ['panel','intent','attachment','readiness']){
   center.panel=resource;center.primaryChatIntent=false;center.identityReady=true;attachments.set(resource,{});focusEvents.length=0;
   const stale=center.focus(target);
   if(changed==='panel')center.panel={};else if(changed==='intent')center.primaryChatIntent='new';else if(changed==='attachment')attachments.set(resource,{});else center.identityReady=false;
   finishReveal();await stale;assert.deepEqual(focusEvents,[],changed+' invalidates resource-backed focus');
  }
  center.panel=resource;center.primaryChatIntent=false;center.identityReady=true;focusEvents.length=0;
  center.reveal=()=>{throw Error('restore-only cannot reveal over a picker')};center.focus(target,{restoreOnly:true});
  assert.deepEqual(focusEvents,[['post',{type:'focus',target,restoreOnly:true}]]);
 }
 center.primaryEditor=undefined;delete center.reveal;
 // Exercise the actual composer-start handler, including a delayed layout.
 vscode.workspace={getConfiguration:()=>({get:(_name,fallback)=>fallback})};
 let finishSelection;const selection=new Promise(resolve=>finishSelection=resolve),started=[];
 center.handlers={launcher:{start:async()=> 'direct'},select:async(id,options)=>{started.push([id,options]);return selection;}};
 focusEvents.length=0;
 const launch=center.receive({type:'start',form:{}});
 await new Promise(resolve=>setImmediate(resolve));
 finishSelection();await launch;
 assert.deepEqual(started,[['direct',{follow:true}]],'an agent the owner starts opens in its own Agent view');
 assert(!focusEvents.some(e=>e[1]?.type==='focus'||e[1]?.type==='selected'),'Overseer chat is not turned into the new agent\'s chat, and asks for no focus of its own');
 focusEvents.length=0;center.handlers.launcher.start=async()=>undefined;
 await center.receive({type:'start',form:{}});
 assert(!focusEvents.some(e=>e[1]?.type==='focus'),'a refused launch does not move keyboard focus');
 const text=fs.readFileSync(path.join(__dirname,'../../extension/src/extension.js'),'utf8');
 const source=text.match(/vscode\.commands\.registerCommand\('overseer\.openCenter', guard\(async \(\) => \{[\s\S]*?\n    \}\)\)/)?.[0];assert(source,'actual registered primary command is present');
 let callback,opens=0,selected=0,closed=0,resolvePrior;const prior=new Promise(resolve=>resolvePrior=resolve),events=[];
 const primary={mode:'chat',panel:{viewColumn:2},open:async options=>{opens++;events.push('primary');assert.equal(options.column,2)},setMode(){throw Error('opening a view cannot replace explicit direct-chat choice')}};
 vm.runInNewContext(text.match(/  function queueViewChange\(operation\) \{[\s\S]*?\n  \}/)[0]+'\n'+source,{viewRequests:0,vscode:{ViewColumn:{One:1},commands:{registerCommand:(_id,fn)=>callback=fn}},guard:fn=>fn,openOverseerSideBar:async()=>events.push('sidebar'),selectionOperation:prior,model:{refresh:async()=>events.push('refresh'),run:()=>({id:'managed'})},selectedRun:'managed',selectRun:async()=>{selected++},arrangement:{chatOnly:async()=>{closed++}},center:primary,overseerWindow:{showDefault:()=>primary.open({column:primary.panel?.viewColumn||2})}});
 const pending=callback();await new Promise(resolve=>setImmediate(resolve));assert.equal(opens,0,'primary waits for an earlier selection to finish');
 resolvePrior();await pending;
 assert.equal(selected,0,'Open Overseer View never selects the remembered managed Agent');assert.equal(closed,0,'opening primary does not close independent Agent/grid panes');assert.equal(opens,1);assert.equal(primary.mode,'chat','explicit direct-agent primary mode stays deliberate');
 primary.panel=undefined;primary.showRestoredTab=async()=>{events.push('restore');primary.panel={viewColumn:2}};
 await callback();assert.equal(opens,2,'lazy restored primary opens in its saved column');
 console.log('Primary/grid focus, reveal options and actual Open Overseer View routing PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
