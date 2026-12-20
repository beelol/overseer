// Packaged-UI scenario for AC-107 (fixtures only, no paid turns): what happens to Overseer's account
// when accounts go away. A choice keeps earlier runs on their own accounts; removing the chosen
// account picks a permitted account on the same harness (exclusions respected and unchanged) and
// the next turn really runs there; with no permitted fallback the choice stays empty, nothing is
// launched, and the visible picker recovers it; an explicit empty choice is never filled; a later
// choice from another client is not overwritten; and the choice survives a daemon restart.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory'];

(async () => {
  const s = new Session('overseer-account-recovery');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const systemHome = path.join(s.root, 'system-home');
  const prefs = () => s.ctl('client.preferences.get');
  const runs = () => s.ctl('state', { include_hidden: true }).runs;
  const runOf = id => runs().find(r => r.id === id);
  const excluded = () => (s.ctl('settings.get').settings.excludedProfiles || []).slice().sort();
  const named = name => {
    const account = s.ctl('account.create', { provider: 'openai', name }).account;
    fs.mkdirSync(path.join(account.home, 'codex'), { recursive: true });
    fs.writeFileSync(path.join(account.home, 'codex/auth.json'), '{}');
    return account;
  };
  let repo, env, cdp, view;
  const open = async () => {
    await cdp.command('Overseer: Open Overseer View'); await delay(1200);
    view = await s.editorView(`!!document.querySelector('#home-account')`);
    return view;
  };
  const accountButton = () => view.eval(`(() => { const b = document.querySelector('#home-account'); return b ? { visible: b.checkVisibility(), title: b.title, text: b.innerText.trim() } : null; })()`);
  // The picker, the way the owner reaches it: a real click on the account, its harness, then the account.
  const pick = async (group, id) => {
    await view.eval(`window.OverseerUI.closeMenu()`);
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility()`, 15000);
    let p = await s.webviewPoint(view, '#home-account'); await cdp.click(p.x, p.y);
    await view.waitFor(`!!document.querySelector(${JSON.stringify(`.menu-group[aria-label="${group}"]`)})`, 10000);
    await view.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.textContent.includes(${JSON.stringify(group)})); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    const item = '#overseer-account-' + id;
    await view.waitFor(`(() => { const b = document.querySelector(${JSON.stringify(item)}); return b && !b.disabled && b.checkVisibility(); })()`, 10000);
    p = await s.webviewPoint(view, item); await cdp.click(p.x, p.y);
  };
  const send = text => view.eval(`window.overseerApi.postMessage({ type: 'overseerSend', text: ${JSON.stringify(text)} })`);
  // A run's harness is the one the daemon ran: Codex's choice "codex" runs as codex-app.
  const nextRun = (before, want) => until(() => { const id = s.ctl('overseer.session').run_id; return id && id !== before ? runOf(id) : undefined; },
    r => r && r.profile_id === want.profile && r.harness === want.harness, 20000, 150);
  const settle = async id => { try { s.ctl('run.interrupt', { run_id: id }); } catch {} return until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 15000, 150); };
  const signedIn = ids => view.waitFor(`(() => { const a = window.__overseer.state().overseerAccounts || []; return ${JSON.stringify(ids)}.every(id => a.some(x => x.id === id && x.signedIn)); })()`, 15000);
  try {
    repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    fs.mkdirSync(path.join(systemHome, '.codex'), { recursive: true });
    fs.mkdirSync(path.join(systemHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(systemHome, '.codex/auth.json'), '{}');
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'pro' }));
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'overseer');
    env = { OVERSEER_TEST_SYSTEM_HOME: systemHome,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'),
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: mode,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' };
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.chat.harness': 'claude' });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    // An earlier conversation on Claude, with history.
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
    const claudeRun = (await until(() => s.ctl('overseer.session').run_id, Boolean, 20000, 250));
    await until(() => runOf(claudeRun), r => r && !ACTIVE.includes(r.status), 20000, 250);
    const claudeTurns = s.ctl('run.turns', { run_id: claudeRun }).length;

    // Two named Codex accounts; the owner picks the first.
    const first = named('First Codex'), second = named('Second Codex');
    await open();
    await cdp.command('Overseer: Refresh Account Status');
    await signedIn([first.id, second.id]);
    await pick('Codex', first.id);
    const chose = await until(prefs, v => v.manual?.account === first.id, 10000, 100);
    check('the picker saves the exact chosen account in the shared store', chose.manual?.account === first.id && chose.manual?.harness === 'codex', chose.manual);
    await send('Use the first Codex account.');
    const firstRun = await nextRun(claudeRun, { profile: first.id, harness: 'codex-app' });
    check('the next turn runs on the chosen account', firstRun?.profile_id === first.id, firstRun && { id: firstRun.id, profile: firstRun.profile_id, harness: firstRun.harness });
    const old = runOf(claudeRun);
    check('the earlier run keeps its own account and its history', old?.profile_id === 'system-claude' && old?.harness === 'claude' && s.ctl('run.turns', { run_id: claudeRun }).length === claudeTurns,
      { profile: old?.profile_id, harness: old?.harness, turns: s.ctl('run.turns', { run_id: claudeRun }).length, before: claudeTurns });
    await settle(firstRun.id);

    // The Mac's Codex login is excluded: removing the chosen account falls to the permitted one.
    s.ctl('settings.set', { values: { excludedProfiles: ['system-codex'] } });
    const exclusions = excluded();
    s.ctl('account.remove', { id: first.id });
    await cdp.command('Overseer: Refresh Account Status');
    const fallback = await until(prefs, v => v.manual?.account === second.id, 10000, 100);
    check('removing the chosen account picks the permitted account on the same harness, not an excluded one', fallback.manual?.account === second.id && fallback.manual?.harness === 'codex', fallback.manual);
    check('removal leaves the exclusions as they were', JSON.stringify(excluded()) === JSON.stringify(exclusions), { before: exclusions, after: excluded() });
    check('removal does not retarget the run that used the removed account', runOf(firstRun.id)?.profile_id === first.id, runOf(firstRun.id)?.profile_id);
    await view.waitFor(`document.querySelector('#home-account')?.title.includes('Second Codex')`, 10000).catch(() => {});
    const shownFallback = await accountButton();
    check('the account beside Overseer shows the fallback', shownFallback?.visible && /Second Codex/.test(shownFallback.title), shownFallback);
    await send('Use the fallback.');
    const secondRun = await nextRun(firstRun.id, { profile: second.id, harness: 'codex-app' });
    check('the next turn after removal really runs on the fallback', secondRun?.profile_id === second.id && secondRun?.harness === 'codex-app', secondRun && { id: secondRun.id, profile: secondRun.profile_id });
    await settle(secondRun.id);

    // No permitted Codex account is left: the choice stays empty and nothing is launched.
    const count = runs().length;
    s.ctl('account.remove', { id: second.id });
    await cdp.command('Overseer: Refresh Account Status');
    const empty = await until(prefs, v => v.manual === null, 10000, 100);
    check('with no permitted fallback the choice stays empty, never another harness or an excluded account', empty.manual === null, empty.manual);
    check('the exclusions are still unchanged', JSON.stringify(excluded()) === JSON.stringify(exclusions), excluded());
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility() && document.querySelector('#home-account').title === 'Choose the account Overseer will use.'`, 10000).catch(() => {});
    const recovery = await accountButton();
    check('a visible account picker offers recovery', recovery?.visible && recovery.title === 'Choose the account Overseer will use.', recovery);
    const messages = s.ctl('overseer.session').messages.length;
    const draft = 'Show the customers who need a follow-up.';
    await view.eval(`(() => {
      const input = document.querySelector('#task');
      input.value = ${JSON.stringify(draft)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#start').click();
    })()`);
    await view.waitFor(`document.querySelector('.composer-note.error')?.textContent.includes('Choose an available account')`, 10000);
    const restored = await view.eval(`document.querySelector('#task').value`);
    check('the refused message stays editable in the composer', restored === draft, restored);
    check('a message with no account launches nothing and is not sent', runs().length === count && s.ctl('overseer.session').messages.length === messages && prefs().manual === null,
      { runs: runs().length, before: count, messages: s.ctl('overseer.session').messages.length });

    // An empty choice is never filled by a refresh or another view.
    await cdp.command('Overseer: Refresh Account Status'); await open(); await delay(1500);
    check('a refresh and reopening the view do not fill the empty choice', prefs().manual === null && runs().length === count, prefs().manual);

    // Recovery is explicit, from the picker, and launches nothing by itself.
    await pick('Claude Code', 'system-claude');
    const recovered = await until(prefs, v => v.manual?.account === 'system-claude', 10000, 100);
    await delay(800);
    check('the picker recovers with an explicit choice and launches no agent', recovered.manual?.account === 'system-claude' && recovered.manual?.harness === 'claude' && runs().length === count,
      { manual: recovered.manual, runs: runs().length, before: count });

    // Two clients choose one after the other: the later choice stands.
    const third = named('Third Codex');
    await cdp.command('Overseer: Refresh Account Status');
    await signedIn([third.id]);
    await pick('Codex', third.id);
    await until(prefs, v => v.manual?.account === third.id, 10000, 50);
    s.ctl('client.preferences.set', { manual: { account: 'system-claude', harness: 'claude', model: '' } });
    await delay(2500);
    const later = prefs();
    await view.waitFor(`/Claude/.test(document.querySelector('#home-account')?.title || '')`, 10000).catch(() => {});
    const shownLater = await accountButton();
    check('a later choice from another client is not overwritten by the earlier one', later.manual?.account === 'system-claude' && /Claude/.test(shownLater?.title || ''), { manual: later.manual, shown: shownLater });

    // An explicit empty choice from another client survives a daemon and window restart.
    s.ctl('client.preferences.set', { manual: null });
    await s.screenshot('explicit-empty');
    await s.quit(); await s.stopDaemonAndWait(); await delay(500);
    s.launch(repo, env);
    cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar after restart');
    await open();
    await view.waitFor(`document.querySelector('#home-account')?.checkVisibility() && document.querySelector('#home-account').title === 'Choose the account Overseer will use.'`, 15000).catch(() => {});
    const afterRestart = await accountButton();
    check('after a restart the explicit empty choice is still empty, with the picker visible', prefs().manual === null && afterRestart?.visible && afterRestart.title === 'Choose the account Overseer will use.', { manual: prefs().manual, shown: afterRestart });

    // A choice made after the restart survives the next one, and the next turn uses it.
    await signedIn(['system-claude', third.id]);
    await pick('Codex', third.id);
    await until(prefs, v => v.manual?.account === third.id, 10000, 100);
    await s.quit(); await s.stopDaemonAndWait(); await delay(500);
    s.launch(repo, env);
    cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar after second restart');
    await open();
    const persisted = prefs();
    await view.waitFor(`document.querySelector('#home-account')?.title.includes('Third Codex')`, 15000).catch(() => {});
    const shownPersisted = await accountButton();
    check('the chosen account persists across a restart', persisted.manual?.account === third.id && /Third Codex/.test(shownPersisted?.title || ''), { manual: persisted.manual, shown: shownPersisted });
    const before = s.ctl('overseer.session').run_id;
    await send('Use the account chosen before the restart.');
    const thirdRun = await nextRun(before, { profile: third.id, harness: 'codex-app' });
    check('the next turn after the restart runs on the persisted account', thirdRun?.profile_id === third.id && thirdRun?.harness === 'codex-app', thirdRun && { id: thirdRun.id, profile: thirdRun.profile_id });
    check('every earlier run still has its own account', runOf(claudeRun)?.profile_id === 'system-claude' && runOf(firstRun.id)?.profile_id === first.id && runOf(secondRun.id)?.profile_id === second.id,
      [claudeRun, firstRun.id, secondRun.id].map(id => runOf(id)?.profile_id));
    await s.screenshot('persisted');
    if (thirdRun) await settle(thirdRun.id);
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
