// Managed work never acquires the primary chat through legacy restore, grid or request start.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('primary-conversation'), result = { checks: [] };
  const check = (name, ok) => { result.checks.push({ name, ok: !!ok }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
  const base = { 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'overseer.chat.harness': 'claude', 'overseer.showStartedAgent': true };
  let cdp, home;
  try {
    const repo = makeRepo(path.join(s.root, 'primary-repo'), { dirty: false });
    s.settings(base); s.install(latestVsix());
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'worker');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: mode, FIXTURE_WORKER_MS: '500', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_WORKER_MS' });
    const connect = async (initial = false) => { cdp = await s.connect(); s.cdp = cdp; await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'connected'); if (initial) await cdp.command('Overseer: Talk to Overseer'); home = await cdp.webview(`!!document.querySelector('#home-conv') && document.body.dataset.gridOnly !== '1'`, 30000); await home.waitFor(`document.body.dataset.ready === '1'`, 15000); };
    // Restoration needs a real window reload. Commands run from the extension host (the host probe),
    // so a focus change cannot redirect synthetic palette input into a webview; a webview may no
    // longer post them (its command allowlist, extension/src/webview-commands.js).
    const command = (_frame, id, args) => cdp.run(id, args ? [args] : []);
    const reload = async frame => {
      const before = await cdp.evalWorkbench('performance.timeOrigin');
      await command(frame, 'workbench.action.reloadWindow');
      await cdp.waitFor(`performance.timeOrigin > ${before}`, 60000, 'reloaded workbench document');
      await connect();
    };
    await connect(true);
    const managed = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sleep', args: ['600'], prompt: 'Observe this work', title: 'Managed inspection' });
    await s.selectAgent('Managed inspection', { settle: 500 });
    await home.eval(`window.overseerApi.setState({ ...window.overseerApi.getState(), mode:'chat', selected:${JSON.stringify(managed.run.id)}, primaryChatRunId:undefined, chat:{runId:${JSON.stringify(managed.run.id)},draft:'Legacy draft retained'} })`);
    await reload(home);
    await home.waitFor(`window.__overseer.mode() === 'composer'`, 15000);
    check('legacy selected-agent chat restores to Overseer without losing its draft', await home.eval(`window.overseerApi.getState().chat?.draft === 'Legacy draft retained'`));
    await home.eval(`window.overseerApi.postMessage({ type:'start', form:${JSON.stringify({ repo, harness: 'generic', mode: 'worktree', program: '/bin/echo', args: '["direct fixture"]', prompt: 'Direct task', title: 'Deliberate direct' })} })`);
    await home.waitFor(`window.__overseer.mode() === 'chat' && !!window.overseerApi.getState().primaryChatRunId`, 15000);
    const direct = await home.eval(`window.__overseer.selected()`);
    await reload(home);
    await home.waitFor(`window.__overseer.mode() === 'chat' && window.__overseer.selected() === ${JSON.stringify(direct)}`, 15000);
    check('explicit direct-agent chat restores to the same agent', await home.eval(`window.overseerApi.getState().primaryChatRunId === ${JSON.stringify(direct)}`));
    // The primary's grid toggle opens the grid and the grid's own leaves it (what each did in VS Code);
    // the standalone app's one Agent grid button toggles, so each says which it means.
    const gridButton = `[data-run="${managed.run.id}"] .agent-grid-tile-head button`;
    const findGrid = () => s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector(${JSON.stringify(gridButton)})`);
    await command(home, 'overseer.toggleGrid', { open: true });
    await reload(await findGrid());
    await command(await findGrid(), 'overseer.toggleGrid', { close: true });
    await home.waitFor(`window.__overseer.mode() === 'chat' && document.querySelector('.view-chat #title')?.textContent === 'Direct task'`, 15000);
    check('reloading inside the grid hydrates the hidden direct chat before exit', await home.eval(`window.__overseer.selected() === ${JSON.stringify(direct)}`));
    await command(home, 'overseer.toggleGrid', { open: true });
    const grid = await findGrid();
    await grid.eval(`document.querySelector(${JSON.stringify(gridButton)}).click()`);
    const review = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(managed.run.id)} && !!document.getElementById('audit-view') && document.body.dataset.embedded !== 'true'`, 15000);
    await review.waitFor(`document.querySelector('#view-mode [data-view="chat"]')?.getAttribute('aria-pressed') === 'true' && document.body.dataset.view === 'chat'`, 15000);
    home = await cdp.webview(`!!document.querySelector('#home-conv') && document.body.dataset.gridOnly !== '1'`, 15000);
    const binding = await home.eval(`window.overseerApi.getState()?.primaryChatRunId`);
    if (binding !== direct) s.note('Grid open primary chat binding', { expected: direct, actual: binding });
    check('grid Open agent opens center Chat and preserves direct-chat binding', binding === direct);
    await command(home, 'overseer.toggleGrid', { open: true });
    await command(await findGrid(), 'overseer.toggleGrid', { close: true });
    await home.waitFor(`window.__overseer.mode() === 'chat'`, 10000);
    check('grid exit returns to the deliberate direct agent', await home.eval(`window.__overseer.selected() === ${JSON.stringify(direct)}`));
    await command(home, 'overseer.talk'); await home.waitFor(`window.__overseer.mode() === 'composer'`, 10000);
    const bindHome = async () => { home = await cdp.webview(`!!document.querySelector('#home-conv') && document.body.dataset.gridOnly !== '1'`, 15000); };
    const request = async text => {
      await bindHome(); s.note('request start: ' + text);
      const known = new Set(s.ctl('state').runs.map(r => r.id));
      await home.eval(`window.overseerApi.postMessage({type:'overseerSend',text:${JSON.stringify(text)}})`);
      await home.waitFor(`!!document.querySelector('#home-conv .proposal:not(.answered) [data-proposal="yes"]')`, 30000);
      await home.eval(`document.querySelector('#home-conv .proposal:not(.answered) [data-proposal="yes"]').click()`);
      for (let i = 0; i < 150; i++) { const run = s.ctl('state').runs.find(r => !r.parent_run_id && !known.has(r.id)); if (run) return run; await delay(100); }
      throw new Error('request did not create its fixture agent');
    };
    const started = await request('Someone should draft the page');
    const startedReview = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(started.id)} && !!document.getElementById('audit-view')`, 20000);
    await bindHome();
    check('Overseer-started agent opens Chat with the conversation intact', await startedReview.eval(`document.body.dataset.view === 'chat'`) && await home.eval(`window.__overseer.mode() === 'composer' && !window.__overseer.aside()`));
    await s.screenshot('request-start-audit');
    await s.selectAgent('Managed inspection', { settle: 400 });
    await bindHome();
    const beforeFocus = s.ctl('events.list', { limit: 5000 }).events.reduce((m,e) => Math.max(m,e.seq),0);
    await home.eval(`window.overseerApi.postMessage({type:'overseerSend',text:'Show me the draft agent'})`);
    const focusAction = await until(() => s.ctl('events.list', { after: beforeFocus, limit: 5000 }).events
      .find(e => e.kind === 'overseer_action' && e.run_id === started.id && e.payload?.action === 'focus'),
      Boolean, 20000, 100);
    if (!focusAction) throw new Error('typed Look did not record a focus action for the draft agent');
    // No tab strip in the standalone app (STANDALONE-AC-03): the focused editor comes from the host probe.
    if (!(await until(() => s.focusedEditor(), l => (l || '').includes(started.title), 15000, 200) || '').includes(started.title)) throw Error('Timed out waiting for Look focuses requested work');
    await bindHome();
    check('typed Look focuses the requested center work without replacing Overseer', await home.eval(`window.__overseer.mode() === 'composer' && !window.__overseer.aside()`));
    for (let i = 0; i < 100 && ['queued','starting','running'].includes(s.ctl('overseer.session').run_status); i++) await delay(50);
    await s.selectAgent('Managed inspection', { settle: 400 }); await bindHome();
    const beforeWork = s.ctl('events.list', { limit: 5000 }).events.reduce((m,e) => Math.max(m,e.seq),0);
    await home.eval(`window.overseerApi.postMessage({type:'overseerSend',text:'What did it make?'})`);
    let workAction;
    for (let i = 0; i < 150 && !workAction; i++) { workAction = s.ctl('events.list', { after: beforeWork, limit: 5000 }).events.find(e => e.kind === 'overseer_action' && e.run_id === started.id && e.payload?.action === 'show_work'); if (!workAction) await delay(100); }
    if (!workAction) throw new Error('finished-work Look did not execute');
    if (!(await until(() => s.focusedEditor(), l => (l || '').includes(started.title), 15000, 200) || '').includes(started.title)) { s.note('finished-work editors', await s.hostProbe.tabs()); throw Error('Timed out waiting for finished-work target'); }
    await bindHome();
    check('finished-work Look opens the requested work and preserves the conversation', await home.eval(`window.__overseer.mode() === 'composer' && !window.__overseer.aside()`));
    for (let i = 0; i < 100 && ['queued','starting','running'].includes(s.ctl('overseer.session').run_status); i++) await delay(50);
    await home.eval(`window.overseerApi.postMessage({type:'overseerSend',text:'Open the file it made'})`);
    // The standalone app opens the agent's file in its Agent view, not as an editor.
    const fileShown = async () => { try { return await (await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(started.id)} && !!document.getElementById('file-view') && document.body.dataset.embedded !== 'true'`, 3000)).eval(`document.body.dataset.fileOpen === '1' ? document.body.dataset.filePath : ''`); } catch { return ''; } };
    if (!/draft\.md/.test(await until(fileShown, f => /draft\.md/.test(f || ''), 15000, 200) || '')) throw Error('Timed out waiting for Look opens agent file');
    await bindHome();
    check('file Look opens the agent file while preserving Overseer', await home.eval(`window.__overseer.mode() === 'composer'`));
    await command(home, 'overseer.talk'); await bindHome();
    s.settings({ ...base, 'overseer.showStartedAgent': false }); await delay(500);
    const editorLabels = async () => (await s.hostProbe.tabs()).map(t => t.label);
    const beforeOff = await editorLabels();
    await request('Someone should write the notes'); await delay(800);
    await bindHome();
    check('Show the agent I start off keeps the existing work page and conversation', JSON.stringify(await editorLabels()) === JSON.stringify(beforeOff) && await home.eval(`window.__overseer.mode() === 'composer' && !window.__overseer.aside()`));
  } catch (error) {
    result.error = error.message; s.note('ERROR ' + (error.stack || error.message));
    try { home = await cdp.webview(`!!document.querySelector('#home-conv') && document.body.dataset.gridOnly !== '1'`, 3000); s.note('navigation state', await home.eval(`({mode:window.__overseer.mode(),selected:window.__overseer.selected(),title:document.querySelector('.view-chat #title')?.textContent,primary:window.overseerApi.getState().primaryChatRunId})`)); await s.screenshot('failure'); } catch {}
  }
  finally { s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2)); try { await s.quit(); } finally { await s.stopDaemonAndWait(); } const failed = result.error || !result.checks.length || result.checks.some(c => !c.ok); console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0); }
})();
