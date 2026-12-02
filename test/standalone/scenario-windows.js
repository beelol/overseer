// Current standalone three-role workflow. Actual native windows/editor inputs, fixtures only.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
if(!process.env.OVERSEER_STANDALONE_TEST_BUILD)throw Error('Use a packaged isolated standalone test build.');
const {Session,makeRepo,until}=require('../ui/harness');
const shell=require('../../standalone/shell'),built=shell.manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD);
const {privateEnvironment,terminalSettings}=require('./editor-support'),{countOwned}=require('./checked-processes');
const {delay}=require('../ui/cdp');
(async()=>{
 const {artifact,observedPayload}=await require('./artifact-input').artifactInput(built,process.env);
 assert(built.connection==='isolated'&&built.distribution==='development','native windows require an explicit isolated development app');
 const s=new Session('standalone-windows'),env={...privateEnvironment(s,{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}),VSCODE_CLI:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'},result={source:built.overseerCommit,driverSha256:shell.sha256(__filename),nativeFocusSha256:shell.sha256(path.join(__dirname,'../ui/native-window-focus.js')),vsixSha256:built.vsixSha256,artifact,observedPayload,root:s.root,checks:[],fullVerify:false,limits:['Hidden fixture windows only; physical displays, native accessibility and Mac restart remain separate.']};
 s.baseEnv=()=>({...env});
 const flags={OVERSEER_STANDALONE_TEST_BUILD:process.env.OVERSEER_STANDALONE_TEST_BUILD,OVERSEER_UI_FOREGROUND:'0'};
 for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,env,flags);
 let bodyError;const cleanupErrors=[];
 const check=(name,ok,detail)=>{result.checks.push({name,passed:!!ok,detail});assert.ok(ok,name);s.note('PASS '+name,detail);};
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});
  s.settings({...terminalSettings(s),'overseer.agent.openIn':'audit','window.restoreWindows':'all','overseer.sideBar.openOnStartup':true,'workbench.editor.showTabs':'multiple','files.hotExit':'onExitAndWindowClose'});
  const launchEnv={OVERSEER_TEST_CAPTURE_RENDERER_ERRORS:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'};
  s.install(artifact.file);s.launch(repo,launchEnv);let cdp=await s.connect();
  check('application shared storage is inside the private profile',fs.existsSync(path.join(s.profile,'shared-data/sharedStorage/state.vscdb')));
  const primary=await cdp.webview('!!window.__overseer && !!document.querySelector(".view-composer")',60000);
  const owner=await primary.eval('document.body.dataset.standaloneOwner');assert(/^[a-f0-9]{24}$/.test(owner));
  const roles=async()=> (await require('./startup-support').nativeLists(s,[owner]))[owner];
  // Use the same actual command-message entrance as the official native-windows scenario.
  // OS-inactive auxiliary windows cannot be driven reliably through main-window palette focus.
  const command=async(name,args)=>{const home=await s.editorView("document.body.dataset.gridOnly === ''");await home.waitFor("window.__overseer.state().loaded === true",25000);return home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);};
  const a=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "alpha\n" > a.txt'],title:'Portrait Alpha',prompt:''});
  const b=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "beta\n" > b.txt'],title:'Portrait Beta',prompt:''});
  await until(()=>s.ctl('state').runs.filter(r=>[a.run.id,b.run.id].includes(r.id)).every(r=>r.status==='completed'),Boolean,20000);
  await s.selectRun(a.run.id);
  const cli=path.join(built.app,'Contents/Resources/app/bin/overseer');
  const file=path.join(a.workspace.path,'a.txt');
  cp.execFileSync(cli,['--user-data-dir',s.profile,'--shared-data-dir',path.join(s.profile,'shared-data'),'--extensions-dir',s.extensions,'--use-inmemory-secretstorage','--reuse-window',file],{env});
  await cdp.waitFor('document.querySelector(".monaco-editor .view-lines")?.textContent.includes("alpha")',20000);
  const point=await cdp.evalWorkbench('(()=>{const e=document.querySelector(".monaco-editor textarea");const r=e.getBoundingClientRect();return{x:r.x+5,y:r.y+5};})()');
  await cdp.click(point.x,point.y);await cdp.key('a',{meta:true});await cdp.type('unsaved portrait buffer');
  await s.selectRun(a.run.id);
  const windows=()=>s.quiet.main('require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,title:w.getTitle(),bounds:w.getBounds(),opacity:w.getOpacity()}))');
  await command('overseer.windows.detachAgent',a.run.id);
  const first=await until(roles,w=>w.length===2&&w.some(x=>x.role==='agent:'+a.run.id),15000);
  check('first Agent is a separately bound exact-actor native window',first.length===2&&first.some(w=>w.role==='agent:'+a.run.id),first);
  await s.selectRun(b.run.id);await command('overseer.windows.detachAgent',b.run.id);
  const second=await until(roles,w=>w.length===3&&w.some(x=>x.role==='agent:'+a.run.id)&&w.some(x=>x.role==='agent:'+b.run.id),15000);
  check('a second Agent does not replace the first exact actor',second.length===3&&second.some(w=>w.role==='agent:'+a.run.id)&&second.some(w=>w.role==='agent:'+b.run.id),second);
  const actors=w=>w.some(x=>/Portrait Alpha/.test(x.title))&&w.some(x=>/Portrait Beta/.test(x.title));
  await command('overseer.windows.detachGrid');
  const withGrid=await until(windows,w=>w.length===4&&actors(w)&&w.some(x=>/Agent grid/.test(x.title)),20000);
  check('detaching the real grid retains both named Agent windows',withGrid.length===4&&actors(withGrid)&&withGrid.some(w=>/Agent grid/.test(w.title)),withGrid);
  await command('overseer.windows.detachOverseer');
  const detached=await until(windows,w=>w.length===5&&actors(w)&&w.some(x=>/Agent grid/.test(x.title)),20000);
  check('conversation grid and two named Agents stay independent',detached.length===5&&actors(detached)&&detached.some(w=>/Agent grid/.test(w.title)),detached);
  const nativeAgents=await cdp.webviews("document.body.dataset.nativePresentation === '1'");
  const agentIds=await Promise.all(nativeAgents.map(frame=>frame.eval('document.body.dataset.runId')));
  check('both real native Agent documents retain their own actor',agentIds.length===2&&agentIds.includes(a.run.id)&&agentIds.includes(b.run.id),agentIds);
  check('every test window remains invisible',detached.every(w=>w.opacity===0),detached.map(w=>({id:w.id,opacity:w.opacity})));
  const ids=s.ctl('state').runs.map(r=>r.id);
  await s.screenshot('main-with-detached-roles');
  for(const win of detached){const png=await s.quiet.main(`require('electron').BrowserWindow.fromId(${win.id}).capturePage().then(image=>image.toPNG().toString('base64'))`);if(!png)throw Error('Native window evidence could not be captured');fs.writeFileSync(path.join(s.evidence,`native-${win.id}.png`),Buffer.from(png,'base64'));}
  await s.quit();s.launch(repo,launchEnv);cdp=await s.connect();
  // DOM attachment precedes extension/native role registration on a real restart.
  await s.waitOnline();
  const expected=['main','overseer','grid','agent:'+a.run.id,'agent:'+b.run.id];
  const restored=await until(roles,w=>Array.isArray(w)&&w.length===5&&expected.every(role=>w.some(win=>win.role===role)),30000);
  check('process restart restores every exact native role',restored.length===5&&expected.every(role=>restored.some(win=>win.role===role)),restored);
  await command('overseer.windows.reset');
  const reset=await until(windows,w=>w.length===1,20000);
  check('Reset reunifies all native shells',reset.length===1,reset);
  const tabs=await cdp.evalWorkbench('[...document.querySelectorAll(".tab")].map(t=>t.getAttribute("aria-label")||"")');
  check('Reset retains both Agents and the real dirty editor',tabs.some(t=>t.includes('Portrait Alpha'))&&tabs.some(t=>t.includes('Portrait Beta'))&&tabs.some(t=>t.includes('a.txt')),tabs);
  cp.execFileSync(cli,['--user-data-dir',s.profile,'--shared-data-dir',path.join(s.profile,'shared-data'),'--extensions-dir',s.extensions,'--use-inmemory-secretstorage','--reuse-window',file],{env});
  await cdp.waitFor('document.querySelector(".monaco-editor .view-lines")?.textContent.includes("unsaved portrait buffer")',20000);
  check('dirty buffer survived detach restart and Reset without saving over disk',fs.readFileSync(file,'utf8')==='alpha\n');
  check('window actions did not create or fork a run',JSON.stringify(s.ctl('state').runs.map(r=>r.id))===JSON.stringify(ids));
  result.fixtureScopePassed=true;
 }catch(error){bodyError=error;result.failure={name:error.name,message:error.message};try{await s.screenshot('failure');}catch(capture){result.failureCaptureError=capture.message;}
  if(s.quiet)try{
   result.nativeNotifications=await s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().map(async w=>({id:w.id,title:w.getTitle(),notifications:await w.webContents.executeJavaScript("[...document.querySelectorAll('.notification-list-item')].map(n=>n.textContent)")})))`);
   const captures=await s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().map(async w=>({id:w.id,png:(await w.capturePage()).toPNG().toString('base64')})))`);
   for(const capture of captures)if(capture.png)fs.writeFileSync(path.join(s.evidence,'failure-window-'+capture.id+'.png'),Buffer.from(capture.png,'base64'));
  }catch(capture){result.nativeFailureCaptureError=capture.message;}
 }finally{
  const startupTrace=path.join(s.profile,'overseer-native-startup.jsonl');
  if(fs.existsSync(startupTrace))fs.copyFileSync(startupTrace,path.join(s.evidence,'native-startup-trace.jsonl'));
  let nativeState={available:false};
  if(s.quiet)try{nativeState=(await s.quiet.main('({sharedDataArguments:process.argv.filter(x=>x.startsWith("--shared-data-dir=")),windows:require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,title:w.getTitle(),url:w.webContents.getURL(),loading:w.webContents.isLoading(),visible:w.isVisible(),opacity:w.getOpacity()}))})'))??{available:false};}catch{}
  fs.writeFileSync(path.join(s.evidence,'native-startup.json'),JSON.stringify(nativeState,null,2)+'\n');
  let focus={available:false};if(s.quiet)try{focus=await s.quiet.main('globalThis.__overseerNativeFocus?.settled')??focus;}catch{}
  fs.writeFileSync(path.join(s.evidence,'native-document-focus.json'),JSON.stringify(focus,null,2)+'\n');
  try{await s.quit();}catch(error){cleanupErrors.push(error);}
  try{if(s.fixtureDaemon){s.stopDaemon();await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);}}catch(error){cleanupErrors.push(error);}
  try{await until(()=>countOwned(s.root,env),count=>count===0,10000);check('private native window processes stopped',countOwned(s.root,env)===0);}catch(error){cleanupErrors.push(error);}
  if(cleanupErrors.length)result.cleanupFailures=cleanupErrors.map(error=>({name:error.name,message:error.message}));
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');s.writeLog();
 }
 if(cleanupErrors.length)throw new AggregateError([...(bodyError?[bodyError]:[]),...cleanupErrors],'Native window workflow or cleanup failed');if(bodyError)throw bodyError;
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
