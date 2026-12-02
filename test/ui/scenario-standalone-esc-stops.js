// Esc in an agent's reply box stops the working agent, as Esc does in Claude Code and Codex, and
// keeps what was typed; with nothing running it does nothing. In the standalone app, with the
// SYNTHETIC Claude fixture (no real harness or model). Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('standalone-esc-stops'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  fs.writeFileSync(modeFile, 'menubar');
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.311', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION',
      OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;

    // A working agent: the fixture works for a minute unless it is stopped.
    const run = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'busy: 60', title: 'Long job', workspace_mode: 'worktree' }).run.id;
    await until(() => status(run), st => st === 'running', 30000, 200);
    await s.selectRun(run);
    const view = await s.agentView(run, { view: 'chat' });
    await view.waitFor(`document.getElementById('send')?.dataset.mode === 'stop'`, 20000);
    // The owner clicks into the reply box, types a correction, then presses Esc.
    const box = await s.webviewPoint(view, '#prompt');
    await cdp.click(box.x, box.y);
    await view.waitFor(`document.activeElement && document.activeElement.tagName === 'TEXTAREA'`, 10000);
    await cdp.type('use the other branch');
    await cdp.key('Escape');
    const stopped = await until(() => status(run), st => !['queued', 'starting', 'running'].includes(st), 20000, 200).catch(() => status(run));
    check('Esc in the reply box stops the working agent', stopped === 'interrupted', stopped);
    const kept = await view.eval(`document.activeElement?.tagName === 'TEXTAREA' ? document.activeElement.value : [...document.querySelectorAll('textarea')].map(t => t.value).find(Boolean)`);
    check('what was typed stays in the box', kept === 'use the other branch', kept);
    await s.screenshot('esc-stopped');

    // With nothing running, Esc changes nothing: no new turn, no error.
    const turns = (s.ctl('run.turns', { run_id: run }) || []).length;
    await cdp.key('Escape'); await delay(800);
    check('with nothing running, Esc does nothing', status(run) === 'interrupted' && (s.ctl('run.turns', { run_id: run }) || []).length === turns, { status: status(run), turns });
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
