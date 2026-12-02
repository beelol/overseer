// Every account has a label, and every account row has one shape, in the
// standalone app with a SYNTHETIC account CLI standing in for Claude Code and Codex
// (fixtures/fake-harness/account-cli.js; no real login, harness or model is used). This computer's
// sign-in starts labelled by its provider and is labelled by its account's email once it is read;
// the owner renames it like any account. Every account row is its label, then its plan as an
// outlined chip, then its email in gray at the end, with no " · " between them: the Accounts list
// and the "Use" menu; every plan chip has the one accent colour. Adding an
// account asks for a label and refuses an empty one. Pictures of the Accounts list, the "Use" menu
// and the label field. OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light". Hidden
// fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-account-labels-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const login = (who, harness, env = {}) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, ...env } }); };
  login('desk:max', 'claude');
  const env = { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'labels'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const listed = id => s.ctl('account.list', {}).accounts.find(a => a.id === id);

    // ---------- This computer's sign-in: its provider's name, then its account's email once read.
    check("this computer's ChatGPT sign-in, never read, is labelled by its provider", listed('system-codex')?.name === 'ChatGPT', listed('system-codex')?.name);
    s.ctl('profile.status', { id: 'system-claude' });
    const labelled = await until(() => listed('system-claude')?.name, n => n === 'des…@example.invalid', 15000, 250).catch(() => listed('system-claude')?.name);
    check("this computer's Claude sign-in is labelled by its account's email once read", labelled === 'des…@example.invalid', labelled);

    // Accounts in each plan: Claude Team, ChatGPT Pro and Plus, each signed in in its own folder.
    const add = (provider, name, who, harness, folder) => { const a = s.ctl('account.create', { provider, name }).account; login(who, harness, { [harness === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: path.join(a.home, folder) }); s.ctl('profile.status', { id: a.id }); return a; };
    const team = add('anthropic', 'Work Claude', 'work:team', 'claude', 'claude');
    const pro = add('openai', 'ChatGPT Pro', 'sam:pro', 'codex', 'codex');
    const plus = add('openai', 'Family', 'fam:plus', 'codex', 'codex');
    // Renamed like any account, this computer's sign-in too.
    s.ctl('profile.rename', { id: 'system-claude', name: 'Personal Claude' });
    s.ctl('profile.status', { id: 'system-claude' });
    check("the owner's label for this computer's sign-in stays after another read", listed('system-claude')?.name === 'Personal Claude', listed('system-claude')?.name);
    for (const bad of ['', '   ']) {
      let refused = false; try { s.ctl('profile.rename', { id: team.id, name: bad }); } catch { refused = true; }
      let addRefused = false; try { s.ctl('account.create', { provider: 'anthropic', name: bad }); } catch { addRefused = true; }
      check(`the daemon refuses an empty label (${JSON.stringify(bad)}) on rename and on add`, refused && addRefused, { refused, addRefused });
    }

    // ---------- The Accounts list: label, plan chip, email in gray at the end; no " · ".
    const av = await s.accountsView(20000);
    const rows = () => av.eval(`[...document.querySelectorAll('#accounts .atree-row[data-row^="profile:"]')].filter(r => r.offsetParent).map(r => { const chip = r.querySelector('.plan-tag'), email = r.querySelector('.account-email'); const kids = [...r.children].map(c => c.classList[0]); return { label: r.querySelector('.atree-label')?.textContent, plan: chip?.textContent || null, chipColor: chip ? getComputedStyle(chip).color : null, chipBorder: chip ? getComputedStyle(chip).borderTopStyle : null, email: email?.textContent || null, emailColor: email ? getComputedStyle(email).color : null, last: kids.filter(k => !['atree-actions'].includes(k)).pop(), text: r.textContent }; })`);
    const want = ['Personal Claude', 'Work Claude', 'ChatGPT Pro', 'Family'];
    const drawn = await until(rows, list => want.every(l => list.some(r => r.label === l && r.plan && r.email)), 20000, 300).catch(rows);
    const by = l => drawn.find(r => r.label === l) || {};
    check('each account row is its label, its plan chip and its email', want.every(l => by(l).plan && by(l).email), drawn);
    check('the plans read as Claude Code and Codex name them: Max, Team, Pro, Plus', [by('Personal Claude').plan, by('Work Claude').plan, by('ChatGPT Pro').plan, by('Family').plan].join() === 'Max,Team,Pro,Plus', drawn.map(r => [r.label, r.plan]));
    check("the email is always there, this computer's sign-in's too, at the end of the row", by('Personal Claude').email === 'des…@example.invalid' && want.every(l => by(l).last === 'account-email'), drawn.map(r => [r.label, r.email, r.last]));
    const accent = await av.eval(`(() => { const t = document.createElement('span'); t.style.color = 'var(--ov-accent)'; document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return c; })()`);
    const chips = drawn.filter(r => r.plan);
    check('every plan chip is outlined in the one accent colour, and the email is gray', want.every(l => by(l).chipBorder === 'solid') && chips.length >= 4 && chips.every(r => r.chipColor === accent) && by('Family').emailColor === by('ChatGPT Pro').emailColor && by('Family').emailColor !== accent, { accent, rows: drawn.map(r => [r.label, r.chipColor, r.emailColor]) });
    check('no " · " in any account row', drawn.every(r => !r.text.includes(' · ')), drawn.map(r => r.text));
    await av.eval(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`).catch(() => {});
    await delay(500);
    await s.screenshot(`accounts-list-${short}`);

    // ---------- The "Use" menu draws the same row (it shows once there is more than Personal).
    const work = s.ctl('account_group.add', { name: 'Work' });
    s.ctl('account.move', { id: team.id, group_id: work.group.id });
    // The second group asks its one question (the groups scenarios check it); answered, it covers nothing.
    await home.waitFor(`!!document.getElementById('groups-question')`, 15000).catch(() => {});
    await home.eval(`document.getElementById('groups-question-ok')?.click()`);
    await home.waitFor(`!document.getElementById('groups-question')`, 10000).catch(() => {});
    await home.waitFor(`document.getElementById('composer-use') && !document.getElementById('composer-use').hidden`, 15000).catch(() => {});
    if (await home.eval(`!!document.getElementById('composer-use') && !document.getElementById('composer-use').hidden`)) {
      await home.eval(`document.getElementById('composer-use').click()`);
      await home.waitFor(`!!document.querySelector('[id^="composer-use-account-"]')`, 10000);
      await delay(400);
      const menu = await home.eval(`[...document.querySelectorAll('[id^="composer-use-account-"]')].map(b => ({ label: b.querySelector('.menu-label')?.textContent, plan: b.querySelector('.plan-tag')?.textContent || null, email: b.querySelector('.account-email')?.textContent || null, hint: b.querySelector('.menu-hint')?.textContent || null }))`);
      const listed = Object.fromEntries((await rows()).map(r => [r.label, [r.plan, r.email]]));
      check('the "Use" menu draws each account as the Accounts list does: label, plan chip, then email or "Not signed in"', menu.length >= 6 && menu.filter(m => m.plan).length >= 4
        && menu.every(m => m.label in listed && m.plan === listed[m.label][0] && (m.email === listed[m.label][1] || (m.email === null && m.hint === 'not installed'))), { menu, listed });
      await s.screenshot(`use-menu-${short}`);
      await home.eval(`window.OverseerUI.closeMenu()`);
    } else check('the "Use" menu draws each account as its label, plan chip and email', false, 'no Use chip');

    // ---------- Adding an account asks for its label and refuses an empty one.
    await cdp.host.begin('overseer.addProfile', [{ providerId: 'anthropic' }]).catch(() => {});
    const quick = `(() => { const w = document.querySelector('.quick-input-widget'); if (!w || w.style.display === 'none') return null; return { title: w.querySelector('.quick-input-title')?.textContent || '', message: w.querySelector('.quick-input-message')?.textContent || '', value: w.querySelector('input')?.value ?? null }; })()`;
    const asked = await until(() => cdp.evalWorkbench(quick), q => !!q && /Label for/.test(q.title), 20000, 250).catch(() => cdp.evalWorkbench(quick));
    await cdp.type('x'); await cdp.key('Backspace'); await delay(400);
    const empty = await cdp.evalWorkbench(quick);
    check('adding an account asks for its label, and an empty one is refused', !!asked && /Label for/.test(asked.title) && /A label is required/.test(empty?.message || ''), { asked, empty });
    await s.screenshot(`add-account-label-${short}`);
    await cdp.key('Escape');
    check('no account was added without a label', s.ctl('account.list', {}).accounts.filter(a => a.provider === 'anthropic').length === 2, s.ctl('account.list', {}).accounts.map(a => a.name));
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
