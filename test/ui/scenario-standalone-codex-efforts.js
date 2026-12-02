// The composer's model and effort menu comes from the account's own model list, in the standalone app with fixture
// harnesses only (no paid turns). This Mac's Codex sign-in reports, through the app server's
// model/list, two models of the pinned Codex 0.165.0-alpha.1.2 catalog (gpt-6.1-sol, its default,
// with efforts low to ultra; gpt-6-luna, low to max). The New Agent composer, on that account,
// offers the default model's own efforts in its options menu, never the old "minimal".
// Crops of the open menu in Overseer Dark and Overseer Light.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-codex-efforts'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const app = path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login'), catalogs = path.join(s.root, 'model-catalogs');
  fs.mkdirSync(sys, { recursive: true }); fs.mkdirSync(catalogs, { recursive: true });
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  // model/list rows as the pinned app server writes them (codex-rs/app-server/src/models.rs), for the
  // fixture's profile key (its CODEX_HOME's parent folder).
  const level = (effort, description) => ({ reasoningEffort: effort, description });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map(e => level(e, e));
  fs.writeFileSync(path.join(catalogs, 'desktop-home'), JSON.stringify([
    { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', upgrade: null, displayName: 'GPT-6.1-Sol', description: 'Latest workhorse model for coding and everyday work.', hidden: false, isDefault: true,
      defaultReasoningEffort: 'low', supportedReasoningEfforts: [...levels, level('ultra', 'ultra')], inputModalities: ['text', 'image'] },
    { id: 'gpt-6-luna', model: 'gpt-6-luna', upgrade: null, displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', hidden: false, isDefault: false,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: levels, inputModalities: ['text', 'image'] }]));
  /** A readable crop of one element of a webview, with a margin, once its opening animation ended. */
  const crop = async (frame, selector, label, pad = 12) => {
    await frame.waitFor(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && !e.getAnimations({ subtree: true }).some(a => a.playState === 'running') && getComputedStyle(e).opacity === '1'; })()`, 5000).catch(() => {});
    await delay(300);
    const r = await frame.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, iw: innerWidth, ih: innerHeight }; })()`);
    if (!r) { s.note('no element to crop: ' + selector); return null; }
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: Math.max(0, f.y + r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad });
  };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: app, OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_MODE: 'metadata-models', FIXTURE_MODEL_CATALOGS_DIR: catalogs, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_MODEL_CATALOGS_DIR,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    await cdp.command('Overseer: Open Overseer View');
    const dash = await s.editorView();
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`, 30000);
    // The only signed-in account is this Mac's Codex sign-in, so the composer starts on it.
    const runsOn = await dash.waitFor(`(() => { const t = document.querySelector('#composer-account')?.textContent || ''; return /ChatGPT/.test(t) ? t : null; })()`, 20000).catch(() => null);
    check("the composer is on this Mac's Codex sign-in", !!runsOn, runsOn);
    const menu = async () => {
      await dash.eval(`window.OverseerUI?.closeMenu?.(); document.querySelector('.view-composer:not([hidden]) [data-action="tune"]').click()`);
      await dash.waitFor(`!!document.querySelector('.menu .menu-head')`, 5000).catch(() => {});
      return dash.eval(`(() => { let head = ''; const out = { Model: [], 'Reasoning effort': [] }; for (const e of document.querySelectorAll('.menu .menu-head, .menu .menu-item')) { if (e.classList.contains('menu-head')) { head = e.textContent; continue; } if (out[head]) out[head].push(e.querySelector('.menu-label')?.textContent); } return out; })()`);
    };
    // The account's list arrives through the daemon's metadata read; wait until the menu has it.
    // (The New Agent composer picks its model in the agent menu; this menu offers its efforts.)
    let shown = await menu();
    for (let i = 0; i < 40 && !shown['Reasoning effort'].length; i++) { await delay(500); shown = await menu(); }
    check("the efforts are the account's default model's own (gpt-6.1-sol: low to ultra), with no \"minimal\"", JSON.stringify(shown['Reasoning effort']) === JSON.stringify(['Default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']), shown);
    await crop(dash, '.menu', 'codex-model-menu-dark');
    await s.colorTheme(cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
    await delay(500);
    shown = await menu();
    await crop(dash, '.menu', 'codex-model-menu-light');
    check('the same menu in Overseer Light', shown['Reasoning effort'].includes('ultra'), shown);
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
