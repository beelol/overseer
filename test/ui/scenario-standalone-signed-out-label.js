// This computer's Claude Code sign-in, once signed out, reads "Not signed in" in the packaged
// standalone app: no leftover email in its label. SYNTHETIC: the sign-in is the recorded Personal
// Claude account (fixtures/recorded-accounts, played by fixtures/fake-harness/recorded-account.js),
// then its `mode` file makes `auth status` say `"loggedIn": false`. No real login, harness or model:
// zero paid turns. Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot, ACCOUNT_ROWS } = require('./harness');

(async () => {
  const s = new Session('standalone-signed-out-label'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const replay = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
  const sys = path.join(s.root, 'desktop-home');
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true }); fs.mkdirSync(path.join(sys, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(sys, '.claude', 'recorded-account.json'), JSON.stringify({ recording: 'personal-claude' }));
  const env = { OVERSEER_CODEX_PATH: replay, OVERSEER_CLAUDE_PATH: replay, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
    OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  const NAME = 'per…@example.invalid';
  const claudeRow = rows => rows.find(x => x.id === 'profile:system-claude');
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'signed-out'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    // Signed in: named by its account's email.
    s.ctl('profile.status', { id: 'system-claude' });
    const signedIn = await until(() => s.ctl('state').profiles.find(p => p.id === 'system-claude'), p => p?.account?.name === NAME, 20000, 250).catch(() => null);
    check('signed in, it is named by its email', !!signedIn, signedIn?.account);
    // Its login expires: `auth status` says `"loggedIn": false`.
    fs.writeFileSync(path.join(sys, '.claude', 'mode'), 'signed-out');
    const status = s.ctl('profile.status', { id: 'system-claude' });
    check('Claude Code says it is signed out', status.logged_in === false, status);
    await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    const av = await s.accountsView(30000);
    const rows = await until(() => av.eval(ACCOUNT_ROWS), r => !!claudeRow(r) && claudeRow(r).label === 'Claude', 30000, 300).catch(() => av.eval(ACCOUNT_ROWS));
    const row = claudeRow(rows);
    const text = await av.eval(`(() => { const r = document.querySelector('#accounts .atree-row[data-row="profile:system-claude"]'); return r ? r.textContent : ''; })()`);
    check('the Accounts row reads "Claude" and "Not signed in", with no email', row?.label === 'Claude' && /Not signed in/.test(text) && !/example\.invalid/.test(text), { row, text });
    await s.screenshot('accounts-signed-out');
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok) || !result.checks.length;
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
