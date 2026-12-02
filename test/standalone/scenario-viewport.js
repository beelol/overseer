// Actual native window bounds and region roles, not emulated browser dimensions.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,until}=require('../ui/harness');
(async()=>{
 const widths=process.env.OVERSEER_VIEWPORT_DIAGNOSTIC_WIDTHS?JSON.parse(process.env.OVERSEER_VIEWPORT_DIAGNOSTIC_WIDTHS):[1440,640];assert(Array.isArray(widths)&&widths.length>0&&widths.length<=4&&widths.every(w=>Number.isInteger(w)&&w>=400&&w<=2000),'explicit bounded diagnostic widths required');
 const s=new Session('native-viewport',{privateRuntime:true}),result={checks:[],fullVerify:false,requestedWidths:widths};let error;
 const check=(name,detail)=>{result.checks.push({name,ok:true,detail});s.note('PASS '+name,detail);};
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});s.settings({'workbench.colorTheme':'Overseer Dark','overseer.sideBar.openOnStartup':true,'overseer.followNewRuns':false});s.install(latestVsix());s.launch(repo,{OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-claude',OVERSEER_CODEX_PATH:'/nonexistent/fixture-codex',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-opencode'});const cdp=await s.connect();await s.waitOnline(60000);await s.openOverseerView();
  const primary=await s.editorView("window.__overseer?.mode()==='composer'&&!!document.querySelector('#task')");await primary.eval("const e=document.querySelector('#task');e.value='Keep the native viewport draft';e.dispatchEvent(new Event('input',{bubbles:true}))");
  const actor=s.ctl('task.create',{repo,harness:'generic',program:'/bin/echo',args:['Native viewport Audit'],workspace_mode:'current',prompt:'',title:'Native viewport actor'}).run.id;
  assert.strictEqual(await until(()=>s.ctl('state').runs.find(r=>r.id===actor)?.status,v=>v==='completed',15000),'completed');await s.selectRun(actor);const agent=await s.agentView(actor);await agent.waitFor("document.body.dataset.view==='chat'&&document.body.dataset.rendererState==='ready'",15000);
  assert(s.quiet,'native window controller required');
  const windows=await s.quiet.main("require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>({id:w.id,opacity:w.getOpacity()}))");assert(windows.length===1&&windows[0].opacity===0,'one exact hidden fixture window required');const id=windows[0].id;
  const layout=()=>cdp.evalWorkbench(`(()=>{const rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};const frames=[...document.querySelectorAll('iframe.webview')],frame=origin=>rect(frames.find(e=>e.src.startsWith(origin+'/')));const pane=name=>rect([...document.querySelectorAll('.part.sidebar .pane')].find(p=>p.querySelector('.pane-header')?.textContent.trim().toLowerCase().startsWith(name)));return{viewport:{width:innerWidth,height:innerHeight},sidebar:rect(document.querySelector('.part.sidebar')),agents:pane('hierarchy'),accounts:pane('accounts'),primary:frame(${JSON.stringify(primary.context.origin)}),inspection:frame(${JSON.stringify(agent.context.origin)})};})()`);
  result.layouts=[];
  for(const theme of ['Overseer Dark','Overseer Light','Overseer']){
   s.settings({...JSON.parse(fs.readFileSync(path.join(s.profile,'User/settings.json'),'utf8')),'workbench.colorTheme':theme});await agent.waitFor(`document.body.getAttribute('data-vscode-theme-name')===${JSON.stringify(theme)}`,15000);await primary.waitFor(`document.body.getAttribute('data-vscode-theme-name')===${JSON.stringify(theme)}`,15000);
   for(const width of widths){
    const native=await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.fromId(${id});if(!w||w.getOpacity()!==0)throw Error('Exact hidden window required');const minimum=w.getMinimumSize();w.setBounds({width:${width},height:1000});return{minimum,applied:w.getBounds()};})()`);
    const settled=await until(layout,l=>Math.abs(l.viewport.width-native.applied.width)<=1,10000);assert(Math.abs(settled.viewport.width-native.applied.width)<=1,'renderer must acknowledge actual native width');
    // AC-305: a window too narrow for the side bar beside two editor groups hides Overseer's side bar.
    const shown=r=>!!r&&r.width>0&&r.height>0;
    if(settled.viewport.width<680)await until(layout,l=>!shown(l.sidebar)||l.primary&&l.primary.right<=l.viewport.width+1,5000);
    else if(settled.viewport.width>720)await until(layout,l=>shown(l.sidebar),5000);
    const value=await layout();result.layouts.push({theme,requestedWidth:width,native,...value});s.note('actual native viewport',result.layouts.at(-1));
    await s.screenshot(theme.toLowerCase().replace(/ /g,'-')+'-requested-'+width+'-actual-'+value.viewport.width);
    assert(native.applied.width===width||(width<native.minimum[0]&&native.applied.width>=native.minimum[0]),'requested width differs only for a declared native minimum');
    const within=r=>r&&r.width>0&&r.height>0&&r.x>=-1&&r.y>=-1&&r.right<=value.viewport.width+1&&r.bottom<=value.viewport.height+1;
    const sidebarShown=shown(value.sidebar);
    if(!sidebarShown){assert(value.viewport.width<680,'the side bar hides only in a window too narrow for it');check(theme+' at '+value.viewport.width+' hides the side bar so the inspection and primary fit',true,value);}
    assert([...(sidebarShown?[value.sidebar]:[]),value.primary,value.inspection].every(within),'all actual workspace regions must fit the real native viewport');assert((!sidebarShown||value.sidebar.right<=value.inspection.x+1)&&value.inspection.right<=value.primary.x+1,'actual left/center/right roles must remain ordered');check(theme+' requested '+width+' actual '+value.viewport.width+' has visible ordered native regions',value);
    assert.strictEqual(await primary.eval("document.querySelector('#task').value"),'Keep the native viewport draft');assert.strictEqual(await agent.eval('document.body.dataset.runId'),actor);assert.strictEqual(await agent.eval('document.body.dataset.view'),'chat');check(theme+' at '+value.viewport.width+' retains exact Agent Chat and independent draft');
   }
  }
  // Widening again brings back a side bar Overseer hid.
  await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.fromId(${id});w.setBounds({width:1440,height:1000});return w.getBounds();})()`);
  const widened=await until(layout,l=>l.viewport.width>=1430&&!!l.sidebar&&l.sidebar.width>0&&!!l.agents,10000);
  check('widening the window again shows the Hierarchy side bar',!!widened.sidebar&&widened.sidebar.width>0&&!!widened.agents,widened);
  const final=await layout();assert(final.agents&&final.accounts&&final.agents.y<final.accounts.y);assert(Math.abs(final.agents.height/(final.agents.height+final.accounts.height)-2/3)<0.08,'fresh sidebar retains approximate2:1 proportion');check('fresh Hierarchy above Accounts retains approximate2:1 native split',final);
  assert.deepStrictEqual(s.ctl('state').runs.map(r=>r.id),[actor]);check('theme and resize operations create no additional agents');
 }catch(e){error=e;result.error=e.stack||e.message;s.note('ERROR '+result.error);try{await s.screenshot('error')}catch{}}
 finally{try{await s.quit();s.stopDaemon();}catch(e){error||=e;result.cleanupError=e.message;}s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2)+'\n');console.log(error?'SCENARIO FAILED':'SCENARIO PASSED',s.root);process.exitCode=error?1:0;}
})();
