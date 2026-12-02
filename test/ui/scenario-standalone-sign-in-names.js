// A harness's existing sign-in on this computer is named by its own account (no hard-coded "Mac's default login"), in the packaged standalone app. SYNTHETIC: this computer's
// Claude Code sign-in is the recorded Personal Claude account (fixtures/recorded-accounts, played by
// fixtures/fake-harness/recorded-account.js), and its Codex sign-in is empty (not signed in). No
// real login, harness or model: zero paid turns.
// Checked, each in Overseer Dark and Overseer Light: the Accounts tree names the Claude sign-in by
// its label, its shortened email "per…@example.invalid" by default, and the Codex one by its first
// label, "ChatGPT", with "Not signed in" in its email's place (every account has
// a label), each with "This computer's sign-in" in its tooltip; an agent on it shows that name in its chat header (and the
// tooltip says whose sign-in it is); its switcher and the usage-limit card name it the same way.
// Nothing anywhere says "Mac's default login". Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot, ACCOUNT_ROWS } = require('./harness');

(async () => {
  const s = new Session('standalone-sign-in-names'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const replay = path.join(repoRoot, 'fixtures/fake-harness/recorded-account.js');
  const sys = path.join(s.root, 'desktop-home');
  // This computer's Claude Code sign-in: the recorded Personal Claude account. Codex: none.
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true }); fs.mkdirSync(path.join(sys, '.codex'), { recursive: true });
  fs.writeFileSync(path.join(sys, '.claude', 'recorded-account.json'), JSON.stringify({ recording: 'personal-claude' }));
  const env = { OVERSEER_CODEX_PATH: replay, OVERSEER_CLAUDE_PATH: replay, OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
    OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  const NAME = 'per…@example.invalid';
  const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'names'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const h = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await h.waitFor('window.__overseer.state().loaded === true', 30000);
    // Read both sign-ins, as the Accounts view does.
    for (const id of ['system-claude', 'system-codex']) { try { s.ctl('profile.status', { id }); } catch {} }
    await cdp.host.begin('overseer.refreshAccounts', []).catch(() => {});
    const both = (dark, light) => async (label, view) => {
      await s.screenshot(`${label}-dark`);
      await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      if (view) await view.waitFor(bright, 20000, 'drawn in Overseer Light');
      else await cdp.waitFor(bright.replace('document.body', "document.querySelector('.part.sidebar')"), 20000, 'the side bar drawn in Overseer Light');
      await cdp.renderedInput();
      if (light) await light();
      await s.screenshot(`${label}-light`);
      await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      if (view) await view.waitFor(`!${bright}`, 20000, 'drawn in Overseer Dark');
      else await cdp.waitFor(`!${bright.replace('document.body', "document.querySelector('.part.sidebar')")}`, 20000, 'the side bar drawn in Overseer Dark');
      await cdp.renderedInput();
      if (dark) await dark();
    };

    // ---------- The daemon's labels: the email once read, else the provider's name; whose sign-in it is in `tip`.
    s.ctl('profile.status', { id: 'system-claude' });
    const profiles = await until(() => s.ctl('state').profiles, ps => ps.find(p => p.id === 'system-claude')?.account?.name === NAME, 20000, 250).catch(() => s.ctl('state').profiles);
    const claude = profiles.find(p => p.id === 'system-claude'), codex = profiles.find(p => p.id === 'system-codex');
    check("the daemon labels this computer's Claude Code sign-in by its account, and its Codex one \"ChatGPT\"",
      claude?.account?.name === NAME && claude?.account?.label === `Claude Pro · ${NAME}` && claude?.account?.tip === "This computer's sign-in" && codex?.account?.label === 'ChatGPT',
      { claude: claude?.account, codex: codex?.account });

    // ---------- The Accounts tree.
    const av = await s.accountsView(30000);
    const rows = await until(() => av.eval(ACCOUNT_ROWS), r => r.some(x => x.label === NAME) && r.some(x => x.label === 'ChatGPT' && x.level > 1), 30000, 300).catch(() => av.eval(ACCOUNT_ROWS));
    const tips = await av.eval(`[...document.querySelectorAll('#accounts .atree-row')].filter(r => r.dataset.row?.startsWith('profile:system-') && ['${NAME}', 'ChatGPT'].includes(r.querySelector('.atree-label')?.textContent.trim())).map(r => ({ label: r.querySelector('.atree-label').textContent.trim(), title: r.title || r.querySelector('.atree-label').title || '' }))`);
    check('the Accounts tree names the sign-ins by their labels ("per…@example.invalid", "ChatGPT")', rows.some(x => x.label === NAME) && rows.some(x => x.label === 'ChatGPT' && x.level > 1), rows.map(x => [x.label, x.description]));
    check('their tooltip says "This computer\'s sign-in"', tips.length >= 2 && tips.every(t => /This computer's sign-in/.test(t.title)), tips);
    check('the tree never says "Mac\'s default login"', !rows.some(x => /default login/.test(`${x.label} ${x.description}`)));
    await both()('accounts-tree');

    // ---------- An agent on it: the chat header names the account; the tooltip says whose it is.
    const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'say OK', title: 'Name the sign-in', workspace_mode: 'current' });
    await until(() => s.ctl('state').runs.find(r => r.id === t.run.id), r => r && !['queued', 'starting', 'running'].includes(r.status), 60000, 300);
    await s.selectRun(t.run.id);
    const view = await s.agentView(t.run.id, { view: 'chat', ms: 45000 });
    const head = await until(() => view.eval(`(() => { const a = document.getElementById('agent-account'); return a && a.textContent ? { text: a.textContent, title: a.title } : null; })()`), x => !!x && x.text.includes(NAME), 30000, 300).catch(() => null);
    check('the chat header names the account it runs on by its email, and its tooltip says "This computer\'s sign-in"', !!head && /per…@example\.invalid/.test(head.text) && !/default login/.test(head.text) && /This computer's sign-in/.test(head.title), head);
    await both()('chat-header', view);

    // ---------- Its switcher.
    const openSwitcher = async () => { await view.eval(`window.OverseerAccountTree?.close(); document.getElementById('agent-groups').click()`); await view.waitFor(`!!document.querySelector('.atree-popup')`, 10000); };
    await openSwitcher();
    const listed = await view.eval(`[...document.querySelectorAll('.atree-popup .atree-row')].map(r => ({ label: r.querySelector('.atree-label').textContent, title: r.title }))`);
    check('the switcher names it the same way, never "Mac\'s default login"', listed.some(r => r.label === NAME) && !listed.some(r => /default login/.test(r.label)), listed);
    await both(openSwitcher, openSwitcher)('switcher', view);
    await view.eval(`window.OverseerAccountTree.close()`);

    // ---------- The usage-limit card names it too ("per…@example.invalid reached its usage limit").
    fs.writeFileSync(path.join(sys, '.claude', 'mode'), 'limit');
    s.ctl('run.follow_up', { run_id: t.run.id, prompt: 'Reply OK again' });
    await until(() => s.ctl('state').runs.find(r => r.id === t.run.id), r => r && ['waiting_for_connection', 'failed'].includes(r.status), 60000, 300).catch(() => null);
    const card = await until(() => view.eval(`(() => { const c = [...document.querySelectorAll('.limit-card')].pop(); return c ? { head: c.querySelector('.error-head')?.textContent, text: c.querySelector('.text')?.textContent } : null; })()`), x => !!x && /per…@example\.invalid/.test(x.text || ''), 30000, 300).catch(() => null);
    check('the limit card names the account by its email', !!card && /^per…@example\.invalid reached its usage limit/.test(card.text), card);
    await both()('limit-card', view);
    for (const r of s.ctl('state').runs.filter(r => r.task_id === t.task.id)) { try { s.ctl('run.interrupt', { run_id: r.id }); } catch {} }
    const page = await view.eval(`document.body.textContent`);
    check('nothing in the chat says "Mac\'s default login"', !/default login/.test(page));
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok) || !result.checks.length;
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
