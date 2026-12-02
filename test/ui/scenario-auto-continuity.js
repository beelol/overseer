// Packaged UI proof for AC-295. Synthetic Codex quota failures recover through fixture
// accounts only; this scenario never uses an owner's login or a paid model turn.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('auto-continuity');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fixture = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const sys = path.join(s.root, 'system-home');
  const next = path.join(s.root, 'next-login');
  const quota = path.join(s.root, 'quota-mode.txt');
  const trace = path.join(s.root, 'codex-trace.txt');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'auto-fixture:pro');
  fs.writeFileSync(quota, 'unknown');
  cp.execFileSync(fixture('account-cli.js'), ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.experimental.autoRouting': true });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_CODEX_PATH: fixture('codex-app-fixture.js'),
      OVERSEER_CLAUDE_PATH: fixture('claude-fixture.js'),
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys,
      FIXTURE_MODE: 'managed-models', FIXTURE_TRACE_FILE: trace,
      FIXTURE_QUOTA_MODE_FILE: quota, CLAUDE_FIXTURE_MODE: 'prose',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_QUOTA_MODE_FILE,CLAUDE_FIXTURE_MODE,OVERSEER_TEST_SYSTEM_HOME',
      OVERSEER_TEST_CONTINUITY_TICK_MS: '200', OVERSEER_TEST_RETRY_BASE_MS: '200', OVERSEER_TEST_RETRY_CAP_MS: '500'
    });
    let cdp = await s.connect();
    await s.waitOnline(60000);
    s.ctl('profile.rename', { id: 'system-claude', name: 'Personal Claude' });
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const handoff = async (id, ms = 30000) => until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === id), Boolean, ms, 200);
    const waitStatus = async (id, re, ms = 30000) => until(() => run(id)?.status, status => re.test(status || ''), ms, 200);
    const autoStart = (unit, title) => s.ctl('auto.start', {
      work_unit_id: unit, repo, workspace_mode: 'worktree', prompt: 'simulate quota exhaustion', title,
      allowed_profiles: ['system-codex', 'system-claude'], preferred_harness: 'codex-app',
      min_tier: 'general', required_tools: [], sandbox: 'workspace_write'
    }).run;
    await cdp.command('Overseer: Talk to Overseer');
    const primary = await s.editorView(`document.body.dataset.gridOnly !== '1' && window.__overseer?.mode() === 'composer'`);
    await primary.eval(`const task=document.getElementById('task');task.value='Keep independent routing draft';task.dispatchEvent(new Event('input',{bubbles:true}));`);
    const nativeProbe = id => `document.body.dataset.runId === ${JSON.stringify(id)} && !!document.getElementById('view-mode')`;
    const openPredecessor = async (title, id) => {
      await s.selectAgent(title);
      let rows = await s.agentRows();
      if (!rows.some(r => /^Earlier: Codex/.test(r.label || ''))) {
        await s.clickAgentRow(title, { twisty: true, settle: 0 }).catch(() => {});
        rows = await until(() => s.agentRows(), list => list.some(r => /^Earlier: Codex/.test(r.label || '')), 15000, 200);
      }
      await s.clickAgentRow('Earlier: Codex');
      const view = await cdp.webview(nativeProbe(id),20000);
      check('managed recovery history opens Chat beside independent primary',await view.eval(`document.body.dataset.view === 'chat'`) && await primary.eval(`window.__overseer.mode() === 'composer' && document.getElementById('task').value === 'Keep independent routing draft'`));
      const point=await s.webviewPoint(view,'#view-mode [data-view="chat"]');await cdp.click(point.x,point.y);
      await view.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('#agent-chat-view .continuity-decision')`,20000);
      return view;
    };

    // Both on: Auto starts, Continuity recovers, and both decisions remain watchable.
    s.ctl('auto.mode.set', { enabled: true });
    s.ctl('settings.set', { values: { enabled: true } });
    const both = autoStart('ui-both-on', 'Both routing layers');
    const moved = await handoff(both.id);
    if(!moved?.successor)throw Error('Continuity did not admit a successor');
    const successorStatus=await waitStatus(moved.successor, /completed|failed/);
    if(!/^(completed|failed)$/.test(successorStatus||''))throw Error('Successor did not settle');
    let view = await openPredecessor('Both routing layers', both.id);
    const cards = await view.eval(`[...document.querySelectorAll('.auto-decision')].map(card => card.textContent.trim())`);
    const notes = await view.eval(`[...document.querySelectorAll('#conv .cont-note')].map(note => note.textContent.trim())`);
    check('Auto and Continuity are two visible decisions', cards.some(text => /^Started this agent on /.test(text)) && cards.some(text => /^Continuity chose Claude Code/.test(text)), cards);
    check('the recovery says it keeps the same task and files, and its chain can be opened', cards.some(text => /same task and files/.test(text)) && notes.some(text => /^The work continues in another agent\.Open it$/.test(text)) && !cards.concat(notes).some(text => /worktree/i.test(text)), { cards, notes });
    check('one quota failure admitted exactly one successor', s.ctl('continuity.handoffs').handoffs.filter(h => h.predecessor === both.id).length === 1 && run(moved.successor)?.workspace_id === run(both.id)?.workspace_id, moved);
    await s.screenshot('both-on-dark');

    // The four independent toggle combinations are exercised in
    // scenario-automatic-accounts; this focused recovery history also stays
    // readable in the light theme at a compact width.
    const settings = JSON.parse(fs.readFileSync(path.join(s.profile, 'User/settings.json'), 'utf8'));
    settings['workbench.colorTheme'] = 'Overseer Light';
    fs.writeFileSync(path.join(s.profile, 'User/settings.json'), JSON.stringify(settings, null, 2));
    await delay(1800);
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 820, height: 760, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
    view = await cdp.webview(nativeProbe(both.id),20000);
    await view.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('#agent-chat-view .continuity-decision')`,10000);
    const layout = await view.eval(`({ overflow: document.documentElement.scrollWidth > innerWidth + 1, cards: [...document.querySelectorAll('.auto-decision')].map(e => ({ width:e.scrollWidth, client:e.clientWidth, visible:e.checkVisibility() })) })`);
    check('the decision history fits the compact light view', !layout.overflow && layout.cards.length >= 2 && layout.cards.every(card => card.visible && card.client > 0 && card.width <= card.client + 1), layout);
    check('routing history never replaces the independent primary draft',await primary.eval(`window.__overseer.mode() === 'composer' && document.getElementById('task').value === 'Keep independent routing draft'`));
    await s.screenshot('both-on-light-compact');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { s.ctl('daemon.stop_all'); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
