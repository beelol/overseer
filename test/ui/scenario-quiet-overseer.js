// B2, B3 and B8 (standalone audit, shots 19, 27, 32, 36, 44), end to end with fixture harnesses (no
// paid turns). Two agents in one repository: the second is briefed by Overseer, and its chat shows
// the owner's words as the owner's bubble with the briefing as a collapsed card of its own. Overseer
// proposes merging the finished agent; the owner merges it by hand from its chat instead; the
// proposal closes as "Done already", Needs you no longer asks Overseer to decide, and home has no
// pinned failure line. Runs in VS Code and, with OVERSEER_STANDALONE_TEST_BUILD, in the standalone app.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, git, repoRoot } = require('./harness');

(async () => {
  const s = new Session('quiet-overseer'), result = { checks: [] };
  const recordAll = process.env.OVERSEER_UI_RECORD_ALL === '1';
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok && !recordAll) throw Error(name); };
  try {
    const repo = makeRepo(path.join(s.root, 'my-app'), { dirty: false });
    const modeFile = path.join(s.root, 'claude-mode');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/fixture-disabled',
      OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-disabled', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' });
    const cdp = await s.connect(); await s.waitOnline(120000);
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const overseerIdle = () => until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 40000, 250);

    // Overseer's conversation exists; nothing checks in by itself.
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    fs.writeFileSync(modeFile, 'overseer');
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'ctl', harness: 'claude' });
    await overseerIdle();

    // A works (held at the fixture's gate); B starts beside it, so Overseer briefs B.
    fs.writeFileSync(modeFile, 'gated');
    const a = s.ctl('task.create', { repo, harness: 'claude', prompt: 'build the login API', title: 'Login API' }).run.id;
    await until(() => run(a)?.status, st => st === 'running', 30000, 200);
    fs.writeFileSync(modeFile, 'showcase');
    const typed = 'Speed up the test suite';
    const b = s.ctl('task.create', { repo, harness: 'claude', prompt: typed, title: typed }).run.id;
    await until(() => run(b)?.status, st => ['completed', 'failed'].includes(st), 60000, 250);
    check('the second agent finished', run(b).status === 'completed', run(b).status);
    const firstTurn = s.ctl('run.turns', { run_id: b })[0] || {};
    check('the briefed agent\'s turn is the owner\'s words alone', firstTurn.prompt === typed, { prompt: String(firstTurn.prompt).slice(0, 200) });

    await s.openOverseerView();
    await s.selectAgent(typed, { settle: 0 });
    let chat = await s.agentView(b, { view: 'chat' });
    await chat.waitFor(`!!document.querySelector('#conv details.briefing') && !!document.querySelector('#conv .msg.user')`, 20000);
    await chat.eval(`document.querySelector('#scroll').scrollTop = 0`); await delay(300);
    const said = await chat.eval(`({ bubbles: [...document.querySelectorAll('#conv .msg.user .text')].map(e => e.innerText.trim()), briefings: [...document.querySelectorAll('#conv details.briefing')].map(d => ({ open: d.open, line: d.querySelector('summary').innerText.trim(), text: d.querySelector('.briefing-text').textContent.slice(0, 200) })), echoed: /Briefing from Overseer/.test(document.querySelector('#conv').innerText) })`);
    await s.screenshot('briefed-agent-chat');
    check('the owner\'s bubble is what they typed, and Overseer\'s briefing is one collapsed card', said.bubbles.length === 1 && said.bubbles[0] === typed && said.briefings.length === 1 && !said.briefings[0].open && /Login API/.test(said.briefings[0].text) && !said.echoed, said);

    // Overseer proposes merging B back; the owner merges it from B's chat instead.
    const proposed = s.ctl('overseer.propose', { actions: [{ action: 'merge_back', agent: b }], source: 'ctl' });
    check('Overseer\'s merge proposal waits for the owner', proposed.state === 'open', proposed);
    await until(() => s.ctl('state').overseer?.open_proposals, n => n >= 1, 10000, 200);
    chat = await s.agentView(b, { view: 'chat' });
    await chat.waitFor(`!!document.querySelector('#merge-now') && !document.querySelector('.land-bar').hidden`, 20000);
    const before = git(repo, 'rev-parse', 'HEAD').trim();
    const p = await s.webviewPoint(chat, '#merge-now'); await cdp.click(p.x, p.y);
    // G6: the merge confirmation is its own page, with the commit message and how it lands.
    const confirmPage = await cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 10000).catch(() => null);
    if (confirmPage) { const c = await s.webviewPoint(confirmPage, '#merge-confirm'); await cdp.click(c.x, c.y); }
    const merged = await until(() => git(repo, 'rev-parse', 'HEAD').trim(), h => h !== before, 20000, 250);
    check('the owner merged the agent from its chat', merged !== before, { before, after: merged });
    const closed = await until(() => s.ctl('overseer.card', { id: proposed.proposal }), c => c && c.state && c.state !== 'open', 15000, 250);
    check('the merge proposal closed itself as already done by the owner', closed?.state === 'stale' && /^Already done by you: .*merged into main/.test(closed.result || ''), { state: closed?.state, result: closed?.result });
    const needs = await until(() => s.agentRows(), rows => !(rows || []).some(r => r.label === 'Overseer' && /Decide/.test(r.description)), 10000, 200);
    check('Needs you no longer asks Overseer to decide', !(needs || []).some(r => r.label === 'Overseer' && /Decide/.test(r.description)) && !s.ctl('state').overseer?.open_proposals, needs?.map(r => [r.label, r.description]));

    // Home: the closed proposal reads quietly; nothing failed is pinned at the top.
    fs.writeFileSync(modeFile + '.gate', '');
    await until(() => run(a)?.status, st => !['queued', 'starting', 'running'].includes(st), 30000, 250);
    await cdp.command('Overseer: New Agent');
    const home = await s.editorView(`!!document.querySelector('#home-conv .proposal.answered')`);
    await home.eval(`document.querySelector('#home-conv').scrollTop = 1e9`); await delay(400);
    const view = await home.eval(`({ closed: [...document.querySelectorAll('#home-conv .proposal.answered')].map(c => ({ head: c.querySelector('.proposal-head').innerText.trim(), status: c.querySelector('.proposal-status')?.innerText.trim(), quiet: c.classList.contains('closed') })),
      progress: document.getElementById('home-progress').checkVisibility() ? document.getElementById('home-progress').innerText.trim() : '',
      failed: [...document.querySelectorAll('#home-conv .req-stage[data-stage="failed"]')].filter(e => e.checkVisibility()).map(e => e.innerText.trim()),
      started: [...document.querySelectorAll('#home-conv .home-card[data-kind="started"]')].filter(e => e.checkVisibility()).map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
      replies: [...document.querySelectorAll('#home-conv .home-msg.from-overseer .home-text')].map(e => e.innerText.trim()) })`);
    await s.screenshot('home-after-manual-merge');
    check('home shows the merge proposal as done already, quietly', view.closed.some(c => c.head === 'Done already' && c.quiet && /merged into main/.test(c.status || '')), view.closed);
    check('nothing failed is pinned at the top of home', !/Not needed|Not done|failed/i.test(view.progress) && !view.failed.length, { progress: view.progress, failed: view.failed });
    check('no reply carries an instruction meant for Overseer', view.replies.every(r => !/Read back to the owner|needs their yes/.test(r)), view.replies);
    result.home = view;
    result.ok = result.checks.every(c => c.ok);
    if (!result.ok) { result.failure = result.checks.filter(c => !c.ok).map(c => c.name).join('; '); process.exitCode = 1; }
  } catch (error) {
    result.failure = error.message; s.note('FAIL ' + error.stack);
    try { await s.screenshot('failure'); } catch {}
    process.exitCode = 1;
  } finally {
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    try { await s.quit(); } catch {}
    try { s.stopDaemon(); } catch {}
    s.writeLog?.();
  }
  console.log(result.ok ? `quiet-overseer: ${result.checks.length} checks PASS` : `quiet-overseer FAIL: ${result.failure}`, s.root);
  // test-all reads this line (scripts/test-all okText), as every other scenario prints it.
  console.log(result.ok ? 'SCENARIO PASSED' : 'SCENARIO FAILED', s.root);
})();
