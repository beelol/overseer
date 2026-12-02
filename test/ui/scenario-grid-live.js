// Real packaged Agent-grid controls and timing, using synthetic native protocol fixtures only.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,repoRoot}=require('./harness');
function installMetrics(){
 const perf=window.__liveGridPerf={samples:{},lag:{},messages:{},stops:[]};
 for(const tile of document.querySelectorAll('.agent-grid-tile')){
  const id=tile.dataset.run,frame=tile.querySelector('iframe'),doc=frame.contentDocument,win=frame.contentWindow,seen=new Set();
  perf.samples[id]=[];perf.lag[id]=[];perf.messages[id]={metadata:0,activity:0};
  const listener=event=>{if(event.data?.type==='overseer')perf.messages[id].metadata++;if(event.data?.type==='activity')perf.messages[id].activity++;};win.addEventListener('message',listener);
  const sample=span=>{
   const m=/grid-tick (\d+) (\d+)/.exec(span.textContent);
   if(!m||seen.has(m[0]))return;
   seen.add(m[0]);perf.samples[id].push(Date.now()-Number(m[1]));
  };
  const selector='#audit-list li .audit-summary'; // one-line Audit rows: the summary carries the line
  const observe=records=>{
   const changed=new Set();
   for(const record of records){
    const target=record.target.nodeType===1?record.target:record.target.parentElement;
    const containing=target?.closest(selector);
    if(containing)changed.add(containing);
    for(const node of record.addedNodes){
     if(node.nodeType!==1)continue;
     if(node.matches(selector))changed.add(node);
     for(const span of node.querySelectorAll(selector))changed.add(span);
    }
   }
   for(const span of changed)if(span.isConnected)sample(span);
  };
  const observer=new win.MutationObserver(observe);observer.observe(doc.querySelector('#audit-list'),{childList:true,subtree:true,characterData:true});
  let last=win.performance.now();const timer=win.setInterval(()=>{const now=win.performance.now();perf.lag[id].push(Math.max(0,now-last-25));last=now;},25);
  perf.stops.push(()=>{observer.disconnect();win.clearInterval(timer);win.removeEventListener('message',listener);});
 }
}
function metrics(){
 const p95=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length*.95)]||0,p=window.__liveGridPerf;
 p.stops.forEach(stop=>stop());return Object.keys(p.samples).map(id=>({id,samples:p.samples[id].length,latP95:p95(p.samples[id]),latMax:Math.max(...p.samples[id]),lagN:p.lag[id].length,lagP95:p95(p.lag[id]),messages:p.messages[id]}));
}
(async()=>{
 const s=new Session('grid-live'),result={checks:[]},made=[];
 const profiling=process.env.OVERSEER_GRID_PROFILE_ONLY==='1'||process.env.OVERSEER_GRID_CAPTURE==='1';
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);};
 const gate=path.join(s.root,'stream-gate'),edit=path.join(s.root,'edit-gate'),release=path.join(s.root,'release-gate');
 const frame=id=>"document.querySelector('[data-run=\""+id+"\"] iframe')";
 const doc=id=>frame(id)+'.contentDocument';
 try{
  const repo=makeRepo(path.join(s.root,'live-repo'),{dirty:false}),system=path.join(s.root,'system');
  fs.mkdirSync(path.join(system,'.claude'),{recursive:true});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode',OVERSEER_CLAUDE_PATH:path.join(repoRoot,'fixtures/fake-harness/claude-fixture.js'),OVERSEER_TEST_SYSTEM_HOME:system,
   CLAUDE_FIXTURE_MODE:'grid-live',CLAUDE_FIXTURE_GRID_GATE:gate,CLAUDE_FIXTURE_GRID_EDIT:edit,CLAUDE_FIXTURE_GRID_RELEASE:release,
   OVERSEER_HARNESS_ENV_PASSTHROUGH:'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_GRID_GATE,CLAUDE_FIXTURE_GRID_EDIT,CLAUDE_FIXTURE_GRID_RELEASE'});
  let cdp=await s.connect();await cdp.waitFor("[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))",60000,'connected');
  s.note('fixture daemon connected; preparing private worktrees/profiles');
  for(let i=0;i<3;i++){
   const prior=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo retained'],prompt:'',title:'Prior '+i,workspace_mode:'worktree'});
   for(let n=0;n<60&&!['completed','failed','interrupted'].includes(s.ctl('state').runs.find(r=>r.id===prior.run.id).status);n++)await delay(50);
  }
  for(let i=0;i<9;i++){
   const profile=s.ctl('profile.create',{name:'Grid fixture '+i,harness:'claude'});
   fs.writeFileSync(path.join(profile.home,'claude','fixture-account.json'),JSON.stringify({email:'grid-'+i+'@example.test',plan:'fixture',orgId:'grid-org-'+i}));
   const status=s.ctl('profile.status',{id:profile.id});if(!status.logged_in)throw Error('Private fixture profile is not ready');
   s.note('private profile ready',{index:i});
   made.push(s.ctl('task.create',{repo,harness:'claude',profile_id:profile.id,prompt:'Grid '+i+(i<2?' approval':' editor'),title:'Live '+i,workspace_mode:'worktree'}));
  }
  await cdp.command('Overseer: Talk to Overseer');let home=await s.editorView("!!document.querySelector('#home-agent-grid')&&document.body.dataset.gridOnly!=='1'");
  await home.eval("document.querySelector('#task').value='Keep live-grid orchestration draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()");
  let grid=await s.editorView("document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')");
  await grid.eval("document.querySelector('[aria-label=\"Sort agents\"]').value='name';document.querySelector('[aria-label=\"Sort agents\"]').dispatchEvent(new Event('change'))");
  // Tiles keep a 320 px minimum row (dashboard.css: room for each Agent's controls and code), so
  // three rows of nine need a window about 1200 px tall to show every tile without scrolling.
  if(process.env.OVERSEER_GRID_NARROW!=='1'&&await grid.eval("document.querySelector('.agent-grid-board').getBoundingClientRect().height<960||document.querySelector('.agent-grid-board').getBoundingClientRect().width<800")){
   await s.quiet.main(`(() => {
    const windows = require('electron').BrowserWindow.getAllWindows();
    if (windows.length !== 1 || windows[0].getOpacity() !== 0) throw Error('Expected one hidden Grid fixture window');
    // The hidden window is capped by the display it opens on (a laptop screen is ~1100 pt tall):
    // put it on the tallest display, and zoom out only if none can hold 1200 pt.
    const { screen } = require('electron');
    const area = screen.getAllDisplays().map(d => d.workArea).sort((a, b) => b.height - a.height)[0];
    const height = Math.min(1200, area.height);
    windows[0].setBounds({ x: area.x, y: area.y, width: Math.min(1440, area.width), height });
    if (height < 1200) windows[0].webContents.setZoomFactor(height / 1200);
   })()`);
   // The standalone app's grid is the narrow middle slot (STANDALONE-AC-03): zoomed out further until
   // the slot is about 830 CSS px wide, three tiles across, as the owner's wide window would show it.
   await delay(800);
   const slotWidth=await grid.eval("document.querySelector('.agent-grid-board').getBoundingClientRect().width");
   if(slotWidth<800)await s.quiet.main(`(() => { const w = require('electron').BrowserWindow.getAllWindows()[0]; const z = w.webContents.getZoomFactor(); w.webContents.setZoomFactor(Math.max(0.25, z * ${slotWidth} / 830)); })()`);
   // The standalone app keeps its agents list and fixed slots (STANDALONE-AC-03; no closing the side
   // bar or maximizing a group): the taller window is what gives three 320 px rows room.
   try {
    await grid.waitFor("document.querySelector('.agent-grid-board').getBoundingClientRect().height>=960&&document.querySelector('.agent-grid-board').getBoundingClientRect().width>=800",15000);
   } catch(error) {
    s.note('Grid viewport diagnostics', {
     board:await grid.eval("({width:document.querySelector('.agent-grid-board').getBoundingClientRect().width,innerWidth})"),
     workbench:await cdp.evalWorkbench("({innerWidth,groups:[...document.querySelectorAll('.editor-group-container')].filter(e=>e.checkVisibility()).map(e=>Math.round(e.getBoundingClientRect().width))})"),
    });
    throw error;
   }
  }
  await grid.waitFor("document.querySelectorAll('.agent-surface').length===9&&[...document.querySelectorAll('.agent-surface')].every(f=>f.contentDocument?.querySelectorAll('#audit-list li').length>0)",90000);
  const mounted=await grid.eval("window.__overseer.state().runs.length>=12&&document.querySelectorAll('.agent-surface').length===9&&/12 agents/.test(document.querySelector('#grid-page').textContent)");
  const onscreen=await grid.eval("[...document.querySelectorAll('.agent-grid-tile')].every(t=>{const r=t.getBoundingClientRect(),b=document.querySelector('.agent-grid-board').getBoundingClientRect();return r.height>0&&r.top>=b.top-1&&r.bottom<=b.bottom+1})");
  check(process.env.OVERSEER_GRID_NARROW==='1'?'narrow diagnostic has nine mounted live views':'twelve fixtures expose nine onscreen live Agent views',mounted&&(process.env.OVERSEER_GRID_NARROW==='1'||onscreen),onscreen?{onscreen}:{onscreen,tiles:await grid.eval("({board:(r=>[r.top,r.bottom,r.width])(document.querySelector('.agent-grid-board').getBoundingClientRect()),inner:[innerWidth,innerHeight],tiles:[...document.querySelectorAll('.agent-grid-tile')].map(t=>(r=>[Math.round(r.top),Math.round(r.bottom),Math.round(r.width)])(t.getBoundingClientRect()))})"),groups:await cdp.evalWorkbench("[...document.querySelectorAll('.editor-group-container')].filter(e=>e.checkVisibility()).map(e=>Math.round(e.getBoundingClientRect().width))")});
  await grid.eval('('+installMetrics.toString()+')()');
  if(profiling){await cdp.call('Profiler.enable',{},grid.context.sessionId);await cdp.call('Profiler.start',{},grid.context.sessionId);}
  fs.writeFileSync(gate,'go');
  let metricTimeout;
  try{await grid.waitFor("Object.keys(window.__liveGridPerf.samples).length===9&&Object.values(window.__liveGridPerf.samples).every(a=>a.length>=20)",10000);}
  catch(error){metricTimeout=error.message;result.metricTimeout=metricTimeout;result.auditCurrent=await grid.eval("[...document.querySelectorAll('.agent-grid-tile')].map(t=>{const d=t.querySelector('iframe').contentDocument;return{id:t.dataset.run,rows:d.querySelectorAll('#audit-list li').length,range:d.querySelector('#audit-range')?.textContent,ticks:[...d.querySelectorAll('#audit-list li > span')].map(s=>/grid-tick ([0-9]+) ([0-9]+)/.exec(s.textContent)).filter(Boolean).map(m=>Number(m[2]))}})");s.note('Audit observation diagnostics',result.auditCurrent);}

  result.metrics=await grid.eval('('+metrics.toString()+')()');
  if(profiling){
   const got=await cdp.call('Profiler.stop',{},grid.context.sessionId);fs.writeFileSync(path.join(s.evidence,'renderer-profile.json'),JSON.stringify(got.profile));
   const self=new Map(),nodes=new Map(got.profile.nodes.map(n=>[n.id,n]));
   (got.profile.samples||[]).forEach((id,i)=>self.set(id,(self.get(id)||0)+(got.profile.timeDeltas?.[i]||0)));
   result.profileTop=[...self].sort((a,b)=>b[1]-a[1]).slice(0,20).map(([id,us])=>({name:nodes.get(id)?.callFrame.functionName,url:nodes.get(id)?.callFrame.url,ms:Math.round(us/1000)}));s.note('renderer CPU self time',result.profileTop);
  }

  check('each live Audit tile meets 250ms event latency and p95 loop lag below 50ms',result.metrics.length===9&&result.metrics.every(p=>p.samples>=20&&p.latMax<=250&&p.lagN>=20&&p.lagP95<50),result.metrics);
  if(process.env.OVERSEER_GRID_PROFILE_ONLY==='1')return;
  const A=made[0],B=made[1],C=made[2],D=made[3],E=made[4];
  const sentinel='@'+path.basename(C.workspace.path),finalEdit='LIVE_EDIT_20'+sentinel;
  for(const item of [A,B]){
   await grid.eval(doc(item.run.id)+".querySelector('[data-view=\"chat\"]').click()");
   await grid.waitFor(doc(item.run.id)+".querySelector('#perm [data-permission=\"allow\"]')",20000);
   await grid.eval("(()=>{const p="+doc(item.run.id)+".querySelector('#prompt');p.value="+JSON.stringify('Draft '+item.run.id)+";p.dispatchEvent(new Event('input',{bubbles:true}));})()");
  }
  await grid.eval(doc(A.run.id)+".querySelector('#perm [data-permission=\"allow\"]').click()");
  for(let n=0;n<100&&s.ctl('state').runs.find(r=>r.id===A.run.id).status!=='completed';n++)await delay(50);
  check('allow reaches only its bound agent and writes its worktree file',fs.existsSync(path.join(A.workspace.path,'perm.txt'))&&!fs.existsSync(path.join(B.workspace.path,'perm.txt'))&&s.ctl('state').runs.find(r=>r.id===B.run.id).status==='waiting_for_user');
  await grid.eval(doc(B.run.id)+".querySelector('#perm [data-permission=\"deny\"]').click()");
  for(let n=0;n<100&&s.ctl('state').runs.find(r=>r.id===B.run.id).status!=='completed';n++)await delay(50);
  check('deny reaches the other agent without writing its file or losing either draft',!fs.existsSync(path.join(B.workspace.path,'perm.txt'))&&s.ctl('state').runs.find(r=>r.id===B.run.id).status==='completed'&&await grid.eval(doc(A.run.id)+".querySelector('#prompt').value==="+JSON.stringify('Draft '+A.run.id)+"&&"+doc(B.run.id)+".querySelector('#prompt').value==="+JSON.stringify('Draft '+B.run.id)));
  await grid.eval(doc(C.run.id)+".querySelector('[data-view=\"follow\"]').click()");
  await grid.waitFor(doc(C.run.id)+".querySelector('#follow-editor .monaco-editor')",20000);
  await grid.eval("window.__gridFollowTrace=[];"+frame(C.run.id)+".contentWindow.addEventListener('message',event=>{if(event.data?.type==='followFile'){const {seq,path,source,problem,text}=event.data;window.__gridFollowTrace.push({seq,path,source,problem,bytes:text?.length});}})");
  fs.writeFileSync(edit,'go');
  try{await grid.waitFor(frame(C.run.id)+".contentDocument.body.dataset.followPath==='a.txt'&&"+doc(C.run.id)+".querySelector('#follow-editor .view-lines')?.textContent.includes("+JSON.stringify(sentinel)+")",20000);}
  catch(error){result.followDiagnostics=await grid.eval("({trace:window.__gridFollowTrace,body:{..."+doc(C.run.id)+".body.dataset},saved:"+frame(C.run.id)+".contentWindow.__overseerSurfaceState().followPresentation,resources:window.__overseer.gridResources()})");s.note('Follow diagnostics',result.followDiagnostics);throw error;}
  check('Follow tracks actual agent edits in its own worktree',fs.readFileSync(path.join(C.workspace.path,'a.txt'),'utf8').split('\n')[0].endsWith(sentinel)&&await grid.eval(doc(C.run.id)+".body.dataset.workspace==="+JSON.stringify(C.workspace.path)));
  await grid.waitFor(doc(C.run.id)+".querySelector('#follow-editor .view-lines')?.textContent.includes("+JSON.stringify(finalEdit)+")",15000);
  await grid.eval(doc(C.run.id)+".querySelector('#tree .file[data-path=\"a.txt\"]').click()");
  await grid.waitFor(doc(C.run.id)+".body.dataset.followSource==='user'",10000);
  const center=await s.webviewPoint(grid,'[data-run="'+C.run.id+'"] iframe');
  const offset=await grid.eval("(()=>{const f="+frame(C.run.id)+",r=f.contentDocument.querySelector('#follow-editor').getBoundingClientRect();return {x:r.left+r.width*.65-Math.min(f.clientWidth/2,40),y:r.top+r.height*.5-Math.min(f.clientHeight/2,12)};})()");
  await cdp.click(center.x+offset.x,center.y+offset.y);await cdp.wheel(center.x+offset.x,center.y+offset.y,1500);
  await grid.waitFor("("+frame(C.run.id)+".contentWindow.__overseerSurfaceState().followPresentation?.viewState?.viewState?.firstPosition?.lineNumber||0)>1",10000);
  result.followBefore=await grid.eval(frame(C.run.id)+".contentWindow.__overseerSurfaceState().followPresentation");
  check('manual Follow reading position is demonstrably nonzero',result.followBefore.viewState.viewState.firstPosition.lineNumber>1,result.followBefore);
  await grid.eval(doc(C.run.id)+".querySelector('[data-view=\"diffs\"]').click()");
  await grid.waitFor(doc(C.run.id)+".querySelector('#tree .file[data-path=\"a.txt\"]')",15000);
  try {
  await grid.waitFor("(()=>{const d="+doc(C.run.id)+",row=[...d.querySelectorAll('.diff-file')].find(r=>r.querySelector('.file-path')?.textContent==='a.txt');if(!row)return false;row.scrollIntoView();return [...row.querySelectorAll('.view-line')].some(line=>line.textContent.includes("+JSON.stringify(finalEdit)+"));})()",30000);
  } catch(error) { result.diffDiagnostics=await grid.eval("(()=>{const d="+doc(C.run.id)+",rect=e=>{const r=e?.getBoundingClientRect();return r&&{top:r.top,bottom:r.bottom,width:r.width,height:r.height};};return {body:{...d.body.dataset},viewport:rect(d.querySelector('#diffs')),toolbar:rect(d.querySelector('#toolbar')),files:rect(d.querySelector('#file-toolbar')),account:rect(d.querySelector('#agent-account')),rows:[...d.querySelectorAll('.diff-file')].map(e=>({path:e.querySelector('.file-path')?.textContent,state:{...e.dataset},rect:rect(e),lines:[...e.querySelectorAll('.view-line')].slice(0,4).map(v=>v.textContent)}))};})()");s.note('Diff viewport diagnostics',result.diffDiagnostics);throw error; }
  result.diffViewport=await grid.eval("(()=>{const d="+doc(C.run.id)+",r=d.querySelector('#diffs').getBoundingClientRect(),line=[...d.querySelectorAll('.diff-file .view-line')].find(e=>e.textContent.includes("+JSON.stringify(finalEdit)+")),b=line?.getBoundingClientRect();return {view:d.body.dataset.view,viewport:r.height,lineVisible:!!b&&b.bottom>r.top&&b.top<r.bottom&&b.top<d.defaultView.innerHeight};})()");
  check('Diffs renders the bound agent actual changed hunk in the tile viewport',result.diffViewport.view==='diffs'&&result.diffViewport.lineVisible,result.diffViewport);

  await grid.eval(doc(C.run.id)+".querySelector('[data-view=\"follow\"]').click()");
  await grid.eval(doc(D.run.id)+".querySelector('[data-view=\"chat\"]').click()");
  await grid.waitFor(doc(D.run.id)+".querySelector('#interrupt:not([hidden])')",15000);
  await grid.eval(doc(D.run.id)+".querySelector('#interrupt').click()");
  for(let n=0;n<120&&s.ctl('state').runs.find(r=>r.id===D.run.id).status!=='interrupted';n++)await delay(50);
  check('Stop targets one tile while a different agent keeps running',s.ctl('state').runs.find(r=>r.id===D.run.id).status==='interrupted'&&s.ctl('state').runs.find(r=>r.id===E.run.id).status==='running');
  await s.screenshot('nine-live-agent-views');
  {const settingsFile=path.join(s.profile,'User/settings.json'),settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));settings['workbench.colorTheme']='Overseer Light';fs.writeFileSync(settingsFile,JSON.stringify(settings));await cdp.waitFor("document.querySelector('.monaco-workbench').classList.contains('vs')",10000,'light grid theme');await grid.waitFor("[...document.querySelectorAll('.agent-surface')].every(f=>f.contentDocument?.body.classList.contains('vscode-light'))",10000);await s.screenshot('nine-live-agent-views-light');settings['workbench.colorTheme']='Overseer Dark';fs.writeFileSync(settingsFile,JSON.stringify(settings));await cdp.waitFor("document.querySelector('.monaco-workbench').classList.contains('vs-dark')",10000,'dark grid theme');}

  await grid.eval("document.querySelector('#grid-next').click()");await grid.waitFor("document.querySelectorAll('.agent-surface').length===3&&window.__overseer.gridResources().entries<=3&&window.__overseer.gridResources().sessions<=3",15000);
  check('paging releases off-page live sessions',await grid.eval("window.__overseer.gridResources().entries<=3&&window.__overseer.gridResources().sessions<=3"));
  await grid.eval("document.querySelector('#grid-previous').click()");
  await grid.waitFor(frame(C.run.id)+".contentDocument?.body.dataset.followShown?.startsWith('a.txt:')&&"+doc(A.run.id)+".querySelector('#prompt')",60000);
  result.followAfter=await grid.eval(frame(C.run.id)+".contentWindow.__overseerSurfaceState().followPresentation");
  check('paging retains separate drafts and nonzero Follow reading position',await grid.eval(doc(A.run.id)+".querySelector('#prompt').value==="+JSON.stringify('Draft '+A.run.id)+"&&"+doc(B.run.id)+".querySelector('#prompt')?.value==="+JSON.stringify('Draft '+B.run.id))&&result.followAfter.viewState.viewState.firstPosition.lineNumber===result.followBefore.viewState.viewState.firstPosition.lineNumber,result.followAfter);
  for(const [item,name] of [[A,'A'],[B,'B']]){
   await grid.eval(doc(item.run.id)+".querySelector('[data-view=\"chat\"]').click()");
   await grid.waitFor(doc(item.run.id)+".querySelector('#send:not(:disabled)')",15000);
   await grid.eval("(()=>{const d="+doc(item.run.id)+",p=d.querySelector('#prompt');p.value="+JSON.stringify('Grid reply '+name)+";p.dispatchEvent(new Event('input',{bubbles:true}));d.querySelector('#send').click();})()");
   const answer='Grid reply '+name+' acknowledged@'+path.basename(item.workspace.path);
   await grid.waitFor(doc(item.run.id)+".querySelector('#conv').textContent.includes("+JSON.stringify(answer)+")",15000);
  }
  check('two tile sends receive their own replies without cross-targeting',await grid.eval(doc(A.run.id)+".querySelector('#conv').textContent.includes('Grid reply A acknowledged@')&&!"+doc(A.run.id)+".querySelector('#conv').textContent.includes('Grid reply B acknowledged@')&&"+doc(B.run.id)+".querySelector('#conv').textContent.includes('Grid reply B acknowledged@')&&!"+doc(B.run.id)+".querySelector('#conv').textContent.includes('Grid reply A acknowledged@')"));
  const focus=await s.webviewPoint(grid,'[aria-label="Filter agents"]');await cdp.click(focus.x,focus.y);
  await grid.eval("document.querySelector('[data-run=\""+A.run.id+"\"] .agent-grid-tile-head button').focus()");
  await cdp.key('ArrowRight');
  check('keyboard arrows select the adjacent displayed tile',await grid.eval("document.activeElement.closest('.agent-grid-tile')?.dataset.run==="+JSON.stringify(B.run.id)));
  fs.writeFileSync(release,'done');
  await cdp.key('Enter');await cdp.webview("document.body.dataset.embedded!=='true'&&!!document.querySelector('#view-mode')&&document.body.dataset.runId==="+JSON.stringify(B.run.id),20000);
  check('Enter opens that bound Agent rather than taking over primary chat',await home.eval("window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep live-grid orchestration draft'"));
  await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView("document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')");
  for(let i=4;i<9;i++)s.ctl('task.archive',{task_id:made[i].run.task_id,archived:true});
  for(const r of s.ctl('state').runs.filter(r=>r.title.startsWith('Prior ')))s.ctl('task.archive',{task_id:r.task_id,archived:true});
  await grid.waitFor("document.querySelectorAll('.agent-surface').length===4",20000);
  // The standalone app's fixed slots cannot be maximized (STANDALONE-AC-03): the captures show the grid at its slot width.
  await s.screenshot('four-live-agent-views');
  check('renderer exceptions remain empty',cdp.errors.length===0,cdp.errors);
  // Observe retained Notifications Center history after both requests and follow-ups settled.
  // Only the real Show pointer click may open the target; no selection/open/view helper here.
  const showDeadline=Date.now()+20000,showRemaining=()=>Math.max(1,showDeadline-Date.now());
  const settled=s.ctl('state').runs;
  if(![A,B].every(item=>settled.find(r=>r.id===item.run.id)?.status==='completed'))throw Error('Both notification agents must be completed before Show');
  const toastMessage='“Live 0” requested permission to use Write.';
  try{
  // Installed VS Code registers notifications.showList with this command-palette title.
  await cdp.command('Notifications: Show Notifications');
  if(Date.now()>=showDeadline)throw Error('Opening Notifications Center exceeded the Show deadline');
  const toastShow=await cdp.waitFor(`(()=>{
   const t=[...document.querySelectorAll('.notifications-center .notification-list-item')].find(n=>n.querySelector('.notification-list-item-message')?.textContent.trim()===${JSON.stringify(toastMessage)});
   const b=t&&[...t.querySelectorAll('.monaco-button')].find(b=>b.textContent.trim()==='Show');
   if(!t?.checkVisibility()||!b?.checkVisibility())return null;
   const r=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
   if(!r.width||!r.height||!b.contains(document.elementFromPoint(x,y)))return null;
   return {x,y,message:t.querySelector('.notification-list-item-message').textContent.trim()};
  })()`,showRemaining(),'retained Live 0 historical notification and Show hit target');
  await cdp.click(toastShow.x,toastShow.y);
  const shownAgent=await cdp.webview("document.body.dataset.embedded!=='true'&&document.body.dataset.runId==="+JSON.stringify(A.run.id)+"&&document.body.dataset.rendererState==='ready'&&!!document.querySelector('#view-mode')",showRemaining());
  // No tab strip in the standalone app (STANDALONE-AC-03): the active editor comes from the host probe.
  {const end=Date.now()+showRemaining();let ok=false;while(!ok&&Date.now()<end){ok=(await s.hostProbe.tabs()).some(t=>t.active&&/^Agent: Live 0$/.test(t.label));if(!ok)await delay(200);}if(!ok)throw Error('Timed out waiting for Show activates Live 0 native Agent');}
  const shownOrigin=shownAgent.context.origin;
  const shownVisible=await cdp.evalWorkbench("[...document.querySelectorAll('iframe.webview')].some(f=>f.src.startsWith("+JSON.stringify(shownOrigin||'no-agent-origin')+")&&f.checkVisibility()&&f.getBoundingClientRect().width>0&&f.getBoundingClientRect().height>0)");
  check('resolved historical toast Show opens its exact native Agent without taking over primary chat',Date.now()<=showDeadline&&toastShow.message===toastMessage&&shownVisible&&await shownAgent.eval("document.body.dataset.runId==="+JSON.stringify(A.run.id)+"&&document.body.dataset.embedded!=='true'")&&await home.eval("window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Keep live-grid orchestration draft'"),{message:toastShow.message,runId:A.run.id,visible:shownVisible});
  await s.screenshot('resolved-notification-show');
  }catch(error){
   // Notification-only fixture diagnostics: bounded text/labels/visibility/hit tags, never raw DOM or input values.
   result.notificationShowDiagnostics=await cdp.evalWorkbench(`(()=>{
    const rows=[...document.querySelectorAll('.notifications-center .notification-list-item,.notifications-toasts .notification-list-item')];
    return {centerVisible:!!document.querySelector('.notifications-center')?.checkVisibility(),total:rows.length,
     fixtureMessages:rows.filter(n=>/Live [0-9]/.test(n.querySelector('.notification-list-item-message')?.textContent||'')).slice(0,8).map(n=>({
      source:n.closest('.notifications-center')?'center':'toast',visible:n.checkVisibility(),message:(n.querySelector('.notification-list-item-message')?.textContent||'').trim().slice(0,160),
      buttons:[...n.querySelectorAll('.monaco-button')].slice(0,4).map(b=>{const r=b.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return {label:b.textContent.trim().slice(0,32),visible:b.checkVisibility(),width:Math.round(r.width),height:Math.round(r.height),hitTag:hit?.tagName||null,hitInside:!!hit&&b.contains(hit)};})
     }))};
   })()`).catch(()=>({unavailable:true}));
   s.note('notification Show diagnostics',result.notificationShowDiagnostics);throw error;
  }

 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{await s.screenshot('error')}catch{}}
 finally{
  // Preserve failures before cleanup; a busy private daemon must not hold the report or leave
  // nine serial interrupt requests waiting. This scenario owns its entire marked fixture root.
  s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));
  const processes=require('../processes'),cleanup=setTimeout(()=>processes.reap([s.root]),15000);
  try{await s.quit();}finally{clearTimeout(cleanup);processes.reap([s.root]);s.stopDaemon();}
  if(result.error||result.checks.some(c=>!c.ok))process.exitCode=1;else console.log('SCENARIO PASSED '+s.root);
 }
})();
