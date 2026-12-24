// The sign-in window, in the packaged standalone app. SYNTHETIC: Claude Code and Codex are the fixture
// account CLI (fixtures/fake-harness/account-cli.js: a Claude sign-in that waits at its prompt, Codex's
// device code), Antigravity is a stand-in agy that takes the code "good-code", and the browser only
// writes down the page it was asked to open. No real sign-in, account, tool or model: zero paid turns.
// Checked: signing in opens one window of its own, where the tool's own prompt runs under a plain
// heading, and the main window's pieces stay as they are; a second sign-in for the same account opens no second
// window; the window closes itself once the account's status says signed in, and the waiting sign-in
// command ends; closed by hand, the row says "Not signed in"; a failed sign-in says so in plain words
// with Try again; Codex's choice and Antigravity's code are in the window, with no quick pick, input
// box or pop-up. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');

(async () => {
  const s = new Session('standalone-sign-in-window'), result = { checks: [], shots: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const step = async (name, fn) => { try { await fn(); } catch (error) { check(`${name}: ran to its end`, false, error.message); s.note('STEP ' + (error.stack || error.message)); } };

  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login'), approved = path.join(s.root, 'device-approved');
  fs.mkdirSync(sys, { recursive: true });
  // What opens a page in the person's browser here only writes down the page.
  const browser = path.join(s.root, 'browser'), opened = path.join(s.root, 'opened');
  fs.writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${opened}"\n`, { mode: 0o755 });
  // `agy acp --login` asks for Google's code, as scenario-standalone-antigravity.js's does; `agy acp`
  // plays back agy's recorded signed-out answer until the account has signed in.
  const LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=stand-in&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback';
  const agy = path.join(s.root, 'agy'), replay = path.join(repoRoot, 'fixtures/transcripts/antigravity-acp/replay.js');
  fs.writeFileSync(agy, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
if (process.argv[2] === '--version') { console.log('1.5.21'); process.exit(0); }
const own = path.join(process.env.HOME, 'signed-in');
if (process.argv[2] === 'acp' && process.argv.includes('--login')) {
  console.log('Open this link in a browser to log in with Google:\\n\\n  ${LINK}\\n\\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\\n');
  process.stdin.once('data', d => { const ok = String(d).trim() === 'good-code'; if (ok) fs.writeFileSync(own, ''); process.exit(ok ? 0 : 1); });
  return;
}
if (!fs.existsSync(own)) process.env.AGY_REPLAY_SIGNED_OUT = '1';
require(${JSON.stringify(replay)});
`, { mode: 0o755 });

  let cdp;
  const pageSessions = new Map();
  const evalIn = async (session, expression) => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;
  /** Every window of the app that is not the main one: its page, to read and to picture. */
  const otherWindows = async () => {
    const { targetInfos } = await cdp.call('Target.getTargets');
    const out = [];
    for (const target of targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
      if (!pageSessions.has(target.targetId)) {
        const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        await cdp.call('Runtime.enable', {}, sessionId);
        pageSessions.set(target.targetId, sessionId);
      }
      const session = pageSessions.get(target.targetId);
      const read = await evalIn(session, `({ title: document.title, terminals: document.querySelectorAll('.terminal-wrapper .xterm').length, text: [...document.querySelectorAll('.xterm-rows')].map(e => e.innerText).join('\\n').replace(/\\u00a0/g, ' ') })`).catch(() => null);
      if (read) out.push({ session, ...read });
    }
    return out;
  };
  const picture = async (name, extra = {}) => {
    const shot = { name, main: await s.screenshot(name), windows: [], ...extra };
    for (const [i, other] of (await otherWindows()).entries()) {
      const file = path.join(s.evidence, `${path.basename(shot.main, '.png')}-window-${i + 1}.png`);
      try { const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, other.session); fs.writeFileSync(file, Buffer.from(data, 'base64')); shot.windows.push({ file, title: other.title }); }
      catch (error) { s.note('could not picture a window', error.message); }
    }
    result.shots.push(shot);
  };
  const waitingSignIns = () => cp.spawnSync('pgrep', ['-f', `${cli} (auth login|login)`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).length;

  try {
    const repo = makeRepo(path.join(s.root, 'shop-api'), { dirty: false });
    // The terminal draws its rows as text here, so the checks can read what it shows.
    s.settings({ 'window.dialogStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'terminal.integrated.gpuAcceleration': 'off' });
    s.install(latestVsix());
    s.launch(repo, { BROWSER: browser, OVERSEER_CLAUDE_PATH: cli, OVERSEER_CODEX_PATH: cli, OVERSEER_ANTIGRAVITY_PATH: agy, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next, FIXTURE_CLAUDE_LOGIN_WAITS: '1', FIXTURE_DEVICE_APPROVAL_FILE: approved,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME', OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    if (!s.quiet) throw Error('Native window checks need the hidden isolated launcher');
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const native = async () => (((await nativeLists(s, [owner]))[owner]) || []);
    const signInWindows = async () => (await native()).filter(w => /^tool:sign-in-/.test(w.role || ''));
    const extraWindows = async () => (await native()).filter(w => w.role !== 'main');
    const closeWindow = id => s.quiet.main(`(() => { const w = require('electron').BrowserWindow.fromId(${id}); if (w && !w.isDestroyed()) w.close(); return true; })()`);

    // The main window: an agent in the Agent view on the left, Overseer chat on the right.
    const agentRun = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "totals\\n" > totals.txt'], title: 'Checkout totals', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === agentRun.run.id)?.status === 'completed', Boolean, 20000, 100);
    await s.selectRun(agentRun.run.id);
    const agent = await s.agentView(agentRun.run.id);
    const origins = { agent: agent.context.origin, chat: home.context.origin };
    const slots = () => cdp.evalWorkbench(`(() => {
      const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
      const o = ${JSON.stringify(origins)};
      const frames = [...document.querySelectorAll('iframe.webview')].filter(vis).map(f => { const r = f.getBoundingClientRect(); let origin = null; try { origin = new URL(f.src).origin; } catch {} return { x: r.x + r.width / 2, origin }; });
      const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(g => { const r = g.getBoundingClientRect();
        const f = frames.find(f => f.x >= r.x && f.x <= r.x + r.width);
        return { x: Math.round(r.x), w: Math.round(r.width), shows: !f ? '' : Object.keys(o).find(k => o[k] === f.origin) || 'other' }; }).sort((a, b) => a.x - b.x);
      return { groups, terminals: document.querySelectorAll('.terminal-wrapper .xterm').length, quick: [...document.querySelectorAll('.quick-input-widget')].some(e => e.style.display !== 'none' && !!e.offsetParent),
        toasts: [...document.querySelectorAll('.notifications-toasts .notification-toast')].filter(vis).map(t => t.innerText.slice(0, 200)) }; })()`);
    const sameSlots = (a, b) => a.length === b.length && a.every((g, i) => Math.abs(g.x - b[i].x) <= 3 && Math.abs(g.w - b[i].w) <= 3 && g.shows === b[i].shows);
    const fixed = await until(slots, m => m.groups.length === 2 && m.groups[0].shows === 'agent' && m.groups[1].shows === 'chat', 20000, 200);
    check('the main window shows the Agent view and Overseer chat', fixed.groups.length === 2 && fixed.groups[0].shows === 'agent' && fixed.groups[1].shows === 'chat', fixed);
    const untouched = async () => { const now = await slots(); return { ok: sameSlots(now.groups, fixed.groups) && now.terminals === 0, now }; };

    // Three accounts, all signed out.
    const claude = s.ctl('account.create', { provider: 'anthropic', name: 'shop-api' }).account;
    const codex = s.ctl('account.create', { provider: 'openai', name: 'mira@shop.example' }).account;
    const google = s.ctl('account.create', { provider: 'antigravity', name: 'shop-web' }).account;
    await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    const av = await s.accountsView(30000);
    // An account's row: everything it says after its name (plan, state, email).
    const row = name => av.eval(`(() => { const r = [...document.querySelectorAll('#accounts .atree-row.atree-account')].find(r => (r.querySelector('.atree-label')?.textContent || '').trim() === ${JSON.stringify(name)});
      return r ? [...r.querySelectorAll('.plan-tag, .atree-desc, .account-email')].map(e => e.textContent.trim()).join(' ') : null; })()`);
    const says = (name, re, ms = 20000) => until(() => row(name), text => text !== null && re.test(text), ms, 300).catch(() => row(name));
    const rowText = text => text;
    const signIn = account => cdp.host.begin('overseer.signIn', [{ profile: { id: account.id, name: account.name } }]);
    const page = (ms = 20000) => cdp.webview(`/^sign-in-/.test(document.body.dataset.tool || '') && !!document.getElementById('sign-in-title')?.textContent`, ms);
    // The page is found anew each time: a page hidden behind its prompt and shown again is a new frame.
    const pageSays = async () => (await page()).eval(`({ state: document.body.dataset.state, title: document.getElementById('sign-in-title').textContent, lines: [...document.querySelectorAll('#sign-in-lines p')].map(p => p.textContent),
      actions: [...document.querySelectorAll('#sign-in-actions button')].map(b => b.textContent), field: document.getElementById('sign-in-code-input')?.getAttribute('aria-label') || null })`);
    const press = async label => (await page()).eval(`[...document.querySelectorAll('#sign-in-actions button, #sign-in-code button')].find(b => b.textContent === ${JSON.stringify(label)}).click()`);
    const chooseSubscription = async () => {
      const view = await until(pageSays, v => v.state === 'choose', 15000, 300);
      check('Claude offers subscription and API billing without collecting a key',
        !view.field && view.actions.join('|') === 'Claude subscription|Claude Console (API billing)', view);
      await picture('claude-billing-choice');
      await press('Claude subscription');
    };
    const gone = (ms = 20000) => until(extraWindows, list => list.length === 0, ms, 300).catch(extraWindows);
    await says('shop-api', /Not signed in/);
    await picture('before-sign-in');

    // ---------- 1. Claude Code: one window of its own; the main window stays as it is.
    await step('Claude Code', async () => {
      await signIn(claude);
      await chooseSubscription();
      const windows = await until(signInWindows, list => list.length === 1, 20000, 300).catch(signInWindows);
      const others = await until(otherWindows, list => list.length === 1 && /Paste code here if prompted/.test(list[0].text), 15000, 300).catch(otherWindows);
      await delay(800);
      await picture('claude-sign-in', { bounds: (await native()).map(w => ({ role: w.role, bounds: w.bounds })) });

      const all = await extraWindows(), shown = (others[0]?.text || '').split('\n').map(line => line.trim()).filter(Boolean);
      check('signing in opens exactly one window, the sign-in window', windows.length === 1 && all.length === 1, all.map(w => [w.role, w.title]));
      check('it is named for the account and its tool', /Sign in to shop-api · Claude Code/.test(windows[0]?.title || ''), windows[0]?.title);
      check('no window is blank: it begins with whose sign-in it is and what to do', shown[0] === 'Sign in to shop-api · Claude Code' && /^Finish signing in on the browser page that opened\./.test(shown[1] || ''), shown.slice(0, 5));
      check('and Claude Code\'s own prompt runs beneath that heading', shown.indexOf('Opening browser to sign in…') > 1 && /Paste code here if prompted >/.test(shown[shown.length - 1] || ''), shown);
      const main = await untouched();
      check('the main window\'s pieces are as they were, with no sign-in text in them', main.ok, main.now);

      const size = windows[0]?.bounds;
      check('the window is small, not a large empty one', !!size && size.width <= 700 && size.height <= 480, size);
      check('the account\'s row says "Signing in…"', /Signing in…/.test(rowText(await says('shop-api', /Signing in…/, 8000)) || ''), rowText(await row('shop-api')));

      await signIn(claude);
      await delay(2500);
      check('a second sign-in for the same account opens no second window', (await extraWindows()).length === 1 && waitingSignIns() === 1, { windows: (await extraWindows()).map(w => w.role), commands: waitingSignIns() });

      // The sign-in finishes on the browser's side while the command still waits at its prompt.
      const dir = path.join(s.ctl('profile.list').find(p => p.id === claude.id).home, 'claude');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, '.fixture-login.json'), JSON.stringify({ email: 'mira@shop.example', plan: 'max' }));
      const left = await gone();
      check('the window closes itself once the account is signed in', left.length === 0, left.map(w => [w.role, w.title]));
      const commands = await until(async () => waitingSignIns(), n => n === 0, 8000, 300).catch(waitingSignIns);
      check('the sign-in command that still waited at its prompt is ended', commands === 0, commands);
      const signed = await says('shop-api', /mir…@shop\.example/);
      check('the row shows the account', /Max/.test(rowText(signed) || '') && /mir…@shop\.example/.test(rowText(signed) || ''), rowText(signed));
      const main2 = await untouched();
      check('the main window is still as it was', main2.ok && !main2.now.toasts.length, main2.now);
      await picture('claude-signed-in');
    });

    // ---------- 2. Closed by hand: the command ends and the row says "Not signed in".
    await step('closed by hand', async () => {
      s.ctl('profile.logout', { id: claude.id });
      await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
      await says('shop-api', /Not signed in/);
      await signIn(claude);
      await chooseSubscription();
      const windows = await until(signInWindows, list => list.length === 1, 20000, 300).catch(signInWindows);
      await until(async () => waitingSignIns(), n => n === 1, 10000, 300).catch(() => {});
      await says('shop-api', /Signing in…/, 8000);
      if (windows[0]) await closeWindow(windows[0].id);

      const left = await gone();
      const after = await says('shop-api', /Not signed in/);
      check('closing the window by hand ends the sign-in', left.length === 0 && waitingSignIns() === 0, { windows: left.map(w => w.role), commands: waitingSignIns() });
      check('and the row says "Not signed in" again', /Not signed in/.test(rowText(after) || '') && !/Signing in/.test(rowText(after) || ''), rowText(after));
    });

    // ---------- 3. Codex: the choice is in the window; a failed sign-in says so, with Try again.
    await step('Codex', async () => {
      fs.rmSync(next, { force: true });
      await signIn(codex);
      const choose = await until(() => pageSays(), v => v.state === 'choose', 15000, 300).catch(() => pageSays());
      const main = await slots();
      check('Codex asks how to sign in inside the window, with two buttons', choose.state === 'choose' && choose.actions.join('|') === 'Sign in with ChatGPT in the browser|Use a device code', choose);
      check('no quick pick opens for it', !main.quick && (await otherWindows()).every(w => w.terminals === 0), main.quick);
      await picture('codex-choice');

      // No account answers the browser sign-in: the command ends with a failure.
      await press('Sign in with ChatGPT in the browser');
      const failed = await until(() => pageSays(), v => v.state === 'failed', 20000, 300).catch(() => pageSays());
      check('a sign-in command that fails leaves plain words and Try again', failed.state === 'failed' && failed.lines[0] === 'mira@shop.example was not signed in.' && failed.actions.join('|') === 'Try again|Close', failed);
      check('its raw error is nowhere: not in the page, not in a pop-up', !/exit code|ENOENT|Error:/.test(failed.lines.join(' ')) && !(await slots()).toasts.length, { lines: failed.lines, toasts: (await slots()).toasts });
      check('the window stays, and the row says "Not signed in"', (await signInWindows()).length === 1 && /Not signed in/.test(rowText(await says('mira@shop.example', /Not signed in/, 8000)) || ''), rowText(await row('mira@shop.example')));
      await picture('codex-failed');

      fs.writeFileSync(next, 'mira:team:mira@shop.example');
      await press('Try again');
      await until(() => pageSays(), v => v.state === 'choose', 15000, 300);
      await press('Use a device code');
      const prompted = await until(otherWindows, list => list.length === 1 && /Enter this one-time code/.test(list[0].text), 15000, 300).catch(otherWindows);
      await delay(800);
      const shown = (prompted[0]?.text || '').split('\n').map(line => line.trim()).filter(Boolean);
      check('the device code is shown by Codex\'s own prompt, under the heading', shown[0] === 'Sign in to mira@shop.example · Codex' && /^Open the link below on any device/.test(shown[1] || '') && shown.some(line => /Enter this one-time code/.test(line)), shown);
      await picture('codex-device-code');

      fs.writeFileSync(approved, '');
      const left = await gone();
      const signed = await says('mira@shop.example', /mir…@shop\.example/);
      check('once Codex is signed in the window closes and the row shows the account', left.length === 0 && /Team/.test(rowText(signed) || ''), { windows: left.map(w => w.role), row: rowText(signed) });
      const main2 = await untouched();
      check('the main window is still as it was', main2.ok, main2.now);
    });

    // ---------- 4. Antigravity: the code is entered in the window.
    await step('Antigravity', async () => {
      await says('shop-web', /Not signed in/);
      await signIn(google);
      const code = await until(() => pageSays(), v => v.state === 'code', 20000, 300).catch(() => pageSays());
      const main = await slots();
      check('Antigravity\'s code is asked for inside the window, in one field', code.state === 'code' && code.field === 'Code from Google' && code.actions.join('|') === 'Open the page again', code);
      check('no input box or quick pick opens for it, and no terminal', !main.quick && main.terminals === 0 && (await otherWindows()).every(w => w.terminals === 0), main);
      check('the Google page the tool printed was opened', (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : '').split('\n').includes(LINK));
      await picture('antigravity-code');

      await press('Open the page again');
      await until(() => fs.readFileSync(opened, 'utf8').split('\n').filter(l => l === LINK).length, n => n === 2, 8000, 200).catch(() => {});
      check('Open the page again opens that same page', fs.readFileSync(opened, 'utf8').split('\n').filter(l => l === LINK).length === 2, fs.readFileSync(opened, 'utf8'));

      await (await page()).eval(`(() => { const input = document.getElementById('sign-in-code-input'); input.value = 'good-code'; input.form.requestSubmit(); return true; })()`);
      const left = await gone();
      const signed = await until(() => row('shop-web'), text => text !== null && !/Not signed in|Signing in/.test(text), 20000, 300).catch(() => row('shop-web'));
      check('the pasted code signs the account in and the window closes', left.length === 0 && signed !== null && !/Not signed in|Signing in/.test(signed), { windows: left.map(w => w.role), row: signed });
      const main2 = await untouched();
      check('nothing popped up in the main window', main2.ok && !main2.now.toasts.length && !main2.now.quick, main2.now);
    });
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    for (const pid of cp.spawnSync('pgrep', ['-f', `${cli} (auth login|login)`], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)) { try { process.kill(Number(pid)); } catch {} }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok) || !result.checks.length;
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
