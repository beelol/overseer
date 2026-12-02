// Packaged VS Code proof for AC-274: a future Claude owner dialog stays visible,
// private and non-actionable while the harness retains authority. Fixture only.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('native-unsupported');
  const result = { checks: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok: !!ok, detail });
    s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail);
  };
  const privateText = 'fixture-private-dialog-payload';
  const gate = path.join(s.root, 'finish-native-dialog');
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    const script = path.join(s.root, 'native-script.json');
    const stdin = path.join(s.root, 'stdin');
    fs.mkdirSync(stdin, { recursive: true });
    fs.writeFileSync(script, JSON.stringify({ steps: [
      { emit: { type: 'control_request', request_id: 'future-dialog-1', request: {
        subtype: 'request_user_dialog', dialog_kind: 'future_kind',
        payload: { opaque: privateText }, tool_use_id: 'toolu-future',
      } } },
      { gate },
    ] }));
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      FIXTURE_MODE: 'native-pending', FIXTURE_NATIVE_REQUESTS_FILE: script,
      FIXTURE_STDIN_LOG_DIR: stdin, CLAUDE_FIXTURE_VERSION: '2.1.306',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_STDIN_LOG_DIR,CLAUDE_FIXTURE_VERSION',
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'extension activation');
    const runId = s.ctl('task.create', { repo, harness: 'claude', prompt: 'fixture', title: 'Future dialog' }).run.id;
    for (let i = 0; i < 120; i++) {
      const run = s.ctl('state').runs.find(r => r.id === runId);
      if (run?.pending_requests?.some(p => p.family === 'unsupported')) break;
      await delay(100);
    }
    await s.selectAgent('Future dialog');
    const view = await s.agentView(runId, { view: "chat" });
    await view.waitFor(`document.querySelector('.native-request')?.textContent.includes('cannot be answered in Overseer yet')`, 20000);
    const card = await view.eval(`(() => { const c = document.querySelector('.native-request'); return {
      text: c?.innerText || '', choices: c?.querySelectorAll('[data-native-choice]').length || 0,
      privateVisible: document.body.innerText.includes(${JSON.stringify(privateText)}),
      diagnosticVisible: document.body.innerText.includes('native request diagnostic'),
      overflow: c ? c.scrollWidth > c.clientWidth + 1 : true,
    }; })()`);
    await s.screenshot('unsupported-native-request');
    check('unknown native dialog is visible, actionable and has no answer control',
      /Update Overseer or continue this step in the harness directly/.test(card.text)
        && /did not send an answer/.test(card.text) && !/Choose explicitly/.test(card.text) && card.choices === 0,
      card);
    check('unknown native payload stays private and the card fits', !card.privateVisible && !card.diagnosticVisible && !card.overflow, card);
    const sent = fs.readdirSync(stdin).flatMap(file => fs.readFileSync(path.join(stdin, file), 'utf8').split('\n'));
    check('Overseer emitted no fabricated host response', !sent.some(line => line.includes('control_response')), sent);
    fs.writeFileSync(gate, 'finish');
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
