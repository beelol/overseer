// Shared Agent grid, real isolated worktrees; no paid model calls.
const fs=require('fs'),path=require('path');
const {Session,makeRepo,latestVsix,delay}=require('./harness');
(async()=>{
 const s=new Session('agent-grid'),result={checks:[]};let cdp;
 const replay=process.env.OVERSEER_GRID_FIXTURE_HOME;
 if(replay){const real=fs.realpathSync(replay);if(!real.startsWith('/private/tmp/ovs-ui-')||path.basename(real)!=='overseer-home')throw Error('Grid replay only accepts retained isolated fixture homes');s.home=real;}
 const setTheme=async(theme)=>{
  await cdp.command('Preferences: Color Theme');
  await cdp.waitFor(`document.activeElement?.matches('.quick-input-widget input')&&document.activeElement.getClientRects().length>0`,5000,'focused theme picker');
  await cdp.key('a',process.platform==='darwin'?{meta:true}:{ctrl:true});
  await cdp.type(theme);
  const point=await cdp.waitFor(`(() => {
   const picker=document.querySelector('.quick-input-widget');
   if(!picker?.getClientRects().length)return null;
   const row=[...picker.querySelectorAll('.monaco-list-row')].find(row=>row.querySelector('.label-name')?.textContent.trim()===${JSON.stringify(theme)});
   if(!row?.getClientRects().length)return null;
   const box=row.getBoundingClientRect();
   return {x:box.left+box.width/2,y:box.top+box.height/2};
  })()`,15000,'exact Grid theme '+theme);
  await cdp.click(point.x,point.y);
  await cdp.waitFor(`!document.querySelector('.quick-input-widget')?.getClientRects().length`,5000,'theme picker closed');
  return s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')&&document.body.dataset.vscodeThemeName===${JSON.stringify(theme)}`);
 };
 const check=(name,ok,detail)=>{result.checks.push({name,ok:!!ok,detail});s.note(`${ok?'PASS':'FAIL'} ${name}`,detail);};
 try{
  const repo=makeRepo(path.join(s.root,'grid-repo'),{dirty:false});
  const other=makeRepo(path.join(s.root,'other-repo'),{dirty:false});
  s.settings({'workbench.colorTheme':'Overseer Dark','overseer.followNewRuns':false});s.install(latestVsix());
  s.launch(repo,{OVERSEER_CODEX_PATH:'/nonexistent/codex',OVERSEER_CLAUDE_PATH:'/nonexistent/claude',OVERSEER_OPENCODE_PATH:'/nonexistent/opencode'});
  cdp=await s.connect();await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))`,60000,'connected');
  const made=[];
  const title = i => `Task ${String(i).padStart(2,'0')}${i === 11 ? ' Quillcrest' : ''}`;
  if(replay){const runs=s.ctl('state').runs;for(let i=0;i<12;i++){const run=runs.find(r=>r.title===title(i));if(!run||!['completed','failed','interrupted'].includes(run.status))throw Error('Replay fixture set is incomplete or active');s.ctl('task.archive',{task_id:run.task_id,archived:false});made.push({run});}}
  else {
   const seed = async (fixtureRepo, first, end) => {
    for (let i = first; i < end; i++) {
    const task=s.ctl('task.create',{repo:fixtureRepo,harness:'generic',workspace_mode:i===1?'worktree':'current',program:'/bin/sh',args:['-c',`printf 'agent ${i} output\\n'; printf 'agent ${i} edit\\n' > agent-${i}.txt`],prompt:`Inspect task ${i}`,title:title(i)});made[i]=task;
     // Keep at most one writer per current checkout while the other repo runs independently.
     const deadline = Date.now() + 15000;
     for (;;) {
      const run = s.ctl('state').runs.find(item => item.id === task.run.id);
      if (run?.status === 'completed') break;
      if (['failed', 'interrupted'].includes(run?.status) || Date.now() >= deadline) {
       throw Error(`Grid fixture Task ${i} did not complete: ${run?.status}`);
      }
      await delay(50);
     }
    }
   };
   // Join both seeds even on failure so cleanup cannot race an outstanding writer.
   const seeds = await Promise.allSettled([seed(other, 0, 4), seed(repo, 4, 12)]);
   for (const result of seeds) if (result.status === 'rejected') throw result.reason;
  }
  await cdp.command('Overseer: Talk to Overseer');let home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  await home.eval(`document.querySelector('#task').value='Keep primary grid draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#home-agent-grid').click()`);
  let grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===9`,20000);
  check('twelve recent agents include completed work with only nine visible Agent frames',await grid.eval(`document.querySelectorAll('iframe.agent-surface').length===9&&/12 agents/.test(document.querySelector('#grid-page').textContent)`));
  // Same real component, not a separate transcript renderer.
  await grid.waitFor(`[...document.querySelectorAll('.agent-surface')].every(f=>f.contentDocument?.querySelector('#view-mode [data-view="audit"]')&&f.contentDocument.body.dataset.view==='audit'&&f.contentDocument.querySelectorAll('#audit-list li[data-kind="turn"]').length)`,30000);
  check('every visible tile loads the actual Agent Chat/Code/Diffs/Audit component and retained turn audit',await grid.eval(`[...document.querySelectorAll('.agent-surface')].every(f=>[...f.contentDocument.querySelectorAll('#view-mode .seg')].map(e=>e.dataset.view).join(',')==='chat,follow,diffs,audit')`));
  // The standalone app's fixed slots cannot be maximized (STANDALONE-AC-03): the captures show the grid at its slot width.
  for(const theme of ['Overseer Dark','Overseer Light','Overseer']){grid=await setTheme(theme);await s.screenshot('nine-'+theme.toLowerCase().replace(/ /g,'-'));}
  grid=await setTheme('Overseer Dark');
  const resources=await grid.eval(`window.__overseer.gridResources()`);check('host sessions and Audit feeds are bounded to the visible page',resources.entries<=9&&resources.sessions<=9&&resources.auditFeeds<=9&&resources.activeMounts<=2,resources);
  await grid.eval(`document.querySelector('[aria-label="Sort agents"]').value='name';document.querySelector('[aria-label="Sort agents"]').dispatchEvent(new Event('change'))`);
  const id=made[0].run.id;
  await grid.waitFor(`(()=>{const d=document.querySelector('[data-run="${id}"] iframe')?.contentDocument;return d?.body.dataset.rendererState==='ready'&&!!d.querySelector('#audit-list')})()`,20000);
  // The Name sort re-renders the board, which can replace this tile's frame just after the click;
  // click again only when the frame that took the click is no longer the tile's frame.
  for(let attempt=0;attempt<3;attempt++){
    await grid.eval(`(()=>{const f=document.querySelector('[data-run="${id}"] iframe');window.__followFrame=f;f.contentDocument.querySelector('[data-view="follow"]').click();})()`);
    const kept=await grid.waitFor(`(()=>{const f=document.querySelector('[data-run="${id}"] iframe');if(f!==window.__followFrame)return 'replaced';return f?.contentDocument?.body.dataset.view==='follow'?'follow':null;})()`,10000);
    if(kept==='follow')break;
    await grid.waitFor(`(()=>{const d=document.querySelector('[data-run="${id}"] iframe')?.contentDocument;return d?.body.dataset.rendererState==='ready'&&!!d.querySelector('#audit-list')})()`,20000);
  }
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.querySelector('#tree .file[data-path="a.txt"]')`,20000);
  await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelector('#tree .file[data-path="a.txt"]').click()`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe').contentDocument.body.dataset.followPath==='a.txt'&&document.querySelector('[data-run="${id}"] iframe').contentDocument.body.dataset.followState==='shown'`,20000);
  const point=await s.webviewPoint(grid,`[data-run="${id}"] iframe`);await cdp.wheel(point.x+45,point.y+40,1000);
  await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelector('#follow-editor textarea')?.focus()`);await cdp.key('PageDown');await delay(150);
  const beforeFollow=await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentWindow.__overseerSurfaceState().followPresentation`);
  await grid.eval(`document.querySelector('#grid-next').click()`);await grid.waitFor(`document.querySelectorAll('.agent-surface').length===3`,15000);
  await grid.eval(`document.querySelector('#grid-previous').click()`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.body.dataset.followPath==='a.txt'&&document.querySelector('[data-run="${id}"] iframe').contentDocument.body.dataset.followState==='shown'`,20000);
  const afterFollow=await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentWindow.__overseerSurfaceState().followPresentation`);
  check('paging restores the picked Follow file and Monaco reading state',beforeFollow?.path==='a.txt'&&afterFollow?.path==='a.txt'&&afterFollow?.source==='user'&&!!afterFollow?.viewState&&afterFollow.viewState.viewState.firstPosition.lineNumber===beforeFollow.viewState.viewState.firstPosition.lineNumber,{before:beforeFollow,after:afterFollow});
  await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelector('[data-view="diffs"]').click()`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelectorAll('.diff-file').length>0`,20000);
  check('tile Diffs uses the real changed-file component',true);
  await grid.eval(`document.querySelector('[data-run="${id}"] .agent-grid-tile-head button').click()`);
  // Expanding a tile is asynchronous host navigation. The renderer's HTML alone
  // does not mean its comparison/layout and subsequent Follow load are ready.
  const full=await s.agentView(id,{ms:20000});
  await full.eval(`document.querySelector('[data-view="follow"]').click()`);
  await full.waitFor(`document.body.dataset.view==='follow'&&document.body.dataset.followState==='shown'`,20000);
  await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.body.dataset.view==='diffs'`,20000);
  check('full Agent Follow and tile Diffs remain independent without primary chat takeover',await grid.eval(`window.__overseer.mode()==='grid'&&document.querySelector('[aria-label="Sort agents"]').value==='name'`));
  await grid.eval(`document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelector('[data-view="chat"]').click()`);
  await grid.waitFor(`!!document.querySelector('[data-run="${id}"] iframe').contentDocument.querySelector('#agent-chat-view #prompt')`,15000);
  await grid.eval(`const d=document.querySelector('[data-run="${id}"] iframe').contentDocument;const p=d.querySelector('#agent-chat-view #prompt');p.value='Tile zero draft';p.dispatchEvent(new Event('input',{bubbles:true}))`);
  await grid.eval(`document.querySelector('#grid-next').click()`);
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===3`,15000);
  await grid.waitFor(`window.__overseer.gridResources().entries===3&&window.__overseer.gridResources().sessions===3`,15000);
  check('second page mounts only its three agents and releases first-page frames',await grid.eval(`!document.querySelector('.agent-grid-tile[data-run="${id}"]')&&/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)&&window.__overseer.gridResources().sessions===3`));
  await s.screenshot('second-page');
  await grid.eval(`document.querySelector('#grid-previous').click()`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.querySelector('#agent-chat-view #prompt')?.value==='Tile zero draft'`,20000);
  check('tile Chat draft and mode survive paging without rebinding to another agent',true);
  await grid.eval(`(()=>{const f=document.querySelector('[aria-label="Filter agents"]');f.value='Quillcrest';f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===1&&/1 agents/.test(document.querySelector('#grid-page').textContent)`,15000);
  // Chromium covers filter pagination, no-match, clear and combined criteria.
  // This native check keeps the real extension-host subscription and release.
  await grid.waitFor(`window.__overseer.gridResources().sessions===1`,15000);
  check('filter retains only the matching native Agent subscription',await grid.eval(`document.querySelector('.agent-grid-tile').dataset.run===${JSON.stringify(made[11].run.id)}`));
  await grid.eval(`document.querySelector('#grid-clear-filters').click()`);
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===9`,15000);
  await grid.eval(`document.querySelector('#grid-next').focus()`);await cdp.key('Enter');await grid.waitFor(`/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)`,15000);
  await cdp.command('Overseer: Reconnect to Daemon');
  await grid.waitFor(`/Page 2 of 2/.test(document.querySelector('#grid-page').textContent)&&document.querySelectorAll('.agent-surface').length===3`,20000);
  await grid.waitFor(`(()=>{const r=window.__overseer.gridResources();return r.entries===3&&r.sessions===3&&r.ready===3&&r.failed===0;})()`,20000);
  check('daemon reconnect retains page and sort without extra Agent mounts',await grid.eval(`document.querySelector('[aria-label="Sort agents"]').value==='name'`));
  await grid.eval(`document.querySelector('#grid-previous').focus()`);await cdp.key('Enter');

  await grid.eval(`(()=>{const count=document.querySelector('#grid-tile-count');count.value='4';count.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===4&&window.__overseer.gridResources().sessions===4`,15000);
  check('reducing the tile count preserves agents and pagination',await grid.eval(`/Page 1 of 3.*12 agents/.test(document.querySelector('#grid-page').textContent)&&document.querySelector('.agent-grid-count output').value==='4'`));
  await cdp.command('Developer: Reload Window');await delay(2000);cdp=await s.connect();
  grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await grid.waitFor(`document.querySelector('[data-run="${id}"] iframe')?.contentDocument?.querySelector('#agent-chat-view #prompt')?.value==='Tile zero draft'`,20000);
  check('real window reload restores grid controls and bound tile draft',await grid.eval(`document.querySelector('#grid-tile-count').value==='4'&&document.querySelectorAll('.agent-surface').length===4`));
  await grid.eval(`(()=>{const count=document.querySelector('#grid-tile-count');count.value='9';count.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===9`,15000);
  await cdp.command('Overseer: Talk to Overseer');home=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.querySelector('#home-agent-grid')`);
  check('primary Overseer draft stays separate through shared tiles and reload',await home.eval(`document.querySelector('#task').value==='Keep primary grid draft'`));
  await s.showGridFrom(home);grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  for(let i=4;i<12;i++)s.ctl('task.archive',{task_id:made[i].run.task_id,archived:true});
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===4&&/4 agents/.test(document.querySelector('#grid-page').textContent)`,20000);
  check('archiving agents clamps to four views without losing the grid',true);
  // The standalone app's fixed slots cannot be maximized (STANDALONE-AC-03): the captures show the grid at its slot width.
  for(const theme of ['Overseer Dark','Overseer Light','Overseer']){grid=await setTheme(theme);await s.screenshot('four-'+theme.toLowerCase().replace(/ /g,'-'));}
  for(let i=0;i<4;i++)s.ctl('task.archive',{task_id:made[i].run.task_id,archived:true});
  await grid.waitFor(`document.querySelectorAll('.agent-surface').length===0&&!document.querySelector('[data-action="new-agent-grid"]').hidden`,20000);
  await grid.waitFor(`window.__overseer.gridResources().sessions===0&&window.__overseer.gridResources().entries===0`,5000);
  check('archiving the final agent retains an empty grid and releases all sessions',await grid.eval(`window.__overseer.mode()==='grid'&&window.__overseer.gridResources().sessions===0`));
  s.ctl('task.archive',{task_id:made[0].run.task_id,archived:false});await grid.waitFor(`document.querySelectorAll('.agent-surface').length===1`,15000);
  check('restored completed work reappears in the persistent grid',true);
  await require('./agent-notices-native-smoke')(grid,check);
  // New Agent right after the Agent grid opens, with no pause: the grid's focus hold must not take
  // the keyboard back from the composer, then or a moment later (scenario-look found it, AC-81).
  await cdp.command('Overseer: Toggle Agent Grid');
  await cdp.waitFor(`![...document.querySelectorAll('.tab')].some(t=>/Agent grid/.test(t.getAttribute('aria-label')||''))`,15000,'grid closed');
  await cdp.command('Overseer: Toggle Agent Grid');grid=await s.editorView(`document.body.dataset.gridOnly==='1'&&!!document.querySelector('.agent-grid-board')`);
  await cdp.command('Overseer: New Agent');
  const composer=await s.editorView(`document.body.dataset.gridOnly!=='1'&&!!document.getElementById('task')`);
  const typing=`document.body.dataset.mode==='composer'&&document.activeElement===document.getElementById('task')&&document.hasFocus()`;
  const focusedNow=await composer.eval(typing);await delay(2500);
  check('New Agent right after opening the grid keeps the keyboard in the composer',focusedNow&&await composer.eval(typing)&&!await grid.eval('document.hasFocus()'),{focusedNow});
  result.rendererErrors=cdp.errors;check('shared Agent views have no renderer exceptions',cdp.errors.length===0,cdp.errors);
 }catch(error){result.error=error.message;result.rendererErrors=cdp?.errors;s.note('ERROR '+error.stack);try{const dash=await cdp.webview(`document.body.dataset.gridOnly==='1'&&!!window.__overseer`);result.resources=await dash.eval(`window.__overseer.gridResources()`);result.frames=await dash.eval(`[...document.querySelectorAll('.agent-grid-tile')].map(t=>{const f=t.querySelector('iframe');return{id:t.dataset.run,busy:t.getAttribute('aria-busy'),body:f.contentDocument?{...f.contentDocument.body?.dataset}:null}})`);}catch{}try{await s.screenshot('error')}catch{}}
 finally{s.writeLog();fs.writeFileSync(path.join(s.evidence,'result.json'),JSON.stringify(result,null,2));try{await s.quit();}finally{await s.stopDaemonAndWait();}if(result.error||result.checks.some(c=>!c.ok))process.exitCode=1;else console.log('SCENARIO PASSED '+s.root);}
})();
