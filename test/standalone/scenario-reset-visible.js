// AC-305: Reset gathers popped-out windows while unsaved text survives, in the standalone app as it
// is now (the Agent view, the Agent grid and Overseer chat in fixed slots; Pop out moves a piece into
// its own window). Fixture programs only, no paid turn.
//   1. A fixture agent edits a.txt. Unsaved text is typed with real key presses into the Agent view's
//      editable Diffs editor (PR #637), and an unsent draft into Overseer chat.
//   2. The side bar is resized and its Hierarchy | Accounts split moved: a valid saved proportion.
//   3. The Agent view and the Agent grid pop out into their own windows.
//   4. Reset Overseer Layout: one window is left; the Diffs text and the chat draft are unchanged,
//      a.txt on disk is untouched, nothing asked to save, and the side bar keeps its proportions.
// Two modes:
//   - hidden (OVERSEER_UI_REQUIRE_HIDDEN=1, OVERSEER_TEST_NATIVE_WINDOW_FOCUS=1, a --test-host build):
//     Reset's per-window document focus is emulated, so this run does not count as real focus;
//   - visible (OVERSEER_UI_FOREGROUND=1): one normal visible isolated development build, authorized by
//     one fresh unlocked-GUI receipt (OVERSEER_RESET11_UNLOCKED_RECEIPT) per attempt.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {nativeLists}=require('./startup-support');

async function run(){
 const started=Date.now(),visible=process.env.OVERSEER_UI_FOREGROUND==='1';
 let built,s,env={},mode,bootstrap,harness,terminal={};
 if(visible){
  // The receipt is read and consumed before the harness, Git or any child is touched.
  const support=require('./visible-reset-support');
  mode=support.visibleResetMode(process.env);bootstrap=support.bootstrapVisibleEnvironment(mode,process.env);support.replaceEnvironment(bootstrap);
  const shell=require('../../standalone/shell');
  built=shell.manifest(mode.build);assert(built.connection==='isolated'&&built.distribution==='development'&&fs.realpathSync(built.app)===path.join(mode.build,'Overseer Dev.app'),'visible Reset requires its own isolated development app');
  support.readUnlockedReceipt(mode.receipt.file,{consume:true}); // one root observation authorizes one attempt
  harness=require('../ui/harness');
  const {privateEnvironment,terminalSettings}=require('./editor-support'),{installVisibleSession}=require('./visible-launch'),{Cdp}=require('../ui/cdp');
  s=new harness.Session('standalone-reset-visible');
  env={...privateEnvironment(s,bootstrap),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_FOREGROUND:'1',OVERSEER_UI_REQUIRE_HIDDEN:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0'};
  s.baseEnv=()=>({...env});support.replaceEnvironment({...env,OVERSEER_STANDALONE_TEST_BUILD:mode.build,OVERSEER_STANDALONE_ROOT:mode.build});installVisibleSession(s,built,{receipt:mode.receipt,poll:harness.until,Cdp});
  terminal=terminalSettings(s);
 }else{
  assert(process.env.OVERSEER_UI_REQUIRE_HIDDEN==='1'&&process.env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS==='1'&&process.env.OVERSEER_STANDALONE_TEST_BUILD,'hidden mode needs OVERSEER_UI_REQUIRE_HIDDEN=1, OVERSEER_TEST_NATIVE_WINDOW_FOCUS=1 and a hidden isolated build');
  built=require('../../standalone/shell').manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD);
  harness=require('../ui/harness');
  s=new harness.Session('standalone-reset-hidden');
 }
 const {makeRepo,latestVsix,until:poll,delay}=harness;
 const untilOk=async(get,ok,ms,step=150)=>{const safe=v=>{try{return!!ok(v);}catch{return false;}};const v=await poll(get,safe,ms,step);return safe(v)?v:null;};
 const result={criterion:'AC-305',fullVerify:false,mode:visible?'visible':'hidden (document focus emulated)',scope:'Reset gathers popped-out windows; unsaved Diffs text, the Overseer chat draft and the side bar proportions survive',source:built.overseerCommit,vsixSha256:built.vsixSha256,root:s.root,checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,passed:!!ok,detail});s.note?.(`${ok?'PASS':'FAIL'} ${name}`,detail);assert(ok,name);};
 const write=()=>fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 let cdp,owner,mainId,bodyError;
 const main=expression=>(s.visibleController||s.quiet).main(expression);
 const windows=()=>main(`require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>({id:w.id,title:w.getTitle(),visible:w.isVisible()}))`);
 const roles=async()=>((await nativeLists(s,[owner]))[owner]||[]).map(w=>w.role).sort();
 const primary=()=>s.editorView(`document.body.dataset.gridOnly===''&&!!document.querySelector('.view-composer')${owner?'&&document.body.dataset.standaloneOwner==='+JSON.stringify(owner):''}`,60000);
 // Each command starts from the main window with the focus, as the owner's click there would.
 const command=async(name,args)=>{if(visible){await s.bindVisibleWindow(mainId);await cdp.focusWorkbenchWindow();}const home=await primary();return home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${args===undefined?'undefined':JSON.stringify(args)}})`);};
 // Anything in any window that asks to save or reports lost text: a dialog, or a notification.
 const prompts=()=>main(`Promise.all(require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>w.webContents.executeJavaScript(\`({dialogs:[...document.querySelectorAll('.monaco-dialog-box')].map(e=>e.textContent.trim().slice(0,300)),toasts:[...document.querySelectorAll('.notifications-toasts .notification-toast, .notification-list-item')].map(e=>e.textContent.trim().slice(0,300))})\`).catch(()=>({dialogs:[],toasts:[]})))).then(all=>({dialogs:all.flatMap(a=>a.dialogs),toasts:[...new Set(all.flatMap(a=>a.toasts))]}))`);
 const saveWords=/save|unsaved|discard|lost|could not return|revert/i;
 // The side bar: its width and the Hierarchy | Accounts split.
 const sideBar=()=>cdp.evalWorkbench(`(() => {
  const vis=e=>!!e&&e.getClientRects().length>0&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
  const bar=document.querySelector('.part.sidebar');if(!vis(bar))return null;const r=bar.getBoundingClientRect();
  const panes=[...bar.querySelectorAll('.split-view-view')].filter(v=>vis(v)&&v.querySelector(':scope > .pane')).map(v=>{const b=v.getBoundingClientRect();return{title:(v.querySelector('.pane-header h3.title')?.textContent||v.querySelector('.pane-header')?.textContent||'').trim(),y:Math.round(b.y),h:Math.round(b.height)};}).sort((a,b)=>a.y-b.y);
  const outer=[...document.querySelectorAll('.monaco-sash.vertical')].filter(vis).map(e=>{const b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2};}).filter(p=>Math.abs(p.x-r.right)<6);
  const inner=[...bar.querySelectorAll('.monaco-sash.horizontal')].filter(vis).map(e=>{const b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2};}).filter(p=>p.y>r.top+40&&p.y<r.bottom-40);
  return{width:Math.round(r.width),height:Math.round(r.height),panes,outer,inner};
 })()`);
 const split=bar=>bar&&bar.panes.length>=2?bar.panes[0].h/(bar.panes[0].h+bar.panes[1].h):null;
 const drag=async(from,dx,dy)=>{
  const send=(type,x,y,extra={})=>cdp.call('Input.dispatchMouseEvent',{type,x,y,button:'left',...extra},cdp.workbench);
  if(cdp.focusWorkbenchWindow)await cdp.focusWorkbenchWindow();
  await send('mouseMoved',from.x,from.y,{button:'none'});await send('mousePressed',from.x,from.y,{clickCount:1,buttons:1});
  for(let i=1;i<=10;i++){await send('mouseMoved',from.x+dx*i/10,from.y+dy*i/10,{buttons:1});await delay(40);}
  await delay(200);await send('mouseReleased',from.x+dx,from.y+dy,{clickCount:1});await delay(1500);
 };
 // Real key presses, each a keyDown carrying its text (the Diffs editor's own input path).
 const keyboard=async text=>{
  if(cdp.focusWorkbenchWindow)await cdp.focusWorkbenchWindow();
  for(const ch of text){
   const letter=/[a-z]/i.test(ch),digit=/[0-9]/.test(ch);
   const base={key:ch,code:letter?'Key'+ch.toUpperCase():digit?'Digit'+ch:ch===' '?'Space':'Minus',windowsVirtualKeyCode:letter?ch.toUpperCase().charCodeAt(0):digit?ch.charCodeAt(0):ch===' '?32:189,modifiers:/[A-Z]/.test(ch)?8:0};
   await cdp.call('Input.dispatchKeyEvent',{type:'keyDown',...base,text:ch,unmodifiedText:ch.toLowerCase()},cdp.workbench);
   await cdp.call('Input.dispatchKeyEvent',{type:'keyUp',...base},cdp.workbench);
  }
  await cdp.renderedInput();
 };
 const capture=async label=>{for(const w of await windows()){try{const png=await main(`require('electron').BrowserWindow.fromId(${w.id}).capturePage().then(image=>image.toPNG().toString('base64'))`);if(png)fs.writeFileSync(path.join(s.evidence,label+'-window-'+w.id+'.png'),Buffer.from(png,'base64'));}catch{}}};
  try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});
  s.settings({...terminal,'window.restoreWindows':'all','overseer.sideBar.openOnStartup':true,'overseer.followNewRuns':false});
  s.install(latestVsix());
  if(visible)await s.launch(repo);
  else{s.enableHostProbe();await s.launch(repo,{OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode',OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'});}
  cdp=await s.connect();
  const home=await primary();await home.waitFor('window.__overseer.state().loaded === true',30000);
  owner=await home.eval('document.body.dataset.standaloneOwner');assert(/^[a-f0-9]{24}$/.test(owner),'standalone owner identity');
  const initial=(await nativeLists(s,[owner]))[owner];assert(initial.length===1&&initial[0].role==='main','one main window at startup');mainId=initial[0].id;
  if(visible){const {exclusiveVisibleFocus}=require('./visible-launch');await s.bindVisibleWindow(mainId);await cdp.focusWorkbenchWindow();check('the visible app has the native and document focus',exclusiveVisibleFocus(s.lastVisibleFocus,mainId),s.lastVisibleFocus);}

  // ---------- 1. A fixture agent edits a.txt; unsaved text in Diffs; a draft in Overseer chat.
  const a=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c',"sed -i '' -e 's/^L10: original$/L10: agent edit/' a.txt; echo done"],title:'Reset Alpha',prompt:''});
  await poll(()=>s.ctl('state').runs.find(r=>r.id===a.run.id)?.status,v=>v==='completed',20000,150);
  const ws=a.workspace?.path||await poll(()=>{const st=s.ctl('state'),r=st.runs.find(x=>x.id===a.run.id),t=r&&st.tasks.find(x=>x.id===r.task_id);return t&&st.workspaces.find(w=>w.id===t.workspace_id)?.path;},Boolean,20000,150);
  const file=path.join(ws,'a.txt'),onDisk=fs.readFileSync(file,'utf8');assert(onDisk.includes('L10: agent edit\n'),'the fixture agent edited a.txt');
  await s.selectRun(a.run.id);
  const diffs=await s.agentView(a.run.id,{view:'diffs'});
  const row=`[...document.querySelectorAll('.diff-file')].find(e=>e.querySelector('.file-path')?.textContent==='a.txt')`;
  const lineOf=text=>`[...(${row}).querySelectorAll('.editor.modified .view-lines .view-line')].find(l=>l.textContent.replace(/\\u00a0/g,' ').includes(${JSON.stringify(text)}))`;
  const diffState=frame=>frame.eval(`(() => { const e=${row}; if(!e) return null; const l=${lineOf('L10: agent')}; return { editable:e.dataset.editable, edit:e.dataset.editState, status:e.querySelector('.edit-status')?.textContent||'', line:l?l.textContent.replace(/\\u00a0/g,' '):null }; })()`);
  await diffs.waitFor(`(() => { const e=${row}; return !!e&&e.dataset.loadState==='rendered'&&e.getAttribute('aria-busy')==='false'&&e.dataset.editState==='ready'&&e.querySelectorAll('.editor.modified .view-line').length>0; })()`,30000);
  await delay(600); // Monaco's first diff folds the unchanged lines: aim once it settled
  await diffs.eval(`(() => { document.querySelectorAll('#type-target').forEach(e=>e.removeAttribute('id')); const l=${lineOf('L10: agent edit')}; l.scrollIntoView({block:'center'}); l.id='type-target'; return true; })()`);
  const target=await s.webviewPoint(diffs,'#type-target');await cdp.click(target.x+40,target.y);await cdp.key('End');
  const diffText=' UNSAVED-IN-DIFFS';await keyboard(diffText);
  const typed=await untilOk(()=>diffState(diffs),v=>v.line?.endsWith(diffText)&&v.editable==='true',8000,100)||await diffState(diffs);
  check('unsaved text typed into the Agent view\'s Diffs editor; a.txt on disk is unchanged',typed?.line?.endsWith(diffText)&&fs.readFileSync(file,'utf8')===onDisk,typed);
  const composer=await s.webviewPoint(home,'.view-composer textarea');await cdp.click(composer.x,composer.y);
  const draft='unsent Overseer chat draft kept through Reset';await cdp.type(draft);
  await home.waitFor(`document.querySelector('.view-composer textarea')?.value===${JSON.stringify(draft)}`,15000);
  check('an unsent draft typed into Overseer chat',true,{draft});

  // ---------- 2. A valid saved side bar proportion: wider, and its split moved.
  const bar0=await untilOk(sideBar,b=>b&&b.outer.length>=1&&b.panes.length>=2,15000);assert(bar0,'side bar with its Hierarchy and Accounts sections: '+JSON.stringify(await sideBar()));
  await drag(bar0.outer[0],60,0);
  const bar1=await sideBar();
  if(bar1.inner.length)await drag(bar1.inner[0],0,-Math.round(bar1.height*0.08));
  const before=await sideBar();
  check('the side bar is resized and its Hierarchy | Accounts split moved to a valid proportion',before.width>=bar0.width+30&&split(before)>0.2&&split(before)<0.9,{default:{width:bar0.width,split:split(bar0),panes:bar0.panes},now:{width:before.width,split:split(before),panes:before.panes}});

  // ---------- 3. Pop out the Agent view and the Agent grid.
  await command('overseer.toggleGrid');
  await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`,45000);
  // The Agent view's own Pop out button (its toolbar), clicked as the owner would.
  if(s.bindVisibleWindow)await s.bindVisibleWindow(mainId);
  const view=await s.agentView(a.run.id);await view.waitFor(`!document.getElementById('ov-window').hidden`,15000);
  const popButton=await s.webviewPoint(view,'#ov-window');await cdp.click(popButton.x,popButton.y);
  check('the Agent view pops out into its own window',!!await untilOk(roles,r=>r.includes('agentview'),20000),await roles());
  await command('overseer.windows.popOut','grid');
  const out=await untilOk(roles,r=>r.includes('agentview')&&r.includes('grid'),20000);
  check('the Agent grid pops out too: three windows',out&&(await windows()).length===3,{roles:out,windows:await windows()});
  const outView=await s.agentView(a.run.id,{view:'diffs'});
  const outState=await untilOk(()=>diffState(outView),v=>v?.line?.endsWith(diffText),15000)||await diffState(outView);
  check('the popped-out Agent view still shows the unsaved Diffs text',outState?.line?.endsWith(diffText),outState);
  await capture('popped-out');

  // ---------- 4. Reset Overseer Layout.
  // Reset Overseer Layout from the main window's command palette, as the owner runs it.
  if(visible){await s.bindVisibleWindow(mainId);await cdp.focusWorkbenchWindow();}
  // Hidden: the same command through the extension host (the palette needs a real focused window).
  if(visible)await cdp.command('Overseer: Reset Overseer Layout',{palette:true});else await s.hostProbe.command('overseer.resetLayout');
  const one=await untilOk(roles,r=>r.join()==='main',visible?30000:8000);
  await delay(1500);
  const left=await windows();
  if(visible)check('Reset Overseer Layout gathers every popped-out window: one window is left',!!one&&left.length===1&&left[0].id===mainId,{roles:await roles(),windows:left});
  // A hidden window never gets the document focus Reset hands each popped-out window ("That workspace
  // window does not have exclusive document focus"): Reset refuses, and must refuse without losing anything.
  else check('hidden: Reset refuses to gather without real document focus and keeps every window open (the gather itself is the visible run\'s)',!one&&left.length===3,{roles:await roles(),windows:left});
  if(!visible)result.strayTabs=await s.hostProbe.tabs().catch(error=>String(error.message));
  if(s.bindVisibleWindow)await s.bindVisibleWindow(mainId);
  const backView=await s.agentView(a.run.id,{view:'diffs'});
  const backState=await untilOk(()=>diffState(backView),v=>v?.line?.endsWith(diffText),20000)||await diffState(backView);
  check('the unsaved Diffs text is unchanged after Reset, still editable, and a.txt on disk untouched',backState?.line?.endsWith(diffText)&&backState.editable==='true'&&fs.readFileSync(file,'utf8')===onDisk,backState);
  const chat=await primary();
  const kept=await untilOk(()=>chat.eval(`document.querySelector('.view-composer textarea')?.value`),v=>v===draft,15000);
  check('the Overseer chat draft is unchanged after Reset',kept===draft,{value:await chat.eval(`document.querySelector('.view-composer textarea')?.value`)});
  const asked=await prompts();result.prompts=asked;
  check('nothing asked to save and nothing reported lost text',!asked.dialogs.length&&!asked.toasts.some(t=>saveWords.test(t)),asked);
  const after=await sideBar();
  check('the side bar keeps its saved width and Hierarchy | Accounts proportion',!!after&&Math.abs(after.width-before.width)<=2&&Math.abs(split(after)-split(before))<=0.02&&after.panes.some(p=>/hierarchy/i.test(p.title)),{before:{width:before.width,split:split(before)},after:after&&{width:after.width,split:split(after),panes:after.panes}});
  check('one run, no duplicate',s.ctl('state').runs.length===1,s.ctl('state').runs.map(r=>r.id));
  await capture('after-reset');
  result.ms=Date.now()-started;result.fullVerify=visible;
 }catch(error){bodyError=error;(result.failures||=[]).push({stage:'body',name:error.name,message:String(error.message).slice(0,1500)});s.note?.('ERROR '+error.stack);try{await capture('error');}catch{}}
 finally{
  // Everything this run started is retired: the app, its private daemon and the fixture programs.
  try{await s.quit();}catch(error){(result.failures||=[]).push({stage:'cleanup',message:String(error.message).slice(0,500)});}
  try{s.stopDaemon();}catch{}
  if(visible){
   const {retireVisibleChild}=require('./visible-children'),{countOwned}=require('./checked-processes');
   for(const child of [s.nativeAppChild,s.fixtureDaemon])if(child)try{await retireVisibleChild(poll,child);}catch(error){(result.failures||=[]).push({stage:'cleanup',message:String(error.message).slice(0,500)});}
   try{result.ownedProcessesLeft=await poll(()=>countOwned(s.root,env),n=>n===0,10000);}catch(error){(result.failures||=[]).push({stage:'cleanup',message:String(error.message).slice(0,500)});}
  }
  try{s.writeLog();}catch{}
  write();
 }
 if(bodyError)throw bodyError;
 return result;
}
module.exports={run};
if(require.main===module)run().then(r=>{console.log('SCENARIO PASSED',JSON.stringify({ms:r.ms,checks:r.checks.length,evidence:r.root}));process.exit(0);}).catch(error=>{console.error(error.stack||error);console.log('SCENARIO FAILED');process.exit(1);});
