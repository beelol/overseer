// Bounded changed-product ownership/refusal diagnostic. Full scenario-windows stays unchanged.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
if(!process.env.OVERSEER_STANDALONE_TEST_BUILD)throw Error('Use a packaged isolated standalone test build.');
const {Session,makeRepo,latestVsix,until}=require('../ui/harness');
const shell=require('../../standalone/shell'),built=shell.manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD);
const {delay}=require('../ui/cdp');
const {assertBindings,assertRetainedBindings}=require('./ownership-evidence');
const net=require('net');
(async()=>{
 const s=new Session('standalone-ownership'),result={source:built.overseerCommit,root:s.root,checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,passed:!!ok,detail});assert.ok(ok,name);s.note('PASS '+name,detail);};
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});
  s.settings({'overseer.agent.openIn':'audit','window.restoreWindows':'all','overseer.sideBar.openOnStartup':true,'workbench.editor.showTabs':'multiple','files.hotExit':'onExitAndWindowClose'});
  const launchEnv={OVERSEER_TEST_CAPTURE_RENDERER_ERRORS:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'};
  s.install(latestVsix());s.launch(repo,launchEnv);let cdp=await s.connect();
  check('application shared storage is inside the private profile',fs.existsSync(path.join(s.profile,'shared-data/sharedStorage/state.vscdb')));
  await cdp.webview('!!window.__overseer && !!document.querySelector(".view-composer")',60000);
  // Use the same actual command-message entrance as the official native-windows scenario.
  // OS-inactive auxiliary windows cannot be driven reliably through main-window palette focus.
  const command=async(name,args)=>{const home=await s.editorView("document.body.dataset.gridOnly === ''");return home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);};
  const a=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "alpha\n" > a.txt'],title:'Portrait Alpha',prompt:''});
  const b=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "beta\n" > b.txt'],title:'Portrait Beta',prompt:''});
  await until(()=>s.ctl('state').runs.filter(r=>[a.run.id,b.run.id].includes(r.id)).every(r=>r.status==='completed'),Boolean,20000);
  await s.selectRun(a.run.id);
  const file=path.join(a.workspace.path,'a.txt');
  const quickReady=`Boolean(document.querySelector('.quick-input-widget input')?.value === ${JSON.stringify(file)} && [...document.querySelectorAll('.quick-input-list .monaco-list-row')].some(row=>row.textContent.includes('a.txt')))`;
  await command('workbench.action.quickOpen',file);
  await cdp.waitFor(quickReady,20000);
  await command('workbench.action.acceptSelectedQuickOpenItem');
  await cdp.waitFor('document.querySelector(".monaco-editor .view-lines")?.textContent.includes("alpha")',20000);
  const point=await cdp.evalWorkbench('(()=>{const e=document.querySelector(".monaco-editor textarea");const r=e.getBoundingClientRect();return{x:r.x+5,y:r.y+5};})()');
  await cdp.click(point.x,point.y);await cdp.key('a',{meta:true});await cdp.type('unsaved portrait buffer');
  await s.selectRun(a.run.id);
  const windows=()=>s.quiet.main('require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,title:w.getTitle(),bounds:w.getBounds(),opacity:w.getOpacity()}))');
  await command('overseer.windows.detachAgent',a.run.id);
  check('first Agent is a separate native window', (await until(windows,w=>w.length===2,15000)).length===2);
  await s.selectRun(b.run.id);await command('overseer.windows.detachAgent',b.run.id);
  check('a second Agent does not replace the first', (await until(windows,w=>w.length===3,15000)).length===3);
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
  const restored=await until(windows,w=>w.length===5,30000);
  check('restart restores five shells for ownership diagnosis',restored.length===5,restored);
  const expected=['agent:'+a.run.id,'agent:'+b.run.id,'grid','overseer'];
  const descriptor=JSON.parse(fs.readFileSync(await s.quiet.main('process.env.OVERSEER_NATIVE_BRIDGE'),'utf8'));
  // This authenticated local bridge is the actual product bridge in THIS marked fixture.
  // Descriptor/token never enter notes, evidence, messages or the daemon connection.
  const native=(method,owner)=>new Promise((resolve,reject)=>{
   const socket=net.createConnection(descriptor.socket);let text='',done=false;
   const finish=(error,value)=>{if(done)return;done=true;socket.destroy();error?reject(error):resolve(value);};
   socket.setEncoding('utf8');socket.setTimeout(5000,()=>finish(Error('Private native bridge timeout')));
   socket.on('error',finish);socket.on('connect',()=>socket.write(JSON.stringify({method,owner,token:descriptor.token})+'\n'));
   socket.on('data',chunk=>{text+=chunk;if(text.length>65536)return finish(Error('Oversized native response'));if(!text.includes('\n'))return;try{const reply=JSON.parse(text.slice(0,text.indexOf('\n')));finish(reply.error?Error(reply.error):null,reply.result);}catch(error){finish(error);}});
   socket.on('end',()=>{if(!done)finish(Error('Private native bridge closed'));});
  });
  const surfaces=()=>s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().map(async w=>({id:w.id,surfaces:await Promise.all(w.webContents.mainFrame.framesInSubtree.filter(f=>/vscode-webview/.test(f.url||'')).map(async f=>{try{return await f.executeJavaScript(\`(()=>{const d=document.body?.dataset;return d?{owner:d.standaloneOwner,role:d.nativePresentation==='1'&&d.runId?'agent:'+d.runId:d.gridOnly==='1'?'grid':d.gridOnly===''?'overseer':null}:null;})()\`);}catch{return null;}}))})))`);
  const binding=await until(async()=>{
   const observed=await surfaces(),owner=observed.flatMap(w=>w.surfaces).find(x=>x?.owner&&x.role)?.owner;
   return owner?{owner,observed,bound:await native('list',owner)}:null;
  },value=>{try{assertBindings(value,expected);return true;}catch{return false;}},30000);
  // Persist bounded actual owner/role markers even when the following strict assertion fails.
  const captured=binding&&{owner:binding.owner,observedCount:binding.observed.length,observed:binding.observed.slice(0,9).map(win=>({id:win.id,surfaceCount:win.surfaces.length,surfaces:win.surfaces.slice(0,16)})),bound:binding.bound};
  fs.writeFileSync(path.join(s.evidence,'restored-native-ownership.json'),JSON.stringify(captured,null,2)+'\n');
  assertBindings(binding,expected);
  check('all restored roles have exact actual workspace owner and native window IDs',true,{owner:binding.owner,roles:binding.bound.map(w=>({id:w.id,role:w.role}))});
  const savedRoles=()=>JSON.parse(cp.execFileSync('python3',['-c',`import pathlib,sqlite3,json,sys
out=[]
for p in pathlib.Path(sys.argv[1]).glob('User/workspaceStorage/*/state.vscdb'):
 c=sqlite3.connect('file:'+str(p)+'?mode=ro',uri=True)
 row=c.execute("select value from ItemTable where key='beelol.overseer'").fetchone()
 c.close()
 if row:
  data=json.loads(row[0]);roles=data.get('overseer.standalone.windows',[])
  if roles:out.append(sorted(roles))
print(json.dumps(out))`,s.profile],{encoding:'utf8'}));
  const before=savedRoles();assert(before.some(roles=>JSON.stringify(roles)===JSON.stringify([...expected].sort())),'actual saved role record must precede Reset');
  const extensionLog=()=>{const logs=path.join(s.profile,'logs'),files=fs.readdirSync(logs,{recursive:true}).filter(file=>file.endsWith('/beelol.overseer/Overseer.log')).map(file=>path.join(logs,file)).sort((x,y)=>fs.statSync(y).mtimeMs-fs.statSync(x).mtimeMs);return files.length?fs.readFileSync(files[0],'utf8'):'';};
  const offset=extensionLog().length;
  await command('overseer.windows.reset');
  const outcome=await until(async()=>({windows:await windows(),log:extensionLog().slice(offset)}),value=>value.windows.length===1||value.log.includes('exclusive document focus'),20000);
  check('Reset explicitly refuses retained duplicate authority',outcome.windows.length===5&&outcome.log.includes('exclusive document focus'),{count:outcome.windows.length,exclusiveRefusal:outcome.log.includes('exclusive document focus')});
  const refusalFocus=await s.quiet.main('globalThis.__overseerNativeFocus?.settled');
  fs.writeFileSync(path.join(s.evidence,'reset-refusal-focus.json'),JSON.stringify(refusalFocus,null,2)+'\n');
  check('refusal captures actual duplicate document/native focus',refusalFocus?.available===false&&refusalFocus.documents?.filter(doc=>doc.focused).length>1&&refusalFocus.nativeDocuments?.length===5);
  check('refused Reset retains all actual saved roles',JSON.stringify(savedRoles())===JSON.stringify(before));
  const after={owner:binding.owner,observed:await surfaces(),bound:await native('list',binding.owner)};
  assertRetainedBindings(binding,after,expected);check('refused Reset retains all owned role/native identities',true,after.bound.map(w=>({id:w.id,role:w.role})));
  // Reveal the ACTUAL existing dirty editor via the normal Quick Open commands, after refusal.
  // No CLI launch can open an unpatched window. Commands enter the actual owned conversation;
  // this diagnostic does not claim keyboard/global-focus qualification or alter document focus.
  await command('workbench.action.quickOpen',file);
  const quick=await until(()=>s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().map(async w=>w.webContents.executeJavaScript(${JSON.stringify(quickReady)})))`),items=>items.some(Boolean),20000);
  assert(quick.some(Boolean),'normal Quick Open must show the exact fixture path/result before accepting');
  await command('workbench.action.acceptSelectedQuickOpenItem');
  const dirty=await until(()=>s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().map(async w=>({id:w.id,retained:await w.webContents.executeJavaScript('Boolean(document.querySelector(".monaco-editor .view-lines")?.textContent.includes("unsaved portrait buffer"))')})))`),items=>items.some(item=>item.retained),20000);
  check('refused Reset retains the actual dirty editor without changing disk',dirty.some(item=>item.retained)&&fs.readFileSync(file,'utf8')==='alpha\n',dirty);
  check('diagnostic window actions do not create or fork a run',JSON.stringify(s.ctl('state').runs.map(r=>r.id))===JSON.stringify(ids));

 }finally{
  const startupTrace=path.join(s.profile,'overseer-native-startup.jsonl');
  if(fs.existsSync(startupTrace))fs.copyFileSync(startupTrace,path.join(s.evidence,'native-startup-trace.jsonl'));
  let nativeState={available:false};
  if(s.quiet)try{nativeState=(await s.quiet.main('({sharedDataArguments:process.argv.filter(x=>x.startsWith("--shared-data-dir=")),windows:require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,title:w.getTitle(),url:w.webContents.getURL(),loading:w.webContents.isLoading(),visible:w.isVisible(),opacity:w.getOpacity()}))})'))??{available:false};}catch{}
  fs.writeFileSync(path.join(s.evidence,'native-startup.json'),JSON.stringify(nativeState,null,2)+'\n');
  let focus={available:false};if(s.quiet)try{focus=await s.quiet.main('globalThis.__overseerNativeFocus?.settled')??focus;}catch{}
  fs.writeFileSync(path.join(s.evidence,'native-document-focus.json'),JSON.stringify(focus,null,2)+'\n');
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
  try{await s.quit();}catch{}s.stopDaemon();s.writeLog();
 }
})().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
