// The owner's report. In the standalone app, with the Claude fixture (no paid turns):
// 1. Before the owner has said a word to Overseer (no model to run), an agent that finishes is
//    reported in Overseer's chat, shown (not hidden), as Overseer's own message, once.
// 2. After the owner has talked to Overseer, two agents that finish together are one Overseer
//    message, written by Overseer's model, naming both and what needs the owner.
// 3. A stopped agent is reported too, and nothing is ever reported twice.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-finish-reports'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const runs = [];
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, FIXTURE_SLOW_MS: '60000', OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_SLOW_MS', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    s.launch(repo, env); await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;
    const start = (title, mode) => { fs.writeFileSync(modeFile, mode); const id = s.ctl('task.create', { repo, harness: 'claude', prompt: `do the ${title} work`, title }).run.id; runs.push(id); return id; };
    // Overseer's messages on screen (shown, not hidden), with their text.
    const shown = () => home.eval(`[...document.querySelectorAll('.home-msg.from-overseer')].filter(e => e.getClientRects().length && !e.closest('[hidden]')).map(e => ({ text: e.querySelector('.home-text')?.textContent.replace(/\\s+/g, ' ').trim() || '', report: e.dataset.report || '' }))`);
    const about = (list, title) => list.filter(m => m.text.includes(title) && (m.report === 'finish_report' || /Report:/.test(m.text)));

    // ---------- 1. No model yet: the daemon writes it, as Overseer, shown before the first word.
    s.ctl('overseer.session');
    const hotel = start('Hotel fixture', 'echo');
    await until(() => status(hotel), st => st === 'completed', 30000, 200);
    const first = await until(shown, list => about(list, 'Hotel fixture').length >= 1, 90000, 500);
    const hotelMsg = about(first || [], 'Hotel fixture');
    check('before the owner\'s first word, a finished agent is reported in Overseer\'s chat, shown, as Overseer\'s own message', hotelMsg.length === 1 && hotelMsg[0].report === 'finish_report' && /^Hotel fixture finished: ECHO/.test(hotelMsg[0].text) && /Nothing needed\.$/.test(hotelMsg[0].text), first);
    await s.screenshot('plain-report-before-first-word');

    // ---------- 2. Two agents ending together: one message from Overseer's model.
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !/running|starting|queued/.test(x.run_status || ''), 60000, 300);
    const juliet = start('Juliet fixture', 'echo');
    const kilo = start('Kilo fixture', 'echo');
    for (const id of [juliet, kilo]) await until(() => status(id), st => st === 'completed', 30000, 200);
    const both = await until(shown, list => about(list, 'Juliet fixture').length >= 1 && about(list, 'Kilo fixture').length >= 1, 120000, 500);
    const j = about(both || [], 'Juliet fixture'), k = about(both || [], 'Kilo fixture');
    check('two agents that finish together are one Overseer message naming both and what needs the owner', j.length === 1 && k.length === 1 && j[0].text === k[0].text && /Juliet fixture finished\. Nothing needed\./.test(j[0].text) && /Kilo fixture finished\. Nothing needed\./.test(j[0].text), both);
    await s.screenshot('one-message-for-two-finishes');

    // ---------- 3. A stopped agent is reported; nothing twice.
    const lima = start('Lima fixture', 'slow');
    await until(() => status(lima), st => st === 'running', 30000, 200);
    await new Promise(r => setTimeout(r, 1500));
    s.ctl('run.interrupt', { run_id: lima });
    await until(() => status(lima), st => st === 'interrupted', 30000, 200);
    const stopped = await until(shown, list => about(list, 'Lima fixture').length >= 1, 120000, 500);
    check('a stopped agent is reported in Overseer\'s chat', about(stopped || [], 'Lima fixture').length === 1 && /Lima fixture stopped\./.test(about(stopped, 'Lima fixture')[0].text), stopped);
    await new Promise(r => setTimeout(r, 8000));
    const later = await shown();
    check('nothing is reported twice', ['Hotel fixture', 'Juliet fixture', 'Kilo fixture', 'Lima fixture'].every(t => about(later, t).length === 1), later);
    await s.screenshot('stopped-reported-nothing-twice');

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    for (const id of runs) { try { if (s.ctl('run.active', {}, { wait: false }).some(r => r.id === id)) s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
