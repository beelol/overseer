// Packaged-UI scenario (fixtures only, no paid turns): the command palette offers Overseer: New Agent
// as soon as Overseer shows it is ready, before a restart, after a window reload and after a daemon
// and window restart, and running it from the palette opens the composer each time.
// Found by agent-models (ST-13): after a restart the palette showed only "similar commands" for
// New Agent while the Agents view's own New Agent action was enabled. A window that restores
// Overseer's editors activates Overseer before the workbench sets isWorkspaceTrusted (it does that
// after restoring, in idle time), and every trusted-only command was enabled by that key alone.
// EXCLUSIVE: runs New Agent from the real command palette (⌘⇧P, typed; { palette: true }), which needs the keyboard focus.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

const STATUS = `[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`;
const TITLE = 'Overseer: New Agent';
const COMPOSER = `document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')?.checkVisibility()`;

(async () => {
  const s = new Session('new-agent-palette');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp, repo, env;
  // The moment Overseer shows it is ready (its status bar), the palette offers New Agent and
  // running it opens the composer. No wait, retry or fallback: a miss fails.
  const paletteOpensComposer = async when => {
    await cdp.waitFor(STATUS, 60000, 'Overseer status bar ' + when);
    const ready = await cdp.evalWorkbench('Math.round(performance.now())');
    let error, ran;
    try { ran = await cdp.command(TITLE, { palette: true }); } catch (e) { error = e.message.slice(0, 600); }
    let composer;
    if (!error) {
      const view = await s.editorView(COMPOSER, 15000).catch(e => { error = 'no composer: ' + e.message.slice(0, 200); });
      composer = view && await view.eval(`({ mode: document.body.dataset.mode, task: !!document.querySelector('.view-composer:not([hidden]) #task')?.checkVisibility() })`);
    }
    check(`the palette offers ${TITLE} ${when}, and it opens the composer`, !error && ran === TITLE && composer?.mode === 'composer' && composer.task,
      { readyAtMs: ready, ran, composer, error });
    await s.screenshot('composer-' + when.replace(/[^a-z]+/gi, '-').replace(/^-|-$/g, ''));
  };

  try {
    repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' };
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent' });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await paletteOpensComposer('before a restart');

    // The window restores Overseer's own editor (the composer), which activates Overseer early.
    cdp = await s.reload();
    await paletteOpensComposer('after a window reload');

    await s.quit(); await s.stopDaemonAndWait(); await delay(500);
    s.launch(repo, env);
    cdp = await s.connect();
    await paletteOpensComposer('after a daemon and window restart');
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
