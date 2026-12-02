// AC06 local VSIX journey. Uses a fresh private profile; no public download or paid turn.
// Chromium NetLog URLs and the lifetime OS-level TCP/UDP record of every process cover the whole journey.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),shell=require('../../standalone/shell');
const {startupMode}=require('./startup-support'),{privateEnvironment}=require('./editor-support'),{countOwned,ownedProcesses}=require('./checked-processes'),network=require('./network-log'),processNetwork=require('./process-network');
async function run(){
 const build=fs.realpathSync(startupMode(process.env).build),built=shell.manifest(build);
 assert(build.startsWith('/private/tmp/standalone-')&&built.connection==='isolated'&&built.distribution==='development');
 // Bind the exact package before replacing the inherited environment; never pick
 // an unrelated local VSIX after the supplied artifact flag has been cleared.
 const {artifact}=await require('./artifact-input').artifactInput(built,process.env);
 for(const key of ['NODE_OPTIONS','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','BASH_ENV','ENV'])assert(!process.env[key],'clear startup hooks');
 const os={PATH:'/usr/bin:/bin:/usr/sbin:/sbin'};for(const k of ['TMPDIR','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(process.env[k])os[k]=process.env[k];
 const flags={OVERSEER_STANDALONE_TEST_BUILD:build,OVERSEER_STANDALONE_ROOT:build,OVERSEER_UI_FOREGROUND:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0'};
 const replace=value=>{for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,value);};
 replace({...os,...flags,HOME:'/var/empty',ZDOTDIR:'/var/empty',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'});
 const {Session,makeRepo,until}=require('../ui/harness'),quiet=require('../ui/quiet-launch'),s=new Session('standalone-extensions06');
 const env={...privateEnvironment(s,os),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_REQUIRE_HIDDEN:'1'};
 s.baseEnv=()=>({...env});replace({...env,...flags});
 const result={criterion:'STANDALONE-AC-06',source:built.overseerCommit,vsixSha256:built.vsixSha256,checks:[],fullVerify:false};
 const check=(name,passed,detail)=>{result.checks.push({name,passed:!!passed,...(detail!==undefined?{detail}:{})});assert(passed,name);};
 const trace=path.join(s.root,'extensions-netlog.json');let product,recorder,launches,driverUpid,bodyError;
 try{
  const native=path.join(built.app,'Contents/Resources/app');product=JSON.parse(fs.readFileSync(path.join(native,'product.json')));
  // The recorder follows this driver (daemon, packaging and CLI children) from before anything starts.
  recorder=await processNetwork.start(s.root);await recorder.track(process.pid);driverUpid=recorder.events.find(e=>e.event==='process'&&e.pid===process.pid)?.upid;
  check('OpenVSX is the sole preconfigured public gallery',product.extensionsGallery?.serviceUrl==='https://open-vsx.org/vscode/gallery'&&!/marketplace\.visualstudio\.com/i.test(JSON.stringify(product)));
  const inventory=JSON.parse(fs.readFileSync(path.join(native,'overseer-native/extensions.json'))).extensions;
  check('bundled extension identities licenses and fingerprints are inventoried',inventory.length&&inventory.every(x=>x.id&&x.version&&x.license&&/^[a-f0-9]{64}$/.test(x.manifestSha256)));
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});s.settings({'files.simpleDialog.enable':true,'extensions.autoUpdate':false,'extensions.autoCheckUpdates':false});s.install(artifact.file);
  const tool=path.resolve(__dirname,'../../extension/tooling/vsce');assert.equal(require(path.join(tool,'node_modules/@vscode/vsce/package.json')).version,require(path.join(tool,'package.json')).devDependencies['@vscode/vsce']);
  const artifacts={},descriptors={};
  for(const [name,engine] of [['local-compatible','^1.91.0'],['local-incompatible','^999.0.0']]){
   const folder=path.join(s.root,name);fs.mkdirSync(folder);
   fs.writeFileSync(path.join(folder,'package.json'),JSON.stringify({name,publisher:'overseer-fixture',version:'0.0.1',license:'MIT',repository:{type:'git',url:'https://github.com/beelol/overseer'},engines:{vscode:engine},main:'./extension.js',activationEvents:['onCommand:fixture.localCompatibilityProbe'],contributes:{commands:[{command:'fixture.localCompatibilityProbe',title:'Local compatibility probe',category:'Fixture'}]}}));
   fs.writeFileSync(path.join(folder,'README.md'),'Synthetic compatibility fixture.\n');
   fs.writeFileSync(path.join(folder,'extension.js'),"exports.activate=c=>c.subscriptions.push(require('vscode').commands.registerCommand('fixture.localCompatibilityProbe',()=>require('vscode').window.showInformationMessage('Private local extension activated.')));\n");
   fs.copyFileSync(path.resolve(__dirname,'../../extension/LICENSE'),path.join(folder,'LICENSE'));
   descriptors[name]={manifest:JSON.parse(fs.readFileSync(path.join(folder,'package.json'))),manifestSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(folder,'package.json'))).digest('hex')};
   artifacts[name]=path.join(s.root,name+'.vsix');
   await require(path.join(tool,'node_modules/@vscode/vsce')).createVSIX({cwd:folder,packagePath:artifacts[name],dependencies:false,allowMissingRepository:true,skipLicense:true});
  }
  launches=processNetwork.trackQuietLaunch(quiet,recorder,{root:s.root,app:built.app,args:['--log-net-log='+trace,'--net-log-max-size-mb=32']});
  try{s.launch(repo);}finally{launches.restore();}const cdp=await s.connect();
  // Startup restores/focuses its primary asynchronously. Wait for that real
  // handoff before opening the keyboard-driven install palette.
  await s.waitOnline();
  const primary=await s.editorView("document.body.dataset.ready === '1' && !!document.querySelector('#task')");
  // Command invocation is setup; file-picker typing and confirmation clicks
  // below remain real native UI input. Do not race startup's focus restoration.
  const command=name=>primary.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)}})`);
  const installed=name=>fs.readdirSync(s.extensions).some(x=>x.startsWith('overseer-fixture.'+name+'-'));
  const choose=async file=>{
   await command('overseer.standalone.installVsix');
   await cdp.waitFor("document.querySelector('.quick-input-widget')?.checkVisibility() && document.querySelector('.quick-input-title')?.textContent.includes('Install a local extension')",10000,'in-window file picker');
   const field=await cdp.waitFor(`(() => {const e=document.querySelector('.quick-input-widget input');if(!e?.checkVisibility())return null;const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)===e?{x,y}:null;})()`,10000,'visible install path input');
   await cdp.click(field.x,field.y);await cdp.key('a',{meta:true});await cdp.type(file);
   try{
    await cdp.waitFor(`document.activeElement?.matches('.quick-input-widget input') && document.activeElement.value === ${JSON.stringify(file)}`,5000,'exact typed install path');
    await cdp.key('Enter');
    await cdp.waitFor("document.querySelector('.monaco-dialog-box')?.textContent.includes('Install this local extension?')",10000,'source/license warning');
   }catch(error){throw Error(error.message+'; observed installer '+JSON.stringify({quick:await cdp.quickInputState(),dialog:await cdp.evalWorkbench("document.querySelector('.monaco-dialog-box')?.textContent"),notifications:await cdp.evalWorkbench("[...document.querySelectorAll('.notification-list-item')].map(e=>e.textContent)")}));}
   const text=await cdp.evalWorkbench("document.querySelector('.monaco-dialog-box').textContent");
   assert(text.includes('License: MIT')&&text.includes('Source: https://github.com/beelol/overseer')&&text.includes(path.basename(file)));
  };
  const click=async label=>{
   const expression="(() => {const b=[...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(b=>b.textContent.trim()==="+JSON.stringify(label)+");if(!b?.checkVisibility())return null;const r=b.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2};})()";
   const p=await cdp.waitFor(expression,10000,'confirmation button');await cdp.click(p.x,p.y);await cdp.waitFor("!document.querySelector('.monaco-dialog-box')?.checkVisibility()",10000,'dialog closed');
  };
  await choose(artifacts['local-compatible']);await s.screenshot('source-license-warning');await click('Cancel');check('Cancel does not install a local extension',!installed('local-compatible'));
  await choose(artifacts['local-compatible']);await click('Install Extension');await until(()=>installed('local-compatible'),Boolean,15000);check('confirmed local VSIX installs',installed('local-compatible'));
  await command('fixture.localCompatibilityProbe');await cdp.waitFor("document.body.textContent.includes('Private local extension activated.')",10000,'real extension activation');check('installed local extension activates',true);
  // Preserve the activation assertion, then clear its informational toast so it
  // cannot cover the incompatible-extension refusal captured below.
  await command('notifications.clearAll');
  await cdp.waitFor("![...document.querySelectorAll('.notification-list-item')].some(e=>e.textContent.includes('Private local extension activated.'))",5000,'activation toast cleared before error evidence');
  const descriptor=descriptors['local-compatible'];result.extensionQualification={sourceCommit:built.overseerCommit,codeOssCommit:built.base.codeOssCommit,artifactVsixSha256:built.vsixSha256,extensions:[{id:descriptor.manifest.publisher+'.'+descriptor.manifest.name,version:descriptor.manifest.version,license:descriptor.manifest.license,source:descriptor.manifest.repository.url,manifestSha256:descriptor.manifestSha256,result:'passed',evidence:'Actual local VSIX install and command activation in standalone-extensions06'}]};
  const qualifiedPage=require('../../standalone/compatibility').page(inventory,result.extensionQualification,built);check('compatibility report binds the actually activated external extension to this artifact',qualifiedPage.includes('overseer-fixture.local-compatible (external)')&&qualifiedPage.includes('Qualified: Actual local VSIX install')); 
  await choose(artifacts['local-incompatible']);await click('Install Extension');await cdp.waitFor("[...document.querySelectorAll('.notification-list-item')].some(e => e.textContent.includes('local-incompatible') && /not compatible/i.test(e.textContent))",15000,'exact incompatible-engine explanation');result.incompatibleExplanation=await cdp.evalWorkbench("[...document.querySelectorAll('.notification-list-item')].find(e=>e.textContent.includes('local-incompatible')).textContent.slice(0,2000)");check('incompatible engine is refused without installation',!installed('local-incompatible'));check('native engine explanation names Overseer',result.incompatibleExplanation.includes('not compatible with Overseer')&&!result.incompatibleExplanation.includes('not compatible with VSCodium'));await command('notifications.showList');
  await cdp.waitFor("document.querySelector('.notifications-center')?.checkVisibility() && [...document.querySelectorAll('.notifications-center .notification-list-item')].some(e=>e.textContent.includes('local-incompatible'))",10000,'actual incompatible notification center');
  const expand=await cdp.evalWorkbench(`(() => {const item=[...document.querySelectorAll('.notifications-center .notification-list-item')].find(e=>e.textContent.includes('local-incompatible'));const button=[...(item?.querySelectorAll('[aria-label]')||[])].find(e=>/expand/i.test(e.getAttribute('aria-label')));if(!button)return null;const r=button.getBoundingClientRect();return r.width>0&&r.height>0?{x:r.x+r.width/2,y:r.y+r.height/2}:null;})()`);
  if(expand)await cdp.click(expand.x,expand.y);
  await cdp.waitFor(`(() => {const item=[...document.querySelectorAll('.notifications-center .notification-list-item')].find(e=>e.textContent.includes('local-incompatible'));if(!item?.checkVisibility())return false;const r=item.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight;})()`,10000,'visible incompatible notification bounds');
  result.incompatibleNotice=await cdp.evalWorkbench(`(() => {const item=[...document.querySelectorAll('.notifications-center .notification-list-item')].find(e=>e.textContent.includes('local-incompatible'));return{text:item?.textContent,expanded:item?.classList.contains('expanded'),controls:[...(item?.querySelectorAll('[aria-label]')||[])].map(e=>e.getAttribute('aria-label'))};})()`);
  await s.screenshot('incompatible-extension-refused');
  await command('overseer.standalone.compatibility');const page=await cdp.webview("document.body.textContent.includes('Extension compatibility') && !!document.querySelector('table')",10000),text=await page.eval('document.body.textContent');
  check('compatibility page states qualification and proprietary limits',text.includes('Not yet qualified')&&text.includes('Microsoft Marketplace-only')&&text.includes('Open VSX'));await s.screenshot('compatibility-page');
  const tracked=await launches.trackedBeforeResume();check('app main process is tracked before the inspector lets its first line run',tracked.passed,tracked);
  await s.quiet.main("require('electron').netLog.stopLogging().then(()=>true)");
 }catch(error){bodyError=error;throw error;}finally{
  launches?.restore();
  try{await s.quit();}finally{s.stopDaemon();}
  if(s.fixtureDaemon)await until(()=>s.fixtureDaemon.exitCode!==null||s.fixtureDaemon.signalCode!==null,Boolean,10000);
  // The OS record ends only after the app, its helpers and the daemon have exited.
  if(recorder){
   const settled=await until(()=>ownedProcesses(s.root,env).every(p=>p.pid===recorder.pid),Boolean,20000);
   if(!bodyError&&fs.existsSync(trace)){result.network=network.read(trace,product);result.network.rawSha256=require('crypto').createHash('sha256').update(fs.readFileSync(trace)).digest('hex');}
   const redirects=result.network?.observedGalleryRedirects||[],gallery=network.allowedGallery(product).map(a=>new URL(a.origin).hostname);
   result.processNetwork=await processNetwork.record(recorder,{driverUpid,app:built.app,allowedHosts:[...new Set([...gallery,...redirects.map(url=>new URL(url).hostname)])],netlog:fs.existsSync(trace)?network.addressHosts(network.load(trace)):null,evidence:s.evidence});
   fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
   check('fixture processes exited before the OS record closed',settled);
   if(!bodyError){
    check('captured Chromium destinations are confined to documented gallery and loopback',result.network&&result.network.unexpected.length===0,result.network?.destinations);
    for(const [name,passed,detail] of processNetwork.verdicts(result.processNetwork,['main','daemon','network-service','node-utility']))check(name,passed,detail);
   }
  }
  check('private compatibility processes stopped',countOwned(s.root,env)===0);s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 }
}
run().catch(error=>{console.error(error);process.exitCode=1;});
