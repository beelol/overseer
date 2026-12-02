// An agent's reply box and its request card, as Claude Code's prompt behaves, in the standalone app
// with the SYNTHETIC Claude fixture reporting Claude Code 2.1.311 (no real harness or model). A Write
// request's card names the file from the repository's root, with its whole path as the tooltip; Up
// in the empty reply box brings back the owner's message and Down empties it again; Shift+Tab moves
// the agent to the next permission mode, Ask first to Accept edits. OVERSEER_LAYOUT_THEME is
// "Overseer Dark" (default) or "Overseer Light". Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-reply-box-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  fs.writeFileSync(modeFile, 'permission');
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.311', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION',
      OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);

    // ---------- A Write request: the file named from the repository's root.
    const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Write the notes file', title: 'Notes', workspace_mode: 'worktree', permission_mode: 'manual' });
    const run = t.run.id, worktree = t.workspace.path;
    await until(() => (s.ctl('run.requests', { run_id: run }).requests || []).find(r => r.lifecycle === 'pending'), Boolean, 30000, 200);
    await s.selectRun(run);
    const view = await s.agentView(run, { view: 'chat' });
    await view.waitFor(`!!document.querySelector('.native-request .native-target')`, 20000);
    const target = await view.eval(`(() => { const t = document.querySelector('.native-request .native-target'); return { text: t.textContent, title: t.title }; })()`);
    check('the Write card names the file from the repository root, with its whole path as the tooltip', target.text === 'perm.txt' && target.title === path.join(worktree, 'perm.txt'), target);
    await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' }, cdp.workbench).catch(() => {});
    await delay(800);
    await s.screenshot(`write-card-${short}`);

    // ---------- Up brings back the owner's message; Down empties the box again.
    const box = await s.webviewPoint(view, '#prompt');
    await cdp.click(box.x, box.y);
    await view.waitFor(`document.activeElement && document.activeElement.id === 'prompt'`, 10000);
    await cdp.key('ArrowUp');
    const recalled = await view.eval(`document.getElementById('prompt').value`);
    await cdp.key('ArrowDown');
    const emptied = await view.eval(`document.getElementById('prompt').value`);
    check('Up in the empty reply box brings back the owner\'s message, and Down empties it', recalled === 'Write the notes file' && emptied === '', { recalled, emptied });

    // ---------- Shift+Tab: Ask first to Accept edits, on the agent itself.
    const mode = () => s.ctl('run.mode', { run_id: run }).mode;
    const before = mode();
    await cdp.key('Tab', { shift: true });
    const after = await until(mode, m => m === 'acceptEdits', 15000, 200).catch(mode);
    const chip = await view.eval(`(document.querySelector('#agent-chat-view .composer-tray, .composer-tray')?.innerText || '')`);
    check('Shift+Tab moves the agent from Ask first to Accept edits', before !== 'acceptEdits' && after === 'acceptEdits', { before, after, chip });
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
