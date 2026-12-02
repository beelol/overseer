// Open PR only for an agent whose workstream has changes, in the standalone app with two SYNTHETIC
// program agents (no harness, no model, no GitHub: the repository's GitHub remote is only named,
// never reached). One writes NOTES.md in its worktree; the other changes nothing. The agent with
// changes shows "1 file to land", Merge into main and Open PR, and its … menu has Open pull request;
// the agent with none shows no bar and its menu has no Open pull request. Pictures of both, each
// with its menu open. OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light".
// Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, git } = require('./harness');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-open-pr-work-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'pr-demo'), { dirty: false });
    // Named only: nothing in this scenario pushes, and no GitHub CLI is asked (OVERSEER_GH points nowhere).
    git(repo, 'remote', 'add', 'origin', 'https://github.com/test-owner/pr-demo.git');
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);

    const agent = (title, script) => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: title, title, workspace_mode: 'worktree' }).run.id;
    const withWork = agent('With changes', "printf 'what changed\\n' > NOTES.md");
    const noWork = agent('No changes', 'true');
    for (const id of [withWork, noWork]) await until(() => s.ctl('state').runs.find(r => r.id === id)?.status, st => st === 'completed', 30000, 300);
    const planOf = id => s.ctl('workspace.merge_plan', { workspace_id: s.ctl('state').runs.find(r => r.id === id).workspace_id });
    const truth = { withWork: planOf(withWork), noWork: planOf(noWork) };
    check("the daemon's merge plan: one agent has a file to land, the other nothing", truth.withWork.ok === true && truth.withWork.files.length === 1 && truth.noWork.ok === false && /Nothing to merge/.test(truth.noWork.reason || ''),
      { withWork: { ok: truth.withWork.ok, files: (truth.withWork.files || []).map(f => f.path) }, noWork: { ok: truth.noWork.ok, reason: truth.noWork.reason } });

    // Each agent's chat: its bar, then its … menu (opened, read, and left open for the picture).
    const look = async (id, wantBar) => {
      await s.selectRun(id);
      const view = await s.agentView(id, { view: 'chat' });
      await view.waitFor(`!!document.querySelector('#agent-chat-view #more')`, 20000);
      if (wantBar) await view.waitFor(`!!document.getElementById('open-pr')`, 20000).catch(() => {});
      const bar = await view.eval(`(() => { const b = document.querySelector('#agent-chat-view .land-bar') || document.querySelector('.land-bar'); return { shown: !!b && !b.hidden, text: b?.querySelector('.land-text')?.textContent || '', buttons: b ? [...b.querySelectorAll('button')].map(x => x.id) : [] }; })()`);
      // The menu as Open PR's own scenario opens it: #more toggles it; #merge is there while it is open.
      const open = async () => { if (!(await view.eval(`!!document.getElementById('merge')`))) { const m = await s.webviewPoint(view, '#more'); await cdp.click(m.x, m.y); await delay(400); } };
      const close = async () => { if (await view.eval(`!!document.getElementById('merge')`)) { await view.eval(`document.getElementById('more').click()`); await delay(300); } };
      // A plan not read yet and a plan that says nothing to land both leave Open pull request out;
      // read the menu a few times over five seconds, so a late plan would show it.
      const seen = [];
      for (let i = 0; i < 5; i++) { await open(); seen.push(await view.eval(`[...document.querySelectorAll('.menu .menu-item')].map(b => b.id).filter(Boolean)`)); if (i < 4) { await close(); await delay(800); } }
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' }, cdp.workbench).catch(() => {});
      return { view, bar, seen };
    };
    const a = await look(withWork, true);
    check('the agent with changes: "1 file to land", Merge into main and Open PR on its bar', a.bar.shown && /1 file to land/.test(a.bar.text) && a.bar.buttons.includes('merge-now') && a.bar.buttons.includes('open-pr'), a.bar);
    check('and Open pull request in its … menu', a.seen.at(-1).includes('pr') && a.seen.at(-1).includes('merge'), a.seen.at(-1));
    await s.screenshot(`with-changes-${short}`);
    await a.view.eval(`document.getElementById('merge') && document.getElementById('more').click()`); await delay(300);
    const b = await look(noWork, false);
    check('the agent with no changes: no bar and no Open PR', !b.bar.shown && !b.bar.buttons.includes('open-pr'), b.bar);
    check('and its … menu never offers Open pull request (Merge stays, and says why)', b.seen.every(ids => ids.includes('merge') && !ids.includes('pr')), b.seen);
    await s.screenshot(`no-changes-${short}`);
    await b.view.eval(`document.getElementById('merge') && document.getElementById('more').click()`); await delay(300);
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
