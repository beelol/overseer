// One permission mode on every harness (AC-328), in the standalone app, with a SYNTHETIC account
// CLI standing in for Claude Code and Codex (fixtures/fake-harness/account-cli.js; no real login,
// harness or model is used). The Overseer chat's composer has a permission select that starts on
// Auto; changing it changes the mode tasks start in; a started task's header says its mode; a
// Claude Code task that loses its account goes on on Codex by itself, in the same mode, and its
// header says so. OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light". Hidden
// fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-permission-mode-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, harness, env = {}) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, ...env } }); };
  login('deskclaude:max', 'claude'); login('deskcodex:plus', 'codex');
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'modes'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = () => s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    const h = await home();
    await h.waitFor('window.__overseer.state().loaded === true', 30000);

    // ---------- The select in the Overseer chat's composer, on Auto at first.
    const chipText = () => h.eval(`(document.getElementById('composer-permission')?.querySelector('.chip-label')?.textContent || null)`);
    const first = await until(chipText, t => !!t, 20000, 250).catch(() => null);
    check('the Overseer chat composer has a permission select, on Auto at first', first === 'Auto' && s.ctl('permission.task_mode', {}).mode === 'auto', { first });
    await h.eval(`document.getElementById('composer-permission').click()`);
    await h.waitFor(`!!document.getElementById('composer-permission-acceptEdits')`, 10000);
    const items = await h.eval(`['auto', 'acceptEdits', 'manual'].map(m => { const b = document.getElementById('composer-permission-' + m); return b ? { label: b.querySelector('.menu-label')?.textContent, checked: b.getAttribute('aria-checked') === 'true' || b.classList.contains('checked') } : null; })`);
    check('it offers Auto, Accept edits and Ask first, with Auto chosen', items.every(Boolean) && items.map(i => i.label).join() === 'Auto,Accept edits,Ask first' && items[0].checked, items);
    await s.screenshot('permission-select-open');
    await h.eval(`document.getElementById('composer-permission-acceptEdits').click()`);
    const changed = await until(() => s.ctl('permission.task_mode', {}).mode, m => m === 'acceptEdits', 15000, 250).catch(() => null);
    const after = await chipText();
    check('choosing Accept edits changes the mode tasks start in', changed === 'acceptEdits' && after === 'Accept edits', { changed, after });
    // Every composer shows the saved mode, not only the one it was chosen in (the review found
    // the side pane's select still on Auto), and a change made elsewhere (here the daemon's own
    // call, as the phone makes it) shows in all of them at once.
    const everyChip = async () => { const frames = await cdp.webviews(`!!document.getElementById('composer-permission')`); const out = []; for (const f of frames) out.push(await f.eval(`document.getElementById('composer-permission').querySelector('.chip-label')?.textContent || ''`).catch(() => '')); return out; };
    const all = await until(everyChip, t => t.length > 0 && t.every(x => x === 'Accept edits'), 15000, 250).catch(everyChip);
    check('every composer\'s permission select shows the saved mode, Accept edits', all.length > 0 && all.every(x => x === 'Accept edits'), all);
    await s.screenshot('permission-select-accept-edits');
    // The chip row stays one or two rows of readable chips in every composer, the narrow side
    // pane's too: no name broken one letter per line (the review's picture of build 5c318a92e).
    const chipRows = async () => { const frames = await cdp.webviews(`!!document.getElementById('composer-permission')`); const out = []; for (const f of frames) out.push(await f.eval(`[...document.querySelectorAll('.composer-choices .chip')].filter(c => c.offsetParent).map(c => { const r = c.getBoundingClientRect(), l = c.querySelector('.chip-label'); return { chip: c.dataset.chip, h: Math.round(r.height), w: Math.round(r.width), text: l ? l.textContent : '', lines: l && l.textContent ? Math.round(l.getBoundingClientRect().height / (parseFloat(getComputedStyle(l).lineHeight) || parseFloat(getComputedStyle(l).fontSize) * 1.3)) : 0 }; })`).catch(() => [])); return out; };
    const shapes = await chipRows();
    check('no composer chip is stretched tall or breaks a name letter by letter (each at most two lines high)', shapes.length > 0 && shapes.every(f => f.every(c => c.h <= 56 && c.lines <= 2)), shapes);
    s.ctl('permission.task_mode', { mode: 'manual' });
    const elsewhere = await until(everyChip, t => t.length > 0 && t.every(x => x === 'Ask first'), 15000, 250).catch(everyChip);
    check('a mode saved elsewhere (the daemon\'s call, as the phone makes it) shows in every composer at once', elsewhere.every(x => x === 'Ask first'), elsewhere);
    s.ctl('permission.task_mode', { mode: 'acceptEdits' });
    await until(everyChip, t => t.every(x => x === 'Accept edits'), 15000, 250).catch(() => null);

    // ---------- Pictures of the Mac for the phone's changes (PR #678): the phone's call sets Auto
    // and the Mac's select shows it open, Auto checked; then a change made while the Mac's window
    // was away from the daemon shows once it is back, read again rather than remembered.
    const isOpen = () => h.eval(`!!document.getElementById('composer-permission-auto')`);
    const closeSelect = async () => { if (await isOpen()) { await h.eval(`document.getElementById('composer-permission').click()`); await h.waitFor(`!document.getElementById('composer-permission-auto')`, 10000); } };
    const openSelect = async () => { await closeSelect(); await h.eval(`document.getElementById('composer-permission').click()`); await h.waitFor(`!!document.getElementById('composer-permission-auto')`, 10000); return h.eval(`['auto', 'acceptEdits', 'manual'].filter(m => { const b = document.getElementById('composer-permission-' + m); return b && (b.getAttribute('aria-checked') === 'true' || b.classList.contains('checked')); })`); };
    s.ctl('permission.task_mode', { mode: 'auto' });
    const phoneAuto = await until(everyChip, t => t.length > 0 && t.every(x => x === 'Auto'), 15000, 250).catch(everyChip);
    const checkedAuto = await openSelect();
    check('the phone\'s change to Auto shows on the Mac at once, the select open with Auto checked', phoneAuto.every(x => x === 'Auto') && checkedAuto.join() === 'auto', { phoneAuto, checkedAuto });
    await delay(600); await s.screenshot('mac-select-after-phone-auto');
    await closeSelect();
    s.ctl('permission.task_mode', { mode: 'acceptEdits' });
    await until(everyChip, t => t.every(x => x === 'Accept edits'), 15000, 250).catch(() => null);

    // ---------- A started task's header says its mode.
    const started = s.ctl('task.create', { repo, harness: 'claude', prompt: 'Reply OK', title: 'Tidy the readme', workspace_mode: 'current' });
    await until(() => s.ctl('state').runs.find(r => r.id === started.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    await s.selectRun(started.run.id);
    let view = await s.agentView(started.run.id);
    const modeOf = v => v.eval(`(() => { const e = document.getElementById('agent-mode'); return e && !e.hidden ? e.textContent : null; })()`);
    const header = await until(() => modeOf(view), t => !!t, 20000, 250).catch(() => null);
    check('a task started then runs in Accept edits, and its header says so', header === 'Accept edits' && s.ctl('state').runs.find(r => r.id === started.run.id)?.permission_mode?.mode === 'acceptEdits', header);
    await s.screenshot('task-header-mode');

    // ---------- Back to Auto; a Claude task in Auto loses its account and goes on on Codex, in Auto.
    await h.eval(`document.getElementById('composer-permission').click()`);
    await h.waitFor(`!!document.getElementById('composer-permission-auto')`, 10000);
    await h.eval(`document.getElementById('composer-permission-auto').click()`);
    await until(() => s.ctl('permission.task_mode', {}).mode, m => m === 'auto', 15000, 250);
    const claude = s.ctl('account.create', { provider: 'anthropic', name: 'Claude A', group_id: 'personal' }).account;
    login('claudea:team', 'claude', { CLAUDE_CONFIG_DIR: path.join(claude.home, 'claude') });
    const moving = s.ctl('task.create', { repo, harness: 'claude', profile_id: claude.id, prompt: 'Reply OK', title: 'Sort the receipts', workspace_mode: 'current' });
    await until(() => s.ctl('state').runs.find(r => r.id === moving.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    // This computer's Claude sign-in off too: Codex is the only other account that is on.
    s.ctl('account.set_enabled', { id: 'system-claude', enabled: false });
    s.ctl('account.set_enabled', { id: claude.id, enabled: false });
    try { s.ctl('run.follow_up', { run_id: moving.run.id, prompt: 'Reply OK again' }); } catch {}
    // The move keeps the task's run and thread (an account switch inside one agent): the same run
    // goes on on Codex, its next turn on the new account.
    const moved = await until(() => s.ctl('state').runs.find(r => r.task_id === moving.task.id && r.harness === 'codex-app'), r => r && !['queued', 'starting', 'running'].includes(r.status), 30000, 300).catch(() => null);
    check('a Claude Code task in Auto that loses its account goes on on Codex by itself, in Auto', !!moved && moved.harness === 'codex-app' && moved.profile_id === 'system-codex' && moved.permission_mode?.mode === 'auto' && moved.status === 'completed', moved && { harness: moved.harness, mode: moved.permission_mode, status: moved.status });
    if (moved) {
      await s.selectRun(moved.id);
      view = await s.agentView(moved.id);
      const movedHeader = await until(() => modeOf(view), t => !!t, 20000, 250).catch(() => null);
      check('the moved task\'s header says Auto', movedHeader === 'Auto', movedHeader);
      await s.screenshot('moved-task-mode');
    }

    // ---------- Last, as it restarts the daemon (the restarted one runs without this scenario's
    // fixture harnesses): a change made while the Mac's window was away shows once it is back.
    const before = s.ctl('hello');
    process.kill(before.pid, 'SIGKILL');
    // Away: the mode changes in the daemon's store with no event the Mac's window could hear.
    cp.execFileSync('sqlite3', ['-cmd', '.timeout 5000', path.join(s.home, 'overseer.sqlite'), "INSERT OR REPLACE INTO meta(key, value) VALUES('overseer.task_mode', 'manual')"]);
    const back = await until(() => { try { const hi = s.ctl('hello'); return hi.pid !== before.pid ? hi : null; } catch { return null; } }, Boolean, 60000, 500).catch(() => null);
    const afterReconnect = await until(everyChip, t => t.length > 0 && t.every(x => x === 'Ask first'), 60000, 250).catch(everyChip);
    const checkedManual = await openSelect();
    check('after the Mac\'s window reconnects it reads the mode changed while it was away (Ask first), not the Auto it heard before', !!back && s.ctl('permission.task_mode', {}).mode === 'manual' && afterReconnect.every(x => x === 'Ask first') && checkedManual.join() === 'manual', { restarted: !!back, afterReconnect, checkedManual });
    await delay(600); await s.screenshot('mac-select-after-reconnect');
    await closeSelect();
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
