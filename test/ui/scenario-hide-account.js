// Hide Account, with a SYNTHETIC account CLI (fixtures/fake-harness/account-cli.js stands in for
// `codex` and `claude`; no real login, harness or model is used). This computer's Claude sign-in
// has no Remove Account; its menu offers Hide Account, which asks first and says Overseer won't use
// the account until it is shown again. Once hidden, the account leaves the Accounts view and New
// Agent's account list, a "Show hidden accounts (1)" row ends the Accounts view (in Overseer Dark
// and Overseer Light), and the desktop app's own login is untouched. Clicking that row shows the
// account again. Hidden fixture windows only.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('hide-account');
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
    const repo = makeRepo(path.join(s.root, 'hide-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'window.titleBarStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await s.waitOnline();
    await s.openOverseerView();
    const loginBefore = fs.readFileSync(claudeLogin, 'utf8');
    // A fixed Claude account too, so New Agent still has a Claude account once the sign-in is hidden.
    s.ctl('account.create', { provider: 'anthropic', name: 'Claude fixed' });
    await cdp.command('Overseer: Refresh Account Status');
    const af = await s.accountsView(30000);
    // An account row by name under its provider row.
    const rowProbe = (name, provider) => `(() => { let g = ''; for (const r of document.querySelectorAll('#accounts .atree-row')) { const l = (r.querySelector('.atree-label')?.textContent || '').trim(); if (r.classList.contains('atree-provider')) g = l; else if (r.classList.contains('atree-account') && l === ${JSON.stringify(name)} && g === ${JSON.stringify(provider)}) return r; } return null; })()`;
    const showRow = `[...document.querySelectorAll('#accounts .atree-row.atree-show-hidden')][0] || null`;
    await af.waitFor(`!!${rowProbe(DESK, 'Claude')}`, 30000, 'the Claude sign-in row');
    await af.waitFor(`!!${rowProbe('Claude fixed', 'Claude')}`, 30000, 'the fixed Claude account row');

    // Its menu: Hide Account, never Remove Account or Sign Out.
    await af.eval(`${rowProbe(DESK, 'Claude')}.querySelector('.atree-more').click()`);
    await af.waitFor(`!!document.getElementById('accounts-menu-overseer-hideAccount')`, 10000, 'Hide Account in the menu');
    await delay(400); // the menu's fade-in
    const entries = await af.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => e.textContent.trim()).filter(Boolean)`);
    check('this computer\'s sign-in offers Hide Account, and no Remove Account or Sign Out', entries.includes('Hide Account') && !entries.some(e => /^Remove Account|^Sign Out/.test(e)), entries);
    await s.screenshot('dark-menu-hide-account');
    await af.eval(`document.getElementById('accounts-menu-overseer-hideAccount').click()`);
    const asked = await cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === 'Hide Account'); if (!b) return null; const r = b.getBoundingClientRect(); return { text: d.innerText, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'the hide dialog');
    check('Hide Account asks first, and says Overseer won\'t use it until it is shown again and the desktop login stays', /Hide the account des…@example\.invalid\?/.test(asked.text) && /Overseer won't use this account until you show it again/.test(asked.text) && /Its sign-in in the desktop app stays as it is/.test(asked.text), asked.text);
    await s.screenshot('dark-hide-dialog');
    await cdp.click(asked.x, asked.y);
    await cdp.waitFor(`!document.querySelector('.monaco-dialog-box')?.checkVisibility()`, 15000, 'the hide dialog closed');

    // Hidden: gone from the view, one "Show hidden accounts (1)" row, the daemon keeps it, the login stays.
    await af.waitFor(`${rowProbe(DESK, 'Claude')} === null && !!(${showRow})`, 15000, 'the account left and the show row came');
    const showLabel = await af.eval(`(${showRow}).querySelector('.atree-label').textContent.trim()`);
    const listed = s.ctl('account.list', {});
    check('the hidden account leaves the Accounts view and a "Show hidden accounts (1)" row ends it',
      showLabel === 'Show hidden accounts (1)' && !!(await af.eval(`!!${rowProbe(DESK, 'ChatGPT')}`)), { showLabel });
    check('the daemon keeps it hidden, and the desktop app\'s Claude login is untouched',
      listed.hidden_accounts.map(a => a.id).join() === 'system-claude' && !listed.accounts.some(a => a.id === 'system-claude') && fs.readFileSync(claudeLogin, 'utf8') === loginBefore,
      { hidden: listed.hidden_accounts.map(a => a.id) });
    await delay(300);
    await s.screenshot('dark-after-hide');

    // New Agent's account list leaves it out.
    await cdp.command('Overseer: Start an Agent with Quick Picks');
    await cdp.pick('New agent: repository');
    await cdp.pick('New agent: harness', 'Claude Code');
    await cdp.waitQuickTitle('New agent: account for Claude Code');
    await delay(500);
    const choices = (await cdp.quickInputState()).rows;
    await cdp.key('Escape'); await delay(500);
    check('New Agent\'s account list leaves the hidden account out', choices.some(r => /Claude fixed/.test(r)) && !choices.some(r => /des…@example\.invalid/.test(r)), choices);

    // Overseer Light: the same row, in the light theme's colours.
    await s.colorTheme(cdp, 'Overseer Light', `!/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    await delay(800);
    const lightRow = await af.eval(`(() => { const r = ${showRow}; return r ? getComputedStyle(r.querySelector('.atree-label')).color : null; })()`);
    check('Overseer Light draws the "Show hidden accounts" row', !!lightRow, lightRow);
    await s.screenshot('light-after-hide');

    // Show it again: the row opens a picker of the hidden accounts.
    await af.eval(`(${showRow}).click()`);
    await cdp.pick('Show a hidden account again', 'des');
    await af.waitFor(`!!${rowProbe(DESK, 'Claude')} && !(${showRow})`, 15000, 'the account came back');
    const back = s.ctl('account.list', {});
    check('Show brings the account back to the list, and the show row goes',
      back.hidden_accounts.length === 0 && back.accounts.some(a => a.id === 'system-claude'), { hidden: back.hidden_accounts.length });
    await s.screenshot('light-shown-again');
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
