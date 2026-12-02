// AC106, AC-66: current primary/Agent/grid and optional views, Jump to (⌥⌘M and the Overseer app menu) and native cleanup.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,until}=require('./harness');
(async()=>{
 const s=new Session('windows'),result={root:s.root,checks:[]};let cdp;const connections=[];
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name)};
 // The standalone app has no tab strip (STANDALONE-AC-03): its editors, in every window, and the focused
 // one come from the host probe.
 const inventory=async()=>{const tabs=await s.hostProbe.tabs();return{tabs:tabs.map(t=>t.label),groups:new Set(tabs.map(t=>t.column)).size,empty:await cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .editor-group-container')].filter(g=>g.offsetParent&&g.classList.contains('empty')).length`)}};
 const active=async title=>{if(await until(()=>s.focusedEditor(),l=>l===title,15000,200)!==title)throw Error('Timed out waiting for focused '+title)};
 const command=async name=>home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)}})`);
 let home;
 const closed=()=>cdp.waitFor(`!document.querySelector('.quick-input-widget')?.getClientRects().length`,5000,'previous picker closed');
 const dismiss=async()=>{await cdp.focusWorkbench();await cdp.key('Escape');await closed()};
 const rows=()=>cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map(r=>r.getAttribute('aria-label')||r.textContent.trim())`);
 const map=async()=>{await closed();await cdp.focusWorkbench();await cdp.key('m',{meta:true,alt:true});await cdp.waitQuickTitle('Jump To');return rows()};
 const choose=async(kind,title)=>{
  await map();const row=await cdp.waitFor(`(()=>{const e=[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r=>(r.querySelector('.label-name')?.textContent.trim()||'')===${JSON.stringify(kind)});if(!e)return null;const b=e.getBoundingClientRect();return{x:b.left+b.width/2,y:b.top+b.height/2}})()`,5000,'map '+kind);
  await cdp.click(row.x,row.y);await closed();await active(title);
 };
 try{
  const repo=makeRepo(path.join(s.root,'windows-repo'),{dirty:false});
  // Tab elements are this check's way to read the active editor; the standalone app's own CSS still hides them.
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false,'workbench.editor.showTabs':'multiple'});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();connections.push(cdp);await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  await cdp.command('Overseer: Open Overseer View');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  // AC-66: no "Where am I" pin; Overseer › Jump To and ⌥⌘M go to each piece.
  check('Overseer chat has no Where am I pin',await home.eval(`!document.querySelector('#home-where')&&![...document.querySelectorAll('button')].some(b=>/Where am I/.test(b.getAttribute('aria-label')||b.title||''))`));
  await home.eval(`document.querySelector('#task').value='Keep map orchestration draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}))`);
  const A=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo alpha-map; echo ALPHA > a.txt'],prompt:'',title:'Alpha agent',workspace_mode:'worktree'});
  const B=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo bravo-map; echo BRAVO > b.txt'],prompt:'',title:'Bravo agent',workspace_mode:'worktree'});
  for(let n=0;n<60&&s.ctl('state').runs.some(r=>['queued','starting','running'].includes(r.status));n++)await delay(100);
  // The standalone app's surfaces: Overseer chat, the Agent grid and the Agent view in their fixed slots,
  // and the full form in a tool window of its own. (An Agent chat dragged into a tab strip and run output
  // panels were VS Code surfaces; the standalone app has neither, STANDALONE-AC-03.)
  for(let n=0;n<2;n++){await command('overseer.openCenter');await active('Overseer');await s.showGridFrom(home);await cdp.command('Overseer: Toggle Agent Grid');await active('Agent grid')}
  const alphaGridButton = '[data-run="' + A.run.id + '"] .agent-grid-tile-head button';
  for(let n=0;n<2;n++){
   const button = JSON.stringify(alphaGridButton);
   const grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector(${button})`);
   await grid.eval(`document.querySelector(${button}).click()`);
   await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(A.run.id)}&&document.body.dataset.rendererState==='ready'`,60000);
   await active('Agent: Alpha agent');
   await cdp.command('Overseer: Toggle Agent Grid');await active('Agent grid');
  }
  for(let n=0;n<2;n++){await s.selectAgent('Alpha agent',{settle:300});await active('Agent: Alpha agent')}
  for(let n=0;n<2;n++){await home.eval(`window.overseerApi.postMessage({type:'command',command:'overseer.openReview'})`);await active('Agent: Alpha agent')}
  for(let n=0;n<2;n++)await command('overseer.newTask');
  let form=await cdp.webview(`!!document.querySelector('#close-form')&&!!document.querySelector('#prompt')&&!!document.querySelector('#harnesses .tile')`,30000);await form.eval(`document.querySelector('#prompt').value='Keep full form draft';document.querySelector('#prompt').dispatchEvent(new Event('input',{bubbles:true}))`);
  const want=['Overseer','Agent grid','Agent: Alpha agent','New Agent'];
  const opened=await until(inventory,v=>want.every(t=>v.tabs.includes(t)),15000,200);result.opened=opened;
  check('repeated sidebar, command and grid opening keeps one of each current surface',want.every(t=>opened.tabs.filter(x=>x===t).length===1)&&opened.empty===0,opened);
  await command('overseer.openCenter');await active('Overseer');
  await cdp.focusWorkbench();await cdp.key('m',{meta:true,alt:true});await cdp.waitQuickTitle('Jump To');const listed=await rows();result.mapRows=listed;
  check('Jump to lists each piece of Overseer once, with no full form and no editor groups',['Hierarchy','Overseer Chat','Agent View','Agent Chat','Agent Grid'].every(t=>listed.filter(r=>r.includes(t)).length===1)&&!listed.some(r=>/Full form|Editor group/.test(r)),listed);
  await s.screenshot('jump-to-pieces');await dismiss();
  for(const [kind,title]of [['Agent Grid','Agent grid'],['Agent View','Agent: Alpha agent'],['Overseer Chat','Overseer']]){await choose(kind,title);check('Jump to focuses '+kind,true,await inventory())}
  // The Overseer app menu's Jump To (the native coordinator's menu of the hidden app).
  if(s.quiet){
   // The coordinator adds it to Code OSS's menu, and again whenever Code OSS rebuilds its menu.
   const items=await until(()=>s.quiet.main(`(()=>{const m=require('electron').Menu.getApplicationMenu();const j=m&&m.getMenuItemById('overseer-jump');return j?j.submenu.items.filter(i=>i.type!=='separator').map(i=>[i.label,i.accelerator||'']):null})()`),Array.isArray,15000,500);
   check('the Overseer app menu has Jump To with every piece',Array.isArray(items)&&['Hierarchy','Overseer Chat','Agent View','Agent Chat','Agent Grid','Jump To…'].every(l=>items.some(i=>i[0]===l)),items);
   await s.quiet.main(`require('electron').Menu.getApplicationMenu().getMenuItemById('overseer-jump-grid').click()`);await active('Agent grid');
   await s.quiet.main(`require('electron').Menu.getApplicationMenu().getMenuItemById('overseer-jump-chat').click()`);await active('Overseer');
   check('Overseer › Jump To › Agent Grid and Overseer Chat go there',true);
  }
  await choose('Agent View','Agent: Alpha agent');const agent=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(A.run.id)}&&!!document.querySelector('#view-mode')&&document.body.dataset.rendererState==='ready'&&document.visibilityState==='visible'`,30000);
  check('the Agent view has no Where am I pin',await agent.eval(`!document.querySelector('#where')`));
  await s.screenshot('agent-and-independent-views');
  await choose('Agent Grid','Agent grid');await cdp.command('Developer: Reload Window');await delay(500);cdp=await s.connect();connections.push(cdp);
  await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`,60000);
  await cdp.command('Overseer: Open Overseer View');await active('Overseer');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  for(const [kind,title]of [['Agent View','Agent: Alpha agent'],['Agent Grid','Agent grid'],['Overseer Chat','Overseer']])await choose(kind,title);
  for(let n=0;n<2;n++)await command('overseer.newTask');
  form=await cdp.webview(`!!document.querySelector('#close-form')&&!!document.querySelector('#prompt')&&!!document.querySelector('#harnesses .tile')`,30000);check('full form draft survives reload',await form.eval(`document.querySelector('#prompt').value==='Keep full form draft'`));
  const restored=await until(inventory,v=>want.every(t=>v.tabs.includes(t)),15000,200);check('reload map focuses live and lazily restored surfaces without duplicates',want.every(t=>restored.tabs.filter(x=>x===t).length===1)&&restored.empty===0,restored);
  await cdp.command('Overseer: Open Overseer View');await active('Overseer');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  check('primary draft survives every map jump and reload',await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep map orchestration draft'`));
  await s.screenshot('map-primary');check('no renderer exceptions',connections.every(c=>c.errors.length===0),connections.flatMap(c=>c.errors));
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{result.inventory=await inventory();result.agentViews=[];for(const f of await cdp.webviews(`!!document.querySelector('#view-mode')&&document.body.dataset.embedded!=='true'`))result.agentViews.push(await f.eval(`({body:{...document.body.dataset},title:document.title,text:document.body.innerText.slice(0,350)})`));result.quick=await cdp.quickInputState();await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);try{await s.quit()}finally{clearTimeout(timer);processes.reap([s.root])}if(result.error)process.exitCode=1;else console.log('SCENARIO PASSED '+s.root)}
})();
