// Packaged-UI scenario for AC-46 (and the AC-11 flows) with a SYNTHETIC account CLI
// (fixtures/fake-harness/account-cli.js stands in for `codex`/`claude` login commands; no real
// logins are touched). Adds one account per available provider through the UI and signs in
// through each provider's own flow (browser or device code for ChatGPT), shows Devin as
// unavailable, checks New Task only offers compatible accounts, shows desktop-linked accounts
// following the desktop login while fixed accounts do not, and that sign-out/re-sign-in and
// removal affect only that account.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('accounts');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  // Signed-in accounts show their plan and their shortened email ("Team · wor…@example.invalid", AC-235).
  const SIGNED_IN = /…?@example\.invalid/;
  const sys = path.join(s.root, 'desktop-home');
  const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  // The "desktop apps" are signed in before Overseer starts.
  const desktopLogin = (who, harness) => { fs.writeFileSync(next, who); cp.execFileSync(cli, harness === 'claude' ? ['auth', 'login'] : ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } }); };
  desktopLogin('desk1:pro', 'codex'); desktopLogin('deskclaude:max', 'claude');
  // This computer's sign-ins are named by their account's shortened email (desk1@, deskclaude@ and,
  // after the switch below, desk2@ all read "des…@example.invalid"), with "This computer's
  // sign-in" in their tooltip; their description is the plan alone.
  const DESK = 'des…@example.invalid';
  try {
    const repo = makeRepo(path.join(s.root, 'acct-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'window.titleBarStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await s.openOverseerView();
    // The Accounts side bar is the one accounts tree, a webview view.
    const af = await s.accountsView(30000);
    const rows = () => af.eval(`[...document.querySelectorAll('#accounts .atree-row')].map(r => (r.querySelector('.atree-label')?.textContent || '').trim() + ' ' + (r.querySelector('.atree-desc')?.textContent || '').trim())`);
    // An account row by name, optionally within a provider (both of this computer's sign-ins read DESK).
    const accountRowProbe = (name, group) => `(() => { let g = ''; for (const r of document.querySelectorAll('#accounts .atree-row')) { const l = (r.querySelector('.atree-label')?.textContent || '').trim(); if (r.classList.contains('atree-provider')) g = l; else if (r.classList.contains('atree-account') && l === ${JSON.stringify(name)} && (!${JSON.stringify(group || '')} || g === ${JSON.stringify(group || '')})) return r.querySelector('.atree-desc')?.textContent || ''; } return null; })()`;
    const accountRow = (name, group) => af.eval(accountRowProbe(name, group));
    // An account row's tooltip, the same way (the row's own title, or its label's).
    const accountTitle = (name, group) => af.eval(accountRowProbe(name, group).replace("return r.querySelector('.atree-desc')?.textContent || '';", "return r.title || r.querySelector('.atree-label')?.title || '';"));
    const refresh = () => cdp.command('Overseer: Refresh Account Status');
    const waitAccount = (name, pattern, group) => af.waitFor(`(() => {
      const description = ${accountRowProbe(name, group)};
      return ${pattern}.test(description || '') ? description : null;
    })()`, 30000, `account status for ${name}`);
    const dialog = async button => {
      const d = await cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { text: d.innerText, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'dialog ' + button);
      await cdp.click(d.x, d.y); await delay(800); return d.text;
    };
    const toastButton = async (pattern, button) => {
      // Toasts slide in; measure once the toast has settled.
      const find = () => cdp.waitFor(`(() => { const t = [...document.querySelectorAll('.notification-toast')].find(t => ${pattern}.test(t.innerText)); if (!t) return null; const b = [...t.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'toast ' + button);
      await find(); await delay(600);
      const pt = await find();
      await cdp.click(pt.x, pt.y); await delay(800);
    };
    // An account's menu: its row's "More actions" button, the same actions the native tree had.
    const openAccountMenu = async name => {
      await af.waitFor(`!!${rowOf(name)}`, 10000, `account ${name}`);
      await af.eval(`${rowOf(name)}.querySelector('.atree-more').click()`);
      await af.waitFor(`!!document.querySelector('.menu .menu-item')`, 10000, `account menu ${name}`);
    };
    const rowOf = name => `[...document.querySelectorAll('#accounts .atree-row.atree-account')].find(r => (r.querySelector('.atree-label')?.textContent || '').trim() === ${JSON.stringify(name)})`;
    const menuEntries = async name => {
      await openAccountMenu(name);
      const entries = await af.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => e.textContent.trim()).filter(Boolean)`);
      await af.eval(`window.OverseerUI.closeMenu()`); await delay(300);
      return entries;
    };
    const contextMenu = async (name, entry) => {
      await openAccountMenu(name);
      await af.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label').textContent.trim().startsWith(${JSON.stringify(entry)})).click()`);
    };
    await refresh();
    await waitAccount(DESK, /^Pro\b/, 'ChatGPT');

    // Providers offered by Add Account (Devin shown but unavailable).
    await cdp.command('Overseer: Add Account');
    await cdp.waitQuickTitle('Add account: provider');
    const providerRows = (await cdp.quickInputState()).rows;
    check('Add Account lists providers: OpenAI/ChatGPT, Anthropic/Claude, OpenCode (local), Devin (unavailable)', ['OpenAI / ChatGPT', 'Anthropic / Claude', 'OpenCode (local models)', 'Devin'].every(p => providerRows.some(r => r.includes(p))) && providerRows.some(r => /Devin.*unavailable/.test(r)), providerRows);
    await cdp.type('Devin'); await delay(300); await cdp.key('Enter'); await delay(800);
    const devin = await cdp.waitFor(`[...document.querySelectorAll('.notification-toast')].map(t => t.innerText).find(t => /Devin is not available/.test(t)) || null`, 10000).catch(() => null);
    check('Devin cannot be added (no account login; no API keys)', !!devin, devin);

    // OpenAI account through the UI, signed in with the device-code flow.
    fs.writeFileSync(next, 'work:team');
    await cdp.command('Overseer: Add Account');
    await cdp.pick('Add account: provider', 'OpenAI');
    await cdp.input('Label for the OpenAI', 'Work ChatGPT');
    await toastButton('/Created Work ChatGPT/', 'Sign In');
    // Its sign-in window asks how to sign in.
    const signInChoice = () => cdp.webview(`/^sign-in-/.test(document.body.dataset.tool || '') && document.body.dataset.state === 'choose'`, 20000);
    const choose = async how => (await signInChoice()).eval(`[...document.querySelectorAll('#sign-in-actions button')].find(b => ${how}.test(b.textContent)).click()`);
    const methods = await (await signInChoice()).eval(`[...document.querySelectorAll('#sign-in-actions button')].map(b => b.textContent)`);
    await choose('/device code/');
    const work1 = await waitAccount('Work ChatGPT', SIGNED_IN);
    check('OpenAI account added and signed in via the device-code flow (browser flow also offered)', methods.some(m => /browser/.test(m)) && methods.some(m => /device code/.test(m)) && /^Team · wor…@example\.invalid/.test(work1 || ''), { methods, work1 });
    // Anthropic account through the UI.
    fs.writeFileSync(next, 'claudia:max');
    await cdp.command('Overseer: Add Account');
    await cdp.pick('Add account: provider', 'Anthropic');
    await cdp.input('Label for the Anthropic', 'Claude fixed');
    await toastButton('/Created Claude fixed/', 'Sign In');
    const claude1 = await waitAccount('Claude fixed', SIGNED_IN);
    check('Anthropic account added and signed in through its own flow', /^Max · cla…@example\.invalid/.test(claude1 || ''), claude1);
    const desk1 = await accountRow(DESK, 'ChatGPT');
    const tips = { codex: await accountTitle(DESK, 'ChatGPT'), claude: await accountTitle(DESK, 'Claude'), work: await accountTitle('Work ChatGPT') };
    check('this computer\'s sign-ins say so in their tooltip; fixed accounts do not', /This computer's sign-in/.test(tips.codex || '') && /This computer's sign-in/.test(tips.claude || '') && !/This computer's sign-in/.test(tips.work || ''), { desk1, work1, tips });
    await s.screenshot('accounts-by-provider');

    // New Task offers only compatible accounts.
    const accountChoices = async harness => {
      await cdp.command('Overseer: Start an Agent with Quick Picks');
      await cdp.pick('New agent: repository');
      await cdp.pick('New agent: harness', harness);
      await cdp.waitQuickTitle(`New agent: account for ${harness}`);
      await delay(500);
      const rowsNow = (await cdp.quickInputState()).rows;
      await s.screenshot('new-agent-accounts-' + harness.toLowerCase().replace(/ /g, '-'));
      await cdp.key('Escape'); await delay(500);
      return rowsNow;
    };
    const codexChoices = await accountChoices('Codex');
    const claudeChoices = await accountChoices('Claude Code');
    check('New Task offers only compatible accounts per harness', codexChoices.some(r => r.includes('Work ChatGPT')) && codexChoices.some(r => r.includes(DESK)) && !codexChoices.some(r => /Claude fixed|claude \(existing/.test(r)) &&
      claudeChoices.some(r => r.includes('Claude fixed')) && !claudeChoices.some(r => /Work ChatGPT|codex/.test(r)), { codexChoices, claudeChoices });

    // The desktop app switches accounts: the linked account follows, the fixed one does not.
    desktopLogin('desk2:plus', 'codex');
    await refresh();
    const desk2 = await waitAccount(DESK, /^Plus\b/, 'ChatGPT');
    const work2 = await accountRow('Work ChatGPT');
    check('switching the desktop app account changes only the desktop-linked account', desk2 !== desk1 && /Plus/.test(desk2) && work2 === work1, { desk1, desk2, work1, work2 });

    // Sign out and re-sign-in affect only that account.
    await contextMenu('Work ChatGPT', 'Sign Out');
    await dialog('Sign Out');
    const signedOut = await waitAccount('Work ChatGPT', /Not signed in/);
    // A signed-out account's menu offers Sign In, not Sign Out.
    const outMenu = await menuEntries('Work ChatGPT');
    check('a signed-out account offers Sign In, not Sign Out', outMenu.some(e => e.startsWith('Sign In')) && !outMenu.some(e => e.startsWith('Sign Out')), outMenu);
    const othersAfterOut = [await accountRow('Claude fixed'), await accountRow(DESK, 'ChatGPT')];
    fs.writeFileSync(next, 'work-again:plus');
    await cdp.command('Overseer: Sign In');
    await cdp.pick('', 'Work ChatGPT');
    await choose('/browser/');
    const resigned = await waitAccount('Work ChatGPT', SIGNED_IN);
    check('sign-out and re-sign-in affect only that account', /Not signed in/.test(signedOut || '') && othersAfterOut[0] === claude1 && othersAfterOut[1] === desk2 && /^Plus · wor…@example\.invalid/.test(resigned || '') && resigned !== work1 &&
      (await accountRow('Claude fixed')) === claude1 && (await accountRow(DESK, 'ChatGPT')) === desk2, { signedOut, resigned, othersAfterOut });

    // Removal affects only that account.
    await contextMenu('Claude fixed', 'Remove Account');
    const removeText = await dialog('Remove Account');
    await af.waitFor(`${accountRowProbe('Claude fixed')} === null`, 10000, 'removed Claude account');
    const afterRemove = await rows();
    check('removing an account deletes only it (desktop logins stay; others unchanged)', !afterRemove.some(r => /Claude fixed/.test(r)) && (await accountRow('Work ChatGPT')) === resigned && (await accountRow(DESK, 'Claude')) !== null && fs.existsSync(path.join(sys, '.claude/.fixture-login.json')) && fs.existsSync(path.join(sys, '.codex/auth.json')),
      { removeText: removeText.slice(0, 200), afterRemove });
    await s.screenshot('after-remove');

    // Accounts added or removed outside VS Code (overseerd ctl) appear and disappear without a refresh.
    const outside = s.ctl('account.create', { provider: 'openai', name: 'Made in terminal' }).account;
    let appeared = null; for (let i = 0; i < 20 && appeared === null; i++) { await delay(250); appeared = await accountRow('Made in terminal'); }
    s.ctl('account.remove', { id: outside.id });
    let gone = false; for (let i = 0; i < 20 && !gone; i++) { await delay(250); gone = (await accountRow('Made in terminal')) === null; }
    check('an account created or removed outside VS Code shows up or leaves the Accounts view within 5 seconds, without Refresh', appeared !== null && gone, { appeared, gone });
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
