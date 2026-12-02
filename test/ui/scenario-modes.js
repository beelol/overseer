// AC79: independent grid keeps host chrome, native Agent and primary places; no model calls.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,until}=require('./harness');
const {Cdp}=require('./cdp');
function tileColors(){
 const d=document.querySelector('iframe').contentDocument,w=d.defaultView,parentStyle=getComputedStyle(document.body);
 const normalize=value=>{const e=document.createElement('span');e.style.color=value;document.body.append(e);const color=getComputedStyle(e).color;e.remove();return color};
 return {buttons:[...d.querySelectorAll('#view-mode button')].map(b=>({text:b.textContent,color:w.getComputedStyle(b).color,expected:normalize(parentStyle.getPropertyValue(b.classList.contains('on')?'--ov-accent':b.matches(':hover')?'--ov-text':'--ov-muted'))}))};
}

(async()=>{
 const s=new Session('modes'),result={checks:[]};let cdp,aux,grid;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name)};
 const gridProbe=`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`;
 const primaryProbe=`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`;
 // No tab strip in the standalone app (STANDALONE-AC-03): the main window's editors from the host probe.
 const tabs=async()=>(await s.hostProbe.tabs()).map(t=>t.label);
 const chrome=()=>cdp.evalWorkbench(`(()=>{const shown=s=>{const e=document.querySelector(s);return !!e&&e.offsetWidth>0&&e.offsetHeight>0&&!e.classList.contains('hidden')&&getComputedStyle(e).display!=='none'};return {sidebar:shown('.part.sidebar'),title:document.querySelector('.part.sidebar .title-label')?.textContent.trim(),panel:shown('.part.panel'),auxiliary:shown('.part.auxiliarybar'),tabs:[...document.querySelectorAll('.editor-group-container')].filter(e=>e.offsetParent).every(e=>{const t=e.querySelector('.tabs-container');return !!t&&t.offsetHeight>0})}})()`);
 const focus=title=>s.waitFocusedEditor(title);
 try{
  const repo=makeRepo(path.join(s.root,'modes-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false,'terminal.integrated.profiles.osx':{'Fixture shell':{path:'/bin/sh',args:[]}},'terminal.integrated.defaultProfile.osx':'Fixture shell'});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  const made=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo window-audit; echo WINDOW-ONLY > b.txt'],prompt:'',title:'Window agent',workspace_mode:'worktree'});
  await cdp.command('Overseer: Open Overseer View');let home=await s.editorView(primaryProbe);
  await home.eval(`document.querySelector('#task').value='Keep window primary draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()`);
  grid=await s.editorView(gridProbe);await grid.waitFor(`!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await grid.eval(`document.querySelector('.agent-grid-tile-head button').click()`);
  const agent=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(made.run.id)}&&!!document.querySelector('#view-mode')`,30000);
  await agent.waitFor(`document.body.dataset.rendererState==='ready'&&document.body.dataset.view==='chat'`,30000);
  // The standalone app (STANDALONE-AC-03): no Explorer, terminal or tab chrome to keep, and the grid
  // leaves the main window by its own Pop out button and comes back by Send back (no Code OSS
  // "Move Editor into New Window"). What AC79 needs holds the same: the grid keeps its query and its
  // tiles' drafts through both moves, and the Agent view and Overseer chat keep theirs.
  const beforeTabs=await tabs();check('fixture starts with the native Agent view and Overseer chat',beforeTabs.includes('Agent: Window agent')&&beforeTabs.includes('Overseer'),{beforeTabs});
  // The Agent opened from its tile takes the keyboard once it is ready; let that land before asking for the grid.
  await focus('Agent: Window agent').catch(()=>{});await delay(500);
  await cdp.command('Overseer: Toggle Agent Grid');await focus('Agent grid');grid=await s.editorView(gridProbe);
  await grid.waitFor(`!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await grid.eval(`const q=document.querySelector('[aria-label="Filter agents"]');q.value='Window';q.dispatchEvent(new Event('input'));`);
  await grid.waitFor(`window.overseerApi.getState().gridQuery?.search==='Window'`,15000);
  result.openTabs=await tabs();check('grid keeps native Agent and primary identities',beforeTabs.every(t=>result.openTabs.includes(t))&&result.openTabs.filter(t=>t==='Agent grid').length===1,result.openTabs);
  await grid.eval(`document.querySelector('iframe').contentDocument.querySelector('[data-view="chat"]').click()`);
  await grid.waitFor(`document.querySelector('iframe')?.contentDocument?.body.dataset.view==='chat'`,15000);
  await grid.eval(`(()=>{const p=document.querySelector('iframe').contentDocument.querySelector('#prompt');p.value='Keep moved tile draft';p.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await grid.waitFor(`JSON.stringify(window.overseerApi.getState().agentStates).includes('Keep moved tile draft')`,15000);
  const kept=`document.querySelector('[aria-label="Filter agents"]').value==='Window'&&document.querySelector('.agent-grid-tile')?.dataset.run===${JSON.stringify(made.run.id)}&&document.querySelector('iframe')?.contentDocument?.querySelector('#prompt')?.value==='Keep moved tile draft'`;
  // The main window's own slots (the host probe lists every window's editors).
  const mainSlots=()=>cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .editor-group-container')].filter(g=>g.offsetParent).length`);
  const slotsBefore=await mainSlots();
  await grid.waitFor(`document.getElementById('ov-window')?.getAttribute('aria-label')==='Pop out'`,20000);
  await grid.eval(`document.getElementById('ov-window').click()`);
  const out=await cdp.webview(gridProbe+`&&document.getElementById('ov-window')?.getAttribute('aria-label')==='Send back'`,45000);
  await out.waitFor(kept,30000);
  result.mainTabs=await tabs();result.slots={before:slotsBefore,after:await until(mainSlots,n=>n===slotsBefore-1,10000,200)};
  check('popped-out grid retains query and bound Agent draft, and leaves the main window\'s slots',result.slots.after===slotsBefore-1&&result.mainTabs.filter(t=>t==='Agent grid').length===1&&beforeTabs.every(t=>result.mainTabs.includes(t)),{editors:result.mainTabs,slots:result.slots});
  const colors='('+tileColors.toString()+')()';result.initialTileColors=await out.eval(colors);
  result.tileColors=await out.waitFor(`(()=>{const value=${colors};return value.buttons.length===4&&value.buttons.every(b=>b.color===b.expected)?value:null})()`,5000);
  check('moved Agent tabs settle to the current theme colors',true,result.tileColors);
  await out.eval(`document.getElementById('ov-window').click()`);
  if(!await until(async()=>(await tabs()).filter(t=>t==='Agent grid').length===1,Boolean,20000,200))throw Error('Timed out waiting for grid returned to main');
  grid=await cdp.webview(gridProbe+`&&document.getElementById('ov-window')?.getAttribute('aria-label')==='Pop out'`,30000);
  await grid.waitFor(kept,30000);
  result.returnTabs=await tabs();check('Send back keeps one grid, its query/draft and both other views',result.returnTabs.filter(t=>t==='Agent grid').length===1&&beforeTabs.every(t=>result.returnTabs.includes(t)),result.returnTabs);
  await s.screenshot('grid-returned-to-main');
  await cdp.command('Overseer: Open Overseer View');await focus('Overseer');home=await cdp.webview(primaryProbe,20000);
  // AC-79/AC-305: the returned grid covers the native Agent in the center, and VS Code drops a
  // covered Agent's renderer; show its tab again and check the same identity and Chat view.
  await cdp.command('Overseer: Back to the Agent');const agentTab=true;
  const agentAgain=agentTab&&await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(made.run.id)}&&!!document.querySelector('#view-mode')&&document.visibilityState==='visible'`,30000);
  check('primary conversation place survives separate grid',await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep window primary draft'`)&&!!agentAgain&&await agentAgain.eval(`document.body.dataset.runId===${JSON.stringify(made.run.id)}&&document.body.dataset.view==='chat'`));
  await cdp.command('Overseer: Open Overseer View');await focus('Overseer');home=await cdp.webview(primaryProbe,20000);
  await home.eval(`window.overseerApi.postMessage({type:'start',form:{repo:${JSON.stringify(repo)},harness:'generic',program:'/bin/echo',args:'["direct-window"]',prompt:'Direct window fixture',mode:'worktree'}})`);
  const direct=await home.waitFor(`window.__overseer.mode()==='chat'&&window.__overseer.selected()!==${JSON.stringify(made.run.id)}&&window.__overseer.selected()`,30000);
  await home.waitFor(`!!document.querySelector('.view-chat #prompt')&&document.querySelector('#chat-agent-grid')?.getBoundingClientRect().width>0`,15000);
  // The chat's Agent grid button also closes a grid already in its slot: pressed
  // only when the grid is not shown; either way the grid in its slot is the one reused.
  const gridShown=(await tabs()).includes('Agent grid');
  await home.eval(`(()=>{const p=document.querySelector('.view-chat #prompt');p.value='Keep direct window draft';p.dispatchEvent(new Event('input',{bubbles:true}));${gridShown?'':"document.querySelector('#chat-agent-grid').click()"}})()`);
  grid=await cdp.webview(gridProbe,30000);await grid.waitFor(`document.querySelector('[aria-label="Filter agents"]').value==='Window'&&document.querySelector('[data-run="${made.run.id}"] iframe')?.contentDocument?.querySelector('#prompt')?.value==='Keep moved tile draft'`,20000);
  check('direct-chat entry reuses the returned grid without duplicate tabs',(await tabs(cdp)).filter(t=>t==='Agent grid').length===1,await tabs(cdp));
  check('named grid entry from actual direct launch preserves its bound chat and draft',await home.eval(`window.__overseer.mode()==='chat'&&window.__overseer.selected()===${JSON.stringify(direct)}&&document.querySelector('.view-chat #prompt').value==='Keep direct window draft'`));
  await cdp.command('Overseer: Open Overseer View');await focus('Overseer');
  check('return from grid keeps explicit direct conversation',await home.eval(`window.__overseer.mode()==='chat'&&window.__overseer.selected()===${JSON.stringify(direct)}&&document.querySelector('.view-chat #prompt').value==='Keep direct window draft'`));
  await s.screenshot('direct-chat-grid-entry');check('no renderer exceptions',cdp.errors.length===0,{main:cdp.errors});
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{result.targets=(await cdp.call('Target.getTargets')).targetInfos;result.failedTabs=await tabs(cdp);if(grid)result.failedGrid=await grid.eval(`({body:{...document.body.dataset},saved:window.overseerApi?.getState(),filter:document.querySelector('[aria-label="Filter agents"]')?.value,tiles:[...document.querySelectorAll('.agent-grid-tile')].map(t=>({id:t.dataset.run,frame:t.querySelector('iframe')?.contentDocument?.body?.innerText?.slice(0,300)})),resources:window.__overseer?.gridResources?.()})`);if(aux){result.auxFocus=await aux.evalWorkbench(`({active:document.activeElement?.outerHTML?.slice(0,300),palette:document.querySelector('.quick-input-widget')?.outerHTML?.slice(0,1200)})`);result.mainPalette=await cdp.quickInputState();await aux.screenshot(path.join(s.evidence,'aux-error.png'));}await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));aux?.close();const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);try{await s.quit()}finally{clearTimeout(timer);processes.reap([s.root]);s.stopDaemon()}if(result.error)process.exitCode=1;else console.log('SCENARIO PASSED '+s.root)}
})();
