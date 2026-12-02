// Closing the Agent grid from the Hierarchy's header puts the keyboard on the piece beside where it was
// (the Hierarchy's click-path audit: the grid closed and the keyboard was on nothing, the
// window's body, until the owner clicked a piece). The hidden isolated standalone app with one fixture
// agent open in the Agent view (a generic fixture program, no paid turn): Toggle Agent Grid opens the
// grid, the same button closes it, and the keyboard is then in the Agent view. Screenshots in Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('grid-close-focus');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const id = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo header >> a.txt'], prompt: '', title: 'Site header' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === id)?.status, st => st === 'completed', 60000, 250);
    await s.openOverseerView();
    // Where the keyboard is: a piece's web view over the main window's editor area, or nothing.
    const focus = () => cdp.evalWorkbench(`(() => { const a = document.activeElement, e = document.querySelector('.part.editor')?.getBoundingClientRect(), r = a?.getBoundingClientRect();
      return { tag: a?.tagName, overEditor: !!(e && r && r.width > 0 && r.left >= e.left - 1 && r.right <= e.right + 1 && r.top >= e.top - 1), body: a === document.body }; })()`);
    const header = async title => {
      const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
      const p = await cdp.waitFor(`(() => { const p = ${pane}; const a = p && [...p.querySelectorAll('.pane-header .actions .action-label')].find(a => (a.getAttribute('aria-label') || '').startsWith(${JSON.stringify(title)}));
        if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 10000, 'header ' + title);
      await cdp.click(p.x, p.y);
    };
    const hasGrid = slots => slots.some(slot => slot.some(label => /Agent grid$/.test(label)));
    const roundTrip = async (what, expect, where) => {
      await header('Toggle Agent Grid');
      const opened = await until(() => s.editorSlots(), hasGrid, 15000, 200);
      await delay(800);
      await header('Toggle Agent Grid');
      const closed = await until(() => s.editorSlots(), x => !hasGrid(x), 15000, 200);
      const after = await until(focus, f => f.tag === 'IFRAME' && f.overEditor, 5000, 200);
      const editor = await s.focusedEditor();
      check(`${what}: Toggle Agent Grid opens the grid, the same button closes it, and the keyboard is then on ${where}, never on nothing`,
        hasGrid(opened) && !hasGrid(closed) && after.tag === 'IFRAME' && after.overEditor && !after.body && expect.test(editor), { opened, closed, focus: after, editor });
    };

    // ---------- The path the audit took: New Agent, then the grid from the header and back.
    await header('New Agent');
    await delay(1500);
    await roundTrip('after New Agent', /^(Overseer|New agent)/, 'Overseer chat or the new agent view');
    await s.screenshot('grid-closed-after-new-agent');
    // ---------- With an agent open in the Agent view.
    await s.selectAgent('Site header', { runId: id });
    await roundTrip('with an agent open', /^Agent: Site header/, 'that agent\'s Agent view');
    await s.screenshot('grid-closed-with-agent');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch {}
  }
  const failed = result.checks.filter(c => !c.ok);
  if (result.error || failed.length) { console.log('SCENARIO FAILED', result.error || '', failed.map(c => c.name).join('; ')); process.exit(1); }
  console.log(`SCENARIO PASSED ${result.checks.length} checks`, s.root);
  process.exit(0);
})();
