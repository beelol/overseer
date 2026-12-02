// Packaged-UI scenario for AC-224/225. Every model turn uses the synthetic Claude fixture.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('goals');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const mode = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'goals-repo'), { dirty: false });
    fs.writeFileSync(mode, 'overseer');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, CLAUDE_FIXTURE_GLOBAL_GOAL_MODE: 'conversation', FIXTURE_SLOW_MS: '800',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_GLOBAL_GOAL_MODE,FIXTURE_SLOW_MS',
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 60000, 'extension activation');
    await cdp.command('Overseer: Open Overseer View');
    let view = await s.editorView();

    // A global goal can only originate in a real conversation with Overseer. Accept the fixture's
    // proposal, then verify the home surface names its state, condition, owner and age.
    s.ctl('overseer.send', { text: 'Keep going until both fixture agents finished and reviewed.', surface: 'ctl', harness: 'claude' });
    let proposal;
    for (let i = 0; i < 120 && !proposal; i++) {
      const session = s.ctl('overseer.session', {});
      proposal = (session.proposals || []).find(p => p.actions?.[0]?.action === 'goal' && p.state === 'open');
      if (!proposal) await delay(250);
    }
    if (!proposal) throw new Error('Overseer did not propose the global goal');
    s.ctl('overseer.answer', { id: proposal.id, yes: true, surface: 'ctl', by: 'owner' });
    await view.waitFor(`!document.getElementById('home-goal').hidden && document.getElementById('home-goal').textContent.includes('Both fixture agents finished and reviewed.')`, 15000);
    const home = await view.eval(`(() => { const g = document.getElementById('home-goal'); return { text: g.innerText, state: g.dataset.state, overflow: g.scrollWidth > g.clientWidth + 1 }; })()`);
    await s.screenshot('global-goal-home');
    check('home shows the durable Overseer goal with plain state, condition, owner and age', /Overseer goal · /.test(home.text) && /Both fixture agents finished and reviewed\./.test(home.text) && /Set by owner/.test(home.text) && /ago|just now/.test(home.text) && !home.overflow, home);
    const global = s.ctl('goal.get', { target: 'overseer' });
    s.ctl('goal.clear', { target: 'overseer', revision: global.revision });

    // A per-agent goal is visible in both the roster and the conversation. Let a synthetic turn
    // finish so its owner check waits, then answer and clear it through the rendered controls.
    fs.writeFileSync(mode, 'slow');
    const runId = s.ctl('task.create', { repo, harness: 'claude', prompt: 'Do the fixture work.', title: 'Goal fixture' }).run.id;
    s.ctl('goal.set', { run_id: runId, condition: 'The fixture work is complete and reviewed.', check: { kind: 'owner' } });
    let run;
    for (let i = 0; i < 160; i++) {
      run = s.ctl('state').runs.find(r => r.id === runId);
      if (run?.goal?.state === 'waiting_on_you') break;
      await delay(250);
    }
    check('the agent reaches its owner check', run?.goal?.state === 'waiting_on_you', run?.goal);
    await cdp.command('View: Show Overseer'); await delay(600);
    const roster = await cdp.evalWorkbench(`[...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.closest('[id="workbench.view.extension.overseer"], .pane-body')).map(r => r.getAttribute('aria-label') || r.textContent)`);
    check('the agent row shows its goal state', roster.some(row => /Goal fixture/.test(row) && /Goal: Waiting on you/.test(row)), roster);
    await s.selectAgent('Goal fixture', { settle: 1200 });
    view = await s.agentView(runId,{view:'chat'});
    await view.waitFor(`document.body.dataset.view === 'chat' && !document.getElementById('goal').hidden && document.getElementById('goal').dataset.state === 'waiting_on_you'`, 15000);
    const shown = await view.eval(`(() => { const g = document.getElementById('goal'); const row = [...document.querySelectorAll('.agent-row,.run-row')].find(r => r.textContent.includes('Goal fixture')); return { card: g.innerText, row: row?.innerText || '', ids: g.innerText.includes(${JSON.stringify(runId)}), overflow: g.scrollWidth > g.clientWidth + 1 }; })()`);
    await s.screenshot('agent-goal-waiting');
    check('chat shows the condition, plain waiting state and reason without an internal id', /Waiting on you/.test(shown.card) && /fixture work is complete and reviewed/i.test(shown.card) && !shown.ids && !shown.overflow, shown);

    await view.eval(`[...document.querySelectorAll('#goal button')].find(b => b.textContent.trim() === 'Holds').click()`);
    await view.waitFor(`document.getElementById('goal').dataset.state === 'done'`, 10000);
    const done = await view.eval(`document.getElementById('goal').innerText`);
    check('Holds changes the rendered goal to done', /Done/.test(done), done);
    await view.eval(`[...document.querySelectorAll('#goal button')].find(b => b.textContent.trim() === 'Clear').click()`);
    await view.waitFor(`document.getElementById('goal').dataset.state === 'cleared'`, 10000);
    const cleared = await view.eval(`document.getElementById('goal').innerText`);
    await s.screenshot('agent-goal-cleared');
    check('Clear keeps an honest cleared record visible', /Cleared/.test(cleared) && /Cleared by the owner/.test(cleared), cleared);
  } catch (error) {
    result.error = error.stack || error.message;
    s.note('ERROR ' + result.error);
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { s.ctl('daemon.stop_all'); } catch {}
    await s.quit(); s.stopDaemon(); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
