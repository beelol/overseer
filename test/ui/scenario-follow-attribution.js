// Follow attribution across native page closure/reload. Fixture Claude and generic only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
(async () => {
  const s = new Session('follow-attribution'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'files'), { dirty: false });
    const modeFile = path.join(s.root, 'mode'); fs.writeFileSync(modeFile, 'prose');
    s.settings({ 'overseer.sideBar.openOnStartup': null });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(__dirname, '../../fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'extension');
    const fileOnly = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "printf 'file change\n' > changed.txt"], title: 'File changes only', prompt: '' });
    const native = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Say hello without opening files', title: 'No reported file' });
    for (const task of [fileOnly, native]) {
      const completed = await until(() => s.ctl('state').runs.find(r => r.id === task.run.id)?.status, status => status === 'completed', 20000, 100);
      if (completed !== 'completed') throw Error('Fixture did not complete');
    }
    const openFollow = async task => {
      await s.selectRun(task.run.id);
      const frame = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(task.run.id)} && !!document.getElementById('follow-why')`, 20000);
      if (await frame.eval(`document.body.dataset.view !== 'follow'`)) {
        const p = await s.webviewPoint(frame, '#view-mode [data-view="follow"]'); await cdp.click(p.x, p.y);
      }
      await frame.waitFor(`document.body.dataset.view === 'follow' && !!document.body.dataset.followPath`, 10000);
      return frame;
    };
    let frame = await openFollow(fileOnly);
    const fileText = await frame.eval(`document.getElementById('follow-why').innerText`);
    check('file-only harness exposes its limit in the visible Follow header', /does not report its current file/.test(fileText), fileText);
    frame = await openFollow(native);
    const caption = () => frame.eval(`document.getElementById('follow-why').innerText`);
    await frame.waitFor(`/has not reported its current file yet/.test(document.getElementById('follow-why').innerText)`, 10000);
    check('native-capable fallback is not claimed as an observed position', !/The agent is here/.test(await caption()), await caption());
    await cdp.key('w', { meta: true });
    await cdp.waitFor(`![...document.querySelectorAll('.tab')].some(t => /^Agent: No reported file/.test(t.getAttribute('aria-label') || ''))`, 10000, 'Agent closed');
    frame = await openFollow(native);
    check('closing and reopening Agent retains unobserved attribution', /has not reported its current file yet/.test(await caption()), await caption());
    await cdp.command('Developer: Reload Window');
    cdp = await s.connect(); s.cdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'reloaded extension');
    frame = await openFollow(native);
    await frame.waitFor(`/has not reported its current file yet/.test(document.getElementById('follow-why').innerText)`, 10000);
    check('window reload retains unobserved attribution', !/The agent is here/.test(await caption()), await caption());
    const primary = await s.editorView(`!!window.__overseer && window.__overseer.mode() === 'composer'`);
    check('managed Follow leaves primary Overseer chat unchanged', await primary.eval(`window.__overseer.mode() === 'composer'`));
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit(); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
