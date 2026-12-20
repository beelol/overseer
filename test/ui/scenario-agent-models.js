// Packaged-UI scenario for STANDALONE-AC-13 (fixtures only, no paid turns): accounts and models.
// Three SYNTHETIC Claude Code accounts, each reporting its own model list to the fixture's
// discovery (fixture-models.json in its own config folder). The New Agent composer shows the
// selected account's actual model names and the Default option; a start launches the harness with
// exactly that account and model (the echo fixture reports its argv); the choice becomes the shared
// default, also when another client makes it; removing the default's account falls back to a
// permitted account on the same harness with the Default model and leaves exclusions unchanged; with
// no permitted fallback the default is explicitly empty, nothing starts, and an explicit pick
// recovers it; an explicit empty default and a chosen model both survive a daemon and window
// restart. Overseer's own turns use the model of its chosen account. Captures the account/model
// controls in Overseer Dark, Overseer Light and the bold Overseer theme (STANDALONE-AC-16).
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory'];
const THEMES = ['Overseer Dark', 'Overseer Light', 'Overseer'];
const STATUS = `[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`;
// This computer's Claude Code sign-in (owner@example.test) is named by its shortened email.
const SYS = 'own…@example.test';
const Q = sel => `document.querySelector('.view-composer:not([hidden]) ${sel}')`;

(async () => {
  const s = new Session('agent-models');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const systemHome = path.join(s.root, 'system-home');
  const prefs = () => s.ctl('client.preferences.get');
  const runs = () => s.ctl('state', { include_hidden: true }).runs;
  const runOf = id => runs().find(r => r.id === id);
  const excluded = () => (s.ctl('settings.get').settings.excludedProfiles || []).slice().sort();
  const models = (dir, list) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'fixture-models.json'), JSON.stringify(list)); };
  const claudeAccount = (name, email, list) => {
    const account = s.ctl('account.create', { provider: 'anthropic', name }).account;
    const dir = path.join(account.home, 'claude');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'fixture-account.json'), JSON.stringify({ email, plan: 'pro' }));
    models(dir, list);
    return account;
  };
  // What the harness was really started with: the echo fixture's argv, from the run's own output.
  const argvOf = id => {
    const raw = s.ctl('run.raw_output', { run_id: id, max_bytes: 1024 * 1024 }).lines || [];
    let argv = null;
    for (const rec of raw) for (const line of String(rec.d || '').split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      for (const c of (m.type === 'assistant' && m.message?.content) || []) if (c.type === 'text' && c.text.startsWith('ECHO ')) argv = JSON.parse(c.text.slice(5)).argv;
    }
    return argv;
  };
  // Every file of a login folder with its bytes' digest: Overseer never copies or changes a login.
  const loginFiles = dir => { const out = {}; const walk = rel => { for (const n of fs.readdirSync(path.join(dir, rel))) { const r = path.join(rel, n), abs = path.join(dir, r);
    if (fs.lstatSync(abs).isDirectory()) walk(r); else out[r] = require('crypto').createHash('sha256').update(fs.readFileSync(abs)).digest('hex'); } }; walk(''); return out; };
  const modelArg = argv => { const at = (argv || []).indexOf('--model'); return at < 0 ? null : argv[at + 1]; };
  const settle = async id => { try { s.ctl('run.interrupt', { run_id: id }); } catch {} return until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 15000, 150); };
  const finished = id => until(() => runOf(id), r => r && !ACTIVE.includes(r.status) && argvOf(id), 30000, 200);
  const identity = r => r && { id: r.id, profile: r.profile_id, harness: r.harness, model: r.model, status: r.status, argv: argvOf(r.id) };

  let repo, env, cdp, view, personal, work;
  const settingsFile = () => path.join(s.profile, 'User/settings.json');
  const setTheme = async theme => {
    const cur = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); cur['workbench.colorTheme'] = theme;
    fs.writeFileSync(settingsFile(), JSON.stringify(cur, null, 2));
    const light = theme === 'Overseer Light';
    await cdp.waitFor(`document.querySelector('.monaco-workbench')?.classList.contains(${JSON.stringify(light ? 'vs' : 'vs-dark')})`, 15000, 'theme ' + theme);
    await delay(1200);
  };
  const composer = async () => {
    // As the owner does: Overseer: New Agent (the palette in the standalone app). A palette that
    // does not offer it fails the scenario (new-agent-palette covers the palette in both hosts).
    await cdp.command('Overseer: New Agent');
    await delay(800);
    view = await s.editorView(`document.body.dataset.mode === 'composer' && !!${Q('#task')}`);
    await view.waitFor(`!${Q('[data-chip="repo"]')}.textContent.includes('Loading')`, 20000);
    return view;
  };
  const closeMenu = () => view.eval(`window.OverseerUI.closeMenu()`);
  // The Claude Code group of the agent picker, opened the way the owner does: the agent chip, then the harness.
  const openClaude = async () => {
    await closeMenu();
    await view.eval(`${Q('[data-chip="target"]')}.click()`);
    await view.waitFor(`!!document.querySelector('.menu-group[aria-label="Claude Code"]')`, 10000);
    await view.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    await view.waitFor(`document.querySelector('.menu-group[aria-label="Claude Code"]')?.checkVisibility()`, 10000);
  };
  const claudeItems = () => view.eval(`(() => { let head = ''; return [...document.querySelector('.menu-group[aria-label="Claude Code"]').querySelectorAll('.menu-head, .menu-item')].flatMap(e => {
    if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
    return [{ head, label: e.querySelector('.menu-label')?.textContent || '', hint: e.querySelector('.menu-hint')?.textContent || '', checked: e.getAttribute('aria-checked') === 'true', disabled: !!e.disabled }]; }); })()`);
  const clickClaude = async (head, label) => {
    const ok = await view.eval(`(() => { let h = ''; for (const e of document.querySelector('.menu-group[aria-label="Claude Code"]').querySelectorAll('.menu-head, .menu-item')) {
      if (e.classList.contains('menu-head')) { h = e.textContent; continue; }
      if (h.startsWith(${JSON.stringify(head)}) && e.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)} && !e.disabled) { e.click(); return true; } } return false; })()`);
    if (!ok) throw Error(`no ${head} item ${label} under Claude Code`);
    await delay(300);
  };
  // Choose an account and then one of its models, both from the picker.
  const choose = async (account, model) => {
    await openClaude(); await clickClaude('Accounts', account);
    await openClaude(); await clickClaude('Models', model);
    await closeMenu();
  };
  const chip = () => view.eval(`(() => { const c = ${Q('[data-chip="target"]')}, r = ${Q('#composer-account')}, st = ${Q('#start')}, n = ${Q('.composer-note')};
    const l = c.querySelector('.chip-label');
    return { target: l.textContent.replace(/\\s+/g, ' ').trim(), rendered: c.innerText.replace(/\\s+/g, ' ').trim(), whole: l.scrollWidth <= l.clientWidth + 1 && l.scrollHeight <= l.clientHeight + 1, title: c.title, runsOn: r && !r.hidden ? r.textContent : '', startDisabled: st.disabled, note: n ? n.innerText.trim() : '' }; })()`);
  const start = async prompt => {
    await view.eval(`(() => { const t = ${Q('#task')}; t.value = ${JSON.stringify(prompt)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await view.waitFor(`!${Q('#start')}.disabled`, 10000);
    await view.eval(`${Q('#start')}.click()`);
    const run = await until(() => runs().find(r => r.title === prompt), Boolean, 20000, 200);
    return run && finished(run.id);
  };
  const restart = async label => {
    await s.quit(); await s.stopDaemonAndWait(); await delay(500);
    s.launch(repo, env);
    cdp = await s.connect();
    await cdp.waitFor(STATUS, 60000, 'status bar after ' + label);
    await cdp.command('Overseer: Refresh Account Status');
  };

  try {
    repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    fs.mkdirSync(path.join(systemHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
    models(path.join(systemHome, '.claude'), [
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-fixture-default-1' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-1' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-fixture-sonnet-1' }]);
    const systemLogin = loginFiles(path.join(systemHome, '.claude'));
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'echo');
    env = { OVERSEER_TEST_SYSTEM_HOME: systemHome,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, CLAUDE_FIXTURE_OVERSEER_MODE_FILE: mode,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE' };
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.chat.harness': 'claude', 'overseer.home.sendTo': 'agent', 'overseer.agent.openIn': 'audit' });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await cdp.waitFor(STATUS, 60000, 'status bar');
    // The composer is open before the other accounts are added, as when the owner adds one mid-session.
    await cdp.command('Overseer: Refresh Account Status');
    await composer();

    personal = claudeAccount('Personal', 'ana@personal.example', [
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-personal-default-2' },
      { value: 'opus', displayName: 'Opus', resolvedModel: 'claude-fixture-opus-2' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-2' }]);
    work = claudeAccount('Work', 'sam@work.example', [
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-work-default-3' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-3' }]);
    await cdp.command('Overseer: Refresh Account Status');
    await until(() => s.ctl('state').profiles, ps => [personal.id, work.id, 'system-claude'].every(id => /@/.test(ps.find(p => p.id === id)?.account?.label || '')), 20000, 250);

    // 1. The picker lists each added account and the selected account's actual model names, with Default first.
    await view.waitFor(`/Claude Code/.test(${Q('[data-chip="target"]')}.innerText)`, 20000).catch(() => {});
    await choose(SYS, 'Default model');
    await openClaude();
    // Model discovery is per account and asynchronous: wait for the catalog of the selected account.
    await view.waitFor(`[...document.querySelectorAll('.menu-group[aria-label="Claude Code"] .menu-label')].some(l => l.textContent === 'Sonnet')`, 20000).catch(() => {});
    const sysMenu = await claudeItems();
    const accountsShown = sysMenu.filter(i => i.head.startsWith('Accounts')).map(i => i.label);
    const modelsShown = sysMenu.filter(i => i.head.startsWith('Models')).map(i => ({ label: i.label, hint: i.hint, checked: i.checked }));
    check('the picker shows every added Claude account', [SYS, 'Personal', 'Work'].every(n => accountsShown.includes(n)), accountsShown);
    check('the picker shows the account\'s actual harness model names, with Default first and its real resolved model',
      modelsShown[0]?.label === 'Default model' && modelsShown[0].hint === 'claude-fixture-default-1' && modelsShown[0].checked
      && modelsShown.some(m => m.label === 'Haiku' && /claude-fixture-haiku-1/.test(m.hint)) && modelsShown.some(m => m.label === 'Sonnet' && /claude-fixture-sonnet-1/.test(m.hint))
      && !modelsShown.some(m => /^Opus/.test(m.label)), modelsShown);
    for (const theme of THEMES) {
      await setTheme(theme); await openClaude();
      // A settled menu (its opening fade finished), scrolled so the model list is in view.
      await view.eval(`[...document.querySelectorAll('.menu-group[aria-label="Claude Code"] .menu-item')].pop()?.scrollIntoView({ block: 'end' })`);
      await view.waitFor(`document.getAnimations().every(a => a.playState !== 'running') && [...document.querySelectorAll('.menu')].every(m => getComputedStyle(m).opacity === '1')`, 5000).catch(() => {});
      await delay(400);
      await s.screenshot('composer-models-' + theme.toLowerCase().replace(/ /g, '-'));
    }
    await setTheme('Overseer Dark');
    await openClaude(); await clickClaude('Accounts', 'Personal'); await openClaude();
    await view.waitFor(`[...document.querySelectorAll('.menu-group[aria-label="Claude Code"] .menu-label')].some(l => l.textContent === 'Opus')`, 20000).catch(() => {});
    const ownModels = (await claudeItems()).filter(i => i.head.startsWith('Models')).map(i => ({ label: i.label, hint: i.hint }));
    check('an account added while the composer is open shows its own model list, without reopening',
      ownModels[0]?.label === 'Default model' && ownModels[0].hint === 'claude-personal-default-2' && ownModels.some(m => m.label === 'Opus') && !ownModels.some(m => m.label === 'Sonnet'), ownModels);
    await closeMenu();

    // 2. The Default option starts the harness with no model, on exactly the chosen account.
    await choose(SYS, 'Default model');
    const shownDefault = await chip();
    check('the agent choice names the harness\'s own default on this computer\'s sign-in, in full', shownDefault.target === 'Claude Code · Default (recommended)' && shownDefault.whole && shownDefault.runsOn.includes(SYS), shownDefault);
    const r1 = await start('Model check one: harness default');
    check('a Default start runs on the chosen account with no model argument', r1?.profile_id === 'system-claude' && !r1.model && modelArg(argvOf(r1.id)) === null && Array.isArray(argvOf(r1.id)), identity(r1));
    const d1 = await until(prefs, v => v.agent_manual?.account === 'system-claude', 10000, 100);
    check('the start makes it the shared default: account, harness and the empty model', JSON.stringify(d1.agent_manual) === JSON.stringify({ account: 'system-claude', harness: 'claude', model: '' }), d1.agent_manual);

    // 3. A named account with one of its own models.
    await composer();
    await choose('Personal', 'Opus');
    const shownOpus = await chip();
    await s.screenshot('composer-personal-opus');
    check('the agent choice reads Claude Code · Opus on Personal, in full', shownOpus.target === 'Claude Code · Opus' && shownOpus.whole && /Personal/.test(shownOpus.runsOn), shownOpus);
    const r2 = await start('Model check two: Personal on Opus');
    check('the next agent runs on Personal with --model opus', r2?.profile_id === personal.id && r2.model === 'opus' && modelArg(argvOf(r2.id)) === 'opus', identity(r2));
    const d2 = await until(prefs, v => v.agent_manual?.account === personal.id, 10000, 100);
    check('the shared default is now Personal on Opus', JSON.stringify(d2.agent_manual) === JSON.stringify({ account: personal.id, harness: 'claude', model: 'opus' }), d2.agent_manual);

    // 4. Another client changes the default; this client follows it without re-picking and starts there.
    await composer();
    s.ctl('client.preferences.set', { agent_manual: { account: 'system-claude', harness: 'claude', model: 'haiku' } });
    await view.waitFor(`${Q('[data-chip="target"] .chip-label')}.textContent.replace(/\\s+/g, ' ').trim() === 'Claude Code · Haiku'`, 15000).catch(() => {});
    const shownPeer = await chip();
    check('a default changed by another client shows here without re-picking', shownPeer.target === 'Claude Code · Haiku' && shownPeer.runsOn.includes(SYS), shownPeer);
    const r3 = await start('Model check three: the other client default');
    check('the next agent uses the other client\'s account and model', r3?.profile_id === 'system-claude' && r3.model === 'haiku' && modelArg(argvOf(r3.id)) === 'haiku', identity(r3));

    // 5. Overseer's own turns use the model chosen with its account; the empty model is the harness default.
    s.ctl('client.preferences.set', { manual: { account: 'system-claude', harness: 'claude', model: 'haiku' } });
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude', model: 'haiku' });
    const o1 = await until(() => { const id = s.ctl('overseer.session').run_id; return id && runOf(id); }, r => r && !ACTIVE.includes(r.status) && argvOf(r.id), 30000, 250);
    check('Overseer\'s turn runs on its chosen account with --model haiku', o1?.profile_id === 'system-claude' && modelArg(argvOf(o1.id)) === 'haiku', identity(o1));
    s.ctl('client.preferences.set', { manual: { account: 'system-claude', harness: 'claude', model: '' } });
    const turnsBefore = s.ctl('run.turns', { run_id: o1.id }).length;
    s.ctl('overseer.send', { text: 'And now?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
    const o2 = await until(() => { const id = s.ctl('overseer.session').run_id; const r = id && runOf(id); return r && s.ctl('run.turns', { run_id: id }).length > (id === o1.id ? turnsBefore : 0) ? r : undefined; },
      r => r && !ACTIVE.includes(r.status), 30000, 250);
    await delay(500);
    check('Overseer\'s next turn after choosing the Default model passes no model', !!o2 && modelArg(argvOf(o2.id)) === null && Array.isArray(argvOf(o2.id)), identity(o2));
    if (o2) await settle(o2.id);

    // 6. Removing the default's account: same-harness permitted fallback with the Default model; exclusions unchanged.
    s.ctl('client.preferences.set', { agent_manual: { account: personal.id, harness: 'claude', model: 'opus' } });
    s.ctl('settings.set', { values: { excludedProfiles: ['system-claude'] } });
    const exclusions = excluded();
    s.ctl('account.remove', { id: personal.id });
    await cdp.command('Overseer: Refresh Account Status');
    const fb = await until(prefs, v => v.agent_manual?.account === work.id, 10000, 100);
    check('removing the default\'s account falls back to the permitted Claude account with the Default model, not the excluded one',
      JSON.stringify(fb.agent_manual) === JSON.stringify({ account: work.id, harness: 'claude', model: '' }), fb.agent_manual);
    check('removal leaves the exclusions as they were', JSON.stringify(excluded()) === JSON.stringify(exclusions), { before: exclusions, after: excluded() });
    check('removal keeps Overseer\'s own choice', prefs().manual?.account === 'system-claude', prefs().manual);
    check('the run that used the removed account keeps its account and model', runOf(r2.id)?.profile_id === personal.id && runOf(r2.id)?.model === 'opus', identity(runOf(r2.id)));
    await composer();
    await view.waitFor(`${Q('[data-chip="target"] .chip-label')}.textContent.replace(/\\s+/g, ' ').trim() === 'Claude Code · Default (recommended)' && /Work/.test(${Q('#composer-account')}?.textContent || '')`, 15000).catch(() => {});
    const shownFb = await chip();
    check('the composer shows the fallback', shownFb.target === 'Claude Code · Default (recommended)' && /Work/.test(shownFb.runsOn), shownFb);
    const r4 = await start('Model check four: after removal');
    check('the next agent after removal runs on the fallback with no model argument', r4?.profile_id === work.id && !r4.model && modelArg(argvOf(r4.id)) === null && Array.isArray(argvOf(r4.id)), identity(r4));

    // 7. No permitted fallback: an explicit empty default; nothing starts until the owner picks.
    s.ctl('account.remove', { id: work.id });
    await cdp.command('Overseer: Refresh Account Status');
    const empty = await until(prefs, v => v.agent_manual === null, 10000, 100);
    check('with no permitted fallback the default is explicitly empty, never an excluded account or another harness', empty.agent_manual === null, empty.agent_manual);
    check('the exclusions are still unchanged', JSON.stringify(excluded()) === JSON.stringify(exclusions), excluded());
    await composer();
    await view.eval(`(() => { const t = ${Q('#task')}; t.value = 'Model check: must not start'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await delay(800);
    const shownEmpty = await chip();
    const count = runs().length;
    await view.eval(`${Q('#start')}.click()`);
    await view.eval(`${Q('#task')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await delay(1500);
    check('the empty default asks for an agent and starts nothing', shownEmpty.startDisabled && /Choose an agent/.test(shownEmpty.note) && runs().length === count && prefs().agent_manual === null, { shown: shownEmpty, runs: runs().length, before: count });
    await s.screenshot('agent-empty-default');
    await cdp.command('Overseer: Refresh Account Status'); await composer(); await delay(1000);
    check('a refresh and reopening the composer do not fill the empty default', prefs().agent_manual === null && runs().length === count, prefs().agent_manual);
    await choose(SYS, 'Sonnet');
    await delay(800);
    check('an explicit pick recovers the choice and launches nothing by itself', runs().length === count && /Claude Code · Sonnet/.test((await chip()).target), { runs: runs().length, before: count, chip: await chip() });
    const r5 = await start('Model check five: recovered');
    check('the recovered choice starts on the picked account and model and becomes the default', r5?.profile_id === 'system-claude' && r5.model === 'sonnet' && modelArg(argvOf(r5.id)) === 'sonnet'
      && (await until(prefs, v => v.agent_manual?.model === 'sonnet', 10000, 100)).agent_manual?.account === 'system-claude', identity(r5));

    // 8. Persistence: an explicit empty default from another client, then a chosen model, each across a restart.
    s.ctl('client.preferences.set', { agent_manual: null });
    await restart('restart 1');
    await composer(); await delay(1500);
    const afterEmpty = await chip();
    check('after a restart the explicit empty default is still empty and starts nothing', prefs().agent_manual === null && afterEmpty.startDisabled && /Choose an agent/.test(afterEmpty.note), { manual: prefs().agent_manual, shown: afterEmpty });
    await choose(SYS, 'Haiku');
    const r6 = await start('Model check six: before the second restart');
    check('a start after the restart saves its account and model', r6?.model === 'haiku' && (await until(prefs, v => v.agent_manual?.model === 'haiku', 10000, 100)).agent_manual?.account === 'system-claude', identity(r6));
    await restart('restart 2');
    await composer();
    await view.waitFor(`${Q('[data-chip="target"] .chip-label')}.textContent.replace(/\\s+/g, ' ').trim() === 'Claude Code · Haiku'`, 20000).catch(() => {});
    const persisted = await chip();
    check('the chosen account and model persist across a restart', persisted.target === 'Claude Code · Haiku' && persisted.runsOn.includes(SYS) && prefs().agent_manual?.model === 'haiku', { shown: persisted, manual: prefs().agent_manual });
    const r7 = await start('Model check seven: after the restart');
    check('the next agent after the restart uses the persisted account and model', r7?.profile_id === 'system-claude' && r7.model === 'haiku' && modelArg(argvOf(r7.id)) === 'haiku', identity(r7));
    const ids = { r1: [r1, 'system-claude', null], r2: [r2, personal.id, 'opus'], r3: [r3, 'system-claude', 'haiku'], r4: [r4, work.id, null], r5: [r5, 'system-claude', 'sonnet'] };
    check('every earlier agent keeps its own account and model', Object.values(ids).every(([r, p, m]) => runOf(r.id)?.profile_id === p && (runOf(r.id)?.model || null) === m),
      Object.fromEntries(Object.entries(ids).map(([k, [r]]) => [k, identity(runOf(r.id))])));

    const loginAfter = loginFiles(path.join(systemHome, '.claude'));
    check('no login was copied or changed: the Mac\'s login folder is byte-identical and holds no other account', JSON.stringify(loginAfter) === JSON.stringify(systemLogin)
      && !JSON.stringify(fs.readFileSync(path.join(systemHome, '.claude/fixture-account.json'), 'utf8')).includes('personal.example'), { before: systemLogin, after: loginAfter });

    // Overseer's account control beside the conversation, in each theme.
    await cdp.command('Overseer: Open Overseer View'); await delay(1200);
    view = await s.editorView(`!!document.querySelector('#home-account')`);
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility()`, 15000).catch(() => {});
    // The model and account are separate pickers in the same header.
    const headChip = () => view.eval(`(() => { const b = document.querySelector('#home-account'); return { model: document.querySelector('#home-model').innerText.trim(), text: b.innerText.replace(/\\s+/g, ' ').trim(), title: b.title }; })()`);
    s.ctl('client.preferences.set', { manual: { account: 'system-claude', harness: 'claude', model: 'haiku' } });
    await view.waitFor(`document.querySelector('#home-model')?.innerText.trim() === 'Haiku'`, 15000).catch(() => {});
    const pinned = await headChip();
    check('Overseer\'s header names its pinned model, then its account (Haiku on this computer\'s sign-in)', pinned.model === 'Haiku' && /^Claude /.test(pinned.text) && pinned.title.endsWith(`${SYS}, model Haiku. Click to change account.`), pinned);
    for (const theme of THEMES) {
      await setTheme(theme);
      await s.screenshot('overseer-account-' + theme.toLowerCase().replace(/ /g, '-'));
    }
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
