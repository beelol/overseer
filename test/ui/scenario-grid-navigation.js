// AC105: actual admitted Swarm identities and independent native/tile navigation. No paid model.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay,repoRoot,until}=require('./harness');
function firstReadableLine(doc){
 const host=doc.querySelector('#follow-editor').getBoundingClientRect();
 const lines=[...doc.querySelectorAll('#follow-editor .line-numbers')].map(e=>{const r=e.getBoundingClientRect();return{line:Number(e.textContent),top:r.top-host.top,height:r.height,visible:Math.min(r.bottom,host.bottom)-Math.max(r.top,host.top)}}).filter(e=>e.line>0&&e.height>0&&e.visible>=e.height/2).sort((a,b)=>a.top-b.top);
 return{line:lines[0]?.line,lines,viewport:{width:host.width,height:host.height}};
}
(async()=>{
 const s=new Session('grid-navigation'),result={checks:[]};let cdp;
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note((ok?'PASS ':'FAIL ')+name,detail);if(!ok)throw Error(name);};
 // No tab strip in the standalone app (STANDALONE-AC-03): native editors come from the host probe.
 const editorLabels=async()=>(await s.hostProbe.tabs()).map(t=>t.label);
 const frame=id=>`document.querySelector('[data-run="${id}"] iframe')`,doc=id=>frame(id)+'.contentDocument';
 const release=path.join(s.root,'release'),edit=path.join(s.root,'edit'),gate=path.join(s.root,'stream');
 try{
  const repo=makeRepo(path.join(s.root,'navigation-repo'),{dirty:false}),system=path.join(s.root,'system');
  fs.mkdirSync(path.join(system,'.claude'),{recursive:true});fs.writeFileSync(path.join(system,'.claude/fixture-account.json'),JSON.stringify({email:'orchestrator@example.test',plan:'fixture',orgId:'navigation-orchestrator'}));fs.writeFileSync(gate,'go');
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false,'overseer.experimental.swarm':true});s.install(latestVsix());
  s.launch(repo,{OVERSEER_SWARM_FIXTURE_API:'1',OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode',OVERSEER_CLAUDE_PATH:path.join(repoRoot,'fixtures/fake-harness/claude-fixture.js'),OVERSEER_TEST_SYSTEM_HOME:system,
   CLAUDE_FIXTURE_NO_MCP:'1',CLAUDE_FIXTURE_MODE:'grid-live',CLAUDE_FIXTURE_GRID_GATE:gate,CLAUDE_FIXTURE_GRID_EDIT:edit,CLAUDE_FIXTURE_GRID_RELEASE:release,
   OVERSEER_HARNESS_ENV_PASSTHROUGH:'CLAUDE_FIXTURE_NO_MCP,CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_GRID_GATE,CLAUDE_FIXTURE_GRID_EDIT,CLAUDE_FIXTURE_GRID_RELEASE'});
  cdp=await s.connect();await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  const profile=s.ctl('profile.create',{name:'Navigation fixture',harness:'claude'});
  fs.writeFileSync(path.join(profile.home,'claude','fixture-account.json'),JSON.stringify({email:'navigation@example.test',plan:'fixture',orgId:'navigation-fixture'}));
  if(!s.ctl('profile.status',{id:profile.id}).logged_in)throw Error('Private fixture profile unavailable');
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false,'overseer.experimental.swarm':true,'overseer.chat.harness':'claude','overseer.chat.account':'system-claude'});
  const primaryText='Navigation conversation sentinel: what is everyone doing?';
  s.ctl('overseer.send',{text:primaryText,surface:'vscode',harness:'claude',profile_id:'system-claude'});
  let primaryRun;for(let n=0;n<80&&!primaryRun;n++){primaryRun=s.ctl('overseer.session').run_id;if(!primaryRun)await delay(100);}
  if(!primaryRun)throw Error('Private fixture Overseer session not started');
  for(let n=0;n<100;n++){if(['completed','failed','interrupted'].includes(s.ctl('overseer.session').run_status))break;await delay(100);}
  if(s.ctl('overseer.session').run_status!=='completed')throw Error('Private fixture Overseer conversation did not complete');
  const A=s.ctl('task.create',{repo,harness:'claude',profile_id:profile.id,prompt:'Navigation editor',title:'Navigation Alpha',workspace_mode:'worktree'});
  const B=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo ordinary-beta; echo BETA-ONLY > b.txt'],prompt:'Read Beta',title:'Navigation Beta',workspace_mode:'worktree'});
  const swarm=s.ctl('swarm.create',{category:'Navigation Swarm',objective:'Independent fixture inspection',allowed_targets:['fixture-local'],source_change_permission:'isolated'}),jobs=['first','second'];
  s.ctl('swarm.plan',{id:swarm.id,generation:1,revision:0,jobs:jobs.map(id=>({id,title:id+' inspection',acceptance:'Recorded evidence',deps:[]}))});
  const phase=elapsed_ms=>({elapsed_ms,usage_milli:{points:1}}),costs=context=>({planning:phase(10),context:phase(context),integration:phase(10),review:phase(10),retries:phase(0),workers:jobs.map(id=>({id,elapsed_ms:100,usage_milli:{points:10}}))});
  const benefit=s.ctl('swarm.benefit.commit',{run_id:swarm.id,generation:1,revision:1,estimate:{independent:true,max_workers:2,allocation_milli:{points:100000},finishing_reserve_milli:{points:20000},serial:costs(10),parallel:costs(20)}});
  if(benefit.decision!=='parallel')throw Error('Fixture Swarm not admitted in parallel');
  const at=Date.now(),snapshot={version:1,observed_ms:at-1000,expires_ms:at+180000,targets:[{id:'fixture-local',account_id:'fixture',pool_ids:['fixture-pool'],capabilities:['code'],health:'up',auth:'ok'}],pools:[{id:'fixture-pool',windows:[{id:'run',unit:'points',remaining_milli:100000,protected_milli:0,reserved_milli:0,confidence:'exact',expires_ms:at+180000}]}]},workers=[];
  for(const id of jobs){
   const admitted=s.ctl('swarm.admit',{run_id:swarm.id,generation:1,revision:1,job_id:id,target_id:'fixture-local',request_id:'navigation-'+id,now_ms:at,snapshot,required_capabilities:['code'],estimate_milli:{points:100},purpose:'worker'});
   if(admitted.status!=='admitted')throw Error('Fixture admission failed: '+JSON.stringify(admitted));
   const launched=s.ctl('swarm.worker.launch',{run_id:swarm.id,job_id:id,attempt_id:admitted.attempt_id,token:admitted.token,repo,program:'/bin/sh',args:['-c',`echo SWARM-${id}-ONLY > c.txt; sleep 180`],prompt:'Inspect '+id,title:'Navigation Swarm '+id});
   if(launched.status!=='launched')throw Error('Fixture worker launch failed');workers.push(launched.overseer_run_id);
  }
  await cdp.command('Overseer: Talk to Overseer');let home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  await home.waitFor(`document.querySelector('#home-conv').textContent.includes(${JSON.stringify(primaryText)})`,20000);
  await home.eval(`document.querySelector('#task').value='Primary navigation draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()`);
  let grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`document.querySelectorAll('iframe.agent-surface').length===4`,30000);
  await grid.eval(`const q=document.querySelector('[aria-label="Filter agents"]');q.value='Navigation';q.dispatchEvent(new Event('input'));const o=document.querySelector('[aria-label="Sort agents"]');o.value='name';o.dispatchEvent(new Event('change'))`);
  await grid.waitFor(`[...document.querySelectorAll('iframe.agent-surface')].every(f=>f.contentDocument?.querySelector('#view-mode'))`,60000);
  check('admitted Swarm workers appear as their own bound grid identities',await grid.eval(workers.map(id=>`document.querySelector('[data-run="${id}"] .agent-grid-tile-head').textContent.includes('Swarm worker')`).join('&&')),{swarm:swarm.id,workers});
  const tileView=async(id,view)=>{
   const ready=doc(id)+`?.body?.dataset.rendererState==='ready'`;
   const button=doc(id)+`?.querySelector('[data-view="${view}"]')`;
   await grid.waitFor(`(${ready})&&!!(${button})`,30000);
   await grid.eval(button+'.click()');
   await grid.waitFor(doc(id)+`?.body?.dataset.view==='${view}'`,20000);
  };
  const tileDraft=async(id,text)=>{await tileView(id,'chat');await grid.waitFor(doc(id)+`.querySelector('#prompt')`,20000);await grid.eval(`(()=>{const p=${doc(id)}.querySelector('#prompt');p.value=${JSON.stringify(text)};p.dispatchEvent(new Event('input',{bubbles:true}))})()`);};
  await tileDraft(A.run.id,'Alpha tile draft');await tileDraft(B.run.id,'Beta tile draft');await tileDraft(workers[0],'Swarm tile draft');
  await tileView(A.run.id,'follow');await grid.waitFor(doc(A.run.id)+`.querySelector('#follow-editor textarea')`,30000);
  fs.writeFileSync(edit,'go');const marker='LIVE_EDIT_20@'+path.basename(A.workspace.path);
  await grid.waitFor(doc(A.run.id)+`.querySelector('#follow-editor .view-lines')?.textContent.includes(${JSON.stringify(marker)})`,30000);
  check('live Follow shows the actual ordinary agent worktree edit',fs.readFileSync(path.join(A.workspace.path,'a.txt'),'utf8').includes(marker));
  await grid.eval(doc(A.run.id)+`.querySelector('#tree .file[data-path="a.txt"]').click()`);await grid.waitFor(doc(A.run.id)+`.body.dataset.followSource==='user'`,15000);
  const center=await s.webviewPoint(grid,`[data-run="${A.run.id}"] iframe`),offset=await grid.eval(`(()=>{const f=${frame(A.run.id)},r=f.contentDocument.querySelector('#follow-editor').getBoundingClientRect();return{x:r.left+r.width*.65-Math.min(f.clientWidth/2,40),y:r.top+r.height*.5-Math.min(f.clientHeight/2,12)}})()`);
  await cdp.click(center.x+offset.x,center.y+offset.y);await cdp.wheel(center.x+offset.x,center.y+offset.y,1500);
  await grid.waitFor(`(${frame(A.run.id)}.contentWindow.__overseerSurfaceState().followPresentation?.viewState?.viewState?.firstPosition?.lineNumber||0)>1`,15000);
  result.reading=await grid.eval(frame(A.run.id)+'.contentWindow.__overseerSurfaceState().followPresentation');
  result.readingAnchorBefore=await grid.eval('('+firstReadableLine.toString()+')('+doc(A.run.id)+')');
  check('manual reading has a prospectively captured nonzero readable model line',result.readingAnchorBefore.line>1,result.readingAnchorBefore);
  const fulls=[];
  for(const id of [A.run.id,B.run.id,workers[0]]){
   await grid.eval(`document.querySelector('[data-run="${id}"] .agent-grid-tile-head button').click()`);
   const full=await cdp.webview(`document.body.dataset.embedded!=='true'&&!!document.querySelector('#view-mode')&&document.body.dataset.runId===${JSON.stringify(id)}`,30000);fulls.push(id);
   // A full Agent view opens in Chat (overseer.agent.openIn); its own Audit is one click away.
   await full.waitFor(`document.body.dataset.view==='chat'`,30000);
   await full.eval(`document.querySelector('[data-view="audit"]').click()`);
   await full.waitFor(`document.body.dataset.view==='audit'&&document.querySelectorAll('#audit-list li').length>0`,30000);
   check('full Agent opens its own Audit: '+id,await full.eval(`document.body.dataset.runId===${JSON.stringify(id)}`));
   const binding=id===A.run.id?['a.txt',marker]:id===B.run.id?['b.txt','BETA-ONLY']:['c.txt','SWARM-first-ONLY'];
   await full.eval(`document.querySelector('[data-view="follow"]').click()`);await full.waitFor(`document.querySelector('#tree .file[data-path="${binding[0]}"]')`,30000);
   await full.eval(`document.querySelector('#tree .file[data-path="${binding[0]}"]').click()`);await full.waitFor(`document.querySelector('#follow-editor .view-lines')?.textContent.includes(${JSON.stringify(binding[1])})`,30000);
   check('full Agent renders its own unique worktree content: '+id,await full.eval(`document.body.dataset.followPath===${JSON.stringify(binding[0])}`));
   await full.eval(`document.querySelector('[data-view="chat"]').click()`);await full.waitFor(`document.querySelector('#prompt')`,20000);
   await full.eval(`(()=>{const p=document.querySelector('#prompt');p.value=${JSON.stringify('Full '+id)};p.dispatchEvent(new Event('input',{bubbles:true}))})()`);
   await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
   await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
   check('grid query remains after full Agent return: '+id,await grid.eval(`document.querySelector('[aria-label="Filter agents"]').value==='Navigation'&&document.querySelector('[aria-label="Sort agents"]').value==='name'&&/Page 1 of 1/.test(document.querySelector('#grid-page').textContent)`));
  }
  await grid.waitFor(doc(A.run.id)+`.body.dataset.followShown?.startsWith('a.txt:')`,30000);
  const after=await grid.eval(frame(A.run.id)+'.contentWindow.__overseerSurfaceState().followPresentation');
  check('full Agent navigation retains the tile Follow file and nonzero reading position',after.source==='user'&&after.path==='a.txt'&&after.viewState.viewState.firstPosition.lineNumber===result.reading.viewState.viewState.firstPosition.lineNumber,{before:result.reading,after});
  check('full Agent draft does not replace either other tile draft',await grid.eval(doc(B.run.id)+`.querySelector('#prompt').value==='Beta tile draft'&&${doc(workers[0])}.querySelector('#prompt').value==='Swarm tile draft'`));
  fs.writeFileSync(release,'done');
  const retained=[];
  for(let i=0;i<6;i++){
   const item=s.ctl('task.create',{repo,harness:'generic',program:'/bin/sh',args:['-c','echo retained-page-fixture'],prompt:'Retained page '+i,title:'Navigation Z filler '+i,workspace_mode:'worktree'});retained.push(item.run.id);
   for(let n=0;n<100&&!['completed','failed','interrupted'].includes(s.ctl('state').runs.find(r=>r.id===item.run.id)?.status);n++)await delay(50);
  }
  await grid.waitFor(`/10 agents/.test(document.querySelector('#grid-page').textContent)&&document.querySelectorAll('iframe.agent-surface').length===9`,30000);
  await grid.eval(`document.querySelector('#grid-next').click()`);const pagingId=retained[5];
  await grid.waitFor(`/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)&&!!document.querySelector('[data-run="${pagingId}"] iframe')?.contentDocument?.querySelector('#view-mode')`,30000);
  await grid.eval(`document.querySelector('[data-run="${pagingId}"] .agent-grid-tile-head button').click()`);
  // Creating the Agent document precedes the native tab's final focus handoff.
  // Observe both boundaries within the same original 30-second setup budget;
  // otherwise the late Agent activation can dismiss the next command palette.
  await Promise.all([
   s.agentView(pagingId,{ms:30000}),
   until(()=>s.focusedEditor(),l=>(l||'').startsWith('Agent: Navigation Z filler 5'),30000,200).then(l=>{if(!(l||'').startsWith('Agent: Navigation Z filler 5'))throw Error('Timed out waiting for page-two Agent native activation')})
  ]);
  await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)&&document.querySelectorAll('iframe.agent-surface').length===1&&window.__overseer.gridResources().entries===1`,30000);
  check('full Agent return preserves nonzero grid page with filter and sort',await grid.eval(`document.querySelector('[aria-label="Filter agents"]').value==='Navigation'&&document.querySelector('[aria-label="Sort agents"]').value==='name'&&!!document.querySelector('[data-run="${pagingId}"]')`));
  await s.screenshot('page-two-before-reload');

  fs.writeFileSync(release,'done');
  cdp=await s.reload(); // the existing page/tile predicates below acknowledge restoration
  grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)&&!!document.querySelector('[data-run="${pagingId}"] iframe')?.contentDocument?.querySelector('#view-mode')`,60000);
  check('real reload retains nonzero grid page and bound page-two agent',await grid.eval(`document.querySelector('[aria-label="Filter agents"]').value==='Navigation'&&document.querySelector('[aria-label="Sort agents"]').value==='name'&&document.querySelectorAll('iframe.agent-surface').length===1`));
  await grid.eval(`document.querySelector('#grid-previous').click()`);
  await grid.waitFor(doc(B.run.id)+`?.querySelector('#prompt')?.value==='Beta tile draft'&&${doc(workers[0])}?.querySelector('#prompt')?.value==='Swarm tile draft'`,60000);
  check('reload preserves separate ordinary and Swarm tile drafts and grid query',await grid.eval(`document.querySelector('[aria-label="Filter agents"]').value==='Navigation'&&document.querySelector('[aria-label="Sort agents"]').value==='name'`));
  for(const id of [A.run.id,B.run.id,workers[0]]){
   await grid.eval(`document.querySelector('[data-run="${id}"] .agent-grid-tile-head button').click()`);
   const full=await cdp.webview(`document.body.dataset.embedded!=='true'&&!!document.querySelector('#view-mode')&&document.body.dataset.runId===${JSON.stringify(id)}`,30000);
   await full.waitFor(`document.body.dataset.rendererState==='ready'`,30000);
   await full.eval(`document.querySelector('[data-view="audit"]').click()`);
   await full.waitFor(`document.body.dataset.view==='audit'&&document.querySelectorAll('#audit-list li').length>0`,30000);
   await full.eval(`document.querySelector('[data-view="chat"]').click()`);
   await full.waitFor(`document.body.dataset.view==='chat'&&document.querySelector('#prompt')?.value===${JSON.stringify('Full '+id)}`,30000);
   check('reload retains that full Agent own Chat draft: '+id,true);
   await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
   await grid.waitFor(`document.querySelectorAll('iframe.agent-surface').length===9`,30000);
  }
  const beforeTalkTabs=await editorLabels();
  check('reload and native switches retain exactly one grid and one full Agent before Talk',beforeTalkTabs.filter(t=>/^Agent grid(?:,|$)/.test(t)).length===1&&beforeTalkTabs.filter(t=>/^Agent:/.test(t)).length===1,beforeTalkTabs);
  await cdp.command('Overseer: Talk to Overseer');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  // The palette helper returns before the asynchronous Talk command finishes. Under AC-72/AC-305
  // Talk selects the right primary conversation and keeps the center Agent inspection (it no
  // longer closes the native Agent). Do not click through a retained hidden document while that
  // older command is still running.
  if(!await until(async()=>{const t=await s.hostProbe.tabs();return t.filter(e=>/^Agent:/.test(e.label)).length<=1&&t.some(e=>e.active&&/^Overseer$/.test(e.label))},Boolean,20000,200))throw Error('Timed out waiting for completed Talk layout');
  await home.waitFor(`window.__overseer.mode()==='composer'`,20000);
  check('primary Overseer conversation and draft survive every agent switch and reload',s.ctl('overseer.session').run_id===primaryRun&&await home.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value==='Primary navigation draft'&&document.querySelector('#home-conv').textContent.includes(${JSON.stringify(primaryText)})`));
  const tabs=await editorLabels();result.tabs=tabs;
  check('reload creates no duplicate grid or native Agent tabs',tabs.filter(t=>/^Agent grid/.test(t)).length===1&&tabs.filter(t=>/^Agent:/.test(t)).length<=1,tabs);
  result.beforeReturn={tabs:await s.hostProbe.tabs(),grid:await grid.eval(`({hidden:document.hidden,frames:document.querySelectorAll('iframe.agent-surface').length})`)};
  await s.showGridFrom(home);grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  result.afterReturn={tabs:await s.hostProbe.tabs(),grid:await grid.eval(`({hidden:document.hidden,frames:document.querySelectorAll('iframe.agent-surface').length})`)};s.note('primary/grid return diagnostics',{before:result.beforeReturn,after:result.afterReturn});

  if(!await until(async()=>(await s.hostProbe.tabs()).some(e=>e.active&&/^Agent grid$/.test(e.label)),Boolean,15000,200))throw Error('Timed out waiting for visible grid after primary return');
  await grid.waitFor(`!document.hidden&&document.querySelectorAll('iframe.agent-surface').length===9&&window.__overseer.gridResources().entries===9`,30000);
  await tileView(A.run.id,'chat');await grid.waitFor(doc(A.run.id)+`.querySelector('#prompt')?.value==='Alpha tile draft'`,20000);
  check('Alpha tile draft survives independent full Agent drafts and reload',true);
  await tileView(A.run.id,'follow');await grid.waitFor(doc(A.run.id)+`.body.dataset.followShown?.startsWith('a.txt:')`,30000);
  const restored=await grid.eval(frame(A.run.id)+'.contentWindow.__overseerSurfaceState().followPresentation');
  result.readingAnchorAfter=await grid.eval('('+firstReadableLine.toString()+')('+doc(A.run.id)+')');
  check('reload retains the same first readable model line, cursor and Swarm identities',restored.path==='a.txt'&&restored.source==='user'&&restored.viewState.viewState.firstPosition.lineNumber>1&&result.readingAnchorAfter.line===result.readingAnchorBefore.line&&JSON.stringify(restored.viewState.cursorState)===JSON.stringify(result.reading.viewState.cursorState)&&await grid.eval(workers.map(id=>`!!document.querySelector('[data-run="${id}"]')`).join('&&')),{restored,before:result.readingAnchorBefore,after:result.readingAnchorAfter});
  await s.screenshot('swarm-grid-restored');check('no renderer exceptions',cdp.errors.length===0,cdp.errors);
 }catch(error){result.error=error.message;result.rendererErrors=cdp?.errors;s.note('ERROR '+error.stack);try{result.nativeViews=[];for(const f of await cdp.webviews(`!!document.querySelector('#view-mode')&&document.body.dataset.embedded!=='true'`))result.nativeViews.push(await f.eval(`({body:{...document.body.dataset},prompt:document.querySelector('#prompt')?.value,audit:document.querySelectorAll('#audit-list li').length})`))}catch{}try{result.failedTabs=await s.hostProbe.tabs();const g=await s.editorView(`document.body.dataset.gridOnly==='1'`);result.failedGrid=await g.eval(`({hidden:document.hidden,frames:[...document.querySelectorAll('.agent-grid-tile')].map(t=>({id:t.dataset.run,body:{...t.querySelector('iframe')?.contentDocument?.body?.dataset}})),resources:window.__overseer.gridResources()})`)}catch{}try{await s.screenshot('error')}catch{}}
 finally{
  s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));
  const processes=require('../processes'),timer=setTimeout(()=>processes.reap([s.root]),15000);
  try{await s.quit();}finally{clearTimeout(timer);processes.reap([s.root]);s.stopDaemon();}
  if(result.error||result.checks.some(c=>!c.ok))process.exitCode=1;else console.log('SCENARIO PASSED '+s.root);
 }
})();
