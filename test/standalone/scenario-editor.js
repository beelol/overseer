// AC03: actual Code OSS editor/Git/task/debug/YAML/Trust, with guarded fresh private Sessions.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const shell=require('../../standalone/shell'),{editorMode,verifyLanguageArtifact,terminalSettings,installLanguage}=require('./editor-support');
const {createFieldBudget,typeEditorField,inspectFindCounter,inspectCodeInput,selectFixtureRepository,typeScmMessage,fixtureGitReady,inspectScmInput,inspectScmResource}=require('./editor-fields');
const {captureEditorFailure}=require('./editor-failure');
const {createHistoryBudget,undoToOriginal,redoRecorded}=require('./editor-history');
const {installObserver}=require('./observer-install');
const {finishPhase,retirePrograms}=require('./editor-lifecycle');
const {primaryOrigins}=require('./startup-support'),{visiblePrimary}=require('./shell-support'),{countOwned}=require('./checked-processes');
const sha=text=>crypto.createHash('sha256').update(text).digest('hex');
function replaceEnvironment(values){for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,values);}
async function strictUntil(poll,get,ok=Boolean,ms=30000,step){
 const value=await poll(get,ok,ms,step);if(!ok(value)){const error=Error('required native editor observation did not satisfy its predicate before the deadline');error.code='EDITOR_OBSERVATION_TIMEOUT';throw error;}return value;
}
async function requireRetiredDaemon(poll,child){
 if(!child)return;assert.ok(Number.isSafeInteger(child.pid)&&child.pid>1,'retained private daemon child identity is required');
 await strictUntil(poll,()=>child.exitCode!==null&&child.exitCode!==undefined||child.signalCode!==null&&child.signalCode!==undefined,Boolean,10000);
}
async function run({official=false,phase='all'}={}){
 assert(['all','editor','trust'].includes(phase)&&(official||phase==='all'),'only the explicit official reference supports focused phases');
 for(const key of ['NODE_OPTIONS','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','BASH_ENV','ENV'])assert(!process.env[key],'controlled driver entry must clear inherited startup/IPC hooks before Node/harness use');
 const reference=official?await require('./editor-reference').referenceInput(process.env):null;
 const mode=official?{...reference,languageVsix:process.env.OVERSEER_EDITOR03_LANGUAGE_VSIX}:editorMode(process.env),language=verifyLanguageArtifact(mode.languageVsix);let build=official?null:path.resolve(mode.build);
 if(!official){assert(build.startsWith('/private/tmp/standalone-')||build.startsWith('/tmp/standalone-'),'native editor artifact must be a private candidate before importing/launching');
 const canonical=fs.realpathSync(build);assert(canonical===build.replace(/^\/tmp\//,'/private/tmp/'),'candidate ancestors cannot redirect outside their literal private root');build=canonical;
 // Preserve the verified input before replacing inherited environment flags.
 mode.vsix=(await require('./artifact-input').artifactInput(shell.manifest(build),process.env)).artifact.file;}
 // Before harness imports (including Git discovery), remove inherited IPC/credentials/shell hooks.
 const os={PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};for(const key of ['TMPDIR','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(typeof process.env[key]==='string')os[key]=process.env[key];
 const flags={...(official?{OVERSEER_CODE:mode.code}:{OVERSEER_STANDALONE_TEST_BUILD:build,OVERSEER_STANDALONE_ROOT:build}),OVERSEER_UI_FOREGROUND:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0',OVERSEER_EDITOR03_LANGUAGE_VSIX:language.file};
 replaceEnvironment({...os,...flags,HOME:'/var/empty',ZDOTDIR:'/var/empty',XDG_CONFIG_HOME:'/var/empty',XDG_CACHE_HOME:'/var/empty',XDG_DATA_HOME:'/var/empty',BASH_ENV:'',ENV:'',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'});
 const built=official?mode.built:shell.manifest(build);if(!official){assert(built.connection==='isolated'&&built.distribution==='development','editor journey refuses daily/shared/release mode');
 assert(path.resolve(built.app)===path.join(build,'Overseer Dev.app')&&fs.realpathSync(built.app)===built.app,'artifact app cannot redirect to another application');}
 const {Session,makeRepo,latestVsix,until:poll}=require('../ui/harness');
 const until=(...args)=>strictUntil(poll,...args);
 const result={criterion:'STANDALONE-AC-03',requestedPhase:phase,client:official?'official-vscode':'standalone',...(reference?{editor:reference.editor}:{}),source:built.overseerCommit,vsixSha256:built.vsixSha256,language:{id:language.id,version:language.version,license:language.license,sha256:language.sha256,source:language.source},checks:[],phases:[],fullVerify:false};
 const driverRoot=path.resolve(__dirname,'../..');result.driverInputs=['test/standalone/scenario-editor.js','test/standalone/editor-reference.js','test/standalone/editor-support.js','test/standalone/observer-install.js','test/standalone/editor-fields.js','test/standalone/editor-history.js','test/standalone/editor-lifecycle.js','test/standalone/editor-failure.js','test/standalone/checked-processes.js','test/ui/harness.js','test/ui/cdp.js','test/ui/quiet-launch.js','fixtures/native-editor-proof/extension.js','fixtures/native-editor-proof/package.json'].map(file=>({path:file,sha256:sha(fs.readFileSync(path.join(driverRoot,file)))}));
 const check=(name,ok,detail)=>{result.checks.push({name,passed:!!ok,detail});assert.ok(ok,name);};
 const sessions=[],diagnosticAuthorities=new WeakMap();
 const start=name=>{
  const s=new Session(official?name.replace('standalone-','official-'):name,{temporarySecrets:official});sessions.push(s);
  const env={...require('./permission-support').permissionEnvironment(s,os),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1',OVERSEER_EDITOR03_FIXTURE:s.root,OVERSEER_EDITOR03_DRIVER_PID:String(process.pid)};
  s.baseEnv=()=>({...env}); // MUST precede every daemon/app/CLI and Git repository operation.
  replaceEnvironment({...env,...flags});return{s,env};
 };
 const recordFailure=(s,stage,error)=>{
  const describe=value=>({name:String(value?.name||'Error').slice(0,100),message:String(value?.message||value).slice(0,1500),causes:Array.isArray(value?.errors)?value.errors.slice(0,8).map(item=>({name:String(item?.name||'Error').slice(0,100),message:String(item?.message||item).slice(0,1500)})):[]});
  (result.failures||=[]).push({phase:s.name,stage,...describe(error)});
  fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 };
 async function stop(s,env){
  const errors=[];
  try{await retirePrograms(s,env,until);}catch(error){errors.push(error);}
  try{await s.quit();}catch(error){errors.push(error);}
  try{s.stopDaemon();}catch(error){errors.push(error);}
  try{s.writeLog();}catch(error){errors.push(error);}
  try{
   await requireRetiredDaemon(poll,s.fixtureDaemon);
   await until(()=>countOwned(s.root,env),count=>count===0,10000);
   assert.strictEqual(countOwned(s.root,env),0,'checked fixture process inventory must be empty');
   if(!errors.length)check('checked private fixture runtime stopped',true,{phase:s.name});
  }catch(error){errors.push(error);}
  if(errors.length)throw new AggregateError(errors,'private editor cleanup failed');
 }
 async function cleanupWithDiagnostics(s,env,bodyError){
  const errors=[];
  if(bodyError)try{
   const evidence=await captureEditorFailure({s,cdp:s.cdp,built,authority:diagnosticAuthorities.get(s)});
   fs.writeFileSync(path.join(s.evidence,'editor-failure.json'),JSON.stringify(evidence,null,2)+'\n');
   (result.failureDiagnostics||=[]).push({phase:s.name,readOnly:true,qualification:false,captured:evidence.captured,path:'editor-failure.json',refusal:evidence.refusal});
  }catch(error){errors.push(error);}
  try{await stop(s,env);}catch(error){errors.push(error);}
  if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'editor diagnostics and cleanup failed');
 }
 function readProof(s){
  const file=path.join(s.root,'editor-proof.json');let stat;try{stat=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
  assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=65536,'only bounded regular private proof may be read');return JSON.parse(fs.readFileSync(file,'utf8'));
 }
 let executionError;
 try{
  if(phase!=='trust'){
  const {s,env}=start('standalone-editor03');let bodyError;
  try{
   const repo=makeRepo(path.join(s.root,'repo'),{dirty:false}),file=path.join(repo,'edit.txt');
   const original='alpha one\nalpha two',edited='beta one\nbeta two',multi='beta one!\nbeta two!',replaced='gamma one!\ngamma two!';
   fs.writeFileSync(file,original);fs.writeFileSync(path.join(repo,'debug.js'),"const value = 7;\nconsole.log('native debug proof', value);\n");
   fs.writeFileSync(path.join(repo,'config.yaml'),'nativeQualifiedFlag: wrong\n');
   fs.writeFileSync(path.join(repo,'schema.json'),JSON.stringify({type:'object',properties:{nativeQualifiedFlag:{type:'boolean'},nativeSecondaryKey:{type:'integer',default:9}},required:['nativeQualifiedFlag'],additionalProperties:false},null,2));
   fs.writeFileSync(path.join(repo,'empty-debug.env'),'');
   fs.writeFileSync(path.join(repo,'task-probe.zsh'),'printf \'%s\\n\' "HOME=$HOME" "ZDOTDIR=$ZDOTDIR" "RCS=$options[rcs]" > task-boundary.txt\nprintf \'native task complete\\n\' > task-result.txt\n');
   fs.mkdirSync(path.join(repo,'.vscode'),{recursive:true});
   fs.writeFileSync(path.join(repo,'.vscode/tasks.json'),JSON.stringify({version:'2.0.0',tasks:[{label:'Native Editor Task',type:'process',command:'/bin/zsh',args:['-f','${workspaceFolder}/task-probe.zsh'],options:{cwd:'${workspaceFolder}',env:{HOME:env.HOME,ZDOTDIR:env.ZDOTDIR,BASH_ENV:'',ENV:''}},problemMatcher:[],presentation:{reveal:'always',panel:'dedicated'}}]},null,2));
   fs.writeFileSync(path.join(repo,'.vscode/launch.json'),JSON.stringify({version:'0.2.0',configurations:[{name:'Native Editor Debug',type:'node',request:'launch',program:'${workspaceFolder}/debug.js',runtimeExecutable:process.execPath,cwd:'${workspaceFolder}',console:'internalConsole',stopOnEntry:false,envFile:'${workspaceFolder}/empty-debug.env',env:{HOME:env.HOME,ZDOTDIR:env.ZDOTDIR,BASH_ENV:'',ENV:''}}]},null,2));
   const git=(...args)=>cp.execFileSync('/usr/bin/git',args,{cwd:repo,env,encoding:'utf8',timeout:5000}).trim();
   git('add','.');git('commit','-q','-m','native editor fixtures');
   const settings={...terminalSettings(s,{official}),'terminal.integrated.cwd':repo,'terminal.integrated.suggest.enabled':false,'overseer.agent.openIn':'audit','overseer.sideBar.openOnStartup':true,'workbench.editor.showTabs':'multiple','workbench.editor.enablePreview':false,'files.insertFinalNewline':false,'git.useEditorAsCommitInput':false,'redhat.telemetry.enabled':false,'yaml.schemaStore.enable':false,'yaml.kubernetesCRDStore.enable':false,'yaml.extension.recommendations':false,'yaml.schemas':{[path.join(repo,'schema.json')]:['config.yaml']}};
   s.settings(settings);s.install(mode.vsix||latestVsix());if(official)result.installedRuntimeBindings=require('./editor-reference').bindInstalled(s,reference.artifact);const installed=installLanguage(s,built,language.file,{official});check('exact pinned MIT OpenVSX extension is installed only in the private fixture',installed.installed&&installed.pin.sha256===language.sha256,{id:language.id,version:language.version,codeVersion:installed.codeVersion});
   const observerInstalled=await installObserver(s,built,{official});check('real private CLI registers the exact read-only observer',observerInstalled.profileRegistered,observerInstalled);
   const rcMarker=path.join(s.root,'private-rc-was-read');
   for(const directory of [env.HOME,env.ZDOTDIR])for(const name of ['.zshenv','.zprofile','.zshrc','.zlogin'])fs.writeFileSync(path.join(directory,name),'print -r -- PRIVATE_RC_WAS_READ >> '+JSON.stringify(rcMarker)+'\n');
   s.launch(repo,env);const cdp=await s.connect();
   await s.waitOnline(); // the reference daemon is started by actual extension activation
   const hello=s.ctl('hello');check('exact private daemon is authoritative before editor work',(official||hello.pid===s.fixtureDaemon.pid)&&hello.instance===(official?env.OVERSEER_INSTANCE:shell.INSTANCE)&&path.resolve(hello.data_dir)===path.resolve(s.home)&&path.resolve(hello.socket)===path.resolve(env.OVERSEER_SOCKET));
   const actualEnv=await s.quiet.main('({home:process.env.HOME,zdotdir:process.env.ZDOTDIR,config:process.env.XDG_CONFIG_HOME,cache:process.env.XDG_CACHE_HOME,ipc:!!process.env.VSCODE_IPC_HOOK_CLI,nodeHook:!!process.env.NODE_OPTIONS,shellHook:!!process.env.BASH_ENV||!!process.env.ENV})');
   check('actual app receives the private home/config and cleared hooks',actualEnv.home===env.HOME&&actualEnv.zdotdir===env.ZDOTDIR&&actualEnv.config===env.XDG_CONFIG_HOME&&actualEnv.cache===env.XDG_CACHE_HOME&&!actualEnv.ipc&&!actualEnv.nodeHook&&!actualEnv.shellHook,{privateHome:true,clearedHooks:true});
   const outer=()=>cdp.evalWorkbench(`Array.from(document.querySelectorAll('iframe.webview'),f=>{const r=f.getBoundingClientRect(),c=getComputedStyle(f);return{src:f.src,visible:r.width>1&&r.height>1&&c.display!=='none'&&c.visibility!=='hidden'};})`);
   const primary=async(timeout=30000)=>{const deadline=Date.now()+timeout;const origins=await until(async()=>primaryOrigins(await outer(),false),values=>values.length>0,timeout);return cdp.webview(`document.body.dataset.gridOnly===''&&document.body.dataset.ready==='1'&&${JSON.stringify(origins)}.includes(location.origin)`,Math.max(1,deadline-Date.now()));};
   const post=async(command,args,timeout=30000)=>{const center=await primary(timeout);await center.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(command)},args:${JSON.stringify(args)}})`);};
   let requestedGitRoots;
   const snapshot=async(predicate=()=>true,timeout=30000)=>{const deadline=Date.now()+timeout;return until(async()=>{
    const previous=readProof(s);await post('overseer.nativeEditor.snapshot',requestedGitRoots?{gitRoots:requestedGitRoots}:undefined,Math.max(1,deadline-Date.now()));
    return until(()=>readProof(s),value=>value&&(value.observerPid!==previous?.observerPid||value.seq>(previous?.seq||0)),Math.max(1,deadline-Date.now()));
   },predicate,timeout);};
   const point=selector=>cdp.waitFor(`(()=>{const nodes=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.display!=='none'&&c.visibility!=='hidden';});if(nodes.length!==1)return null;const r=nodes[0].getBoundingClientRect();return{x:r.x+Math.min(3,r.width/2),y:r.y+Math.min(3,r.height/2)};})()`,20000,'one actual visible control '+selector);
   const click=async selector=>{const p=await point(selector);await cdp.click(p.x,p.y);};
   const clickText=async(selector,text)=>{const p=await cdp.waitFor(`(()=>{const nodes=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0);if(nodes.length!==1)return null;const r=nodes[0].getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2};})()`,20000,'one rendered choice '+text);await cdp.click(p.x,p.y);};
   let activeEditorName;
   const focusCode=async(name=activeEditorName)=>{
    assert(['edit.txt','config.yaml','debug.js'].includes(name),'only an exact owned editor can receive code focus');const deadline=Date.now()+20000,remaining=()=>{const left=deadline-Date.now();assert(left>0,'actual owned code focus exceeded20s');return left;};
    const expected=require('url').pathToFileURL(path.join(repo,name)).href,owned=value=>value.observerPid===observerReady.observerPid&&value.activeFile===name&&value.activeUri===expected;
    await snapshot(owned,remaining());await post('workbench.action.focusActiveEditorGroup',undefined,remaining());
    await cdp.waitFor('('+inspectCodeInput.toString()+')()',remaining(),'actual focused owned Monaco native or legacy input');
    await snapshot(owned,remaining());remaining();
   };
   const open=async name=>{
    await cdp.focusWorkbench();await cdp.key('p',{meta:true});await cdp.type(path.join(repo,name));
    await cdp.waitFor(`document.querySelector('.quick-input-widget input')?.value===${JSON.stringify(path.join(repo,name))}&&[...document.querySelectorAll('.quick-input-list .monaco-list-row')].some(row=>row.textContent.includes(${JSON.stringify(name)}))`,30000,'exact fixture file result');await cdp.key('Enter');
    await cdp.waitFor(`document.title.includes(${JSON.stringify(name)})&&!!document.querySelector('.editor-group-container.active .monaco-editor .view-lines')`,30000,'actual native editor');await focusCode(name);activeEditorName=name;
   };
   const model=async(name,text)=>snapshot(value=>value.activeFile===name&&value.docs.some(doc=>doc.file===name&&doc.sha256===sha(text)));
   const disk=async(text,timeout=30000)=>until(()=>fs.readFileSync(file,'utf8'),value=>value===text,timeout);
   const observerReady=await snapshot(value=>value.trusted===true&&Number.isInteger(value.observerPid)&&value.observerPid>1);check('actual fixture observer activates before any companion Program launch',true,{seq:observerReady.seq,observerPid:observerReady.observerPid});const diagnosticOwner=await(await primary()).eval('document.body.dataset.standaloneOwner');diagnosticAuthorities.set(s,require('./editor-reference').diagnosticIdentity(diagnosticOwner,observerReady.observerPid,official));
   const windows=await s.quiet.main('require("electron").BrowserWindow.getAllWindows().map(w=>({id:w.id,opacity:w.getOpacity()}))');assert(windows.length===1&&windows[0].opacity===0);
   await s.quiet.main(`require('electron').BrowserWindow.fromId(${windows[0].id}).setBounds({width:1920,height:1080})`);
   await post(official?'workbench.view.explorer':'overseer.standalone.editorTools');
   const created=s.ctl('task.create',{repo,harness:'generic',program:'/bin/zsh',args:['-f','-c','i=0; while [ $i -lt 600 ]; do i=$((i+1)); printf "revision %s\\n" "$i" > agent.txt; /bin/sleep 1; done'],title:'Editor companion',prompt:''});
   s.editorPrograms=[created.workspace.path];assert(created.workspace.path.startsWith(s.root+path.sep)&&fs.realpathSync(created.workspace.path)===created.workspace.path);requestedGitRoots=[repo,created.workspace.path].map(file=>require('url').pathToFileURL(file).href);
   const id=created.run.id;await until(()=>s.ctl('state').runs.find(run=>run.id===id)?.status,value=>value==='running',30000);await s.selectRun(id);
   const agent=await s.agentView(id,{view:'audit'}),agentFile=path.join(created.workspace.path,'agent.txt');assert(fs.realpathSync(created.workspace.path).startsWith(s.root+path.sep));const early=await until(()=>fs.existsSync(agentFile)?fs.readFileSync(agentFile,'utf8'):null,Boolean,20000);
   await post('workbench.action.newGroupRight');await cdp.waitFor(`document.querySelectorAll('.editor-group-container').length>=3`,20000,'normal empty editor group beside Overseer');
   await open('edit.txt');const initialEditor=await model('edit.txt',original);check('actual editing workspace is trusted',initialEditor.trusted===true);await cdp.key('a',{meta:true});await cdp.type(edited);await cdp.key('s',{meta:true});await disk(edited);check('mature editor edits and saves actual bytes',true,{sha256:sha(edited)});
   const historyBudget=createHistoryBudget(),historyRead=async(predicate,timeout)=>{
    const value=await snapshot(value=>{const doc=value.docs.find(doc=>doc.file==='edit.txt');return value.activeFile==='edit.txt'&&doc&&predicate({sha:doc.sha256});},timeout),doc=value.docs.find(doc=>doc.file==='edit.txt');
    return{file:value.activeFile,sha:doc.sha256,seq:value.seq,observerPid:value.observerPid};
   },historyPress=direction=>cdp.key('z',{meta:true,shift:direction==='redo'});
   const undoHistory=await undoToOriginal({file:'edit.txt',originalSha:sha(original),editedSha:sha(edited),read:historyRead,press:historyPress,budget:historyBudget});
   await cdp.key('s',{meta:true});await disk(original,historyBudget.remaining());historyBudget.remaining();check('native undo restores original model and disk',true,{events:undoHistory.states.length-1,modelHashes:undoHistory.states.map(value=>value.sha)});
   await redoRecorded({history:undoHistory,read:historyRead,press:historyPress,budget:historyBudget});await cdp.key('s',{meta:true});await disk(edited,historyBudget.remaining());historyBudget.remaining();check('native redo restores edited model and disk through exact reverse states',true,{events:undoHistory.states.length-1});
   await cdp.key('a',{meta:true});await post('editor.action.insertCursorAtEndOfEachLineSelected');await snapshot(value=>value.activeFile==='edit.txt'&&value.activeSelectionCount===2);await cdp.type('!');await cdp.key('s',{meta:true});await disk(multi);check('two real editor cursors change both lines',true);await cdp.key('Escape');
   const findBudget=createFieldBudget();await post('editor.action.startFindReplaceAction');await typeEditorField(cdp,'find','beta',{budget:findBudget});await cdp.waitFor(`(()=>{const counter=(${inspectFindCounter.toString()})();return counter?.text.includes('2');})()`,findBudget.remaining(),'two actual rendered find matches');await snapshot(value=>value.activeFile==='edit.txt'&&value.docs.some(doc=>doc.file==='edit.txt'&&doc.sha256===sha(multi)),findBudget.remaining());findBudget.remaining();check('Find has two actual rendered matches without modifying the edited model',fs.readFileSync(file,'utf8')===multi);
   await typeEditorField(cdp,'replace','gamma');await click('.editor-group-container.active .find-widget [aria-label^="Replace All"]');await cdp.key('Escape');await cdp.key('s',{meta:true});await disk(replaced);check('native find/replace changes both real matches',true);
   await cdp.command('Search: Find in Files');await typeEditorField(cdp,'search','gamma');await cdp.key('Enter');await cdp.waitFor(`document.querySelector('.part.sidebar')?.textContent.includes('edit.txt')&&document.querySelector('.part.sidebar')?.textContent.includes('gamma')`,30000,'real workspace search results');check('workspace search renders the edited file and matches',true);await s.screenshot('workspace-search');
   await open('edit.txt');await cdp.command('View: Split Editor Right');await snapshot(value=>new Set(value.editors.filter(editor=>editor.file==='edit.txt').map(editor=>editor.column)).size===2);check('real Code OSS split shows the same file in two groups',true);await s.screenshot('split-real-editors');
   const gitUi=async(command,expected,afterIndex)=>{
    assert(created.workspace.path.startsWith(s.root+path.sep)&&fs.realpathSync(created.workspace.path)===created.workspace.path,'companion repository must remain in this exact private fixture');
    const deadline=Date.now()+30000,budget={remaining(){const left=deadline-Date.now();assert(left>0,'actual Git UI operation exceeded shared30s');return left;}};
    await post('workbench.view.scm',undefined,budget.remaining());await cdp.waitFor('('+inspectScmInput.toString()+')('+JSON.stringify(requestedGitRoots[0])+',"ready")',budget.remaining(),'actual main repository Source Control view ready');
    const beforeRefresh=await snapshot(value=>value.observerPid===observerReady.observerPid&&value.git?.configured&&!value.git.refusal,budget.remaining());
    const gate={command,before:{hostFocused:beforeRefresh.hostFocused,git:beforeRefresh.git}};(result.gitRefreshes||=[]).push(gate);
    await post('git.refresh',undefined,budget.remaining());await selectFixtureRepository(cdp,path.basename(repo),path.basename(created.workspace.path),budget);
    const afterRefresh=await snapshot(value=>value.observerPid===observerReady.observerPid&&fixtureGitReady(value.git,command),budget.remaining());gate.after={hostFocused:afterRefresh.hostFocused,git:afterRefresh.git};
    await cdp.waitFor('('+inspectScmResource.toString()+')()',budget.remaining(),'actual unique owned edit.txt Source Control resource');
    await post(command,undefined,budget.remaining());await selectFixtureRepository(cdp,path.basename(repo),path.basename(created.workspace.path),budget);
    await until(()=>git('diff','--cached','--name-only'),value=>value===expected,budget.remaining());budget.remaining();
    if(afterIndex)await afterIndex(budget);
   };
   await gitUi('git.stageAll','edit.txt',async budget=>{
    check('native Git stage changes the actual fixture index',true);
    await snapshot(value=>value.observerPid===observerReady.observerPid&&fixtureGitReady(value.git,'git.unstageAll'),budget.remaining());
    const row=await cdp.waitFor(`(${inspectScmResource.toString()})(true)`,budget.remaining(),'staged edit.txt in Source Control');
    budget.remaining();await cdp.click(row.x,row.y);
   });
   await cdp.waitFor(`(()=>{
    const group=document.querySelector('.editor-group-container.active');
    const tab=group?.querySelector('.tab.active');
    const editor=group?.querySelector('.monaco-diff-editor'),rect=editor?.getBoundingClientRect();
    return tab?.textContent.includes('edit.txt (Index)')&&rect?.width>1&&rect.height>1&&editor.textContent.includes('alpha')&&editor.textContent.includes('gamma');
   })()`,30000,'actual staged Git diff from HEAD to index');
   check('native Git diff renders original and modified text',true);await s.screenshot('git-staged-diff');
   await gitUi('git.unstageAll','');check('native unstage preserves actual working bytes',fs.readFileSync(file,'utf8')===replaced);
   await gitUi('git.stageAll','edit.txt');await typeScmMessage(cdp,require('url').pathToFileURL(repo).href,'native editor qualification');await cdp.key('Enter',{meta:true});await until(()=>git('log','-1','--format=%s'),value=>value==='native editor qualification',30000);check('native Git commit uses the actual index and UI message',git('status','--porcelain')==='');
   await post('workbench.action.terminal.new');const beforeTerminal=await snapshot();
   const terminalCommand='printf \'%s\\n\' "HOME=$HOME" "ZDOTDIR=$ZDOTDIR" "RCS=$options[rcs]" > terminal-default-boundary.txt\n';
   await post('workbench.action.terminal.sendSequence',{text:terminalCommand});
   const boundary=file=>Object.fromEntries(fs.readFileSync(path.join(repo,file),'utf8').trim().split('\n').map(line=>{const at=line.indexOf('=');return[line.slice(0,at),line.slice(at+1)];}));
   await until(()=>fs.existsSync(path.join(repo,'terminal-default-boundary.txt')),Boolean,20000);const terminalProof=boundary('terminal-default-boundary.txt');check('actual default native PTY uses private HOME and no RC startup',terminalProof.HOME===env.HOME&&terminalProof.ZDOTDIR===env.ZDOTDIR&&terminalProof.RCS==='off'&&!fs.existsSync(rcMarker),{privateHome:true,rcs:terminalProof.RCS});
   const taskBefore=beforeTerminal.tasks.length;await post('workbench.action.tasks.runTask','Native Editor Task');await until(()=>fs.existsSync(path.join(repo,'task-result.txt')),Boolean,30000);const task=await snapshot(value=>value.tasks.length>taskBefore&&value.tasks.slice(taskBefore).some(item=>item.name==='Native Editor Task'&&item.exitCode===0));
   const taskProof=boundary('task-boundary.txt');check('real terminal task exits zero with private no-RC environment',fs.readFileSync(path.join(repo,'task-result.txt'),'utf8')==='native task complete\n'&&taskProof.HOME===env.HOME&&taskProof.ZDOTDIR===env.ZDOTDIR&&taskProof.RCS==='off'&&!fs.existsSync(rcMarker),{events:task.tasks.slice(taskBefore),rcs:taskProof.RCS});await s.screenshot('terminal-task');await post('workbench.action.closePanel');
   await open('debug.js');await post('workbench.action.gotoLine');await cdp.waitFor(`!!document.querySelector('.quick-input-widget input')`,10000,'actual Go to Line');await cdp.key('a',{meta:true});await cdp.type(':2');await cdp.key('Enter');await post('editor.debug.action.toggleBreakpoint');const breakpoints=await snapshot(value=>value.breakpoints.some(item=>item.file==='debug.js'&&item.line===1&&item.enabled));check('actual editor breakpoint is set on the fixture source line',true,{breakpoints:breakpoints.breakpoints});
   const debugBefore=breakpoints.debug.length;await post('workbench.action.debug.start');const stopped=await snapshot(value=>value.debug.slice(debugBefore).some(item=>item.event==='stopped'&&item.reason==='breakpoint'));check('real bundled debugger stops on the actual breakpoint',true,{events:stopped.debug.slice(debugBefore)});await s.screenshot('debugger-breakpoint');await post('workbench.action.debug.continue');await snapshot(value=>value.debug.slice(debugBefore).some(item=>['exited','terminated'].includes(item.event)));await post('workbench.action.closePanel');
   await open('config.yaml');const diagnostics=await snapshot(value=>value.languageExtension?.active&&value.languageExtension.version===language.version&&value.diagnostics.some(item=>item.file==='config.yaml'&&/yaml/i.test(item.source||'')&&/boolean/i.test(item.message)));
   check('pinned OpenVSX language server reports actual schema diagnostics',true,{language:diagnostics.languageExtension,diagnostics:diagnostics.diagnostics});
   await post('workbench.actions.view.problems');await cdp.waitFor(`document.querySelector('.part.panel')?.textContent.includes('boolean')`,20000,'actual Problems diagnostic');await s.screenshot('language-diagnostic');await post('workbench.action.closePanel');await focusCode();await cdp.key('End',{meta:true});
   const completions=await snapshot(value=>value.activeFile==='config.yaml'&&value.completion.some(item=>item.label.startsWith('nativeSecondaryKey')));await post('editor.action.triggerSuggest');await clickText('.editor-group-container.active .suggest-widget .monaco-list-row .label-name','nativeSecondaryKey');await cdp.key('Enter');await cdp.key('s',{meta:true});await until(()=>fs.readFileSync(path.join(repo,'config.yaml'),'utf8'),text=>text.includes('nativeSecondaryKey:'),20000);check('real visible YAML suggestion is accepted and saved',completions.completion.some(item=>item.label.startsWith('nativeSecondaryKey')));await s.screenshot('language-completion');
   await focusCode();await cdp.key('a',{meta:true});await cdp.type('nativeQualifiedFlag: true\nnativeSecondaryKey: 9\n');await cdp.key('s',{meta:true});await snapshot(value=>value.activeFile==='config.yaml'&&!value.diagnostics.some(item=>item.file==='config.yaml'));check('actual schema diagnostic clears after a real editor correction',true);
   const center=await primary();check('mature editing stays beside actual native Agent Audit and separate Overseer',visiblePrimary(await outer(),agent.context.origin)&&visiblePrimary(await outer(),center.context.origin)&&await agent.eval(`document.body.dataset.nativePresentation==='1'&&document.body.dataset.runId===${JSON.stringify(id)}`));
   check('companion agent remains real and live during editor work',s.ctl('state').runs.find(run=>run.id===id)?.status==='running'&&fs.readFileSync(agentFile,'utf8')!==early);check('no private startup RC canary executed',!fs.existsSync(rcMarker));await s.screenshot('editor-language-and-overseer');s.ctl('run.interrupt',{run_id:id});await until(()=>s.ctl('state').runs.find(run=>run.id===id)?.status,value=>!['running','starting','queued'].includes(value),30000);
   result.phases.push({name:s.name,passed:true,actualPrivatePty:true,pinnedLanguageActivated:true});
  }catch(error){bodyError=error;}finally{await finishPhase(bodyError,()=>cleanupWithDiagnostics(s,env,bodyError),(stage,error)=>recordFailure(s,stage,error));}
  }
  if(phase!=='editor'){
  const {s:trust,env:trustEnv}=start('standalone-editor03-trust');let trustBodyError;
  try{
   trust.settings({...terminalSettings(trust,{official}),'security.workspace.trust.enabled':true,'security.workspace.trust.startupPrompt':'never','security.workspace.trust.emptyWindow':false,'security.workspace.trust.banner':'always'});trust.install(mode.vsix||latestVsix());trust.launch(undefined,{...trustEnv,OVERSEER_TEST_TRUST:'1'});const cdp=await trust.connect();
   await trust.waitOnline();
   if(official)await cdp.command('Workspaces: Manage Workspace Trust');
   else{
    const deadline=Date.now()+30000;
    const origins=await until(async()=>primaryOrigins(await cdp.evalWorkbench(`Array.from(document.querySelectorAll('iframe.webview'),f=>({src:f.src,visible:!!f.getClientRects().length}))`),false),values=>values.length>0,30000);
    const primary=await cdp.webview(`document.body.dataset.gridOnly===''&&document.body.dataset.ready==='1'&&${JSON.stringify(origins)}.includes(location.origin)`,Math.max(1,deadline-Date.now()));
    // Opening the trust page is setup; the disabled-command keyboard query below
    // remains real native input and still proves that launching is refused.
    await primary.eval(`window.overseerApi.postMessage({type:'command',command:'workbench.trust.manage'})`);
   }
   await cdp.waitFor(`/You are in Restricted Mode|You have not trusted|You do not trust/.test(document.body.innerText)`,20000,'actual Restricted Mode');check('workspace opened in actual Restricted Mode',true);await trust.screenshot('trust-editor');await cdp.key('w',{meta:true});
   const query='Overseer: Start an Agent with the Full Form',deadline=Date.now()+8000;await cdp.focusWorkbench();await cdp.key('p',{meta:true,shift:true});
   const field=await cdp.waitFor(`(() => {const e=document.querySelector('.quick-input-widget input');if(!e?.checkVisibility()||!e.value.startsWith('>'))return null;const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)===e?{x,y}:null;})()`,Math.max(1,deadline-Date.now()),'actual restricted command input');
   await cdp.click(field.x,field.y);await cdp.key('a',{meta:true});await cdp.type('>'+query);let stable='',since=Date.now();
   const qi=await until(async()=>{const value=await cdp.quickInputState(),key=JSON.stringify(value);if(key!==stable){stable=key;since=Date.now();}return{value,since};},item=>item.value?.value==='>'+query&&Date.now()-item.since>=500,Math.max(1,deadline-Date.now()));
   check('New Task is not offered or enabled in Restricted Mode',!qi.value.rows.some(row=>row.includes(query)),qi.value.rows);await cdp.key('Escape');const flow=await cdp.quickInputState();check('no task flow started',!flow||!/New agent/.test(flow.title));
   await cdp.command('Overseer: Talk to Overseer');
   const origins=primaryOrigins(await cdp.evalWorkbench(`Array.from(document.querySelectorAll('iframe.webview'),f=>({src:f.src,visible:!!f.getClientRects().length}))`),false),home=await cdp.webview(`document.body.dataset.gridOnly===''&&${JSON.stringify(origins)}.includes(location.origin)`,30000);
   await home.eval(`window.overseerApi.postMessage({type:'command',command:'workbench.view.extension.overseer'})`);
   await cdp.waitFor(`document.body.innerText.includes('Launching agents requires a trusted workspace')`,20000,'actual view trust refusal');check('view explains that launching requires trust',true);check('no task or harness launched',trust.ctl('state').tasks.length===0);await trust.screenshot('restricted-no-launch');result.phases.push({name:trust.name,passed:true});
  }catch(error){trustBodyError=error;}finally{await finishPhase(trustBodyError,()=>cleanupWithDiagnostics(trust,trustEnv,trustBodyError),(stage,error)=>recordFailure(trust,stage,error));}
  }
  result.fixturePhasePassed=true;
 }catch(error){executionError=error;}finally{
  const errors=executionError?[executionError]:[];
  for(const s of sessions){
   try{s.writeLog();}catch(error){errors.push(error);}
   try{fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');}catch(error){errors.push(error);}
  }
  if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'editor journey and final evidence reporting failed');
 }
 return result;
}
function describeError(error,depth=0){return String(error?.stack||error?.message||error)+(depth<3&&Array.isArray(error?.errors)?error.errors.slice(0,8).map(item=>'\nCAUSE: '+describeError(item,depth+1)).join(''):'');}
module.exports={run,strictUntil,requireRetiredDaemon,describeError};if(require.main===module)run().catch(error=>{console.error(describeError(error));process.exitCode=1;});
