// The reasoning effort of Overseer's own chat, in the hidden standalone app with fixture harnesses only (no
// paid turns). Beside Overseer's model and account, a "Reasoning effort" menu (the one every composer
// has) lists the efforts of the model Overseer is on now, from its account's own list: this Mac's
// Claude Code sign-in, the levels the pinned Claude Code documents (low to max); this Mac's Codex
// sign-in, its default model's own efforts as the pinned Codex 0.177.4 reports them through
// the app server's model/list (gpt-6.3-astra: low to persistent, fixtures/codex-models). Choosing an effort
// keeps it in the daemon's shared choice per harness and model; changing account shows that account's
// efforts and its own choice; the choice is still there after the window reloads. Crops of the head
// in Overseer Dark and Overseer Light.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-overseer-effort'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login'), catalogs = path.join(s.root, 'model-catalogs');
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true }); fs.mkdirSync(catalogs, { recursive: true });
  // This Mac's Claude Code sign-in, with the model list its initialize reports (claude-fixture.js).
  fs.writeFileSync(path.join(sys, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
  fs.writeFileSync(path.join(sys, '.claude/fixture-models.json'), JSON.stringify([
    { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-fixture-default-1' },
    { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-1' },
  ]));
  // This Mac's Codex sign-in, and the model/list rows the pinned app server reported (its own recording).
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const pinned = JSON.parse(fs.readFileSync(path.join(repoRoot, 'fixtures/codex-models/model-list-0.177.4.json'), 'utf8'));
  fs.writeFileSync(path.join(catalogs, 'desktop-home'), JSON.stringify(pinned.data));
  const CLAUDE = ['Default', 'low', 'medium', 'high', 'xhigh', 'max'];
  const CODEX = ['Default', ...pinned.data.find(m => m.isDefault).supportedReasoningEfforts.map(e => e.reasoningEffort)];
  const manual = () => s.ctl('client.preferences.get').manual || {};

  /** A crop of the union of some elements of a webview, with a margin, once their animations ended. */
  const crop = async (frame, selectors, label, pad = 16) => {
    const list = JSON.stringify(selectors);
    await frame.waitFor(`${list}.every(q => { const e = document.querySelector(q); return !!e && !e.getAnimations({ subtree: true }).some(a => a.playState === 'running'); })`, 5000).catch(() => {});
    const r = await frame.eval(`(() => { const rs = ${list}.map(q => document.querySelector(q)).filter(Boolean).map(e => e.getBoundingClientRect()); if (!rs.length) return null;
      const x = Math.min(...rs.map(b => b.left)), y = Math.min(...rs.map(b => b.top)), w = Math.max(...rs.map(b => b.right)) - x, h = Math.max(...rs.map(b => b.bottom)) - y;
      return { x, y, w: Math.min(w, 760), h, iw: innerWidth, ih: innerHeight }; })()`);
    if (!r) { s.note('nothing to crop: ' + selectors.join(', ')); return null; }
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: Math.max(0, f.y + r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad });
  };
  let view;
  const chip = () => view.eval(`(() => { const e = document.querySelector('#home-effort'); return e && !e.hidden && e.checkVisibility() ? { text: e.innerText.trim(), effort: e.dataset.effort, title: e.title } : null; })()`);
  /** The effort menu's items, once it lists `levels` (the account's list arrives through the daemon). */
  const openMenu = async levels => {
    const opened = `(() => { const items = [...document.querySelectorAll('.menu .menu-item')].map(e => e.querySelector('.menu-label')?.textContent); return document.querySelector('.menu .menu-head')?.textContent === 'Reasoning effort' && JSON.stringify(items) === ${JSON.stringify(JSON.stringify(levels))}; })()`;
    await view.waitFor(`(() => { if (${opened}) return true; window.OverseerUI?.closeMenu?.(); const e = document.querySelector('#home-effort'); if (e && !e.hidden) e.click(); return ${opened}; })()`, 30000).catch(() => {});
    return view.eval(`(() => ({ head: document.querySelector('.menu .menu-head')?.textContent, items: [...document.querySelectorAll('.menu .menu-item')].map(e => ({ label: e.querySelector('.menu-label')?.textContent, checked: e.getAttribute('aria-checked') === 'true' })) }))()`);
  };
  const pick = async effort => {
    await view.eval(`document.querySelector(${JSON.stringify('#home-effort-' + (effort || 'default'))}).click()`);
    await view.waitFor(`document.querySelector('#home-effort')?.dataset.effort === ${JSON.stringify(effort)}`, 15000).catch(() => {});
  };
  /** Overseer's account, chosen as the owner does: its head's account menu, the harness, the account. */
  const chooseAccount = async (harness, id) => {
    await view.eval(`window.OverseerUI?.closeMenu?.(); document.querySelector('#home-account').click()`);
    await view.waitFor(`!!document.querySelector('.menu-group[aria-label="${harness}"]')`, 10000);
    await view.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(harness)}); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    await view.waitFor(`document.querySelector('#overseer-account-${id}')?.checkVisibility()`, 10000);
    await view.eval(`document.querySelector('#overseer-account-${id}').click()`);
  };
  const selectModel = async (label, id, screenshot) => {
    await view.eval(`window.OverseerUI.closeMenu(); document.getElementById('home-model').click()`);
    const row = `[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent.toLowerCase() === ${JSON.stringify(label.toLowerCase())})`;
    await view.waitFor(`!!(${row})`, 15000);
    if (screenshot) await crop(view, ['#home .home-head', '.menu'], screenshot);
    await view.eval(`(${row}).click()`);
    const expected = id ? label.toLowerCase() : 'default model';
    await view.waitFor(`document.getElementById('home-model').innerText.trim().toLowerCase() === ${JSON.stringify(expected)}`, 15000);
    check('Overseer stores the selected model ' + label, manual().model === id, manual().model);
  };
  const openView = async () => {
    await s.cdp.command('Overseer: Open Overseer View');
    view = await s.editorView(`!!document.querySelector('#home-account')`);
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility()`, 30000);
  };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.chat.harness': 'claude', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'),
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_MODE: 'metadata-models', FIXTURE_MODEL_CATALOGS_DIR: catalogs, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_MODEL_CATALOGS_DIR,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    // Overseer's chat on this Mac's Claude Code sign-in, its default model (no turn is needed).
    s.ctl('client.preferences.set', { manual: { account: 'system-claude', harness: 'claude', model: '' } });
    await openView();
    await view.waitFor(`document.querySelector('#home-effort')?.checkVisibility()`, 30000).catch(() => {});
    await crop(view, ['#home .home-head'], 'overseer-head-dark');
    const first = await chip();
    check("an effort picker sits beside Overseer's model, on its default", first?.text === 'Effort' && first.effort === '' && /Reasoning effort.*the model's default/.test(first.title), first);
    let shown = await openMenu(CLAUDE);
    check("on Claude Code: the levels the pinned Claude Code documents, Default checked", shown.head === 'Reasoning effort' && JSON.stringify(shown.items.map(i => i.label)) === JSON.stringify(CLAUDE) && shown.items[0].checked, shown);
    await pick('high');
    // The picker shows a choice once the daemon's shared store has it (the host reads it back).
    const kept = manual();
    check('choosing high keeps it for Claude Code and its default model', kept?.efforts?.['claude/'] === 'high' && kept.account === 'system-claude', kept);
    check('the picker then reads "high effort"', (await chip())?.text === 'high effort', await chip());
    await openMenu(CLAUDE);
    await crop(view, ['#home .home-head', '.menu'], 'claude-effort-menu-dark');

    await selectModel('Haiku', 'haiku', 'claude-model-menu-dark');
    check("Haiku starts with its own effort choice", (await chip())?.effort === '', await chip());
    await openMenu(CLAUDE);
    await pick('low');
    check("Haiku's low effort leaves the default model's choice alone", manual().efforts?.['claude/haiku'] === 'low' && manual().efforts?.['claude/'] === 'high');
    await chooseAccount('Codex', 'system-codex');
    await view.waitFor(`document.querySelector('#home-effort')?.dataset.effort === ''`, 15000).catch(() => {});
    shown = await openMenu(CODEX);
    check("on the Codex account: its default model's own efforts (gpt-6.3-astra: low to persistent), Default checked", JSON.stringify(shown.items.map(i => i.label)) === JSON.stringify(CODEX) && shown.items[0].checked, shown);
    await pick('ultra');
    const both = manual();
    check('choosing ultra keeps it for Codex, and Claude Code keeps high', both?.efforts?.['codex/'] === 'ultra' && both?.efforts?.['claude/'] === 'high' && both.harness === 'codex', both);
    await openMenu(CODEX);
    await crop(view, ['#home .home-head', '.menu'], 'codex-effort-menu-dark');

    await s.reload();
    await openView();
    await view.waitFor(`document.querySelector('#home-effort')?.dataset.effort === 'ultra'`, 30000).catch(() => {});
    const reloaded = await chip();
    shown = await openMenu(CODEX);
    check('after the window reloads, the choice is still there', reloaded?.text === 'ultra effort' && shown.items.find(i => i.checked)?.label === 'ultra', { reloaded, shown });

    const luna = pinned.data.find(m => m.model === 'gpt-5.6-luna');
    await selectModel(luna.model, luna.model, 'codex-model-menu-dark');
    const levels = ['Default', ...luna.supportedReasoningEfforts.map(e => e.reasoningEffort)];
    shown = await openMenu(levels);
    check('the named Codex model offers only its own levels', JSON.stringify(shown.items.map(i => i.label)) === JSON.stringify(levels) && shown.items[0].checked, shown);
    await pick('low');
    check('the Codex model keeps its own effort', manual().efforts?.['codex/gpt-5.6-luna'] === 'low');
    await selectModel('Default model', '');
    check('returning to the default model restores its effort', (await chip())?.effort === 'ultra', await chip());

    await chooseAccount('Claude Code', 'system-claude');
    await view.waitFor(`document.querySelector('#home-effort')?.dataset.effort === 'high'`, 15000).catch(() => {});
    check("back on Claude Code: its own choice, high", (await chip())?.text === 'high effort', await chip());

    await s.colorTheme(s.cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
    shown = await openMenu(CLAUDE);
    await crop(view, ['#home .home-head', '.menu'], 'claude-effort-menu-light');
    check('the same menu in Overseer Light', shown.items.find(i => i.checked)?.label === 'high', shown);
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
