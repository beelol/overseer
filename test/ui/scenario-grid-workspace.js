// AC79: independent grid through workspace chrome, reload and restoration; no provider calls.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,until}=require('./harness');
const L=require('./overseer-window-helpers');
(async()=>{
 const s=new Session('grid-workspace'),result={checks:[]};let cdp;const connections=[];
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name)};
 const homeProbe=`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`;
 const gridProbe=`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`;
 const allTabs=()=>cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .tab')].map(t=>(t.getAttribute('aria-label')||'').split(',')[0])`);
 // ⌥⌘G shows the grid; in the standalone app it also closes a grid already in its slot,
 // so it is pressed only when the grid is not shown.
 const keyGrid=async()=>{if(!(await s.hostProbe.tabs()).some(t=>t.label==='Agent grid')){await cdp.focusWorkbench();await cdp.key('g',{meta:true,alt:true});}};
 const look=()=>JSON.parse(fs.readFileSync(path.join(s.profile,'User/settings.json'),'utf8'));
 const inventoryPath=path.join(s.root,'native-tabs.json');
 const expected=['Agent grid','Overseer','Agent: Workspace agent'];
 const separate=labels=>expected.every(label=>labels.filter(value=>value===label).length===1);
 const nativeTabs=async previousHost=>until(()=>{
  try{return JSON.parse(fs.readFileSync(inventoryPath,'utf8'))}catch{return undefined}
 },snapshot=>snapshot?.pid!==previousHost&&separate(snapshot?.labels||[]),15000);

 // A fixture extension observes native tabs even when the workspace hides their chrome.
 // Each extension host publishes its own inventory so reload cannot reuse an old snapshot.
 const installInventory=()=>{
  const dir=path.join(s.extensions,'overseer-fixture.tab-inventory-0.0.1');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({
   name:'tab-inventory',publisher:'overseer-fixture',version:'0.0.1',
   engines:{vscode:'^1.90.0'},activationEvents:['onStartupFinished'],main:'./index.js',
  }));
  const registry=path.join(s.extensions,'extensions.json');
  const installed=fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')):[];
  installed.push({
   identifier:{id:'overseer-fixture.tab-inventory'},version:'0.0.1',
   location:{$mid:1,scheme:'file',path:dir},relativeLocation:path.basename(dir),
   metadata:{installedTimestamp:Date.now()},
  });
  fs.writeFileSync(registry,JSON.stringify(installed));
  fs.writeFileSync(path.join(dir,'index.js'),`
   const fs=require('fs'), vscode=require('vscode');
   exports.activate=context=>{
    const file=${JSON.stringify(inventoryPath)};
    const publish=()=>{
     const labels=vscode.window.tabGroups.all.flatMap(group=>group.tabs.map(tab=>tab.label));
     const temporary=file+'.'+process.pid;
     fs.writeFileSync(temporary,JSON.stringify({pid:process.pid,labels}));
     fs.renameSync(temporary,file);
    };
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(publish));
    context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabGroups(publish));
    const reload=file+'.reload';
    const timer=setInterval(()=>{
     if (!fs.existsSync(reload)) return;
     fs.unlinkSync(reload);
     vscode.commands.executeCommand('workbench.action.reloadWindow');
    },100);
    context.subscriptions.push({dispose:()=>clearInterval(timer)});
    publish();
   };
  `);
 };

 try{
  const repo=makeRepo(path.join(s.root,'workspace-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false,'overseer.sideBar.openOnStartup':null,'workbench.editor.showTabs':'multiple','breadcrumbs.enabled':true});s.install(latestVsix());
  installInventory();
  s.launch(repo,{VSCODE_EXTENSIONS:s.extensions,OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();connections.push(cdp);await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  // Startup opens the default AC-305 workspace itself; let it settle so it cannot close the palette mid-command.
  await s.editorView(homeProbe,30000).catch(()=>{});
  await cdp.command('Overseer: Open Overseer View');let home=await s.editorView(homeProbe);
  await home.eval(`window.overseerApi.postMessage({type:'command',command:'workbench.actions.view.problems'})`);
  // The standalone app has no panel, file groups or tab chrome of the owner's (STANDALONE-AC-03): the
  // workspace chrome commands (Problems, splitting, closing editors) leave its fixed slots as they are.
  await delay(1500);
  await cdp.command('View: Close All Editors');await cdp.command('View: Join All Editor Groups');await delay(800);
  const before=await L.layout(cdp),beforeLook=look();result.before=before;
  check('Problems, Close All and Join leave no panel or tab strip and keep Overseer chat in its slot',!before.panel&&before.tabStrips===0&&before.groups.some(g=>g.tabs.includes('Overseer')),before);
  // The standalone app is already the Overseer window: the same shortcut goes home in place
  // (OverseerWindow.toggle -> home) and never reopens a workspace, so its chrome is the app's own.
  if(s.standalone){
   await cdp.focusWorkbench();await cdp.key('o',{meta:true,alt:true,shift:true});
   home=await s.editorView(homeProbe,60000);await home.waitFor(`document.body.dataset.dashboard==='1'`,30000);
   const during=await L.layout(cdp);result.during=during;
   check('standalone shortcut goes home in the same window without changing global look',connections.every(c=>c.errors.length===0)&&look()['workbench.editor.showTabs']===beforeLook['workbench.editor.showTabs']&&look()['breadcrumbs.enabled']===beforeLook['breadcrumbs.enabled'],{during,look:look()});
  }else{
  await cdp.focusWorkbench();await cdp.key('o',{meta:true,alt:true,shift:true});await delay(500);cdp=await s.connect();connections.push(cdp);
  home=await s.editorView(homeProbe,60000);await home.waitFor(`document.body.dataset.dashboard==='1'`,30000);
  const during=await L.layout(cdp);result.during=during;
  check('Overseer workspace applies its own chrome without changing global look',during.tabStrips===0&&during.breadcrumbs===0&&!during.panel&&!during.auxiliary&&look()['workbench.editor.showTabs']===beforeLook['workbench.editor.showTabs']&&look()['breadcrumbs.enabled']===beforeLook['breadcrumbs.enabled'],during);
  }
  const made=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo workspace-audit; echo WORKSPACE-ONLY > b.txt'],prompt:'',title:'Workspace agent',workspace_mode:'worktree'});
  await home.eval(`document.querySelector('#task').value='Keep workspace primary draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()`);
  let grid=await s.editorView(gridProbe);await grid.waitFor(`document.querySelector('.agent-grid-tile')?.dataset.run===${JSON.stringify(made.run.id)}&&!!document.querySelector('iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await grid.eval(`document.querySelector('.agent-grid-tile-head button').click()`);
  let agent=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(made.run.id)}&&!!document.querySelector('#view-mode')`,30000);
  await agent.waitFor(`document.body.dataset.rendererState==='ready'&&document.body.dataset.view==='chat'`,30000);
  await agent.eval(`document.querySelector('[data-view="chat"]').click()`);await agent.waitFor(`document.body.dataset.view==='chat'`,15000);
  await agent.eval(`(()=>{const p=document.querySelector('#prompt');p.value='Keep workspace Agent draft';p.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  grid=await keyGrid();grid=await s.editorView(gridProbe);
  await grid.eval(`const q=document.querySelector('[aria-label="Filter agents"]');q.value='Workspace';q.dispatchEvent(new Event('input'))`);await grid.waitFor(`window.overseerApi.getState().gridQuery?.search==='Workspace'`,15000);
  const beforeReload=await nativeTabs();
  check('workspace grid remains separate from native Agent and primary',separate(beforeReload?.labels||[]),beforeReload);
  fs.writeFileSync(inventoryPath+'.reload','');
  await until(()=>!fs.existsSync(inventoryPath+'.reload'),Boolean,10000);await delay(500);cdp=await s.connect();connections.push(cdp);grid=await s.editorView(gridProbe,60000);
  await grid.waitFor(`document.querySelector('[aria-label="Filter agents"]').value==='Workspace'&&document.querySelector('.agent-grid-tile')?.dataset.run===${JSON.stringify(made.run.id)}&&!!document.querySelector('iframe')?.contentDocument?.querySelector('#view-mode')`,60000);
  const afterReload=await nativeTabs(beforeReload.pid);
  check('workspace reload preserves grid identity and query',afterReload?.pid!==beforeReload.pid&&separate(afterReload?.labels||[]),afterReload);
  if(!s.standalone){const reloaded=await L.layout(cdp);check('workspace reload keeps its hidden chrome',reloaded.tabStrips===0&&reloaded.breadcrumbs===0&&!reloaded.panel&&!reloaded.auxiliary,reloaded);}
  await cdp.command('Overseer: Open Overseer View');home=await s.editorView(homeProbe);check('workspace reload preserves primary draft',await home.eval(`document.querySelector('#task').value==='Keep workspace primary draft'`));
  grid=await keyGrid();grid=await s.editorView(gridProbe);await grid.eval(`document.querySelector('.agent-grid-tile-head button').click()`);
  agent=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(made.run.id)}&&!!document.querySelector('#view-mode')`,30000);
  await agent.waitFor(`document.body.dataset.rendererState==='ready'&&document.body.dataset.view==='chat'`,30000);await agent.eval(`document.querySelector('[data-view="chat"]').click()`);await agent.waitFor(`document.querySelector('#prompt')?.value==='Keep workspace Agent draft'`,15000);
  check('workspace reload preserves independent full Agent draft',true);
  // The full Agent opened from a tile shares the center with the grid (AC-79/AC-305), so return to
  // the grid deliberately and wait for its remounted Agent before capture.
  // Opening the tile's Agent is queued behind Open Overseer View's own selection; the drafts above
  // are already there, so wait for the Agent to be the active editor before asking for the grid.
  await until(async()=>(await L.layout(cdp)).groups.some(g=>/^Agent: Workspace agent/.test(g.active)),Boolean,15000,200);await delay(700);
  grid=await keyGrid();grid=await s.editorView(gridProbe,30000);await grid.waitFor(`document.querySelector('iframe')?.contentDocument?.body.dataset.rendererState==='ready'&&document.querySelector('iframe')?.contentDocument?.querySelectorAll('#audit-list li').length>0`,30000);
  await s.screenshot('workspace-restored-grid-agent');
  if(!s.standalone){
  await cdp.command('Overseer: Close the Overseer Layout');await delay(500);cdp=await s.connect();connections.push(cdp);
  await cdp.waitFor(`[...document.querySelectorAll('.part.editor .tab')].some(t=>(t.getAttribute('aria-label')||'').startsWith('b.txt'))`,30000,'ordinary file tabs restored');
  await cdp.waitFor(`document.querySelector('.part.sidebar .title-label')?.textContent.trim()==='Overseer'`,10000,'remembered Overseer sidebar');
  const after=await L.layout(cdp);result.after=after;
  check('leaving workspace restores original file groups, tab chrome and panel',after.groups.length===before.groups.length&&after.tabStrips===before.tabStrips&&after.sidebar===before.sidebar&&after.sidebarTitle===before.sidebarTitle&&after.panel===before.panel&&after.auxiliary===before.auxiliary&&before.groups.every((g,i)=>JSON.stringify(g.tabs)===JSON.stringify(after.groups[i].tabs)&&Math.abs(g.share-after.groups[i].share)<=0.03),{before,after});
  }
  check('global look settings remain unchanged',look()['workbench.editor.showTabs']===beforeLook['workbench.editor.showTabs']&&look()['breadcrumbs.enabled']===beforeLook['breadcrumbs.enabled']);
  await s.screenshot('ordinary-layout-restored');check('no renderer exceptions across workspace transitions',connections.every(c=>c.errors.length===0),connections.flatMap(c=>c.errors));
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{result.failedTabs=await allTabs();result.layout=await L.layout(cdp);await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);try{await s.quit()}finally{clearTimeout(timer);processes.reap([s.root]);s.stopDaemon()}if(result.error)process.exitCode=1;else console.log('SCENARIO PASSED '+s.root)}
})();
