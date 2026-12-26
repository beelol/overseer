// Packaged-UI scenario for AC-11 with a SYNTHETIC account CLI (no real logins touched):
// a new Claude account is added and named through the UI and starts with a missing login
// (shown, and not offered as a usable tile in New Task); it is signed in through its own flow;
// a task runs with it; the login then "expires"; the next turn fails with a classified auth
// error whose "Sign in again" button reauthenticates that account; the follow-up then works.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('signin');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  try {
    const repo = makeRepo(path.join(s.root, 'signin-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: cli, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await s.openOverseerView();
    // The Accounts side bar is the one accounts tree, a webview view.
    const af = await s.accountsView(30000);
    // What the account's row says after its label: its plan chip, its words, its email.
    const accountRow = name => af.eval(`(() => { const r = [...document.querySelectorAll('#accounts .atree-row.atree-account')].find(r => (r.querySelector('.atree-label')?.textContent || '').trim() === ${JSON.stringify(name)}); return r ? ['.plan-tag', '.atree-desc', '.account-email'].map(q => (r.querySelector(q)?.textContent || '').trim()).filter(Boolean).join(' ') : null; })()`);
    // Adding an account and its sign-in window closing both refresh Accounts themselves. Observe
    // that real flow instead of opening a command palette over the full form on every poll.
    const refreshUntil = async (name, re) => { let last; for (let i = 0; i < 20; i++) { last = await accountRow(name); if (re.test(last || '')) return last; await delay(1000); } return last; };

    // Add and name a Claude account; skip signing in for now (missing login).
    await cdp.command('Overseer: Add Account');
    await cdp.pick('Add account', 'Anthropic');
    await cdp.input('Label for the Anthropic', 'Claude work');
    await delay(1500);
    await cdp.command('Notifications: Clear All Notifications');
    const missing = await refreshUntil('Claude work', /Not signed in/);
    await cdp.command('Overseer: Start an Agent with the Full Form');
    const form = await cdp.webview(`document.body.dataset.ready === '1' && !!document.getElementById('harnesses')`, 30000);
    await form.waitFor(`document.querySelectorAll('#harnesses .tile').length >= 3`, 20000);
    await form.eval(`[...document.querySelectorAll('#harnesses .tile')].find(t => /Claude Code/.test(t.textContent)).click()`);
    await delay(500);
    const tile = await form.eval(`(() => { const t = [...document.querySelectorAll('#accounts .tile')].find(t => /Claude work/.test(t.textContent)); return t && { disabled: t.getAttribute('aria-disabled') === 'true', why: t.querySelector('.tile-why')?.textContent, pill: t.querySelector('.pill')?.textContent }; })()`);
    await s.screenshot('missing-login');
    check('a missing login is shown in Accounts and the account tile is disabled with the reason', /Not signed in/.test(missing || '') && tile?.disabled && /Sign in first/.test(tile.why || ''), { missing, tile });

    // Sign in through the UI (the account's own login flow).
    fs.writeFileSync(next, 'claudia:max');
    await cdp.command('Overseer: Sign In');
    await cdp.pick('', 'Claude work');
    const chooseSubscription = async () => {
      const choice = await cdp.webview(`/^sign-in-/.test(document.body.dataset.tool || '') && document.body.dataset.state === 'choose'`, 20000);
      await choice.eval(`document.querySelector('[data-action="subscription"]').click()`);
    };
    await chooseSubscription();
    const signed = await refreshUntil('Claude work', /^Max cla…@example\.invalid/);
    check('sign in through the UI', /^Max cla…@example\.invalid/.test(signed || ''), signed);
    const profile = s.ctl('profile.list').find(p => p.name === 'Claude work');
    const created = s.ctl('task.create', { repo, harness: 'claude', profile_id: profile.id, prompt: 'say hello', title: 'signin run' });
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    const waitDone = async id => { for (let i = 0; i < 60 && ['queued', 'starting', 'running'].includes(runState(id).status); i++) await delay(300); return runState(id); };
    const first = await waitDone(created.run.id);
    check('a task runs with the signed-in account', first.status === 'completed', { status: first.status });

    // The login expires (credential gone); the next turn fails with a classified auth error.
    fs.rmSync(path.join(profile.home, 'claude/.fixture-login.json'));
    s.ctl('run.follow_up', { run_id: created.run.id, prompt: 'again' });
    const failed = await waitDone(created.run.id);
    await s.openOverseerView();
    await cdp.command('Overseer: Open Overseer View');
    await s.selectRun(created.run.id);
    // Managed selection leaves Overseer's primary independent; this actor's
    // authentication recovery belongs to its exact native Agent Chat.
    const conv = await s.agentView(created.run.id, { view: 'chat', ms: 30000 });
    await conv.waitFor(`document.getElementById('title')?.textContent && document.querySelector('#agent-chat-view #conv .sign-in-again')?.checkVisibility()`, 30000);
    const errText = await conv.eval(`document.querySelector('#agent-chat-view #conv .error-block').textContent`);
    await s.screenshot('expired-login');
    check('an expired login fails the turn with an auth error that offers "Sign in again"', failed.status === 'failed' && /auth/.test(errText) && /expired/.test(errText), { status: failed.status, reason: failed.exit_reason, errText });

    // Reauthenticate from the conversation, then the follow-up works.
    fs.writeFileSync(next, 'claudia-again:max');
    await conv.eval(`document.querySelector('#agent-chat-view #conv .sign-in-again').id = 'again'`);
    const p = await s.webviewPoint(conv, '#agent-chat-view #again'); await cdp.click(p.x, p.y);
    await chooseSubscription();
    const again = await refreshUntil('Claude work', /^Max cla…@example\.invalid/);
    s.ctl('run.follow_up', { run_id: created.run.id, prompt: 'after re-sign-in' });
    const ok = await waitDone(created.run.id);
    const hello = s.ctl('events.list', { run_id: created.run.id, limit: 5000 }).events.filter(e => e.kind === 'output' && /hello from/.test(e.payload.text || '')).map(e => e.payload.text);
    check('"Sign in again" reauthenticates only that account and the follow-up then succeeds', /^Max cla…@example\.invalid/.test(again || '') && ok.status === 'completed' && hello.some(t => t.includes('claudia-again')), { again, status: ok.status, hello });
    await s.screenshot('after-resign-in');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failedAll = result.error || result.checks.some(c => !c.ok);
    console.log(failedAll ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failedAll ? 1 : 0);
  }
})();
