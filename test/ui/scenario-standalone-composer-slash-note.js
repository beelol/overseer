// The New Agent composer's "/" menu for a Codex agent, in the standalone app with fixture harnesses
// only (no paid turns). An agent's reply box says, for Codex, that its / commands run only in its own
// terminal and the message goes to Codex as written; the composer, on this Mac's Codex sign-in with a
// folder chosen, now says the same when "/" is typed in the first message, from the same "/" menu
// (OverseerSlash.catalog). Pictures in Overseer Dark and Overseer Light.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-composer-slash-note'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const app = path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const NOTE = 'Codex runs its / commands only in its own terminal. This message goes to Codex as written.';
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: app, OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    await cdp.command('Overseer: Open Overseer View');
    const C = sel => `document.querySelector('.view-composer:not([hidden]) ${sel}')`;
    const dash = await s.editorView();
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !!${C('#task')}`, 30000);
    await dash.waitFor(`!${C('[data-chip="repo"]')}.textContent.includes('Loading')`, 20000);
    // The only signed-in account is this Mac's Codex sign-in, so the composer starts on it.
    const runsOn = await dash.waitFor(`(() => { const t = document.querySelector('#composer-account')?.textContent || ''; return /ChatGPT/.test(t) ? t : null; })()`, 20000).catch(() => null);
    check("the composer is on this Mac's Codex sign-in, with a folder chosen", !!runsOn, { runsOn, repo: await dash.eval(`${C('[data-chip="repo"]')}.textContent`) });
    const openMenu = async () => {
      for (let i = 0; i < 3; i++) {
        const p = await s.webviewPoint(dash, '.view-composer:not([hidden]) #task'); await cdp.click(p.x, p.y);
        if (await dash.waitFor(`document.activeElement?.id === 'task'`, 2000).then(() => true, () => false)) break;
      }
      await dash.eval(`(() => { const t = ${C('#task')}; t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await cdp.type('/'); await delay(400);
      return dash.eval(`(() => { const p = document.getElementById('composer-slash-menu'); return { open: !!p && !p.hidden, items: p ? p.querySelectorAll('.slash-item').length : 0, note: p?.querySelector('.slash-note')?.textContent || '' }; })()`);
    };
    const dark = await openMenu();
    await s.screenshot('composer-codex-slash-note-dark');
    check('typing "/" in a new Codex agent\'s first message shows the reply box\'s Codex note and no commands', dark.open && dark.items === 0 && dark.note === NOTE, dark);
    await cdp.key('Escape');
    await s.colorTheme(cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
    await delay(500);
    const light = await openMenu();
    await s.screenshot('composer-codex-slash-note-light');
    check('the same note in Overseer Light', light.open && light.note === NOTE, light);
    await cdp.key('Escape');
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
