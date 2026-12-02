// Discoverable independent grid: fixture-only, no provider calls.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, delay } = require('./harness');
(async () => {
 const s = new Session('grid-entry'), result = { checks: [] };
 const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
 try {
  const repo = makeRepo(path.join(s.root, 'grid-repo'), { dirty: false });
  s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false }); s.install(latestVsix());
  s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
  let cdp = await s.connect();
  await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'connected');
  await cdp.command('Overseer: Talk to Overseer');
  let home = await s.editorView(`document.body.dataset.gridOnly !== '1' && !!document.querySelector('#home-agent-grid')`);
  await home.eval(`document.querySelector('#task').value = 'Keep my orchestration draft'; document.querySelector('#task').dispatchEvent(new Event('input', {bubbles:true}))`);
  const before = s.ctl('state').runs.length;
  await home.eval(`document.querySelector('#home-agent-grid').click()`);
  let grid = await s.editorView(`document.body.dataset.gridOnly === '1' && document.body.dataset.mode === 'grid'`);
  await grid.waitFor(`!document.querySelector('.empty-state').hidden`, 15000);
  // No tab strip in the standalone app (STANDALONE-AC-03): the native editors come from the host probe.
  const gridEditors = async () => (await s.hostProbe.tabs()).filter(t => /Agent grid/.test(t.label)).length;
  check('named button opens an empty independent Agent grid', await gridEditors() === 1);
  check('opening grid starts no agent', s.ctl('state').runs.length === before);
  await s.screenshot('empty-grid');
  // An explicit New agent action returns to Overseer without disposing the grid.
  await grid.eval(`document.querySelector('[data-action="new-agent-grid"]').click()`);
  home = await s.editorView(`document.body.dataset.gridOnly !== '1' && !!document.querySelector('#home-agent-grid') && document.body.dataset.mode === 'composer'`);
  check('New agent returns to the preserved Overseer draft', await home.eval(`document.querySelector('#task').value === 'Keep my orchestration draft'`));
  await s.showGridFrom(home);
  grid = await s.editorView(`document.body.dataset.gridOnly === '1' && document.body.dataset.mode === 'grid'`);
  // The fixed slots: Agent view | Agent grid | Overseer chat, never more.
  check('reopening reveals one grid rather than creating duplicate editors or slots', await gridEditors() === 1 && await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length <= 3`), await s.editorSlots());
  const finish = path.join(s.root, 'finish-grid-agent');
  const made = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo grid-fixture; for i in $(seq 1 120); do [ ! -f "$1" ] || exit 0; sleep 1; done; exit 1', 'grid-fixture', finish], prompt: '', title: 'Grid entry fixture' });
  await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 1`, 20000);
  check('open grid updates with a real fixture agent', await grid.eval(`document.querySelector('.agent-grid-tile').dataset.run === ${JSON.stringify(made.run.id)}`));
  fs.writeFileSync(finish, '');
  let status;
  for (let i = 0; i < 40; i++) {
    status = s.ctl('state').runs.find(run => run.id === made.run.id)?.status;
    if (status === 'completed') break;
    await delay(250);
  }
  if (status !== 'completed') throw new Error(`Grid fixture did not complete (status: ${status})`);
  await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===1`, 15000);
  check('last agent stopping retains completed work in the open grid', await grid.eval(`document.body.dataset.mode === 'grid' && document.querySelectorAll('.agent-grid-tile').length===1`));
  s.ctl('task.archive', { task_id: made.run.task_id, archived: true });
  await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===0 && window.__overseer.gridResources()?.entries===0 && window.__overseer.gridResources()?.sessions===0`, 15000);
  check('archiving the last agent keeps an empty grid and releases its Agent sessions', await grid.eval(`document.body.dataset.mode === 'grid' && !document.querySelector('.empty-state').hidden && window.__overseer.gridResources().auditFeeds===0`));
  s.ctl('task.archive', { task_id: made.run.task_id, archived: false });
  await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length===1`, 15000);
  check('restoring completed work repopulates the same grid', await grid.eval(`document.querySelector('.agent-grid-tile').dataset.run === ${JSON.stringify(made.run.id)}`));
  await cdp.command('Developer: Reload Window'); await delay(2000); cdp = await s.connect();
  grid = await s.editorView(`document.body.dataset.gridOnly === '1' && document.body.dataset.mode === 'grid'`);
  check('window reload restores the independent grid', !!grid);
  await cdp.command('Overseer: Talk to Overseer');
  home = await s.editorView(`document.body.dataset.gridOnly !== '1' && !!document.querySelector('#home-agent-grid')`);
  const draft = await home.eval(`({text: document.querySelector('#task').value, saved: window.overseerApi.getState().composerDraft})`);
  check('Overseer draft survives independent grid and window reload', draft.text === 'Keep my orchestration draft', draft);
  await s.screenshot('restored-overseer-with-grid');

 } catch(error) { result.error = error.message; s.note('ERROR '+error.stack); try { await s.screenshot('error'); } catch {} }
 finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence,'result.json'), JSON.stringify(result,null,2)); await s.quit(); s.stopDaemon(); if(result.error || result.checks.some(c => !c.ok)) process.exitCode = 1; else console.log('SCENARIO PASSED '+s.root); }
})();
