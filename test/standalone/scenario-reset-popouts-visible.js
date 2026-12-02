// AC-264: Reset Overseer Layout gathers pieces popped out into their own
// windows. Reset hands each popped-out window the document focus, which a hidden test window never
// gets, so this one check runs in a normal visible isolated development build, briefly: it takes
// focus on the Mac. The Agent view and the Agent grid each pop out into their own window (Overseer
// chat stays: it is the last piece in main); Reset Overseer Layout then leaves one window with every
// piece back in its slot. Fixture
// programs only, no paid turn. Authorized like scenario-reset-visible: one fresh unlocked-GUI receipt
// (OVERSEER_RESET11_UNLOCKED_RECEIPT) per attempt, a private /private/tmp/standalone-* build.
const assert=require('assert'),fs=require('fs'),path=require('path');
const shell=require('../../standalone/shell'),{privateEnvironment,terminalSettings}=require('./editor-support');
const {visibleResetMode,readUnlockedReceipt,bootstrapVisibleEnvironment,replaceEnvironment}=require('./visible-reset-support');
const {installVisibleSession,exclusiveVisibleFocus}=require('./visible-launch'),{strictUntil,describeError}=require('./scenario-editor');
const {retireVisibleChild}=require('./visible-children');
const {finishPhase,retirePrograms}=require('./editor-lifecycle'),{countOwned}=require('./checked-processes');
const {nativeLists}=require('./startup-support');
async function run(){
 const started=Date.now();
 const mode=visibleResetMode(process.env),bootstrap=bootstrapVisibleEnvironment(mode,process.env);replaceEnvironment(bootstrap);
 const built=shell.manifest(mode.build);assert(built.connection==='isolated'&&built.distribution==='development'&&fs.realpathSync(built.app)===path.join(mode.build,'Overseer Dev.app'),'visible Reset requires exact own isolated development app');
 readUnlockedReceipt(mode.receipt.file,{consume:true});
 const {Session,makeRepo,latestVsix,until:poll}=require('../ui/harness'),{Cdp}=require('../ui/cdp'),until=(...args)=>strictUntil(poll,...args);
 const s=new Session('standalone-reset-popouts-visible'),env={...privateEnvironment(s,bootstrap),GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',VSCODE_CLI:'1',OVERSEER_UI_FOREGROUND:'1',OVERSEER_UI_REQUIRE_HIDDEN:'0',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0'};
 s.baseEnv=()=>({...env});replaceEnvironment({...env,OVERSEER_STANDALONE_TEST_BUILD:mode.build,OVERSEER_STANDALONE_ROOT:mode.build});installVisibleSession(s,built,{receipt:mode.receipt,poll,Cdp});
 const result={criterion:'AC-264',scope:'Reset Overseer Layout gathers popped-out windows, in one visible isolated build',source:built.overseerCommit,vsixSha256:built.vsixSha256,root:s.root,checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,passed:!!ok,detail});s.note(`${ok?'PASS':'FAIL'} ${name}`,detail);assert(ok,name);};
 const write=()=>fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');
 const record=(stage,error)=>{(result.failures||=[]).push({stage,name:error.name,message:String(error.message).slice(0,1500)});write();};
 let bodyError,cdp,owner,mainId;
 const windows=()=>s.visibleController.main(`require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>({id:w.id,title:w.getTitle(),visible:w.isVisible()}))`);
 const primary=async()=>until(async()=>cdp.webviews(`document.body.dataset.gridOnly===''&&document.body.dataset.ready==='1'&&!!document.querySelector('.view-composer')${owner?'&&document.body.dataset.standaloneOwner==='+JSON.stringify(owner):''}`),value=>value.length===1,60000).then(value=>value[0]);
 // Each command starts from the main window with the focus, as the owner's click there would.
 const command=async(name,args)=>{await s.bindVisibleWindow(mainId);await cdp.focusWorkbenchWindow();const home=await primary();return home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);};
 const roles=async()=>((await nativeLists(s,[owner]))[owner]||[]).map(w=>w.role).sort();
 const capture=async label=>{for(const w of await windows()){const png=await s.visibleController.main(`require('electron').BrowserWindow.fromId(${w.id}).capturePage().then(image=>image.toPNG().toString('base64'))`);if(png)fs.writeFileSync(path.join(s.evidence,label+'-native-'+w.id+'.png'),Buffer.from(png,'base64'));}};
 const slots=()=>cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor > .content .split-view-view')].filter(v=>v.querySelector('.editor-group-container')).map(v=>Math.round(v.getBoundingClientRect().width))`);
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});s.settings({...terminalSettings(s),'window.restoreWindows':'all','overseer.sideBar.openOnStartup':true,'overseer.followNewRuns':false});s.install(latestVsix());await s.launch(repo);cdp=await s.connect();
  const home=await primary();owner=await home.eval('document.body.dataset.standaloneOwner');assert(/^[a-f0-9]{24}$/.test(owner));
  const initial=(await nativeLists(s,[owner]))[owner];assert(initial.length===1&&initial[0].role==='main');mainId=initial[0].id;
  await s.bindVisibleWindow(mainId);await cdp.focusWorkbenchWindow();check('the visible app has the native and document focus',exclusiveVisibleFocus(s.lastVisibleFocus,mainId),s.lastVisibleFocus);
  const a=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','printf "alpha\\n" > a.txt'],title:'Reset Alpha',prompt:''});
  await until(()=>s.ctl('state').runs,items=>items.find(r=>r.id===a.run.id)?.status==='completed',20000);
  await s.selectRun(a.run.id);await s.agentView(a.run.id);
  await command('overseer.toggleGrid');await until(slots,w=>w.length===3,20000);
  await command('overseer.windows.popOut','agentview');check('the Agent view pops out',!!(await until(roles,r=>r.includes('agentview'),20000)),await roles());
  await command('overseer.windows.popOut','grid');check('the Agent grid pops out',!!(await until(roles,r=>r.includes('grid'),20000)),await roles());
  await capture('popped-out');
  await command('overseer.resetLayout');
  const one=await until(roles,r=>r.join()==='main',30000);check('Reset Overseer Layout gathers every popped-out window: one window is left',one.join()==='main',{roles:one,windows:await windows()});
  const back=await until(slots,w=>w.length===3,20000);check('every piece is back in its slot of the main window: Agent view | Agent grid | Overseer chat',back.length===3,back);
  check('Overseer chat is still Overseer\'s conversation',!!(await primary()));
  await capture('after-reset');result.ms=Date.now()-started;
 }catch(error){bodyError=error;}finally{
  await finishPhase(bodyError,async()=>{
   const errors=[];
   try{await retirePrograms(s,env,until);}catch(error){errors.push(error);}try{await s.quit();}catch(error){errors.push(error);}try{s.stopDaemon();}catch(error){errors.push(error);}
   try{await retireVisibleChild(poll,s.nativeAppChild);await retireVisibleChild(poll,s.fixtureDaemon);await until(()=>countOwned(s.root,env),count=>count===0,10000);}catch(error){errors.push(error);}
   try{s.writeLog();}catch(error){errors.push(error);}try{write();}catch(error){errors.push(error);}if(errors.length)throw new AggregateError(errors,'visible Reset cleanup/reporting failed');
  },record);
 }
 return result;
}
module.exports={run};if(require.main===module)run().then(r=>console.log('SCENARIO PASSED',JSON.stringify({ms:r.ms,checks:r.checks.length}))).catch(error=>{console.error(describeError(error));console.log('SCENARIO FAILED');process.exitCode=1;});
