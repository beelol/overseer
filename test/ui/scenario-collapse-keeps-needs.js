// Collapse All in the Hierarchy's header folds the repositories and their agents but keeps Needs you
// and To review open (the Hierarchy's click-path audit: Collapse All folded them too, so
// what waits for the owner was hidden behind a chevron). Their own chevrons still fold them. The
// hidden isolated standalone app, the Claude Code fixture and a generic fixture program only (no
// paid turn). Screenshots in Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('collapse-keeps-needs');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'permission');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;
    // One agent that needs the owner, one that finished and waits for review.
    const asks = s.ctl('task.create', { repo, harness: 'claude', prompt: 'write perm.txt', title: 'Write the changelog' }).run.id;
    await until(() => status(asks), st => st === 'waiting_for_user', 60000, 250);
    const done = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo header >> a.txt'], prompt: '', title: 'Site header' }).run.id;
    await until(() => status(done), st => st === 'completed', 60000, 250);
    await s.openOverseerView();
    const top = v => Object.fromEntries(v.filter(r => r.level === 1).map(r => [r.label, r.expanded]));
    const under = (v, group) => v.filter(r => r.group === group && r.level === 2).map(r => r.label);
    let v = await until(() => s.agentRows(), x => under(x, 'Needs you').length === 1 && under(x, 'To review').length === 1, 30000, 250);
    check('Needs you, To review and the repository are open', top(v)['Needs you'] === 'true' && top(v)['To review'] === 'true' && top(v).site === 'true', top(v));

    // ---------- Collapse All in the header, where VS Code's own was: last of its buttons.
    const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
    const icons = await cdp.evalWorkbench(`[...(${pane}).querySelectorAll('.pane-header .actions .action-label')].filter(a => a.offsetParent).map(a => a.getAttribute('aria-label') || '').filter(l => l && !/More Actions/.test(l)).map(l => l.split(' (')[0])`);
    check('the header\'s buttons are as before: New Agent, Search Agents, Toggle Agent Grid, then Collapse All', icons.join() === 'New Agent,Search Agents,Toggle Agent Grid,Collapse All', icons);
    const button = await cdp.waitFor(`(() => { const p = ${pane}; const a = p && [...p.querySelectorAll('.pane-header .actions .action-label')].find(a => (a.getAttribute('aria-label') || '').startsWith('Collapse All'));
      if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 10000, 'Collapse All');
    await cdp.click(button.x, button.y);
    v = await until(() => s.agentRows(), x => top(x).site === 'false', 10000, 200);
    await delay(800); v = await s.agentRows();
    check('Collapse All folds the repository but keeps Needs you and To review open, with their agents in sight',
      top(v).site === 'false' && top(v)['Needs you'] === 'true' && top(v)['To review'] === 'true' && under(v, 'Needs you').includes('Write the changelog') && under(v, 'To review').includes('Site header'), { top: top(v), rows: v.map(r => [r.group, r.label]) });
    await s.screenshot('after-collapse-all');

    // ---------- Needs you's own chevron still folds it.
    await s.clickAgentRow('Needs you', { twisty: true });
    v = await until(() => s.agentRows(), x => top(x)['Needs you'] === 'false', 5000, 200);
    check('its own chevron still folds Needs you', top(v)['Needs you'] === 'false', top(v));
    for (const id of [asks]) s.ctl('run.interrupt', { run_id: id });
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
