// AC02 actual first-surface/theme/chrome journey. No detached Reset or OS-focus adaptation.
const assert=require('assert'),fs=require('fs'),path=require('path');
const shell=require('../../standalone/shell');
const {startupMode,primaryOrigins,bindObservedWorkbench,assertHome,assertSeparateMains,nativeLists}=require('./startup-support');
const {presentationDefaults,visiblePrimary}=require('./shell-support');
const {privateEnvironment,terminalSettings}=require('./editor-support');
async function run(){
 const mode=startupMode(process.env),built=shell.manifest(mode.build);
 if(built.connection!=='isolated'||built.distribution==='release')throw Error('Startup qualification requires an isolated development candidate.');
 const defaults=presentationDefaults(built,mode.build);process.env.OVERSEER_STANDALONE_TEST_BUILD=mode.build;
 const {Session,makeRepo,latestVsix,until}=require('../ui/harness');
 const s=new Session('standalone-startup02'),result={criterion:'STANDALONE-AC-02',artifactSource:built.overseerCommit,codeOssCommit:built.base.codeOssCommit,archiveSha256:built.base.archiveSha256,vsixSha256:built.vsixSha256,checks:[],frames:[],fullVerify:false};
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,detail});assert.ok(passed,name);s.note('PASS '+name,detail);};
 const env={...privateEnvironment(s,process.env),OVERSEER_UI_REQUIRE_HIDDEN:'1'};
 let cdp;
 const windows=()=>s.quiet.main('require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,owner:w.overseerOwner,opacity:w.getOpacity(),url:w.webContents.getURL()}))');
 const outer=()=>cdp.evalWorkbench(`Array.from(document.querySelectorAll('iframe.webview'),f=>{const r=f.getBoundingClientRect(),c=getComputedStyle(f);return{src:f.src,visible:r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'};})`);
 const primary=async(visible=true,owner)=>{const frames=await outer(),origins=primaryOrigins(frames,visible);return cdp.webview(`document.body.dataset.gridOnly === '' && document.body.dataset.ready === '1' && ${JSON.stringify(origins)}.includes(location.origin) && ${owner ? 'document.body.dataset.standaloneOwner === '+JSON.stringify(owner) : 'true'}`,30000);};
 const home=async(label,{record=true,owner}={})=>{
  const proof=await until(async()=>{
   const frame=await primary(true,owner);const state=await frame.eval(`({ready:document.body.dataset.ready==='1',owner:document.body.dataset.standaloneOwner,composer:(()=>{const e=document.querySelector('.view-composer'),r=e?.getBoundingClientRect();return!!r&&r.width>1&&r.height>1&&getComputedStyle(e).display!=='none'&&window.__overseer?.mode()==='composer';})()})`);
   const sidebar=await cdp.evalWorkbench(`(()=>{const e=document.querySelector('.part.sidebar'),r=e?.getBoundingClientRect();return{sidebarVisible:!!r&&r.width>1&&r.height>1,sidebarTitle:e?.querySelector('.composite.title .title-label')?.textContent||''};})()`);
   return{frame,snapshot:{...state,...sidebar,homeVisible:state.composer&&visiblePrimary(await outer(),frame.context.origin)}};
  },value=>{try{return assertHome(value.snapshot,owner);}catch{return false;}},60000);
  assertHome(proof.snapshot,owner);check(label,true,proof.snapshot);
  const header=await proof.frame.eval(`(()=>{const head=document.querySelector('.home-head');if(!head)return{fits:false,missing:true};const controls=[...head.querySelectorAll('button')].map(e=>({id:e.id,rect:e.getBoundingClientRect()})).filter(e=>e.rect.width>0&&e.rect.height>0).map(e=>({id:e.id,left:e.rect.left,right:e.rect.right}));return{fits:controls.length>0&&controls.every(e=>e.left>=-1&&e.right<=innerWidth+1),width:innerWidth,controls};})()`);
  check(label+': primary header controls fit the viewport',header.fits,header);
  if(record){result.frames.push({label,...proof.snapshot});await s.screenshot(label);}return proof.frame;
 };
 // Commands run from the main window's extension host (the host probe): a webview may run only its
 // allowlisted actions (extension/src/webview-commands.js). A second window's probe stays idle, so
 // that window is closed through Electron, as its close button would.
 const post=async(command,args)=>cdp.run(command,args===undefined?[]:[args]);
 const closeWindow=owner=>s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.getAllWindows().find(w=>w.overseerOwner===${JSON.stringify(owner)});if(!w)throw Error('No window owned by ${owner}');w.close();return true;})()`);
 const reconnect=async()=>{cdp=await s.connect();return cdp;};
 const agent=async id=>{
  const frame=await s.agentView(id);check('actual selected native Agent view (Chat) remains visible',visiblePrimary(await outer(),frame.context.origin)&&await frame.eval(`document.body.dataset.nativePresentation==='1'&&document.body.dataset.view==='chat'&&document.body.dataset.runId===${JSON.stringify(id)}`));return frame;
 };
 try{
  s.settings({...defaults,...terminalSettings(s)});
  s.install(process.env.OVERSEER_STANDALONE_STARTUP_VSIX||latestVsix());
  s.launch(undefined,env);await reconnect();
  const hello=s.ctl('hello');check('exact isolated fixture daemon authority',hello.pid===s.fixtureDaemon.pid&&hello.instance===shell.INSTANCE&&path.resolve(hello.data_dir)===path.resolve(s.home)&&path.resolve(hello.socket)===path.resolve(s.standalone.socket));
  const firstHome=await home('first-run-home');
  // Patchset overseer-first-surface: a fresh first launch paints Overseer's first surface in the workbench
  // before the real home exists, then hands off to it and leaves nothing behind; restored launches do not.
  const SURFACE=`(()=>{const at=n=>{const e=performance.getEntriesByName(n)[0];return e?performance.timeOrigin+e.startTime:null;};return{shown:at('overseer/firstSurface'),handoff:at('overseer/firstSurfaceHandoff'),timeout:at('overseer/firstSurfaceTimeout'),started:at('code/didStartWorkbench'),present:!!document.getElementById('overseer-first-surface')};})()`;
  const settled=()=>cdp.waitFor(`!document.getElementById('overseer-first-surface')&&${SURFACE}`,5000,'first surface settled');
  const trace=()=>{try{return fs.readFileSync(path.join(s.profile,'overseer-native-startup.jsonl'),'utf8');}catch{return'';}};
  const first={...await settled(),homeReady:await firstHome.eval(`(()=>{const e=performance.getEntriesByName('overseer/homeReady')[0];return e?performance.timeOrigin+e.startTime:null;})()`),eligible:trace().includes('"fresh startup activation eligible"')};
  // The harness profile is not always a fresh empty one (the gate then keeps the ordinary startup);
  // the benchmark's fresh profiles exercise the hand-off on every Overseer sample.
  if(first.eligible)check('fresh first launch shows Overseer first surface before real home, then hands off with nothing left behind',first.shown>0&&first.homeReady>first.shown&&first.handoff>=first.homeReady&&first.timeout===null&&first.present===false,first);
  else check('a first launch outside the fresh gate keeps the ordinary startup (no first surface)',first.shown===null&&first.present===false,first);
  const chrome=await cdp.evalWorkbench(`(()=>{const visible=s=>{const e=document.querySelector(s),r=e?.getBoundingClientRect();return!!r&&r.width>1&&r.height>1&&getComputedStyle(e).display!=='none';};return{welcome:visible('.gettingStartedContainer'),tabs:visible('.tabs-and-actions-container'),breadcrumbs:visible('.breadcrumbs-control'),activity:visible('.part.activitybar'),panel:visible('.part.panel')};})()`);
  check('generic startup chrome stays tucked away',Object.values(chrome).every(value=>value===false),chrome);
  await s.quit();s.launch(undefined,env);await reconnect();await home('second-run-home');
  const restored=await settled();check('a restored profile keeps the ordinary startup (no first surface)',restored.shown===null&&restored.present===false,restored);
  const priorDocument=await cdp.evalWorkbench('performance.timeOrigin');assert(Number.isFinite(priorDocument));
  await post('workbench.action.reloadWindow');await reconnect();
  const reloadedDocument=await cdp.waitFor(`Number.isFinite(performance.timeOrigin)&&performance.timeOrigin!==${JSON.stringify(priorDocument)}&&!!document.querySelector('.monaco-workbench .part.editor')&&performance.timeOrigin`,30000,'actual new workbench document after Reload Window');
  check('reload replaces the actual workbench document',Number.isFinite(reloadedDocument)&&reloadedDocument!==priorDocument);await home('reloaded-home');
  const existingWindows=await windows();assert.strictEqual(existingWindows.length,1,'one original workbench before New Window');
  const beforeTargets=await cdp.call('Target.getTargets'),oldIds=new Set(beforeTargets.targetInfos.filter(t=>t.type==='page'&&t.url.includes('workbench')).map(t=>t.targetId));
  await post('workbench.action.newWindow');
  const targets=await until(()=>cdp.call('Target.getTargets'),value=>value.targetInfos.filter(t=>t.type==='page'&&t.url.includes('workbench')&&!oldIds.has(t.targetId)).length===1,30000);
  const expected=targets.targetInfos.find(t=>t.type==='page'&&t.url.includes('workbench')&&!oldIds.has(t.targetId)).targetId;
  await reconnect();await bindObservedWorkbench(cdp,expected);assert.strictEqual(cdp.attachedWorkbenchTargetId,expected,'new-window home proof must address the actual new workbench target');
  const two=await until(windows,value=>value.length===2&&value.every(w=>w.owner),30000);
  const newWindow=two.find(win=>win.id!==existingWindows[0].id);assert(newWindow?.owner,'new native workbench has its own owner');
  await home('new-empty-window-home',{owner:newWindow.owner});
  assertSeparateMains(two,await nativeLists(s,two.map(w=>w.owner)));check('two empty workspaces have separate actual canonical main authority',true,two);
  await closeWindow(newWindow.owner);await until(windows,value=>value.length===1,15000);await reconnect();
  await s.quit();s.launch(undefined,env);await reconnect();await home('app-restart-home');
  const current=(await windows())[0];assert(current&&current.opacity===0);
  for(const theme of [{label:'Overseer Dark',kind:'vs-dark'},{label:'Overseer Light',kind:'vs'},{label:'Overseer',kind:'vs-dark'},{label:'Dark High Contrast',kind:'hc-black'}]){
   await cdp.command('Preferences: Color Theme');await cdp.type(theme.label);
   const point=await cdp.waitFor(`(()=>{const row=[...document.querySelectorAll('.quick-input-list .monaco-list-row')].find(r=>r.querySelector('.label-name')?.textContent.trim()===${JSON.stringify(theme.label)});if(!row)return null;const r=row.getBoundingClientRect();return r.width>0&&r.height>0?{x:r.x+r.width/2,y:r.y+r.height/2}:null;})()`,10000,'exact theme choice');await cdp.click(point.x,point.y);
   await cdp.waitFor(`document.querySelector('.monaco-workbench')?.classList.contains(${JSON.stringify(theme.kind)})`,10000,'actual theme class');
   for(const [size,width]of [['narrow',820],['wide',1440]]){
    await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.fromId(${current.id});if(!w||w.getOpacity()!==0)throw Error('Expected hidden fixture window');w.setBounds({width:${width},height:950});return w.getBounds();})()`);
    await cdp.waitFor(`innerWidth>=${width-50}&&innerWidth<=${width+10}`,10000,'actual viewport size');
    await home(theme.label.toLowerCase().replaceAll(' ','-')+'-'+size);
   }
  }
  // Selected editing state wins on restore: use the real native Audit, then normal home action.
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});await s.quit();s.enableHostProbe();s.launch(repo,env);await reconnect();await home('fresh-repository-home');
  const created=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "startup fixture\\n" > startup.txt'],title:'Startup Actor',prompt:''}),id=created.run.id;
  await until(()=>s.ctl('state').runs.find(r=>r.id===id)?.status,value=>value==='completed',20000);const ids=s.ctl('state').runs.map(r=>r.id).sort();await s.selectRun(id);await agent(id);
  await s.selectRun(id);await agent(id);await s.quit();s.launch(repo,env);await reconnect();await s.waitOnline(60000);await agent(id);
  check('restart restores exact selected Agent and selected sidebar',(await s.agentRows()).some(row=>row.selected&&row.label==='Startup Actor'));
  await cdp.command('Overseer: Open Overseer View');await home('home-after-selected-agent-restart');await agent(id);
  check('restart keeps the same private daemon and actors',s.ctl('hello').pid===hello.pid&&JSON.stringify(s.ctl('state').runs.map(r=>r.id).sort())===JSON.stringify(ids));
  check('all test windows stay hidden',(await windows()).every(w=>w.opacity===0));result.fixturePhasePassed=true;
 }finally{
  if(s.quiet)try{result.nativeWindows=await windows();}catch{}
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
  try{await s.quit();}finally{s.stopDaemon();s.writeLog();}
 }
 return result;
}
module.exports={run};if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
