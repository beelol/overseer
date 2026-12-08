// Each account's usage limits as small chips on a second line under its name (AC-62), in the
// packaged standalone app. SYNTHETIC Codex and Claude Code replay recorded accounts
// (fixtures/fake-harness/recorded-account.js); the usage is what those recordings carry:
//   - Claude Code 2.1.311's rate_limit_event, recorded live: a Pro account's five_hour and seven_day
//     windows (personal-claude/claude/turn-1.jsonl line 3) and a Max account's seven_day only
//     (work-claude/claude/turn-1.jsonl);
//   - Codex's account/rateLimits/updated before its usage-limit error (personal-chatgpt/codex/
//     limit.app-server.jsonl line 1, the pinned app server's shape read from its source);
//   - an account whose harness has reported nothing yet: "Usage not reported".
// The chips match the daemon's account.usage (the harness's numbers), the one at its limit is in
// the waiting colour, and the first line keeps its label, plan chip and email. Pictures of the
// Accounts side bar in Overseer Dark and Overseer Light. No real login, harness or model: zero paid
// turns. Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('standalone-account-usage'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const replay = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
  const sys = path.join(s.root, 'desktop-home');
  fs.mkdirSync(sys, { recursive: true });
  const env = { OVERSEER_CODEX_PATH: replay, OVERSEER_CLAUDE_PATH: replay, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
    OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  const runOf = id => s.ctl('state').runs.find(r => r.id === id);
  const busy = r => !r || ['queued', 'starting', 'running'].includes(r.status);
  const bright = `(() => { const m = getComputedStyle(document.querySelector('.part.sidebar')).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'account-usage'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const h = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await h.waitFor('window.__overseer.state().loaded === true', 30000);
    // Only the recorded accounts: this computer's sign-ins are off, and Continuity is off, so a
    // usage-limit answer stays on its account.
    for (const id of ['system-claude', 'system-codex']) s.ctl('account.set_enabled', { id, enabled: false });
    s.ctl('settings.set', { values: { enabled: false } });
    const make = (provider, name, recording) => {
      const a = s.ctl('account.create', { provider, name }).account;
      const home = path.join(a.home, provider === 'anthropic' ? 'claude' : 'codex'); fs.mkdirSync(home, { recursive: true });
      fs.writeFileSync(path.join(home, 'recorded-account.json'), JSON.stringify({ recording }));
      return { ...a, folder: home };
    };
    const pro = make('anthropic', 'Personal Claude', 'personal-claude');
    const max = make('anthropic', 'Work Claude', 'work-claude');
    const codex = make('openai', 'Personal ChatGPT', 'personal-chatgpt');
    const quiet = make('openai', 'Work ChatGPT', 'work-chatgpt');
    fs.writeFileSync(path.join(codex.folder, 'mode'), 'limit');
    const turn = async (a, harness) => {
      const t = s.ctl('task.create', { repo, harness, profile_id: a.id, prompt: 'say OK', title: `${a.name} turn`, workspace_mode: 'current' });
      return until(() => runOf(t.run.id), r => !busy(r), 60000, 200);
    };
    const ran = { pro: await turn(pro, 'claude'), max: await turn(max, 'claude'), codex: await turn(codex, 'codex') };
    s.note('turns', Object.fromEntries(Object.entries(ran).map(([k, r]) => [k, r && r.status])));

    // What the daemon has from each harness: account.usage, only the reported windows.
    const usage = id => s.ctl('account.usage', { id });
    const shares = u => (u.windows || []).map(w => `${w.label} ${Math.round(w.used * 100)}%`).sort();
    const u = { pro: usage(pro.id), max: usage(max.id), codex: usage(codex.id), quiet: usage(quiet.id) };
    s.note('account.usage', u);
    check('account.usage is what each harness reported: Claude Code 5 hours 2% and week 6%, week 39%; Codex 5 hours 100% and week 41%; nothing for the quiet account',
      shares(u.pro).join() === '5 hours 2%,week 6%' && shares(u.max).join() === 'week 39%' && shares(u.codex).join() === '5 hours 100%,week 41%' && u.codex.source === 'Codex app server' && u.quiet.reported === false,
      Object.fromEntries(Object.entries(u).map(([k, v]) => [k, { reported: v.reported, source: v.source, shares: shares(v) }])));

    // The Accounts side bar: the chips under each name.
    await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    await s.openOverseerView();
    const av = await s.accountsView(30000);
    const rows = () => av.eval(`[...document.querySelectorAll('#accounts .atree-row.atree-account')].filter(r => r.offsetParent).map(r => {
      const first = r.querySelector('.atree-main > .atree-line'), chips = [...r.querySelectorAll('.usage-chips > *')];
      const chipBox = chips.map(c => c.getBoundingClientRect()), lineBox = first && first.getBoundingClientRect();
      return { label: r.querySelector('.atree-label')?.textContent, plan: first?.querySelector('.plan-tag')?.textContent || null, email: !!first?.querySelector('.account-email'),
        chips: chips.map(c => c.textContent), near: chips.filter(c => c.hasAttribute('data-near')).map(c => c.textContent),
        nearColor: chips.filter(c => c.hasAttribute('data-near')).map(c => getComputedStyle(c).color), plainColor: chips.filter(c => !c.hasAttribute('data-near')).map(c => getComputedStyle(c).color),
        below: !!lineBox && chipBox.every(b => b.top >= lineBox.bottom - 1), whole: chips.every(c => c.scrollWidth <= c.clientWidth + 1 && c.getBoundingClientRect().right <= r.getBoundingClientRect().right + 1),
        aria: r.getAttribute('aria-label'), text: r.textContent };
    })`);
    const want = ['Personal Claude', 'Work Claude', 'Personal ChatGPT', 'Work ChatGPT'];
    const drawn = await until(rows, list => want.every(l => list.some(r => r.label === l && r.chips.length)) && list.some(r => r.label === 'Personal ChatGPT' && r.chips.length === 2), 30000, 300).catch(rows);
    const by = l => drawn.find(r => r.label === l) || { chips: [], near: [] };
    s.note('rows', drawn);
    check('each account shows exactly the windows its harness reported, as account.usage gives them',
      by('Personal Claude').chips.slice().sort().join() === shares(u.pro).join() && by('Work Claude').chips.join() === shares(u.max).join() && by('Personal ChatGPT').chips.slice().sort().join() === shares(u.codex).join(),
      drawn.map(r => [r.label, r.chips]));
    check('an account whose harness has reported nothing says "Usage not reported"', by('Work ChatGPT').chips.join() === 'Usage not reported', by('Work ChatGPT').chips);
    const waiting = await av.eval(`(() => { const t = document.createElement('span'); t.style.color = 'var(--ov-waiting)'; document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return c; })()`);
    check('the window at its limit (Codex 5 hours 100%) is the one chip in the waiting colour', drawn.flatMap(r => r.near).join() === '5 hours 100%' && by('Personal ChatGPT').nearColor[0] === waiting && drawn.every(r => r.plainColor.every(c => c !== waiting)), { waiting, rows: drawn.map(r => [r.label, r.near, r.nearColor, r.plainColor]) });
    check('the chips sit on their own line under the name; the first line keeps the label, plan chip and email', want.every(l => by(l).below && by(l).plan && by(l).email), drawn.map(r => [r.label, r.below, r.plan, r.email]));
    check('every chip shows in full, and the row says its usage to a screen reader', want.every(l => by(l).whole) && /5 hours 100% used, week 41% used/.test(by('Personal ChatGPT').aria), drawn.map(r => [r.label, r.whole, r.aria]));
    check('no separator dots and no "free" in any account row', drawn.every(r => !/ · |\bfree\b/i.test(r.text)), drawn.map(r => r.text));

    // Pictures: the Accounts side bar, Overseer Dark then Overseer Light.
    const away = async () => {
      const at = await cdp.evalWorkbench(`(() => { const e = document.querySelector('.part.editor') || document.body; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height * 0.75) }; })()`);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' }, cdp.workbench);
      await av.eval(`document.activeElement && document.activeElement.blur && document.activeElement.blur()`).catch(() => {});
      await delay(500);
    };
    const sidebar = () => cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.sidebar').getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })()`);
    await away();
    await s.screenshot('accounts-usage-dark', await sidebar());
    await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await cdp.waitFor(bright, 20000, 'the side bar drawn in Overseer Light');
    const light = await until(rows, list => list.some(r => r.label === 'Personal ChatGPT' && r.near.length === 1), 20000, 300).catch(rows);
    const lightWaiting = await av.eval(`(() => { const t = document.createElement('span'); t.style.color = 'var(--ov-waiting)'; document.body.append(t); const c = getComputedStyle(t).color; t.remove(); return c; })()`);
    check('in Overseer Light the chips are the same and the near-limit one takes that theme\'s waiting colour',
      want.every(l => (light.find(r => r.label === l) || {}).chips?.join() === by(l).chips.join()) && light.find(r => r.label === 'Personal ChatGPT')?.nearColor[0] === lightWaiting && lightWaiting !== waiting, { lightWaiting, rows: light.map(r => [r.label, r.chips, r.nearColor]) });
    await away();
    await s.screenshot('accounts-usage-light', await sidebar());
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
  } catch (error) {
    check('no error', false, String(error && error.stack || error));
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
