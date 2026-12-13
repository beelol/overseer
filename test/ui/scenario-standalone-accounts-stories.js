// Two "Accounts and sign-in" stories in the standalone app: "Add a local-models account (OpenCode)"
// and "Every account has a label" (Rename Account… from a row's menu). SYNTHETIC fixtures only:
// fixtures/fake-harness/opencode-serve-fixture.js stands in for OpenCode and account-cli.js for
// Claude Code and Codex; no real login, harness or model, zero paid turns. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('standalone-accounts-stories'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const cli = fx('account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, harness) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  login('desk:max', 'claude');
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: fx('opencode-serve-fixture.js'), OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1',
    // No Ollama of this Mac's is read.
    OVERSEER_OLLAMA_URL: 'http://127.0.0.1:9', OVERSEER_OLLAMA_CANDIDATES: '/nonexistent/ollama' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'stories'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    let av = await s.accountsView(20000);
    const rowOf = id => `document.querySelector('#accounts .atree-row[data-row=${JSON.stringify('profile:' + id)}]')`;
    const rowText = id => av.eval(`(() => { const r = ${rowOf(id)}; return r ? { label: (r.querySelector('.atree-label')?.textContent || '').trim(), email: (r.querySelector('.account-email')?.textContent || '').trim(), text: r.textContent } : null; })()`);
    const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notifications-toasts .notification-toast')].map(t => t.innerText)`);

    // ---------- Story: Add a local-models account (OpenCode). Add account → Local models · OpenCode, a label.
    await av.waitFor(`!!document.querySelector('#accounts .atree-row[data-row^="account-add:"]')`, 15000);
    await av.eval(`document.querySelector('#accounts .atree-row[data-row^="account-add:"]').click()`);
    await cdp.waitQuickTitle('Add account');
    await delay(300);
    const offered = await cdp.quickInputState();
    check('Add account offers "Local models · OpenCode", installed', offered.rows.includes('Local models, OpenCode'), offered);
    await cdp.pick('Add account', 'Local models');
    await cdp.input('Label for the Local models', 'Local Lab');
    const lab = await until(() => s.ctl('profile.list').find(p => p.name === 'Local Lab'), Boolean, 20000, 200).catch(() => null);
    check('the OpenCode account is made with its label', !!lab && lab.harness === 'opencode' && !!lab.home, lab && { id: lab.id, harness: lab.harness });
    if (!lab) throw new Error('no OpenCode account was made');

    // Nothing to sign in to: no "Sign in now?", no sign-in window, and its row never says "Not signed in".
    await delay(1500);
    const shown = await toasts();
    const windows = await cdp.call('Target.getTargets').then(r => r.targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url)).map(t => t.url));
    // The app reads it too; a read waits its turn (the OpenCode gate), so ask until one answers.
    const status = await until(() => { try { return s.ctl('profile.status', { id: lab.id }); } catch { return null; } }, st => !!st && st.logged_in !== undefined, 20000, 500).catch(() => ({}));
    const row = await until(() => rowText(lab.id), r => !!r && r.label === 'Local Lab', 15000, 300).catch(() => rowText(lab.id));
    check('the account has nothing to sign in to: no "Sign in now?", no sign-in window, the row is not "Not signed in"',
      !shown.some(t => /Sign in now|Sign In/.test(t)) && !windows.length && status.logged_in === true && status.local_only === true && !!row && !/Not signed in/.test(row.text),
      { toasts: shown, windows, status: { logged_in: status.logged_in, local_only: status.local_only, detail: status.detail }, row });

    // Overseer says where its OpenCode settings folder is (its XDG_CONFIG_HOME's opencode folder).
    const folder = path.join(lab.home, 'config', 'opencode');
    const words = `Created Local Lab. Nothing to sign in to: it runs local models. Its OpenCode settings folder: ${folder}`;
    const line = await s.windowLine(`/Created Local Lab/`, 20000);
    check('Overseer says where its OpenCode settings folder is', !!line && line.includes(words) && fs.existsSync(path.join(lab.home, 'config')), { line, words });
    await s.screenshot('opencode-account-added');

    // New Agent offers it for OpenCode.
    await cdp.command('Overseer: New Agent');
    const comp = await s.editorView(`document.body.dataset.mode === 'composer' && !!document.querySelector('.view-composer:not([hidden]) #task')`);
    const openGroup = async name => {
      await comp.eval(`window.OverseerUI.closeMenu(); document.querySelector('.view-composer:not([hidden]) [data-chip="target"]').click()`);
      await comp.waitFor(`[...document.querySelectorAll('.menu-group-toggle')].some(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(name)})`, 10000);
      await comp.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(name)}); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
      return comp.eval(`[...document.querySelectorAll('.menu .menu-item')].filter(b => b.closest('.menu-group')?.getAttribute('aria-label') === ${JSON.stringify(name)}).map(b => ({ label: (b.querySelector('.menu-label')?.textContent || '').trim(), hint: (b.querySelector('.menu-hint')?.textContent || '').trim(), off: b.disabled }))`);
    };
    const items = await until(() => openGroup('OpenCode'), list => list.some(i => i.label === 'Local Lab' && !i.off), 20000, 700).catch(() => openGroup('OpenCode'));
    const offeredLab = items.find(i => i.label === 'Local Lab');
    check('New Agent offers it for OpenCode, ready to use', !!offeredLab && !offeredLab.off && !/Not signed in|Sign in first/i.test(offeredLab.hint), items);
    await delay(400);
    await s.screenshot('new-agent-opencode-account');
    await comp.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.closest('.menu-group')?.getAttribute('aria-label') === 'OpenCode' && (b.querySelector('.menu-label')?.textContent || '').trim() === 'Local Lab').click()`);
    await delay(500);
    await comp.eval(`window.OverseerUI.closeMenu()`).catch(() => {});
    const runsOn = await comp.eval(`document.querySelector('.view-composer:not([hidden]) #composer-account')?.textContent || ''`);
    check('choosing it puts the new agent on it', /Runs on .*Local Lab/.test(runsOn), runsOn);

    // ---------- Story: Every account has a label. Rename Account… from the row's menu.
    // This computer's Claude sign-in is labelled by its account's email once read; the owner renames it.
    s.ctl('profile.status', { id: 'system-claude' });
    await cdp.command('Overseer: Refresh Account Status');
    const DESK = 'des…@example.invalid';
    av = await s.accountsView(20000);
    const before = await until(() => rowText('system-claude'), r => !!r && r.label === DESK, 20000, 300).catch(() => rowText('system-claude'));
    check("this computer's Claude sign-in starts labelled by its email", !!before && before.label === DESK, before);
    await av.eval(`${rowOf('system-claude')}.querySelector('.atree-more').click()`);
    await av.waitFor(`!!document.querySelector('.menu .menu-item')`, 10000);
    const entries = await av.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => e.textContent.trim()).filter(Boolean)`);
    check('the row menu offers Rename Account…', entries.includes('Rename Account…'), entries);
    await av.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent.trim() === 'Rename Account…').click()`);
    await cdp.waitQuickTitle('Label for this account');
    const box = `document.querySelector('.quick-input-widget input')`;
    const asked = await cdp.evalWorkbench(`({ title: document.querySelector('.quick-input-widget .quick-input-title')?.textContent || '', value: ${box}?.value ?? null })`);
    await cdp.waitFor(`(() => { const i = ${box}; if (!i) return false; if (document.activeElement !== i) i.focus(); return document.activeElement === i; })()`, 5000, 'label box focused');
    await cdp.key('a', { meta: true });
    await cdp.type('Personal Claude');
    const typed = await cdp.evalWorkbench(`${box}?.value ?? null`);
    await s.screenshot('rename-account-label');
    await cdp.key('Enter');
    check('Rename Account… asks for the label, and the new one is typed in', /Label for this account/.test(asked.title) && typed === 'Personal Claude', { asked, typed });
    const renamed = await until(() => rowText('system-claude'), r => !!r && r.label === 'Personal Claude', 15000, 300).catch(() => rowText('system-claude'));
    check('the row shows the new label', !!renamed && renamed.label === 'Personal Claude' && renamed.email === DESK, renamed);

    // It stays after Overseer reads the account again, and after the app reloads.
    await cdp.command('Overseer: Refresh Account Status');
    s.ctl('profile.status', { id: 'system-claude' });
    await delay(2500);
    const reread = await rowText('system-claude');
    const daemonName = s.ctl('account.list', {}).accounts.find(a => a.id === 'system-claude')?.name;
    check('the new label stays after Overseer reads the account again', !!reread && reread.label === 'Personal Claude' && daemonName === 'Personal Claude', { reread, daemonName });
    await s.screenshot('renamed-after-reread');
    cdp = await s.reload();
    await s.waitOnline();
    av = await s.accountsView(30000);
    const reloaded = await until(() => rowText('system-claude'), r => !!r && !!r.email, 20000, 300).catch(() => rowText('system-claude'));
    check('the new label stays after the app reloads', !!reloaded && reloaded.label === 'Personal Claude', reloaded);
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
