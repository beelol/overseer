// Overseer's own chat when its account can't serve a turn (on production build
// 96c4f5cae Overseer's Claude login could no longer be refreshed and the chat showed only the owner's
// messages with "Start as an agent" under them, and no reason). Standalone app only, with REPLAYED
// accounts (fixtures/fake-harness/recorded-account.js): Overseer's chat runs on Personal Claude, whose
// failure is that run's own recorded answer (oauth-expired.jsonl). No paid turn, login or network.
// 1. Continuity off: one Notice card, "Overseer couldn't answer: your Claude account Personal Claude
//    is signed out.", with Sign in, which opens that account's sign-in; nothing of the harness's
//    text on screen.
// 2. Continuity on, no account available (Work Claude off, Personal ChatGPT turned off for
//    Continuity): "Overseer can't answer: no account is available." with why for each, and Sign in.
// 3. Personal ChatGPT allowed again (production's case: the only other accounts were ChatGPT ones):
//    Overseer moves its chat there with the Continuity switch card, "Overseer moved its chat to
//    Personal · Personal ChatGPT", and answers there.
// Each card is cropped in Overseer Dark and Overseer Light. With OVERSEER_SCENARIO_BEFORE=1 (run on a
// build without the fix, for the Before pictures) only the pictures are taken.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
(async () => {
  const before = process.env.OVERSEER_SCENARIO_BEFORE === '1';
  const s = new Session(before ? 'standalone-overseer-chat-notices-before' : 'standalone-overseer-chat-notices'), result = { checks: [], before };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  /** A crop of a webview from the top of one element to the bottom of another (with a margin). */
  const crop = async (frame, from, to, label, pad = 12) => {
    await frame.eval(`(() => { const s = ${JSON.stringify(to)}; const e = s.startsWith('first:') ? document.querySelector(s.slice(6)) : [...document.querySelectorAll(s)].pop(); e?.scrollIntoView({ block: 'end' }); })()`);
    await frame.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const r = await frame.eval(`(() => { const q = s => s.startsWith('first:') ? document.querySelector(s.slice(6)) : [...document.querySelectorAll(s)].pop(); const a = q(${JSON.stringify(from)}), b = q(${JSON.stringify(to)}); if (!a || !b) return null; const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); const l = Math.min(x.left, y.left), t = Math.min(x.top, y.top); return { x: l, y: t, w: Math.max(x.right, y.right) - l, h: Math.max(x.bottom, y.bottom) - t, iw: innerWidth, ih: innerHeight }; })()`);
    if (!r) { s.note(`no element to crop: ${from} … ${to}`); return null; }
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    const top = Math.max(0, f.y + r.y - pad);
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: top, width: r.w + 2 * pad, height: Math.min(r.h + 2 * pad, f.y + f.h - top) });
  };
  const RAW = /authenticat|OAuth|could not be refreshed|Not logged in|\b401\b|last error \[|usage limit reached/i;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    const fixture = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
    const env = { OVERSEER_CLAUDE_PATH: fixture, OVERSEER_CODEX_PATH: fixture, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    fs.mkdirSync(env.OVERSEER_TEST_SYSTEM_HOME, { recursive: true });
    s.launch(repo, env); const cdp = await s.connect();
    const dark = await cdp.evalWorkbench(`document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    if (!dark) await s.colorTheme(cdp, 'Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);

    // Three replayed accounts; the Mac's own logins (nothing recorded) are off.
    s.ctl('auto.mode.set', { enabled: false });
    const work = s.ctl('account_group.add', { name: 'Work' }).group.id;
    const ids = {}, homes = {};
    for (const [label, provider, recording, group] of [['Personal Claude', 'anthropic', 'personal-claude', 'personal'], ['Work Claude', 'anthropic', 'work-claude', work], ['Personal ChatGPT', 'openai', 'personal-chatgpt', 'personal']]) {
      const made = s.ctl('account.create', { provider, name: label, group_id: group }).account;
      const dir = path.join(made.home, provider === 'anthropic' ? 'claude' : 'codex');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'recorded-account.json'), JSON.stringify({ recording }));
      ids[label] = made.id; homes[label] = dir;
    }
    for (const id of ['system-claude', 'system-codex']) s.ctl('account.set_enabled', { id, enabled: false });
    const mode = (label, m) => fs.writeFileSync(path.join(homes[label], 'mode'), m);
    const continuity = on => s.ctl('settings.set', { values: { enabled: on } });
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    s.ctl('client.preferences.set', { manual: { account: ids['Personal Claude'], harness: 'claude', model: '' } });
    const session = () => s.ctl('overseer.session');
    const idle = () => until(session, x => x.run_id && !['queued', 'starting', 'running', 'waiting_for_connection'].includes(x.run_status), 60000, 300);

    // Overseer's first reply on Personal Claude: a conversation, and the account works.
    continuity(false);
    s.ctl('overseer.send', { text: 'Reply OK', surface: 'vscode', harness: 'claude' });
    await idle();

    // ---------- 1. Signed out, Continuity off.
    mode('Personal Claude', 'oauth-expired');
    const words = 'What is everyone doing?';
    s.ctl('overseer.send', { text: words, surface: 'vscode' });
    const failed = await idle();
    check("Overseer's turn failed on the signed-out account", failed.run_status === 'failed', failed.run_status);
    const owner = `#home-conv .home-msg.from-owner[data-id="${(failed.messages || []).filter(m => m.source === 'owner').pop().id}"]`;
    if (before) {
      await delay(17000);
      await crop(home, owner, '#home-conv > :last-child', 'before-signed-out-dark');
      const shown = await home.eval(`document.querySelector('#home-conv').innerText`);
      result.shown = shown.slice(-600);
      check('Before: the chat shows no reason (as on production)', !/signed out/.test(shown), result.shown);
    } else {
      await home.waitFor(`!!document.querySelector('.home-own-notice[data-kind="cannot_answer"] .notice-card')`, 20000).catch(() => {});
      const card = await home.eval(`(() => { const c = [...document.querySelectorAll('.home-own-notice[data-kind="cannot_answer"] .notice-card')].pop(); return c && { title: c.querySelector('.notice-title')?.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent), visible: c.getClientRects().length > 0 }; })()`);
      check("one Notice card names the account by its label and offers Sign in", card && card.visible && card.title === "Overseer couldn't answer: your Claude account Personal Claude is signed out." && card.buttons.join() === 'Sign in', card);
      const stage = await home.eval(`document.querySelector(${JSON.stringify(owner + ' .req-stage')})?.textContent || ''`);
      check("the owner's message says it was not answered, and offers Retry", /couldn't answer/.test(stage) && await home.eval(`!document.querySelector(${JSON.stringify(owner + ' .req-retry')}).hidden`), stage);
      const text = await home.eval(`document.querySelector('#home-conv').innerText`);
      check("nothing of the harness's own words is on screen", !RAW.test(text), text.slice(-800));
      await crop(home, owner, '.home-own-notice[data-kind="cannot_answer"]', 'after-signed-out-dark');
      // Sign in opens that account's own sign-in window (the Accounts view's flow).
      await home.eval(`[...document.querySelectorAll('.home-own-notice[data-kind="cannot_answer"] [data-notice-action^="sign_in:"]')].pop()?.click()`);
      const signIn = await cdp.webview(`/^sign-in-/.test(document.body.dataset.tool || '') && !!document.getElementById('sign-in-title')?.textContent`, 20000).catch(() => null);
      const signInTitle = signIn && await signIn.eval(`document.getElementById('sign-in-title').textContent`);
      check("Sign in opens Personal Claude's own sign-in", signInTitle === 'Sign in to Personal Claude · Claude Code', signInTitle);
      await signIn?.eval(`[...document.querySelectorAll('#sign-in-actions button')].find(b => b.textContent === 'Close')?.click()`).catch(() => {});
      await cdp.command('Terminal: Kill All Terminals').catch(() => {});
    }

    // ---------- 2. Continuity on, nothing available: why for each account.
    continuity(true);
    s.ctl('account.set_enabled', { id: ids['Work Claude'], enabled: false });
    s.ctl('settings.account.set', { id: ids['Personal ChatGPT'], allowed: false });
    s.ctl('overseer.send', { text: 'And now?', surface: 'vscode' });
    const none = await idle();
    const nOwner = `#home-conv .home-msg.from-owner[data-id="${(none.messages || []).filter(m => m.source === 'owner').pop().id}"]`;
    const noAccount = '.home-own-notice[data-kind="cannot_answer"]';
    if (!before) {
      await home.waitFor(`[...document.querySelectorAll('.home-own-notice[data-kind="cannot_answer"] .notice-title')].some(t => /no account is available/.test(t.textContent))`, 20000).catch(() => {});
      const card = await home.eval(`(() => { const c = [...document.querySelectorAll('.home-own-notice[data-kind="cannot_answer"] .notice-card')].pop(); return c && { title: c.querySelector('.notice-title')?.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent) }; })()`);
      check('no account available: said plainly, with why for each account', card && /^Overseer can't answer: no account is available\. /.test(card.title) && /Claude account Personal Claude is signed out/.test(card.title)
        && /Claude account Work Claude is turned off/.test(card.title) && /ChatGPT account Personal ChatGPT is turned off for Continuity and Auto/.test(card.title) && !/free/.test(card.title), card);
      check('Sign in for the signed-out account', card && card.buttons.join() === 'Sign in', card);
      const text = await home.eval(`document.querySelector('#home-conv').innerText`);
      check("still nothing of the harness's own words on screen", !RAW.test(text), text.slice(-800));
      await crop(home, nOwner, noAccount, 'after-no-account-dark');
    } else {
      await delay(17000);
      await crop(home, nOwner, '#home-conv > :last-child', 'before-no-account-dark');
    }

    // ---------- 3. Personal ChatGPT available again: Overseer moves its chat there and answers.
    s.ctl('settings.account.set', { id: ids['Personal ChatGPT'], allowed: true });
    const moveWords = 'What is the parser agent doing?';
    const firstRun = session().run_id;
    s.ctl('overseer.send', { text: moveWords, surface: 'vscode' });
    const moved = await until(session, x => x.run_id && x.run_id !== firstRun && x.run_status === 'completed', 60000, 300).catch(() => session());
    const mOwner = `#home-conv .home-msg.from-owner[data-id="${(moved.messages || []).filter(m => m.source === 'owner').pop().id}"]`;
    if (!before) {
      const on = s.ctl('state', { include_hidden: true }).runs.find(r => r.id === moved.run_id) || {};
      check('Overseer moved its chat to the ChatGPT account and answered there', moved.run_id !== firstRun && moved.run_status === 'completed' && on.profile_id === ids['Personal ChatGPT'], { run: moved.run_id, status: moved.run_status, profile: on.profile_id });
      await home.waitFor(`!!document.querySelector('.home-own-notice[data-kind="continuity"] .switch-card')`, 20000).catch(() => {});
      const sw = await home.eval(`(() => { const c = document.querySelector('.home-own-notice[data-kind="continuity"] .switch-card'); return c && { text: c.textContent, label: c.getAttribute('aria-label') }; })()`);
      check('the switch card agents get, with Overseer as the one who moved it', sw && sw.text === 'ContinuityOverseer moved its chat toPersonal · Personal ChatGPT' && /was Personal · Personal Claude\): your Claude account Personal Claude is signed out$/.test(sw.label), sw);
      const answered = await home.eval(`(() => { const o = document.querySelector(${JSON.stringify(mOwner)}); let n = o && o.nextElementSibling; while (n) { if (n.classList.contains('from-overseer')) return true; n = n.nextElementSibling; } return false; })()`);
      check("Overseer's answer from the new account follows in the chat", answered, answered);
      await crop(home, mOwner, '#home-conv > :last-child', 'after-moved-dark');
      // The same cards in Overseer Light.
      await s.colorTheme(cdp, 'Overseer Light', `/overseer-light|vs\\b(?!-dark)/.test(document.querySelector('.monaco-workbench').className)`);
      await home.waitFor(`!document.body.classList.contains('vscode-dark')`, 10000).catch(() => {});
      await crop(home, owner, `first:${owner} ~ .home-own-notice[data-kind="cannot_answer"]`, 'after-signed-out-light');
      await crop(home, nOwner, `first:${nOwner} ~ .home-own-notice[data-kind="cannot_answer"]`, 'after-no-account-light');
      await crop(home, mOwner, '#home-conv > :last-child', 'after-moved-light');
      await s.colorTheme(cdp, 'Overseer Dark', `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`).catch(() => {});
    } else {
      await delay(17000);
      await crop(home, mOwner, '#home-conv > :last-child', 'before-moved-dark');
    }
    await s.screenshot('window');
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
