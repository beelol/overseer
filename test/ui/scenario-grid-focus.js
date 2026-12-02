// AC79: existing primary/grid focus must preserve independent Agent panes.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix}=require('./harness');
(async()=>{
 const s=new Session('grid-focus'),result={checks:[]};let cdp;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name)};
 // The standalone app has no tab strip (STANDALONE-AC-03): the native editors and focus come from the host probe.
 const active=()=>s.focusedEditor();
 const focus=title=>s.waitFocusedEditor(title);
 const tabs=async()=>(await s.editorSlots()).flat().map(l=>l.replace(/^\*/,''));
 try{
  const repo=makeRepo(path.join(s.root,'focus-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  const made=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo focus-audit; echo FOCUS-ONLY > b.txt'],prompt:'',title:'Focus agent',workspace_mode:'worktree'});
  await cdp.command('Overseer: Open Overseer View');await focus('Overseer');
  let home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  await home.eval(`document.querySelector('#task').value='Keep focus primary draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()`);
  let grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await focus('Agent grid');await grid.waitFor(`!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await grid.eval(`document.querySelector('.agent-grid-tile-head button').click()`);
  const agent=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(made.run.id)}&&!!document.querySelector('#view-mode')`,30000);
  await agent.waitFor(`document.body.dataset.rendererState==='ready'&&document.body.dataset.view==='chat'`,30000);await focus('Agent: Focus agent');
  await agent.eval(`document.querySelector('[data-view="chat"]').click()`);await agent.waitFor(`document.body.dataset.view==='chat'`,15000);
  await agent.eval(`const p=document.querySelector('#prompt');p.value='Keep full Agent draft';p.dispatchEvent(new Event('input',{bubbles:true}))`);
  const before=await tabs();
  for(let n=0;n<2;n++){
   await cdp.command('Overseer: Open Overseer View');await focus('Overseer');
   check('Open Overseer focuses primary without rebinding or closing panes '+n,await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep focus primary draft'`)&&JSON.stringify(await tabs())===JSON.stringify(before),{active:await active(),tabs:await tabs()});
   await cdp.command('Overseer: Toggle Agent Grid');await focus('Agent grid');
   check('reopening the visible grid focuses its existing pane '+n,JSON.stringify(await tabs())===JSON.stringify(before));
  }
  // An inactive editor's webview may be unloaded. Reopen the existing native
  // tab before inspecting its restored document, rather than using a dead CDP frame.
  // No tabs to click in the standalone app: Back to the Agent focuses the existing Agent view as it was
  // (selecting the row again would open it anew on Audit).
  await cdp.command('Overseer: Back to the Agent');await focus('Agent: Focus agent');
  const restoredAgent=await s.agentView(made.run.id);
  await restoredAgent.waitFor(`document.body.dataset.view==='chat'&&!!document.querySelector('#prompt')`,15000);
  check('full Agent draft survives primary/grid navigation',await restoredAgent.eval(`document.querySelector('#prompt').value==='Keep full Agent draft'`));
  await cdp.command('Overseer: Toggle Agent Grid');await focus('Agent grid');
  await s.screenshot('primary-grid-agent-focus');
  const beforeReload=await cdp.evalWorkbench('performance.timeOrigin');
  await cdp.command('Developer: Reload Window');
  await cdp.waitFor(`performance.timeOrigin!==${JSON.stringify(beforeReload)} && !!document.querySelector('.monaco-workbench .part.activitybar')`,30000,'new workbench document after Reload');
  cdp=await s.connect();
  // Reconnection sees the workbench before asynchronous webview restoration.
  // Observe the selected Grid's actual loaded state before issuing new input.
  const restoredGrid=await s.editorView(`document.body.dataset.gridOnly==='1'&&document.body.dataset.ready==='1'&&!!document.querySelector('.agent-grid-board')`);
  await restoredGrid.waitFor(`!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await focus('Agent grid');
  await cdp.command('Overseer: Open Overseer View');await focus('Overseer');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  check('reload and Open Overseer preserve primary draft and lazy Agent/grid identities',await home.eval(`document.querySelector('#task').value==='Keep focus primary draft'`)&&(await tabs()).filter(t=>/^Agent: Focus agent(?:,|$)/.test(t)).length===1&&(await tabs()).filter(t=>/^Agent grid(?:,|$)/.test(t)).length===1,await tabs());
  check('no renderer exceptions',cdp.errors.length===0,cdp.errors);
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{result.tabs=await tabs();result.active=await active();await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);try{await s.quit()}finally{clearTimeout(timer);processes.reap([s.root]);s.stopDaemon()}if(result.error)process.exitCode=1;else console.log('SCENARIO PASSED '+s.root)}
})();
