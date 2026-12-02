// PERF opt-in (never run by scripts/test-all): STANDALONE-AC-10 startup median/p95 and idle memory of the
// packaged Overseer standalone app against the same-pin stock editor, under the 20% regression rule.
//
// Both apps start through the one strict hidden launcher (test/ui/quiet-launch.js) with the private
// benchmark environment (benchmark-support.js), alternately, each sample in a fresh marked /tmp/ovs-ui-*
// fixture. Startup is launch request to the exact instant the app's first usable surface is up, read
// from the workbench's own performance marks (no detection polling is counted): stock's is the
// workbench's code/didStartWorkbench mark (with the editor, status bar and side/activity bar then
// checked visible); Overseer's is the same mark or, if later, the instant Overseer's own first surface
// was painted (the overseer-first-surface patchset's mark, else real home's overseer/homeReady mark).
// The real home must then pass scenario-startup's assertHome and the first surface must have handed
// off and left; the instant real home became ready and the driver-observed times stay as diagnostics.
// Idle memory
// is the summed RSS of the app's whole process tree (and anything else the fixture owns, such as
// Overseer's detached daemon) after OVERSEER_BENCH_IDLE_MS of idling.
//
// Inputs: OVERSEER_STANDALONE_TEST_BUILD (isolated development build root), and the stock editor as
// OVERSEER_BENCH_STOCK_APP (an extracted .app) or OVERSEER_BENCH_STOCK_ARCHIVE (the pinned archive,
// checked against the build's archive digest and extracted into a private fixture). Optional:
// OVERSEER_BENCH_RUNS (7), OVERSEER_BENCH_WARMUP (1 discarded launch of each), OVERSEER_BENCH_IDLE_MS
// (20000), OVERSEER_BENCH_OWNER_EXCEPTION (a named owner decision: a regression is then reported as an
// exception, never a pass). Exit: 0 pass, 1 error/incomplete, 2 regression, 3 owner exception.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {Cdp,delay}=require('../ui/cdp');
const quiet=require('../ui/quiet-launch'),processes=require('../processes');
const shell=require('../../standalone/shell'),{standalonePaths}=require('../../extension/src/standalone');
const {environment,startupTiming,regressionVerdict,ownerException,quantiles}=require('./benchmark-support');
const {ownedProcesses,countOwned}=require('./checked-processes');
const {startupMode,primaryOrigins,assertHome}=require('./startup-support');
const {presentationDefaults,visiblePrimary}=require('./shell-support');

const NAME='standalone-benchmark10',READY_MS=120000,repo=path.resolve(__dirname,'../..');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const plist=file=>JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8'}));
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const load=()=>{const [one,five,fifteen]=os.loadavg();return{at:new Date().toISOString(),one,five,fifteen};};
function integer(value,fallback,min,max,label){
 const n=value===undefined||value===''?fallback:Number(value);
 if(!Number.isSafeInteger(n)||n<min||n>max)throw Error(`${label} must be an integer from ${min} to ${max}.`);return n;
}
// Settings both apps share; Overseer adds its own generated presentation defaults on top.
const COMMON={'telemetry.telemetryLevel':'off','update.mode':'none','extensions.autoUpdate':false,'extensions.autoCheckUpdates':false,'git.autofetch':false,
 'workbench.startupEditor':'none','workbench.tips.enabled':false,'security.workspace.trust.enabled':false,'window.restoreWindows':'none','window.dialogStyle':'custom','chat.disableAIFeatures':true};
const ARGS=profile=>['--remote-debugging-port=0','--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--new-window',
 `--user-data-dir=${profile}`,`--shared-data-dir=${path.join(profile,'shared-data')}`,`--extensions-dir=${path.join(path.dirname(profile),'extensions')}`,'--skip-welcome','--skip-release-notes','--use-inmemory-secretstorage'];

// ---------------------------------------------------------------- identities
function appIdentity(app){
 const info=plist(path.join(app,'Contents/Info.plist')),executable=path.join(app,'Contents/MacOS',info.CFBundleExecutable);
 const product=json(path.join(app,'Contents/Resources/app/product.json')),pkg=json(path.join(app,'Contents/Resources/app/package.json'));
 return{app,executable,bundleIdentifier:info.CFBundleIdentifier,bundleVersion:info.CFBundleShortVersionString,codeOssCommit:product.commit,productVersion:pkg.version,
  executableSha256:sha(executable),productJsonSha256:sha(path.join(app,'Contents/Resources/app/product.json'))};
}
function prepareStock(built,env,track){
 let app=env.OVERSEER_BENCH_STOCK_APP,archive=env.OVERSEER_BENCH_STOCK_ARCHIVE,root=null,archiveSha256=null;
 if(!!app===!!archive)throw Error('Supply exactly one same-pin stock editor: OVERSEER_BENCH_STOCK_APP or OVERSEER_BENCH_STOCK_ARCHIVE.');
 if(archive){
  assert(path.isAbsolute(archive)&&fs.statSync(archive).isFile(),'stock archive must be an absolute file');
  archiveSha256=shell.sha256(archive);
  assert.strictEqual(archiveSha256,built.base.archiveSha256,'stock archive must be the exact archive the Overseer build was made from');
  root=fs.realpathSync(fs.mkdtempSync(path.join('/tmp','ovs-ui-bench-stock-')));processes.markFolder(root);track(root);
  cp.execFileSync('/usr/bin/ditto',['-x','-k',archive,root],{stdio:'pipe'});
  const apps=fs.readdirSync(root).filter(name=>name.endsWith('.app'));assert.strictEqual(apps.length,1,'stock archive must hold exactly one app');
  app=path.join(root,apps[0]);
 }
 assert(path.isAbsolute(app)&&fs.statSync(app).isDirectory()&&app.endsWith('.app'),'stock editor must be an absolute .app bundle');
 app=fs.realpathSync(app);
 const identity={...appIdentity(app),source:archive?{archive,archiveSha256,extractedInto:root}:{suppliedApp:true}};
 assert.strictEqual(identity.codeOssCommit,built.base.codeOssCommit,'stock editor must be the same exact upstream Code OSS commit');
 assert.notStrictEqual(identity.bundleIdentifier,built.bundleIdentifier,'stock editor must not be an Overseer build');
 return{identity,root};
}

// ---------------------------------------------------------------- processes and memory
function inventory(){
 const r=cp.spawnSync('/bin/ps',['-Ao','pid=,ppid=,rss=,lstart=,command=','-ww'],{env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'},encoding:'utf8',timeout:5000,maxBuffer:64*1024*1024});
 assert(!r.error&&r.status===0&&!r.signal&&r.stdout.trim(),'checked process memory inventory failed');
 const rows=[];
 for(const line of r.stdout.split('\n')){const m=line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]+ \d{4})\s+(.*)$/);if(m)rows.push({pid:+m[1],ppid:+m[2],rssBytes:+m[3]*1024,start:Date.parse(m[4]),cmd:m[5]});}
 assert(rows.some(row=>row.pid===process.pid),'process memory inventory did not observe its own process');return rows;
}
function treePids(rows,root){const out=new Set([root]);for(let grew=true;grew;){grew=false;for(const row of rows)if(out.has(row.ppid)&&!out.has(row.pid)){out.add(row.pid);grew=true;}}return out;}
function role(row,mainPid){
 if(row.pid===mainPid)return'main';if(/\/overseerd(?:-[\w-]+)?\s+serve\b/.test(row.cmd))return'overseer-daemon';
 const type=row.cmd.match(/--type=([\w-]+)/)?.[1],sub=row.cmd.match(/--utility-sub-type=([\w.-]+)/)?.[1];return type?type+(sub?':'+sub:''):'other';
}
/** The app's whole process tree plus every process the fixture owns (Overseer's detached daemon). */
function appProcesses(root,env,mainPid){
 const rows=inventory(),pids=treePids(rows,mainPid);
 for(const owned of ownedProcesses(root,env))pids.add(owned.pid);
 return rows.filter(row=>pids.has(row.pid));
}
const identityKey=row=>row.pid+':'+row.start+':'+row.cmd;
function alive(tracked){const now=new Set(inventory().map(identityKey));return [...tracked.values()].filter(row=>now.has(identityKey(row)));}

// ---------------------------------------------------------------- ready signals
const OUTER=`Array.from(document.querySelectorAll('iframe.webview'),f=>{const r=f.getBoundingClientRect(),c=getComputedStyle(f);return{src:f.src,visible:r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'};})`;
/** scenario-startup's home proof: the actual visible, ready, owner-marked Overseer primary in its sidebar. */
const HOME_READY=`(()=>{const e=performance.getEntriesByName('overseer/homeReady')[0];return e?performance.timeOrigin+e.startTime:null;})()`;
async function overseerHome(cdp,deadline){
 let last;
 while(Date.now()<deadline){
  try{
   const origins=primaryOrigins(await cdp.evalWorkbench(OUTER),true);
   if(origins.length){
    const frame=await cdp.webview(`document.body.dataset.gridOnly === '' && document.body.dataset.ready === '1' && ${JSON.stringify(origins)}.includes(location.origin)`,Math.max(500,Math.min(3000,deadline-Date.now())));
    const state=await frame.eval(`({ready:document.body.dataset.ready==='1',owner:document.body.dataset.standaloneOwner,composer:(()=>{const e=document.querySelector('.view-composer'),r=e?.getBoundingClientRect();return!!r&&r.width>1&&r.height>1&&getComputedStyle(e).display!=='none'&&window.__overseer?.mode()==='composer';})()})`);
    const sidebar=await cdp.evalWorkbench(`(()=>{const e=document.querySelector('.part.sidebar'),r=e?.getBoundingClientRect();return{sidebarVisible:!!r&&r.width>1&&r.height>1,sidebarTitle:e?.querySelector('.composite.title .title-label')?.textContent||''};})()`);
    last={...state,...sidebar,homeVisible:state.composer&&visiblePrimary(await cdp.evalWorkbench(OUTER),frame.context.origin)};
    assertHome(last);last.homeReadyAt=await frame.eval(HOME_READY);return last;
   }
   last={origins};
  }catch(error){last=error.message;}
  await delay(25);
 }
 throw Error('Overseer home never became interactive: '+JSON.stringify(last));
}
const STOCK_READY=`(()=>{const v=s=>{const e=document.querySelector(s),r=e?.getBoundingClientRect();return!!r&&r.width>1&&r.height>1&&getComputedStyle(e).display!=='none';};
 const started=performance.getEntriesByName('code/didStartWorkbench').length>0;
 return document.readyState==='complete'&&started&&v('.monaco-workbench .part.editor')&&v('.monaco-workbench .part.statusbar')&&(v('.monaco-workbench .part.sidebar')||v('.monaco-workbench .part.activitybar'))?{workbenchStarted:true,sidebarTitle:document.querySelector('.part.sidebar .composite.title .title-label')?.textContent||''}:null;})()`;
// Exact instants (epoch milliseconds, the same clock as the driver's launch origin) from the workbench's own timeline.
const MARKS=`(()=>{const m=n=>{const e=performance.getEntriesByName(n)[0];return e?performance.timeOrigin+e.startTime:null;};return{timeOrigin:performance.timeOrigin,didStartWorkbench:m('code/didStartWorkbench'),didLoadWorkbenchMain:m('code/didLoadWorkbenchMain'),didLoadExtensions:m('code/didLoadExtensions'),
 firstSurface:m('overseer/firstSurface'),firstSurfaceHandoff:m('overseer/firstSurfaceHandoff'),firstSurfaceTimeout:m('overseer/firstSurfaceTimeout'),firstSurfacePresent:!!document.getElementById('overseer-first-surface')};})()`;
/** The exact ready instant: both apps need the started workbench; Overseer also its own first surface. */
function readyInstant(kind,marks,homeReadyAt){
 assert(Number.isFinite(marks.didStartWorkbench),'workbench started mark required');
 if(kind!=='overseer')return{readyAt:marks.didStartWorkbench,surface:'workbench'};
 if(Number.isFinite(marks.firstSurface)){
  assert(Number.isFinite(marks.firstSurfaceHandoff)&&!Number.isFinite(marks.firstSurfaceTimeout)&&marks.firstSurfaceHandoff>=marks.firstSurface,'Overseer first surface must hand off to the real home, not time out');
  assert(!marks.firstSurfacePresent,'Overseer first surface must leave once real home is up (no duplicate UI)');
  return{readyAt:Math.max(marks.didStartWorkbench,marks.firstSurface),surface:'first-surface'};
 }
 assert(Number.isFinite(homeReadyAt),'real home ready mark required');
 return{readyAt:Math.max(marks.didStartWorkbench,homeReadyAt),surface:'home'};
}

// ---------------------------------------------------------------- one launch
async function sample({kind,identity,settings,index,warmup,idleMs,shot,note,trackRoot,trackProcesses}){
 const root=fs.realpathSync(fs.mkdtempSync(path.join('/tmp','ovs-ui-bench-')));processes.markFolder(root);trackRoot(root);
 const profile=path.join(root,'profile');fs.mkdirSync(path.join(profile,'User'),{recursive:true});fs.mkdirSync(path.join(root,'extensions'));
 fs.writeFileSync(path.join(profile,'User/settings.json'),JSON.stringify(settings,null,1));
 const isolated=standalonePaths(path.join(profile,'User/globalStorage/beelol.overseer')),env=environment(root,process.env);
 const phases=[],phase=(event,detail={})=>phases.push({...detail,event,at:Date.now()});
 const tracked=new Map(),track=rows=>{for(const row of rows)tracked.set(identityKey(row),row);trackProcesses(tracked);};
 const row={kind,index,warmup,loadBefore:load()};let launched,cdp,mainPid,failure;
 const startedAt=Date.now();
 try{
  launched=quiet.launchQuiet({code:identity.executable,args:ARGS(profile),env,root,note:message=>note(kind+' '+index+': '+message),verifyHome:true,phase});
  await launched.ready;
  cdp=await Cdp.connect(profile);
  const deadline=startedAt+READY_MS;
  row.ready=kind==='overseer'?await overseerHome(cdp,deadline):await cdp.waitFor(STOCK_READY,Math.max(1000,deadline-Date.now()),'stock workbench interactive');
  const observedAt=Date.now();
  // The first surface fades out over a few frames after real home is ready; wait for it to leave.
  if(kind==='overseer')await cdp.waitFor(`!document.getElementById('overseer-first-surface')`,5000,'Overseer first surface handed off');
  const marks=await cdp.evalWorkbench(MARKS),exact=readyInstant(kind,marks,row.ready.homeReadyAt);
  const interactiveAt=Math.ceil(exact.readyAt);
  row.timing=startupTiming({startedAt,interactiveAt,phases:phases.slice()});
  row.startupMs=row.timing.historicalTotalMs;row.readySurface=exact.surface;row.observedStartupMs=observedAt-startedAt;
  if(kind==='overseer'&&Number.isFinite(row.ready.homeReadyAt))row.homeReadyMs=Math.ceil(row.ready.homeReadyAt)-startedAt;
  // The launcher already proved process.env.HOME at the initial pause. A main-process evaluation
  // made straight after resume can be dropped ("Promise was collected"), so the second, homedir()
  // check and the main PID are read once the workbench is up, with a short bounded retry.
  let home;for(let attempt=0;attempt<5&&!home;attempt++){home=await launched.main('({env:process.env.HOME,actual:require("os").homedir(),pid:process.pid})');if(!home)await delay(500);}
  assert(home?.env===env.HOME&&home?.actual===env.HOME,'benchmark app did not use its exact private fixture HOME');
  mainPid=home.pid;assert(Number.isSafeInteger(mainPid)&&mainPid>1,'actual app main PID required');
  row.workbench={...marks,startedToWorkbenchMs:marks.didStartWorkbench?Math.round(marks.didStartWorkbench-startedAt):null};
  track(appProcesses(root,env,mainPid));
  const windows=await launched.main('require("electron").BrowserWindow.getAllWindows().map(w=>({opacity:w.getOpacity(),visible:w.isVisible()}))');
  assert(Array.isArray(windows)&&windows.length>0&&windows.every(w=>w.opacity===0),'every benchmark window must stay hidden');row.windows=windows;
  if(shot)await cdp.screenshot(shot);
  if(!warmup){
   await delay(idleMs);
   const procs=appProcesses(root,env,mainPid);track(procs);
   assert(procs.some(p=>p.pid===mainPid),'app main process ended before its idle memory was read');
   // Idle memory is the open app's: a workbench window and its renderer must still be there.
   row.windowsAfterIdle=await launched.main('require("electron").BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).length');
   row.rendererAfterIdle=procs.some(p=>role(p,mainPid)==='renderer');
   assert(row.windowsAfterIdle===windows.length&&row.rendererAfterIdle,`${kind} sample ${index}: the workbench window or its renderer was gone before idle memory was read`);
   row.idleMs=idleMs;row.idleRssBytes=procs.reduce((sum,p)=>sum+p.rssBytes,0);
   row.processes=procs.map(p=>({pid:p.pid,ppid:p.ppid,role:role(p,mainPid),rssBytes:p.rssBytes}));
   assert(Number.isFinite(row.idleRssBytes)&&row.idleRssBytes>0,'idle memory measurement missing');
  }
 }catch(error){failure=error;}
 finally{
  // Without a main PID, fixture ownership still finds the app and (through its children) the daemon.
  try{track(appProcesses(root,env,mainPid||-1));}catch{}
  try{await Promise.race([launched?.quit(),delay(10000)]);}catch{}
  try{cdp?.close();}catch{}try{launched?.close();}catch{}
  for(const end=Date.now()+15000;alive(tracked).length&&Date.now()<end;)await delay(200);
  // Only processes proven under this marked fixture, then exact recorded identities (pid, start,
  // command) of the app tree such as Overseer's detached daemon. Never a bare stale PID.
  processes.reap([root]);processes.stop(alive(tracked));
  for(const end=Date.now()+5000;(countOwned(root,env)||alive(tracked).length)&&Date.now()<end;)await delay(100);
  const left=countOwned(root,env)+alive(tracked).length;
  row.cleanup={trackedProcesses:tracked.size,leftRunning:left};
  if(left&&!failure)failure=Error(`${kind} sample ${index} cleanup left ${left} process(es) running`);
  if(isolated.socketDir.startsWith(os.tmpdir())&&path.basename(isolated.socketDir).startsWith('standalone-shell12-'))fs.rmSync(isolated.socketDir,{recursive:true,force:true});
  if(!left)fs.rmSync(root,{recursive:true,force:true});
  row.loadAfter=load();
 }
 if(failure){failure.sample=row;throw failure;}
 return row;
}

// ---------------------------------------------------------------- the benchmark
async function run(options={}){
 const env=process.env;
 if(env.OVERSEER_UI_FOREGROUND==='1'||env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS==='1')throw Error('Benchmark requires hidden windows without native-focus adaptation.');
 const buildRoot=options.build||startupMode(env).build,built=shell.manifest(buildRoot);
 if(built.connection!=='isolated'||built.distribution==='release')throw Error('Benchmark requires an isolated development standalone build.');
 const runs=options.runs??integer(env.OVERSEER_BENCH_RUNS,7,1,30,'OVERSEER_BENCH_RUNS');
 const warmups=options.warmup??integer(env.OVERSEER_BENCH_WARMUP,1,0,3,'OVERSEER_BENCH_WARMUP');
 const idleMs=options.idleMs??integer(env.OVERSEER_BENCH_IDLE_MS,20000,1000,120000,'OVERSEER_BENCH_IDLE_MS');
 const exception=ownerException(options.ownerException??env.OVERSEER_BENCH_OWNER_EXCEPTION);
 const evidence=options.output||path.join(require('../ui/harness').uiEvidenceRoot(),NAME);
 fs.rmSync(evidence,{recursive:true,force:true});fs.mkdirSync(evidence,{recursive:true});
 const roots=new Set(),daemons=new Map(),notes=[];
 const reapAll=()=>{try{processes.reap([...roots]);processes.stop(alive(daemons));}catch{}};
 const onSignal=signal=>{console.log(`${signal}: stopping what the benchmark started`);reapAll();process.exit(130);};
 for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,onSignal);
 process.on('exit',reapAll);
 const head=(()=>{try{return{commit:cp.execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),dirty:!!cp.execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:repo,encoding:'utf8'}).trim()};}catch{return null;}})();
 const result={criterion:'STANDALONE-AC-10',clause:'startup median/p95 and idle memory against the same-pin stock editor; 20% regression or explicit owner exception',
  complete:false,verdict:'incomplete',driver:{script:'test/standalone/scenario-benchmark.js',...head},
  method:{runsPerApp:runs,warmupsPerApp:warmups,idleMs,order:'alternating; the app that goes first swaps each round',startupMetric:'startupTiming historicalTotalMs: launch request to the exact ready instant from the workbench performance timeline (detection polling not counted)',
   overseerReady:'later of code/didStartWorkbench and the painted Overseer first surface (overseer/firstSurface, else real home overseer/homeReady); then real home must pass assertHome and the first surface must hand off and leave',stockReady:'code/didStartWorkbench mark, with editor, status bar and side or activity bar then checked visible',
   memoryMetric:'summed RSS of the app main process tree plus every process its fixture owns, after the idle wait; shared pages count in each process',caches:'fresh private profiles; OS file caches are not cleared',launcher:'test/ui/quiet-launch.js strict hidden launch, benchmark-support environment'},
  machine:{platform:process.platform,release:os.release(),arch:process.arch,cpuModel:os.cpus()[0]?.model,cpus:os.cpus().length,totalMemoryBytes:os.totalmem(),loadStart:load(),loadEnd:null},
  overseer:{build:buildRoot,overseerCommit:built.overseerCommit,recipeCommit:built.recipeCommit,sourceDirty:built.sourceDirty,vsixSha256:built.vsixSha256,base:built.base,...appIdentity(fs.realpathSync(built.app))},
  stock:null,warmups:[],samples:{overseer:[],stock:[]},summary:null,notes};
 const save=()=>fs.writeFileSync(path.join(evidence,'result.json'),JSON.stringify(result,null,2)+'\n');save();
 let stockRoot,exitCode=1;
 try{
  const stock=prepareStock(built,env,root=>roots.add(root));stockRoot=stock.root;result.stock=stock.identity;
  assert.strictEqual(result.stock.productVersion,result.overseer.productVersion,'stock and Overseer must carry the same upstream release');save();
  const settings={overseer:{...COMMON,...presentationDefaults(built,buildRoot),'overseer.sideBar.openOnStartup':false},stock:{...COMMON}};
  const identities={overseer:result.overseer,stock:result.stock};
  const one=(kind,index,warmup)=>sample({kind,identity:identities[kind],settings:settings[kind],index,warmup,idleMs,
   shot:!warmup&&index===0?path.join(evidence,kind+'-first-interactive.png'):null,note:message=>notes.push(message),
   trackRoot:root=>roots.add(root),trackProcesses:map=>{for(const [key,row]of map)daemons.set(key,row);}});
  for(let i=0;i<warmups;i++)for(const kind of i%2?['overseer','stock']:['stock','overseer']){result.warmups.push(await one(kind,i,true));save();}
  for(let i=0;i<runs;i++)for(const kind of i%2?['overseer','stock']:['stock','overseer']){const row=await one(kind,i,false);result.samples[kind].push(row);save();console.log(`${kind} ${i+1}/${runs}: startup ${row.startupMs} ms, idle ${(row.idleRssBytes/1048576).toFixed(0)} MiB`);}
  const verdict=regressionVerdict({overseer:result.samples.overseer,stock:result.samples.stock,exception});
  const diag=kind=>{const values=result.samples[kind].map(r=>r.workbench.startedToWorkbenchMs);return values.every(v=>Number.isFinite(v)&&v>0)?quantiles(values,'workbench'):null;};
  const values=(kind,key)=>{const v=result.samples[kind].map(r=>r[key]);return v.every(x=>Number.isFinite(x)&&x>0)?quantiles(v,key):null;};
  result.summary={...verdict,diagnostics:{workbenchStartedMs:{overseer:diag('overseer'),stock:diag('stock')},idleRssP95Bytes:{overseer:verdict.overseer.idleRssBytes.p95,stock:verdict.stock.idleRssBytes.p95},
   overseerHomeReadyMs:values('overseer','homeReadyMs'),observedStartupMs:{overseer:values('overseer','observedStartupMs'),stock:values('stock','observedStartupMs')},
   overseerReadySurfaces:result.samples.overseer.map(r=>r.readySurface)}};
  result.verdict=verdict.verdict;result.complete=true;
  exitCode=verdict.verdict==='pass'?0:verdict.verdict==='regression'?2:3;
 }catch(error){
  result.failure={message:error.message,...(error.sample?{sample:error.sample}:{})};exitCode=1;
 }finally{
  reapAll();
  for(const root of roots)if(!processes.underRoots([root]).length)fs.rmSync(root,{recursive:true,force:true});
  const leftovers=[...roots].filter(root=>fs.existsSync(root)).length+alive(daemons).length;
  result.cleanup={fixtures:roots.size,stockExtraction:stockRoot||null,leftovers};
  if(leftovers){result.complete=false;result.verdict='incomplete';result.failure??={message:'cleanup left fixtures or processes behind'};exitCode=1;}
  result.machine.loadEnd=load();save();
  fs.writeFileSync(path.join(evidence,'summary.md'),summary(result));
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.off(signal,onSignal);
  process.off('exit',reapAll);
 }
 return{result,exitCode,evidence};
}

// ---------------------------------------------------------------- plain summary
function summary(r){
 const ms=v=>v==null?'-':Math.round(v)+' ms',mib=v=>v==null?'-':(v/1048576).toFixed(0)+' MiB',ratio=v=>v==null?'-':(v*100).toFixed(0)+'%';
 const lines=[`# ${r.criterion} performance benchmark`,'',`Verdict: **${r.verdict}**${r.summary?.ownerExceptionApplied?` (owner exception: ${r.summary.ownerException})`:''}`,''];
 if(r.failure)lines.push(`Failure: ${r.failure.message}`,'');
 lines.push(`Overseer: ${r.overseer.app} (source ${r.overseer.overseerCommit}, VSIX ${r.overseer.vsixSha256})`,`Stock: ${r.stock?.app||'-'} (${r.stock?.bundleIdentifier||'-'} ${r.stock?.productVersion||''})`,
  `Same pin: Code OSS ${r.overseer.base.codeOssCommit}, release ${r.overseer.base.release}`,
  `Driver: ${r.driver.commit||'unknown'}${r.driver.dirty?' (uncommitted changes)':''}; ${r.method.runsPerApp} runs per app after ${r.method.warmupsPerApp} warm-up each; idle wait ${r.method.idleMs} ms`,
  `Machine: ${r.machine.cpuModel}, ${r.machine.cpus} CPUs; load average ${r.machine.loadStart.one.toFixed(2)} at start, ${r.machine.loadEnd?.one.toFixed(2)??'-'} at end`,'');
 if(r.summary){
  lines.push('| Measure | Overseer | Stock | Overseer / stock | Within 120% |','|---|---|---|---|---|');
  for(const c of r.summary.comparisons)lines.push(`| ${c.metric} | ${/Bytes$/.test(c.metric)?mib(c.overseer):ms(c.overseer)} | ${/Bytes$/.test(c.metric)?mib(c.stock):ms(c.stock)} | ${ratio(c.ratio)} | ${c.exceeded?'no':'yes'} |`);
  const d=r.summary.diagnostics,w=d.workbenchStartedMs,h=d.overseerHomeReadyMs,o=d.observedStartupMs,stockMedian=r.summary.stock.startupMs.median,stockP95=r.summary.stock.startupMs.p95;
  lines.push('',`Diagnostic, launch to the workbench's own started mark (median): Overseer ${ms(w.overseer?.median)}, stock ${ms(w.stock?.median)}.`);
  if(h)lines.push(`Diagnostic, launch to the real home web view ready (overseer/homeReady): median ${ms(h.median)} (${ratio(h.median/stockMedian)} of stock), p95 ${ms(h.p95)} (${ratio(h.p95/stockP95)}).`);
  if(o?.overseer&&o?.stock)lines.push(`Diagnostic, driver-observed ready including detection polling (median): Overseer ${ms(o.overseer.median)}, stock ${ms(o.stock.median)}.`);
  if(d.overseerReadySurfaces)lines.push(`Overseer ready surface per run: ${d.overseerReadySurfaces.join(', ')}.`);
 }
 lines.push('','| App | Run | Startup | Home ready | Observed | Idle memory | Load (1 min) |','|---|---|---|---|---|---|---|');
 for(const kind of ['overseer','stock'])for(const s of r.samples[kind])lines.push(`| ${kind} | ${s.index+1} | ${ms(s.startupMs)} | ${ms(s.homeReadyMs)} | ${ms(s.observedStartupMs)} | ${mib(s.idleRssBytes)} | ${s.loadBefore.one.toFixed(2)} |`);
 lines.push('',`Cleanup: ${r.cleanup?.leftovers??'-'} fixtures or processes left behind.`,'');
 return lines.join('\n');
}

module.exports={run,summary};
if(require.main===module)run().then(({result,exitCode,evidence})=>{
 console.log(`Evidence: ${evidence}`);
 if(result.summary)for(const c of result.summary.comparisons)console.log(`${c.metric}: Overseer ${Math.round(c.overseer)} / stock ${Math.round(c.stock)} = ${(c.ratio*100).toFixed(0)}%${c.exceeded?' (over 120%)':''}`);
 if(result.failure)console.error('Benchmark failed: '+result.failure.message);
 if(exitCode===0)console.log('SCENARIO PASSED');else if(exitCode===2)console.error('A measured regression exceeds 20%; an explicit owner exception is required.');else if(exitCode===3)console.log('OWNER EXCEPTION: '+result.summary.ownerException+' (not a pass)');
 process.exitCode=exitCode;
},error=>{console.error(error.stack||error.message);process.exitCode=1;});
