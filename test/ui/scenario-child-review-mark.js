// Opening a child agent keeps its parent's to-review mark (AC-254; the Hierarchy's click-path audit): an agent that finished with child agents is in To review; clicking one of its child
// agents in the Hierarchy opens that child, and the parent stays in To review with its mark, because
// its own review was not opened. Clicking the parent then clears it. The hidden isolated standalone
// app, the Claude Code fixture only (no paid turn). Screenshots in Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('child-review-mark');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'nested');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    // An agent that finishes with child agents (the fixture's delegation), not reviewed.
    const parent = s.ctl('task.create', { repo, harness: 'claude', prompt: 'Split the settings page', title: 'Split the settings page' }).run.id;
    const state = () => s.ctl('state');
    await until(() => state().runs.find(r => r.id === parent)?.status, st => st === 'completed', 60000, 250);
    const child = await until(() => state().runs.find(r => r.parent_run_id === parent), Boolean, 20000, 250);
    const marked = id => (state().reviewed || {})[id] >= (state().runs.find(r => r.id === id)?.ended_ms || Infinity);
    await s.openOverseerView();
    const rows = () => s.agentRows();
    const inReview = v => v.some(r => r.group === 'To review' && r.level === 2 && r.label === 'Split the settings page');
    let v = await until(rows, x => inReview(x) && x.some(r => r.label === child.title), 30000, 250);
    check('the parent finished with a child agent and waits in To review', !!child && inReview(v) && !marked(parent), { child: child?.title, rows: v.map(r => [r.group, r.label]) });

    // ---------- Its child, clicked in the Hierarchy: the child opens; the parent keeps its mark.
    await s.clickAgentRow(child.title);
    const opened = await s.agentView(child.id).then(f => f.eval('document.body.dataset.runId')).catch(error => error.message);
    await delay(1500);
    v = await rows();
    check('clicking a child agent opens that child, and its parent stays in To review, unreviewed',
      opened === child.id && !marked(parent) && inReview(v), { opened, reviewed: state().reviewed || {}, review: v.filter(r => r.group === 'To review') });
    await s.screenshot('child-opened-parent-still-to-review');

    // ---------- The parent itself, clicked in its repository: now it is reviewed and leaves the group.
    await s.clickAgentRow('Split the settings page');
    await s.agentView(parent).catch(error => s.note('parent view', error.message));
    const cleared = await until(() => marked(parent), Boolean, 15000, 250);
    v = await until(rows, x => !inReview(x), 10000, 250);
    check('clicking the parent opens it and clears its mark: it leaves To review', cleared && !inReview(v), { reviewed: state().reviewed || {}, review: v.filter(r => r.group === 'To review') });
    await s.screenshot('parent-opened-reviewed');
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
