// Packaged AC-247 coverage: a real fixture response and 20 rendered messages,
// screenshots at both sizes and a visible input. Chromium covers the rest of
// the layout matrix using the same shipped webview in test/browser/home-layout.js.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');
const { Session, makeRepo, latestVsix, repoRoot, until } = require('./harness');

(async () => {
  const s = new Session('home-input');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'site-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    // Keep a real conversation to verify the packaged connection. Add the
    // remaining exchanges as private SQLite fixtures for this layout check.
    s.ctl('overseer.send', { text: 'Question 1: what is everyone doing?', surface: 'vscode' });
    const first = await until(() => s.ctl('overseer.session'), session =>
      session?.run_status === 'completed' && session.messages.some(m => m.source === 'overseer' && !m.card),
    40000, 100);
    const answer = first?.messages.find(m => m.source === 'overseer' && !m.card);
    if (!answer || !path.resolve(s.home).startsWith(path.resolve(s.root) + path.sep)) throw Error('Missing isolated Home conversation fixture');
    execFileSync('python3', ['-c', `
import json, sqlite3, sys
answer = json.load(sys.stdin)
with sqlite3.connect(sys.argv[1], timeout=5) as db:
    session, = db.execute("SELECT session_id FROM overseer_messages WHERE id=?", (answer['id'],)).fetchone()
    for i in range(2, 11):
        ts = answer['ts'] + i * 2
        db.executemany("INSERT INTO overseer_messages(id,session_id,ts,source,surface,text) VALUES(?,?,?,?,?,?)", [
            (f'home-input-question-{i}', session, ts, 'owner', 'vscode', f'Question {i}: what is everyone doing?'),
            (f'home-input-answer-{i}', session, ts + 1, 'overseer', None, answer['text']),
        ])
`, path.join(s.home, 'overseer.sqlite')], { input: JSON.stringify(answer) });

    const messages = s.ctl('overseer.session').messages.filter(m => !m.card).length;
    check('the conversation has at least 20 messages', messages >= 20, { messages });

    await cdp.command('Overseer: Talk to Overseer');
    const view = await s.editorView(`!!document.querySelector('#task') && document.querySelectorAll('#home-conv .home-msg').length >= 20`, 40000);
    const measure = () => view.eval(`(() => {
      const task = document.querySelector('#task');
      if (!task?.checkVisibility()) return { vw: innerWidth, vh: innerHeight };
      const box = task.getBoundingClientRect();
      return { vw: innerWidth, vh: innerHeight, top: box.top, bottom: box.bottom };
    })()`);
    const sizes = {};
    for (const [w, h] of [[1280, 800], [1440, 900]]) {
      const previous = await view.eval('({ width: innerWidth, height: innerHeight })');
      const alreadySized = await cdp.evalWorkbench(`innerWidth === ${w} && innerHeight === ${h}`);
      await cdp.call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
      await cdp.waitFor(`innerWidth === ${w} && innerHeight === ${h}`, 10000, 'requested workbench size');
      if (!alreadySized) {
        await view.waitFor(`innerWidth !== ${previous.width} || innerHeight !== ${previous.height}`, 10000);
      }
      const m = await measure();
      sizes[`${w}x${h}`] = m;
      await s.screenshot(`home-20-messages-${w}x${h}`);
      check(`at ${w}×${h} Home's input is fully on screen with a 20-message conversation`,
        m.top >= 0 && m.bottom <= m.vh, m);
    }
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench).catch(() => {});
    result.sizes = sizes;
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
