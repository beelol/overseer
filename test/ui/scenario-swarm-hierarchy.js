// AC306 actual state-backed hierarchy: no live providers or owner data.
const fs=require('fs'),path=require('path'),cp=require('child_process'),assert=require('assert');
const {Session,makeRepo,latestVsix,until,repoRoot}=require('./harness');
const hierarchy=require('./swarm-hierarchy-fixture'),hostApi=require('./host-api');
(async()=>{
 const s=new Session('swarm-hierarchy',{privateRuntime:true}),result={checks:[]};let host;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note(`${ok?'PASS':'FAIL'} ${name}`,detail);};
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const reviewTab=t=>['overseer.review','mainThreadWebview-overseer.review'].includes(t.viewType);
 try{
  const repo=makeRepo(path.join(s.root,'hierarchy-repo'),{dirty:true}),system=path.join(s.root,'synthetic-system-home');
  fs.mkdirSync(path.join(system,'.claude'),{recursive:true});fs.writeFileSync(path.join(system,'.claude/fixture-account.json'),JSON.stringify({email:'hierarchy@fixture.example',plan:'fixture'}));
  const env={PATH:path.dirname(process.execPath)+':/usr/bin:/bin:/usr/sbin:/sbin',OVERSEER_SWARM_FIXTURE_API:'1',OVERSEER_SHARED_BOOKING_FIXTURE_API:'1',OVERSEER_CLAUDE_PATH:path.join(repoRoot,'fixtures/fake-harness/claude-fixture.js'),OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',OVERSEER_TEST_SYSTEM_HOME:system,OVERSEER_HARNESS_ENV_PASSTHROUGH:'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_VERSION',CLAUDE_FIXTURE_MODE:'nested',CLAUDE_FIXTURE_VERSION:'2.1.246',OVERSEER_PUBLIC_STATUS:'off',OVERSEER_CONTINUITY_PROBES:'off'};
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.experimental.swarm':true,'overseer.layout.mode':'composer','overseer.home.sendTo':'overseer','overseer.sideBar.openOnStartup':true});s.install(latestVsix());
  // Reuse the existing private host command/tab API from the release runner.
  host=hostApi.install({root:s.root,extensions:s.extensions});
  const native=!!process.env.OVERSEER_STANDALONE_TEST_BUILD,built=native?require('../../standalone/shell').manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD):{officialReference:true,app:'/Applications/Visual Studio Code.app'};
  const target=require('../standalone/editor-support').installTarget(s,built,{official:!native});
  cp.execFileSync(target.cli,['--user-data-dir',s.profile,'--shared-data-dir',path.join(s.profile,'shared-data'),'--extensions-dir',s.extensions,'--use-inmemory-secretstorage','--install-extension',host.vsix,'--force'],{env:target.env,encoding:'utf8',timeout:30000});
  let cdp;const connect=async()=>{cdp=await s.connect();await s.waitOnline(60000);host.reset();await host.ready();};
  s.launch(repo,env);await connect();await host.command('overseer.openCenter');
  let primary=await s.editorView("document.body.dataset.gridOnly==='' && !!document.getElementById('task')");
  await primary.eval("const task=document.getElementById('task');task.value='Keep the independent hierarchy draft';task.dispatchEvent(new Event('input',{bubbles:true}));");
  const primaryIdentity=(await host.tabs()).filter(t=>t.uri?.startsWith('overseer-primary:'));assert.equal(primaryIdentity.length,1,'one actual native primary identity required');
  const agentsPoint=()=>cdp.evalWorkbench("(() => {const pane=[...document.querySelectorAll('.pane')].find(p=>/^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim()||''));const r=pane?.querySelector('.monaco-scrollable-element')?.getBoundingClientRect();if(!r||!r.height)throw Error('Agents list absent');return{x:r.x+r.width/2,y:r.y+r.height/2}})()");
  const scrollAgentsTo=async(predicate,delta,description)=>{
   const started=Date.now();let events=0;
   while(Date.now()-started<15000&&events<40){
    const visible=await cdp.evalWorkbench("(() => {const pane=[...document.querySelectorAll('.pane')].find(p=>/^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim()||''));const box=pane?.querySelector('.monaco-scrollable-element')?.getBoundingClientRect();if(!box)return[];return [...pane.querySelectorAll('.monaco-list-row')].filter(row=>{const r=row.getBoundingClientRect();return r.height>0&&r.top>=box.top&&r.bottom<=box.bottom}).map(row=>({label:row.querySelector('.label-name')?.textContent.trim(),aria:row.getAttribute('aria-label')}))})()");
    if(predicate(visible)){s.note('native Agents wheel navigation',{description,events,elapsedMs:Date.now()-started,rows:visible.map(r=>r.label)});return;}
    const point=await agentsPoint();await cdp.wheel(point.x,point.y,delta);events++;
   }
   throw Error('Native Agents wheel navigation did not expose '+description+' within its 15-second input budget');
  };
  const actorsBefore=(await host.tabs()).filter(reviewTab);
  const h=await hierarchy.create({ctl:s.ctl.bind(s),home:s.home,repo});result.fixture=h;
  await host.command('overseer.refresh');
  const recent=s.ctl('swarm.list',{limit:20}),state=s.ctl('state');
  check('actual active instance lies beyond twenty completed summaries',recent.runs.length===20&&recent.runs.every(r=>r.status==='completed')&&!recent.runs.some(r=>r.id===h.instance)&&state.runs.some(r=>r.id===h.director&&r.status==='running'),{instance:h.instance,peer:h.peer,recent:recent.runs.map(r=>r.id)});
  check('native transcript records exact worker child and grandchild ancestry',state.runs.find(r=>r.id===h.worker)?.swarm_membership?.run_id===h.instance&&state.runs.find(r=>r.id===h.child)?.parent_run_id===h.worker&&state.runs.find(r=>r.id===h.grandchild)?.parent_run_id===h.child,{worker:h.worker,child:h.child,grandchild:h.grandchild});
  await host.command('overseer.selectRun',[h.grandchild]);
  const audit=await s.agentView(h.grandchild,{view:'audit'});await audit.waitFor("document.getElementById('comparison')?.textContent==='grandchild task'",20000);
  let rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.label==='grandchild task'&&r.selected),20000);
  check('old active named folder reveals exact native grandchild and correct indentation',rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.level===1)&&rows.some(r=>r.label==='Hierarchy native worker'&&r.level===3)&&rows.some(r=>r.label==='child task'&&r.level===4)&&rows.some(r=>r.label==='grandchild task'&&r.level===5&&r.selected),{rows});
  const positions=await host.tabs(),primaryTab=positions.find(t=>t.uri===primaryIdentity[0].uri),actorTab=positions.find(t=>reviewTab(t)&&t.label.includes('grandchild task'));
  check('native inspection stays centered beside the independent primary draft',actorTab?.column<primaryTab?.column&&await primary.eval("document.getElementById('task').value==='Keep the independent hierarchy draft'")&&await audit.eval(`document.body.dataset.runId===${JSON.stringify(h.grandchild)} && document.body.dataset.view==='audit'`),positions);
  await s.screenshot('old-active-native-hierarchy');
  // Native tab API proves one inspected actor, not a tab per expanded worker.
  const actorTabs=(await host.tabs()).filter(reviewTab);
  check('revealing the folder and ancestry opens only the explicitly selected actor',actorTabs.length===actorsBefore.length+1&&actorTabs.some(t=>t.label.includes('grandchild task'))&&same(s.ctl('state').runs.map(r=>r.id).sort(),h.actors),actorTabs);
  // A real wheel event reaches the lazy page without inventing hidden DOM rows.
  await scrollAgentsTo(rows=>rows.some(r=>r.label==='More jobs…'),500,'More jobs');
  const tabsBeforePaging=await host.tabs();await s.clickAgentRow('More jobs…',{twisty:true,settle:0});
  await scrollAgentsTo(rows=>rows.some(r=>r.label==='Unstarted fixture job 50'),500,'next-page job');
  rows=await s.agentRows();
  const page=s.ctl('swarm.jobs',{id:h.instance,limit:50});
  const next=s.ctl('swarm.jobs',{id:h.instance,cursor:page.next_cursor,limit:50});
  check('native lazy paging shows only the real next job page',page.jobs.length===50&&next.jobs.length===1&&rows.some(r=>r.label===next.jobs[0].title&&r.level===3),{cursor:page.next_cursor,rows});
  check('expanding the lazy page opens no actor tabs or work and preserves primary',same((await host.tabs()).map(t=>({uri:t.uri,viewType:t.viewType,label:t.label,column:t.column})),tabsBeforePaging.map(t=>({uri:t.uri,viewType:t.viewType,label:t.label,column:t.column})))&&same(s.ctl('state').runs.map(r=>r.id).sort(),h.actors)&&await primary.eval("document.getElementById('task').value==='Keep the independent hierarchy draft'"));
  await scrollAgentsTo(rows=>rows.some(r=>r.label==='Ordinary hierarchy fixture'),500,'ordinary agent');
  rows=await s.agentRows();
  check('ordinary agents remain in their separate repository hierarchy',rows.some(r=>r.label==='Ordinary hierarchy fixture'&&r.level===2),rows);
  await s.screenshot('lazy-page-and-ordinary-agent');
  // Native scrolling reveals the separate recent duplicate-name instance.
  await scrollAgentsTo(rows=>rows.some(r=>r.aria?.includes('Swarm instance '+h.peer)),-500,'duplicate-name peer');
  rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.aria?.includes('Swarm instance '+h.peer)),15000);
  check('duplicate persisted name identifies a distinct actual instance folder',rows.some(r=>r.label===h.name&&r.aria?.includes('Swarm instance '+h.peer)&&r.level===1)&&s.ctl('swarm.get',{id:h.instance}).category===s.ctl('swarm.get',{id:h.peer}).category,{instance:h.instance,peer:h.peer,rows:rows.slice(0,5)});
  await s.screenshot('duplicate-named-peer');
  await host.command('overseer.selectRun',[h.grandchild]);
  hierarchy.rename(s.home,h.instance,'Renamed hierarchy audit');await host.command('overseer.refresh');
  rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.label==='Renamed hierarchy audit'&&r.aria?.includes('Swarm instance '+h.instance)),20000);
  check('rename preserves expansion and exact selected child identity',rows.some(r=>r.label==='Renamed hierarchy audit'&&r.expanded==='true')&&rows.some(r=>r.label==='grandchild task'&&r.selected),rows);
  await s.screenshot('renamed-native-hierarchy');
  const beforeFold=(await host.tabs()).map(t=>({uri:t.uri,viewType:t.viewType,column:t.column}));
  await scrollAgentsTo(rows=>rows.some(r=>r.label==='Renamed hierarchy audit'&&r.aria?.includes('Swarm instance '+h.instance)),-300,'renamed instance folder');
  await s.clickAgentRow('Renamed hierarchy audit',{twisty:true,settle:0});
  const collapsed=await until(()=>s.agentRows(),rows=>rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.expanded==='false'),15000);
  await s.clickAgentRow('Renamed hierarchy audit',{twisty:true,settle:0});
  rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.expanded==='true'),15000);
  check('real instance collapse and re-expansion retain inspected child, tabs, primary draft and actor inventory',collapsed.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.expanded==='false')&&rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.expanded==='true')&&await audit.eval(`document.body.dataset.runId===${JSON.stringify(h.grandchild)}`)&&same((await host.tabs()).map(t=>({uri:t.uri,viewType:t.viewType,column:t.column})),beforeFold)&&same(s.ctl('state').runs.map(r=>r.id).sort(),h.actors)&&await primary.eval("document.getElementById('task').value==='Keep the independent hierarchy draft'"));
  // Deliberate folder focus may change native tree selection. Start the distinct
  // live-update assertion from an explicitly selected real child, as the contract says.
  await host.command('overseer.selectRun',[h.grandchild]);
  await until(()=>s.agentRows(),rows=>rows.some(r=>r.label==='grandchild task'&&r.selected),15000);
  // A real owned director transition exercises normal event-driven tree updates,
  // rather than only a synthetic rename or an explicit refresh command.
  s.ctl('run.interrupt',{run_id:h.director});
  const stopped=await until(()=>s.ctl('state').runs.find(r=>r.id===h.director)?.status,status=>['completed','interrupted','failed'].includes(status),20000);
  rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.label==='Director'&&r.description===stopped)&&rows.some(r=>r.label==='grandchild task'&&r.selected),20000);
  check('live director status update retains named instance expansion and exact native selection without new work',['completed','interrupted','failed'].includes(stopped)&&rows.some(r=>r.label==='Director'&&r.description===stopped)&&rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.expanded==='true')&&rows.some(r=>r.label==='grandchild task'&&r.selected)&&same(s.ctl('state').runs.map(r=>r.id).sort(),h.actors)&&await primary.eval("document.getElementById('task').value==='Keep the independent hierarchy draft'"),{director:h.director,status:stopped});
  await s.screenshot('status-update-keeps-native-hierarchy');
  const pid=s.ctl('hello').pid;await s.quit();s.launch(repo,env);await connect();
  primary=await s.editorView("document.body.dataset.gridOnly==='' && !!document.getElementById('task')");
  const restored=await s.agentView(h.grandchild,{view:'audit'});await restored.waitFor("document.getElementById('comparison')?.textContent==='grandchild task'",20000);
  rows=await until(()=>s.agentRows(),rows=>rows.some(r=>r.label==='grandchild task'&&r.selected),20000);
  check('client restart reconnects same daemon and exact renamed native hierarchy',s.ctl('hello').pid===pid&&rows.some(r=>r.aria?.includes('Swarm instance '+h.instance)&&r.label==='Renamed hierarchy audit'&&r.expanded==='true')&&await restored.eval(`document.body.dataset.runId===${JSON.stringify(h.grandchild)}`),{pid,rows});
  check('reconnect preserves independent primary draft and starts no actors',(await host.tabs()).some(t=>t.uri===primaryIdentity[0].uri)&&await primary.eval("document.getElementById('task').value==='Keep the independent hierarchy draft'")&&same(s.ctl('state').runs.map(r=>r.id).sort(),h.actors));
  await s.screenshot('restored-native-hierarchy');
 }catch(error){result.error=error.message;s.note('ERROR '+error.stack);try{await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));await s.quit();s.stopDaemon();}
 const passed=!result.error&&result.checks.length===14&&result.checks.every(c=>c.ok);
 console.log((passed?'SCENARIO PASSED ':'SCENARIO FAILED ')+s.root);if(!passed)process.exitCode=1;
})().catch(error=>{console.error(error);process.exitCode=1});
