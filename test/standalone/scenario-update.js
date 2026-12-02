// AC08 mechanics only: real private apps/daemon/idle lease; no signing identity or owner state.
// Run only in the coordinated native heavy lane. Actual Gatekeeper/notary/feed Verify stays open.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const shell=require('../../standalone/shell'),{startupMode}=require('./startup-support'),{privateEnvironment,terminalSettings}=require('./editor-support'),{countOwned,ownedProcesses}=require('./checked-processes');
async function run(){
 const build=fs.realpathSync(startupMode(process.env).build),built=shell.manifest(build),requestedVsix=process.env.OVERSEER_TEST_UI_VSIX;
 assert(build.startsWith('/private/tmp/standalone-')&&built.connection==='isolated'&&built.distribution==='development','explicit private development artifact only');
 assert(typeof requestedVsix==='string'&&path.isAbsolute(requestedVsix)&&shell.sha256(requestedVsix)===built.vsixSha256,'Explicit exact qualified OVERSEER_TEST_UI_VSIX required before any fixture copy; old defaults are not accepted');
 const {artifact:qualified,observedPayload,shared}=await require('./artifact-input').artifactInput(built,process.env);
 assert(fs.realpathSync(requestedVsix)===qualified.file&&built.overseerCommit===qualified.sourceCommit,'Native updater must wrap the exact successful journal artifact and qualified source, not a mutable package output');
 for(const key of ['NODE_OPTIONS','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','BASH_ENV','ENV'])assert(!process.env[key],'clear startup hooks');
 const os={PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};for(const key of ['TMPDIR','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(process.env[key])os[key]=process.env[key];
 const flags={OVERSEER_STANDALONE_TEST_BUILD:build,OVERSEER_STANDALONE_ROOT:build,OVERSEER_UI_FOREGROUND:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0'};
 const replace=env=>{for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,env);};
 replace({...os,...flags,HOME:'/var/empty',ZDOTDIR:'/var/empty',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'});
 const {Session,makeRepo,until}=require('../ui/harness'),quiet=require('../ui/quiet-launch'),s=new Session('standalone-update08');
 const env={...privateEnvironment(s,os),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1'};s.baseEnv=()=>({...env});replace({...env,...flags});
 const result={qualifiedArtifact:qualified,observedPayload,driverSource:{root:fs.realpathSync(path.join(__dirname,'../..')),inputs:shared.fingerprintFiles(path.join(__dirname,'../..'),['test/standalone/scenario-update.js','test/standalone/artifact-input.js','test/standalone/app-copy.js','test/standalone/startup-support.js','test/standalone/editor-support.js','test/standalone/checked-processes.js','test/ui/harness.js','test/ui/cdp.js','test/ui/quiet-launch.js','standalone/full-receipt.js'])},criterion:'STANDALONE-AC-08',source:built.overseerCommit,codeOssCommit:built.base.codeOssCommit,vsixSha256:built.vsixSha256,checks:[],fullVerify:false,limits:['Ad-hoc signed local fixture apps; Gatekeeper assessment is explicitly not exercised.','No signed HTTPS feed/download interruption or corrupt artifact journey in this driver.','Update host spawn/readiness failure and incompatible-schema rollback remain separate checks.']};
 const record=()=>fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,...(detail?{detail}: {})});s.note((passed?'PASS ':'FAIL ')+name,detail);assert(passed,name);};
 const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const originalLaunch=quiet.launchQuiet,privateRoot=path.join(s.root,'update-apps'),app=path.join(privateRoot,built.appName+'.app'),staged=path.join(privateRoot,'staged.app'),previous=path.join(privateRoot,'previous.app');
 const appRoot=target=>path.join(target,'Contents/Resources/app'),provenance=target=>JSON.parse(fs.readFileSync(path.join(appRoot(target),'overseer-native/release.json')));
 const codeFiles=['out/main.js','overseer-native/coordinator.mjs','overseer-native/early-activation.cjs','extensions/overseer-native-startup/package.json','extensions/overseer-native-startup/index.cjs','overseer-native/update.cjs','overseer-native/atomic-update.cjs','overseer-native/update-host.cjs','overseer-native/update-launch.cjs','extensions/overseer/src/extension.js',`extensions/overseer/bin/overseerd-${process.platform}-${process.arch}`];
 const codeDigests=Object.fromEntries(codeFiles.map(file=>[file,digest(path.join(appRoot(built.app),file))]));
 result.runtimeDigests=codeDigests;result.fixtureAmendments=['Only release.json version differs between copies','Private copies are re-signed ad-hoc; no trusted release signature is claimed'];
 let bodyError;const cleanupErrors=[];
 try{
  const updater=require(path.join(appRoot(built.app),'overseer-native/update.cjs'));
  const leaseModule=path.join(appRoot(built.app),'overseer-native/deploy-lease.cjs');
  fs.mkdirSync(privateRoot);for(const target of [app,staged])require('./app-copy').copyApp(built.app,target,env);
  for(const [target,version]of [[app,'0.1.0'],[staged,'0.2.0']]){
   const file=path.join(appRoot(target),'overseer-native/release.json'),release=provenance(target);release.version=version;fs.writeFileSync(file,JSON.stringify(release,null,2)+'\n');
   cp.execFileSync('/usr/bin/codesign',['--force','--deep','--sign','-',target],{env,stdio:'pipe'});
   check('fixture '+version+' retains every recorded packaged runtime input',codeFiles.every(name=>digest(path.join(appRoot(target),name))===codeDigests[name]));
  }
  const validate=(target,release)=>{assert(fs.realpathSync(target).startsWith(privateRoot+path.sep),'validation stays in exact marked fixture');return updater.validateApp(target,release,{assess:false});};
  const isRunning=async target=>ownedProcesses(s.root,env,target).length>0;
  const launch=async target=>{
   assert(fs.realpathSync(target)===app,'only canonical private target may launch');
   quiet.launchQuiet=options=>{assert(options.root===s.root);return originalLaunch({...options,code:path.join(target,'Contents/MacOS',built.appName)});};
   try{s.launch(undefined);}finally{quiet.launchQuiet=originalLaunch;}
   await s.connect();await s.editorView("!!window.__overseer&&window.__overseer.mode()==='composer'");
   const native=await s.quiet.main("({path:require('electron').app.getAppPath(),profile:require('electron').app.getPath('userData'),home:process.env.HOME})");
   assert(fs.realpathSync(native.path)===fs.realpathSync(appRoot(target))&&fs.realpathSync(native.profile)===fs.realpathSync(s.profile)&&native.home===env.HOME,'replacement must be actual private app/profile/home');
  };
  s.settings({...terminalSettings(s),'editor.fontSize':19,'overseer.sideBar.openOnStartup':true});s.install(requestedVsix);
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false}),canary=path.join(repo,'update-canary.txt');fs.writeFileSync(canary,'retained private worktree\n');
  await launch(app);const account=s.ctl('profile.create',{name:'Private updater account',harness:'claude'}),accountId=account.id||account.profile?.id;assert(typeof accountId==='string'&&accountId,'exact fixture account required');
  const userReady=async label=>{
   const home=await s.editorView("!!window.__overseer&&window.__overseer.mode()==='composer'");
   await home.waitFor(`window.__overseer.state().loaded===true&&window.__overseer.state().accounts.some(a=>a.id===${JSON.stringify(accountId)})&&(()=>{const r=document.querySelector('[data-chip="repo"]');return r&&r.textContent.trim()&&!/Loading/.test(r.textContent)&&!document.body.textContent.includes('An idle deployment is in progress')})()`,15000);
   await s.cdp.waitFor("document.querySelector('.part.sidebar')?.textContent.includes('Private updater account')",15000,'actual updater account row');
   check(label+' composer and accounts are populated without a stale lease error',true);
  };
  await userReady('initial');const hello=s.ctl('hello');assert(hello.socket===s.standalone.socket);const daemonPid=hello.pid;
  const plan={root:privateRoot,app,staged,previous,release:provenance(staged)};
  const options={socket:s.standalone.socket,leaseModule,launch,isRunning,validate};
  check('running app defers replacement with both artifacts intact',(await updater.install(plan,options)).status==='deferred'&&fs.existsSync(app)&&fs.existsSync(staged)&&!fs.existsSync(previous));
  await s.quit();
  const active=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sleep',args:['60'],title:'Private update lease fixture',prompt:''});
  await until(()=>s.ctl('state').runs.find(r=>r.id===active.run.id),run=>run?.status==='running',15000);
  await assert.rejects(()=>updater.install(plan,options),error=>error.code==='production_busy');
  check('real active-run lease refuses replacement without touching apps',fs.existsSync(staged)&&!fs.existsSync(previous)&&provenance(app).version==='0.1.0');
  s.ctl('run.interrupt',{run_id:active.run.id});await until(()=>s.ctl('state').runs.find(r=>r.id===active.run.id),run=>run&&!['queued','starting','running','waiting_for_user'].includes(run.status),15000);
  check('idle transaction installs and launches actual replacement',(await updater.install(plan,options)).status==='updated'&&provenance(app).version==='0.2.0'&&provenance(previous).version==='0.1.0');
  const retained=()=>s.ctl('hello').pid===daemonPid&&s.ctl('state').runs.some(r=>r.id===active.run.id)&&JSON.parse(fs.readFileSync(path.join(s.profile,'User/settings.json')))['editor.fontSize']===19&&fs.readFileSync(canary,'utf8')==='retained private worktree\n';
  check('replacement reconnects to same daemon with profile/run/worktree retained',retained());await userReady('replacement');await s.screenshot('replacement-running');
  await s.quit();
  check('compatible rollback launches prior actual application',(await updater.rollback({root:privateRoot,app,...options})).status==='rolled_back'&&provenance(app).version==='0.1.0');
  check('rollback reconnects without replacing daemon/profile/run/worktree',retained());await userReady('rollback');await s.screenshot('rollback-running');result.fixtureScopePassed=true;
 }catch(error){bodyError=error;result.failure={name:error.name,message:error.message};s.note('ERROR '+error.stack);record();}finally{
  quiet.launchQuiet=originalLaunch;
  try{if(s.quiet||s.cdp)await s.quit();}catch(error){cleanupErrors.push(error);}
  try{if(s.fixtureDaemon){for(const run of s.ctl('run.active',{}, {wait:false}))s.ctl('run.interrupt',{run_id:run.id},{wait:false});s.stopDaemon();}if(s.fixtureDaemon)await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);}catch(error){cleanupErrors.push(error);}
  try{await until(()=>countOwned(s.root,env),owned=>owned===0,10000);const owned=countOwned(s.root,env);result.checks.push({name:'private updater app/daemon/fixture processes stopped',passed:owned===0,detail:{owned}});if(owned)cleanupErrors.push(Error('Private updater processes remain'));}catch(error){cleanupErrors.push(error);}
  if(cleanupErrors.length)result.cleanupFailures=cleanupErrors.map(error=>({name:error.name,message:error.message}));s.writeLog();record();
 }
 if(cleanupErrors.length)throw new AggregateError([...(bodyError?[bodyError]:[]),...cleanupErrors],'Updater qualification or cleanup failed');if(bodyError)throw bodyError;return result;
}
module.exports={run};if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
