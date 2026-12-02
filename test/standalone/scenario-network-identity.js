// AC06/07: fresh isolated startup, actual Open VSX search/install/activation, Chromium NetLog URLs and
// lifetime OS-level TCP/UDP destinations of every app, daemon and helper process (process-network.js).
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const shell=require('../../standalone/shell'),{startupMode}=require('./startup-support'),{privateEnvironment,terminalSettings}=require('./editor-support'),{countOwned,ownedProcesses}=require('./checked-processes'),network=require('./network-log'),processNetwork=require('./process-network');
async function run(){
 const build=fs.realpathSync(startupMode(process.env).build),built=shell.manifest(build);
 assert(build.startsWith('/private/tmp/standalone-')&&built.connection==='isolated'&&built.distribution==='development');
 const {artifact}=await require('./artifact-input').artifactInput(built,process.env);
 for(const key of ['NODE_OPTIONS','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','BASH_ENV','ENV'])assert(!process.env[key],'clear startup hooks');
 const os={PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};for(const key of ['TMPDIR','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(process.env[key])os[key]=process.env[key];
 const flags={OVERSEER_STANDALONE_TEST_BUILD:build,OVERSEER_STANDALONE_ROOT:build,OVERSEER_UI_FOREGROUND:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0'};
 const replace=env=>{for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,env);};
 replace({...os,...flags,HOME:'/var/empty',ZDOTDIR:'/var/empty',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'});
 const {Session,until}=require('../ui/harness'),quiet=require('../ui/quiet-launch'),s=new Session('standalone-network07');
 const env={...privateEnvironment(s,os),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1'};s.baseEnv=()=>({...env});replace({...env,...flags});
 const trace=path.join(s.root,'startup-netlog.json');
 const result={criteria:['STANDALONE-AC-06','STANDALONE-AC-07'],source:built.overseerCommit,codeOssCommit:built.base.codeOssCommit,vsixSha256:built.vsixSha256,checks:[],fullVerify:false,limits:['Chromium URLs come from its NetLog; every process (Chromium or not) is covered by the lifetime OS socket record, whose own limits are listed with it.','Profile settings are the harness defaults (telemetry off, update checks off); the shipped default policy is AC07 scope.','The Open VSX extension runs with its own SchemaStore and telemetry features off, as in the AC03 editor workflow; with them on, that third-party extension contacts its own services.','Hidden fixture covers native menu metadata and in-app screenshots; Finder/Dock/native About/OS notification observations remain separate.']};
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,detail});s.note((passed?'PASS ':'FAIL ')+name,detail);assert(passed,name);};
 let bodyError,recorder,launches,driverUpid,galleryHosts=[];const cleanupErrors=[];
 try{
  const appRoot=path.join(built.app,'Contents/Resources/app'),product=JSON.parse(fs.readFileSync(path.join(appRoot,'product.json')));
  check('product disables telemetry and omits Marketplace endpoints',product.enableTelemetry===false&&!/marketplace\.visualstudio\.com|telemetryEndpoint|telemetryAiKey|appCenter/i.test(JSON.stringify(product)));
  galleryHosts=network.allowedGallery(product).map(a=>new URL(a.origin).hostname);
  // The recorder follows this driver (daemon, CLI and other children) from before anything starts.
  recorder=await processNetwork.start(s.root);await recorder.track(process.pid);driverUpid=recorder.events.find(e=>e.event==='process'&&e.pid===process.pid)?.upid;
  const yaml=path.join(s.root,'yaml-fixture','invalid.yaml');fs.mkdirSync(path.dirname(yaml));fs.writeFileSync(yaml,'key: [unclosed\n');
  s.settings({...terminalSettings(s),'overseer.sideBar.openOnStartup':true,'workbench.colorTheme':'Overseer Dark','redhat.telemetry.enabled':false,'yaml.schemaStore.enable':false,'yaml.kubernetesCRDStore.enable':false,'yaml.extension.recommendations':false});s.install(artifact.file);
  launches=processNetwork.trackQuietLaunch(quiet,recorder,{root:s.root,app:built.app,args:['--log-net-log='+trace,'--net-log-max-size-mb=32']});
  const began=Date.now();try{s.launch(undefined);}finally{launches.restore();}
  const cdp=await s.connect();await s.waitOnline();const home=await s.editorView("document.body.dataset.gridOnly===''&&window.__overseer.mode()==='composer'");
  const readNative=()=>s.quiet.main(`({name:require('electron').app.getName(),appPath:require('electron').app.getAppPath(),profile:require('electron').app.getPath('userData'),home:process.env.HOME,menu:(()=>{const rows=[];const visit=items=>{for(const i of items){rows.push({label:i.label,role:i.role});if(i.submenu)visit(i.submenu.items);}};visit(require('electron').Menu.getApplicationMenu()?.items||[]);return rows;})()})`);
  const native=await until(readNative,value=>value?.menu?.some(x=>x.role==='about'||/^About /.test(x.label)),10000);
  check('actual native app and profile belong to this private candidate',native.name===built.applicationName&&fs.realpathSync(native.appPath)===fs.realpathSync(appRoot)&&fs.realpathSync(native.profile)===fs.realpathSync(s.profile)&&native.home===env.HOME,{name:native.name});
  const about=native.menu.find(x=>x.role==='about'||/^About /.test(x.label));check('native About menu names Overseer',!!about&&/Overseer/.test(about.label)&&!/VSCodium|Visual Studio Code/.test(about.label),about);
  for(const [theme,kind]of [['Overseer Dark','vs-dark'],['Overseer Light','vs'],['Overseer','vs-dark']]){
   await cdp.command('Preferences: Color Theme');await cdp.type(theme);
   const p=await cdp.waitFor(`(()=>{const e=[...document.querySelectorAll('.quick-input-list .monaco-list-row')].find(r=>r.querySelector('.label-name')?.textContent.trim()===${JSON.stringify(theme)});if(!e)return null;const r=e.getBoundingClientRect();return r.width?{x:r.x+r.width/2,y:r.y+r.height/2}:null;})()`,10000,'exact theme');await cdp.click(p.x,p.y);
   await home.waitFor(`document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}`,10000);await s.screenshot('home-'+theme.toLowerCase().replaceAll(' ','-'));check('actual home rendered in '+theme,await home.eval(`window.__overseer.mode()==='composer'&&!!document.querySelector('#home-agent-grid')`));
  }
  await home.eval(`window.overseerApi.postMessage({type:'command',command:'workbench.extensions.search',args:'@id:redhat.vscode-yaml'})`);
  await cdp.waitFor("document.querySelector('.part.sidebar')?.textContent.includes('YAML')",30000,'actual Open VSX gallery result');check('user-initiated Open VSX search returns YAML',true);await s.screenshot('open-vsx-result');
  const tracked=await launches.trackedBeforeResume();check('app main process is tracked before the inspector lets its first line run',tracked.passed,tracked);
  // Actual gallery install of the pinned public extension, then activation through a real YAML diagnostic.
  const pin=require('./yaml-language-pin.json'),installedYaml=()=>fs.existsSync(s.extensions)&&fs.readdirSync(s.extensions).some(x=>x===pin.id+'-'+pin.version||x===pin.id+'-'+pin.version+'-universal');
  await home.eval(`window.overseerApi.postMessage({type:'command',command:'workbench.extensions.installExtension',args:${JSON.stringify(pin.id+'@'+pin.version)}})`);
  await until(async()=>{if(installedYaml())return true;
   const trust=await cdp.evalWorkbench("(()=>{const b=[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(b=>/trust/i.test(b.textContent)&&/install/i.test(b.textContent));if(!b?.checkVisibility())return null;const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2,text:b.textContent.trim()};})()");
   if(trust){result.publisherTrust=trust.text;await cdp.click(trust.x,trust.y);}return false;},Boolean,90000).catch(()=>false);
  if(!installedYaml()){await s.screenshot('open-vsx-install-state');result.installState={extensions:fs.existsSync(s.extensions)?fs.readdirSync(s.extensions):null,dialog:await cdp.evalWorkbench("document.querySelector('.monaco-dialog-box')?.textContent||null"),notifications:await cdp.evalWorkbench("[...document.querySelectorAll('.notification-list-item')].map(e=>e.textContent.slice(0,400))")};}
  check('Open VSX extension installs from the configured gallery',installedYaml(),{id:pin.id,version:pin.version,state:result.installState});
  await cdp.focusWorkbench();await cdp.key('p',{meta:true});await cdp.type(yaml);
  await cdp.waitFor(`document.querySelector('.quick-input-widget input')?.value===${JSON.stringify(yaml)}&&[...document.querySelectorAll('.quick-input-list .monaco-list-row')].some(row=>row.textContent.includes('invalid.yaml'))`,30000,'exact YAML fixture result');await cdp.key('Enter');
  await cdp.waitFor("document.title.includes('invalid.yaml')&&!!document.querySelector('.editor-group-container.active .monaco-editor .view-lines')",30000,'YAML editor');
  await home.eval("window.overseerApi.postMessage({type:'command',command:'workbench.actions.view.problems'})");
  const problems=await cdp.waitFor("(()=>{const rows=[...document.querySelectorAll('.markers-panel .monaco-list-row')].map(r=>r.textContent);return rows.some(t=>t.includes('invalid.yaml'))&&rows.length>1?rows.slice(0,6):null;})()",60000,'actual YAML language-server diagnostic');
  result.yamlDiagnostic=problems;await s.screenshot('open-vsx-extension-active');
  check('installed Open VSX extension activates and reports a YAML diagnostic',true,problems);
  const remaining=10000-(Date.now()-began);if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
  await s.quiet.main("require('electron').netLog.stopLogging().then(()=>true)");
  // Chromium startup NetLog is finalized on application shutdown, independently of the session API.
  await s.quit();
  result.network=network.read(trace,product);result.network.observedMs=Date.now()-began;result.network.rawSha256=crypto.createHash('sha256').update(fs.readFileSync(trace)).digest('hex');
  check('captured lifecycle destinations are confined to documented gallery and loopback',result.network.unexpected.length===0,result.network.destinations);
 }catch(error){bodyError=error;result.failure={name:error.name,message:error.message};s.note('ERROR '+error.stack);fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');}finally{
  launches?.restore();
  try{if(s.quiet||s.cdp)await s.quit();}catch(error){cleanupErrors.push(error);}
  try{s.stopDaemon();if(s.fixtureDaemon)await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);}catch(error){cleanupErrors.push(error);}
  // The OS record ends only after the app, its helpers and the daemon have exited.
  if(recorder)try{if(!await until(()=>ownedProcesses(s.root,env).every(p=>p.pid===recorder.pid),Boolean,20000))cleanupErrors.push(Error('fixture processes outlived the app before the OS record closed'));}catch(error){cleanupErrors.push(error);}
  if(recorder)try{
   const redirects=result.network?.observedGalleryRedirects||[];
   result.processNetwork=await processNetwork.record(recorder,{driverUpid,app:built.app,allowedHosts:[...new Set([...galleryHosts,...redirects.map(url=>new URL(url).hostname)])],netlog:fs.existsSync(trace)?network.addressHosts(network.load(trace)):null,evidence:s.evidence});
   if(!bodyError&&!cleanupErrors.length)for(const [name,passed,detail] of processNetwork.verdicts(result.processNetwork,['main','daemon','network-service','node-utility','extension-process'])){result.checks.push({name,passed:!!passed,detail});s.note((passed?'PASS ':'FAIL ')+name,detail);if(!passed)cleanupErrors.push(Error(name));}
  }catch(error){cleanupErrors.push(error);}
  try{const owned=countOwned(s.root,env);result.checks.push({name:'private network/identity processes stopped',passed:owned===0,detail:{owned}});if(owned)cleanupErrors.push(Error('Private network/identity processes remain'));}catch(error){cleanupErrors.push(error);}
  if(cleanupErrors.length)result.cleanupFailures=cleanupErrors.map(error=>({name:error.name,message:error.message}));
  s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 }
 if(cleanupErrors.length)throw new AggregateError([...(bodyError?[bodyError]:[]),...cleanupErrors],'Network/identity qualification or cleanup failed');
 if(bodyError)throw bodyError;return result;
}
module.exports={run};if(require.main===module)run().catch(error=>{console.error(error.stack||error.message);process.exitCode=1;});
