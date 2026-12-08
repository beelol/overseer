// AC79: real rapid commands keep the last requested native view, without a model turn.
// EXCLUSIVE: asserts which view holds focus after rapid view commands (the focused Agent grid); beside other scenarios focus did not settle within its wait, alone it passes.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,until}=require('./harness');
(async()=>{
 const s=new Session('view-navigation-order'),result={root:s.root,checks:[]};let cdp;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name)};
 // No tab strip in the standalone app (STANDALONE-AC-03): editors and focus come from the host probe.
 const activeTab=()=>s.focusedEditor();
 const focus=title=>s.waitFocusedEditor(title).catch(async error=>{s.note('focus diagnostics',{wanted:title,active:await activeTab(),focused:await cdp.evalWorkbench(`document.activeElement?.className`)});throw error});
 // Rapid view commands go through the extension host, back to back: a webview may run only its
 // allowlisted actions (webview-commands.js), and overseer.talk and overseer.selectRun are not among them.
 const rapid=async(...commands)=>{const tickets=[];for(const [command,args] of commands)tickets.push(await s.hostProbe.begin(command,args||[]));for(const ticket of tickets)await s.hostProbe.finish(ticket,30000)};
 const inventory=async()=>({tabs:(await s.hostProbe.tabs()).map(t=>t.label),empty:await cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .editor-group-container')].filter(g=>g.offsetParent&&g.classList.contains('empty')).length`)});
 try{
  const repo=makeRepo(path.join(s.root,'repo'),{dirty:false});s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false});s.install(latestVsix());s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');await cdp.command('Overseer: Open Overseer View');await focus('Overseer');
  const home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  await home.eval(`window.overseerApi.postMessage({type:'start',form:{repo:${JSON.stringify(repo)},harness:'generic',program:'/bin/echo',args:'["ordered-navigation"]',prompt:'Direct navigation fixture',mode:'worktree'}})`);
  const direct=(await until(()=>s.ctl('state').runs.find(r=>r.title==='Direct navigation fixture'),Boolean,30000,200))?.id;if(!direct)throw Error('The composer did not start the agent');
  await s.agentView(direct);
  await rapid(['overseer.talk'],['overseer.toggleGrid',[{open:true}]]);
  await home.waitFor(`window.__overseer.mode()==='composer'`,15000);await focus('Agent grid');let grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#audit-list li')`,30000);await focus('Agent grid');check('rapid Talk then grid leaves the grid focused after Talk completes',await home.eval(`window.__overseer.mode()==='composer'`));
  await grid.eval(`const q=document.querySelector('[aria-label="Filter agents"]');q.value='Direct navigation';q.dispatchEvent(new Event('input',{bubbles:true}))`);
  await home.eval(`document.querySelector('#task').value='Keep ordered navigation draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}))`);await rapid(['overseer.toggleGrid',[{open:true}]],['overseer.talk']);
  await focus('Overseer');check('rapid grid then Talk leaves the primary focused and its draft intact',await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep ordered navigation draft'`));
  await rapid(['overseer.selectRun',[direct]],['overseer.toggleGrid',[{open:true}]]);
  // The selected Agent opens in the Agent view slot; the later grid request takes the focus.
  if(!await until(async()=>(await s.hostProbe.tabs()).some(t=>t.label.startsWith('Agent: Direct navigation fixture')),Boolean,30000,200))throw Error('Timed out waiting for selected Agent view');await focus('Agent grid');
  check('grid intent after Agent selection wins without rebinding primary',await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep ordered navigation draft'`));
  grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);check('rapid transitions preserve the grid query',await grid.eval(`document.querySelector('[aria-label="Filter agents"]').value==='Direct navigation'`));
  const native=await inventory();check('one grid and primary remain with no empty group',native.empty===0&&native.tabs.filter(t=>t==='Agent grid').length===1&&native.tabs.filter(t=>t==='Overseer').length===1,native);
  // A loaded machine: the primary answers Talk after the host stopped waiting (release
  // runs). That late answer turns to the composer without taking the keyboard from the later grid.
  await home.eval(`window.__lateTalk=0;window.addEventListener('message',e=>{if(e.data?.type==='askOverseer'&&!e.data.late){e.stopImmediatePropagation();setTimeout(()=>{window.dispatchEvent(new MessageEvent('message',{data:{...e.data,late:1}}));window.__lateTalk=Date.now()},2500)}},true)`);await rapid(['overseer.talk'],['overseer.toggleGrid',[{open:true}]]);
  await home.waitFor(`window.__lateTalk>0`,30000);await new Promise(r=>setTimeout(r,1500));
  check('a slow primary answering Talk late leaves the later grid focused',await activeTab()==='Agent grid'&&await home.eval(`window.__overseer.mode()==='composer'`),{active:await activeTab()});
  await s.screenshot('ordered-agent-grid-primary');check('no renderer exceptions',cdp.errors.length===0,cdp.errors);
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{result.inventory=await inventory();result.quick=await cdp.quickInputState();await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);try{await s.quit()}finally{clearTimeout(timer);processes.reap([s.root]);s.stopDaemon()}if(result.error)process.exitCode=1;else console.log('SCENARIO PASSED '+s.root)}
})();
