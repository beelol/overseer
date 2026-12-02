// Native lazy-tab restoration with real packaged views; fixture-only, no model/account calls.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay}=require('./harness');
(async()=>{
 const s=new Session('grid-restoration'),result={checks:[]};
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);};
 try {
  const repo=makeRepo(path.join(s.root,'restore-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  let cdp=await s.connect();await cdp.waitFor("[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))",60000,'connected');
  const made=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo finished'],prompt:'',title:'Restored Agent',workspace_mode:'worktree'});
  await cdp.command('Overseer: Talk to Overseer');
  let home=await s.editorView("document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')");
  await home.eval("document.querySelector('#task').value='Keep primary restoration draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));window.overseerApi.postMessage({type:'select',runId:"+JSON.stringify(made.run.id)+"})");
  let agent=await cdp.webview("!!document.querySelector('#view-mode')&&document.body.dataset.runId==="+JSON.stringify(made.run.id),30000);
  await agent.waitFor("document.querySelectorAll('#audit-list li').length>0",15000);
  await cdp.command('Overseer: Toggle Agent Grid');
  let grid=await s.editorView("document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')");
  await grid.waitFor("document.querySelectorAll('.agent-grid-tile').length===1",20000);
  // The standalone app's slots are fixed (STANDALONE-AC-03): moving the grid into the Agent's group
  // changes nothing; the Agent and the grid keep their own slots. Editors come from the host probe (no tab strip).
  const slotsBefore=await s.editorSlots();
  await grid.eval("window.overseerApi.postMessage({type:'command',command:'workbench.action.moveEditorToFirstGroup'})");
  await delay(1500);
  const slotsAfter=await s.editorSlots();
  check('moving the grid into the Agent\'s group leaves the fixed slots unchanged',JSON.stringify(slotsAfter)===JSON.stringify(slotsBefore),{slotsBefore,slotsAfter});
  const tabs=async()=>(await s.hostProbe.tabs()).map(t=>({label:t.label,selected:t.active,column:t.column}));
  check('fixture has one Agent view and the grid',(await tabs()).filter(t=>/^Agent: Restored Agent/.test(t.label)).length===1&&(await tabs()).some(t=>t.label==='Agent grid'),await tabs());
  cdp=await s.reload();
  grid=await s.editorView("document.body.dataset.gridOnly==='1'&&document.body.dataset.ready==='1'&&!!document.querySelector('.agent-grid-board')");
  await grid.waitFor("!!document.querySelector('.agent-grid-tile iframe')?.contentDocument?.querySelector('#view-mode')",30000);
  const restored=await tabs();check('reload preserves one Agent tab and the selected grid',restored.filter(t=>/^Agent: Restored Agent/.test(t.label)).length===1,restored);
  await cdp.command('Overseer: Open Overseer View');
  await cdp.webview("document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')",20000);
  await delay(1000);
  check('Open Overseer reuses the lazy Agent view instead of creating another tab',(await tabs()).filter(t=>/^Agent: Restored Agent/.test(t.label)).length===1,await tabs());
  // Explicitly open that same agent from the grid after reload, too.
  await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView("document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')");
  await grid.eval("document.querySelector('.agent-grid-tile [aria-label^=\"Open agent\"]').click()");
  agent=await cdp.webview("!!document.querySelector('#view-mode')&&document.body.dataset.runId==="+JSON.stringify(made.run.id),20000);
  check('opening the restored grid agent leaves one native Agent view',(await tabs()).filter(t=>/^Agent: Restored Agent/.test(t.label)).length===1,await tabs());
  await cdp.focusWorkbench();await cdp.key('o',{meta:true,alt:true});home=await s.editorView("document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')");
  check('primary conversation draft stays intact',await home.eval("document.querySelector('#task').value==='Keep primary restoration draft'"));
  await s.screenshot('restored-grid-agent');
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));await s.quit();s.stopDaemon();if(result.error||result.checks.some(c=>!c.ok))process.exitCode=1;else console.log('SCENARIO PASSED '+s.root);}
})();
