// Remove Account for this computer's sign-in, with a SYNTHETIC account CLI
// (fixtures/fake-harness/account-cli.js stands in for `codex` and `claude`; no real login, harness
// or model is used). This computer's Claude sign-in has the same Remove Account… as an added
// account. It asks first and says the sign-in in the app stays. Once removed, the account leaves
// the Accounts view and New Agent's account list, the daemon keeps nothing naming it, and the
// desktop app's own login is untouched. Add Account for Claude then offers "This computer's
// sign-in", which brings it back. Overseer Dark, and the list in Overseer Light. Hidden fixture
// windows only.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('remove-computer-sign-in');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home');
  const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  const desktopLogin = (who, harness) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  desktopLogin('desk1:pro', 'codex'); desktopLogin('deskclaude:max', 'claude');
  // This computer's sign-ins are named by their shortened email.
  const DESK = 'des…@example.invalid';
  const claudeLogin = path.join(sys, '.claude/.fixture-login.json');
  try {
    const repo = makeRepo(path.join(s.root, 'remove-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'window.titleBarStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await s.waitOnline();
    await s.openOverseerView();
    const loginBefore = fs.readFileSync(claudeLogin, 'utf8');
    // A fixed Claude account too, so Claude keeps its row and New Agent an account once the sign-in is removed.
    s.ctl('account.create', { provider: 'anthropic', name: 'Claude fixed' });
    await cdp.command('Overseer: Refresh Account Status');
    const af = await s.accountsView(30000);
    // An account row by name under its provider row.
    const rowProbe = (name, provider) => `(() => { let g = ''; for (const r of document.querySelectorAll('#accounts .atree-row')) { const l = (r.querySelector('.atree-label')?.textContent || '').trim(); if (r.classList.contains('atree-provider')) g = l; else if (r.classList.contains('atree-account') && l === ${JSON.stringify(name)} && g === ${JSON.stringify(provider)}) return r; } return null; })()`;
    const providerRow = name => `[...document.querySelectorAll('#accounts .atree-row.atree-provider')].find(r => (r.querySelector('.atree-label')?.textContent || '').trim() === ${JSON.stringify(name)})`;
    const menuLabels = `[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => e.textContent.trim()).filter(Boolean)`;
    const removeItem = `document.getElementById('accounts-menu-overseer-removeAccount')`;
    await af.waitFor(`!!${rowProbe(DESK, 'Claude')}`, 30000, 'the Claude sign-in row');
    await af.waitFor(`!!${rowProbe('Claude fixed', 'Claude')}`, 30000, 'the fixed Claude account row');

    // Its menu ends with Remove Account…, as an added account's does; nothing hides an account.
    await af.eval(`${rowProbe('Claude fixed', 'Claude')}.querySelector('.atree-more').click()`);
    await af.waitFor(`!!${removeItem}`, 10000, 'Remove Account in an added account\'s menu');
    const added = await af.eval(menuLabels);
    await cdp.key('Escape'); await delay(400);
    await af.eval(`${rowProbe(DESK, 'Claude')}.querySelector('.atree-more').click()`);
    await af.waitFor(`!!${removeItem}`, 10000, 'Remove Account in the sign-in\'s menu');
    await delay(400); // the menu's fade-in
    const entries = await af.eval(menuLabels);
    check('this computer\'s sign-in has the same Remove Account… as an added account, last in its menu, and no Hide Account',
      entries[entries.length - 1] === 'Remove Account…' && added[added.length - 1] === 'Remove Account…' && !entries.some(e => /hide/i.test(e)), { entries, added });
    await s.screenshot('dark-menu-remove-account');
    await af.eval(`${removeItem}.click()`);
    const asked = await cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === 'Remove Account'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: d.innerText, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'the remove dialog');
    check('Remove Account asks first, and says Overseer forgets the account while the sign-in in its app stays',
      /Remove the account des…@example\.invalid\?/.test(asked.text) && /Overseer forgets everything it stored about this account/.test(asked.text)
        && /The sign-in in its own app on this computer stays as it is/.test(asked.text) && /add it back with Add Account/.test(asked.text) && !/credential folder is deleted/.test(asked.text), asked.text);
    await s.screenshot('dark-remove-dialog');
    await cdp.click(asked.x, asked.y);
    await cdp.waitFor(`!document.querySelector('.monaco-dialog-box')?.checkVisibility()`, 15000, 'the remove dialog closed');

    // Removed: gone from the view, nothing about it in the daemon's lists, the login stays.
    await af.waitFor(`${rowProbe(DESK, 'Claude')} === null`, 15000, 'the account left');
    const rowsAfter = await af.eval(`[...document.querySelectorAll('#accounts .atree-row .atree-label')].map(e => e.textContent.trim())`);
    const listed = s.ctl('account.list', {});
    const stateText = JSON.stringify(s.ctl('state', {}).profiles);
    check('the removed sign-in leaves the Accounts view, and no "hidden accounts" row takes its place',
      !rowsAfter.includes(DESK) && rowsAfter.includes('Claude fixed') && !rowsAfter.some(l => /hidden/i.test(l)) && !!(await af.eval(`!!${rowProbe(DESK, 'ChatGPT')}`)), rowsAfter);
    check('the daemon no longer lists it or its email, and the desktop app\'s Claude login is untouched',
      !listed.accounts.some(a => a.id === 'system-claude') && !/system-claude/.test(stateText) && listed.providers.find(p => p.id === 'anthropic').computer_sign_in_removed === true
        && fs.readFileSync(claudeLogin, 'utf8') === loginBefore, { accounts: listed.accounts.map(a => a.id) });
    await delay(300);
    await s.screenshot('dark-after-remove');

    // New Agent's account list leaves it out.
    await cdp.command('Overseer: Start an Agent with Quick Picks');
    await cdp.pick('New agent: repository');
    await cdp.pick('New agent: harness', 'Claude Code');
    await cdp.waitQuickTitle('New agent: account for Claude Code');
    await delay(500);
    const choices = (await cdp.quickInputState()).rows;
    await cdp.key('Escape'); await delay(500);
    check('New Agent\'s account list leaves the removed sign-in out', choices.some(r => /Claude fixed/.test(r)) && !choices.some(r => /des…@example\.invalid/.test(r)), choices);

    // Add Account for Claude offers this computer's sign-in; picking it brings the row back.
    await af.eval(`${providerRow('Claude')}.querySelector('.atree-action[data-action="overseer.addProfile"]').click()`);
    await cdp.waitQuickTitle('Add account: Anthropic / Claude');
    await delay(500);
    const offered = (await cdp.quickInputState()).rows;
    check('Add Account offers "This computer\'s sign-in" beside another account', offered.length === 2 && /^This computer's sign-in/.test(offered[0]) && /^Another account/.test(offered[1]), offered);
    await s.screenshot('dark-add-account-offer');
    await cdp.pick('Add account: Anthropic / Claude', 'This computer');
    await af.waitFor(`!!${rowProbe(DESK, 'Claude')}`, 30000, 'the sign-in came back');
    const back = s.ctl('account.list', {});
    check('picking it adds the sign-in back, named by its account again, and the offer goes',
      back.accounts.some(a => a.id === 'system-claude' && a.group_id === 'personal') && back.providers.find(p => p.id === 'anthropic').computer_sign_in_removed === false
        && fs.readFileSync(claudeLogin, 'utf8') === loginBefore, { accounts: back.accounts.map(a => a.id) });
    await delay(300);
    await s.screenshot('dark-added-back');

    // Overseer Light: the same menu in the light theme's colours.
    await s.colorTheme(cdp, 'Overseer Light', `!/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    await delay(800);
    await af.eval(`${rowProbe(DESK, 'Claude')}.querySelector('.atree-more').click()`);
    await af.waitFor(`!!${removeItem}`, 10000, 'Remove Account in the light menu');
    await delay(400);
    const light = await af.eval(menuLabels);
    check('Overseer Light draws the same menu', light[light.length - 1] === 'Remove Account…', light);
    await s.screenshot('light-menu-remove-account');
    await cdp.key('Escape');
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
