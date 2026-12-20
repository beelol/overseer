// Design review gallery (AC-66) for the standalone app: all 18 views in Overseer Dark and Overseer Light,
// in one hidden isolated standalone build, fixture harnesses only (no paid turn), so the owner can review
// the whole app again. scenario-standalone-design-review.js checks the views the owner's marks changed;
// this one only takes screenshots, and fails if a view could not be reached.
// GALLERY_OUT copies each screenshot there as <view>-<theme>.png, with gallery.json listing them; GALLERY_THEMES
// (for example overseer, for the website's screenshots) picks the themes.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot, git, until } = require('./harness');
const { palettes } = require('../../extension/design/tokens');
const ALL_THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  // The bold theme is also vs-dark, so it is told apart by the editor background it sets.
  ['Overseer', 'overseer', `getComputedStyle(document.querySelector('.monaco-workbench')).getPropertyValue('--vscode-editor-background').trim().toLowerCase() === '${palettes.overseer.bg.toLowerCase()}'`]];
// GALLERY_THEMES picks the themes by key (dark, light, overseer); by default Overseer Dark and Overseer Light.
const THEMES = (process.env.GALLERY_THEMES || 'dark,light').split(',').map(key => {
  const theme = ALL_THEMES.find(t => t[1] === key.trim()); if (!theme) throw Error(`GALLERY_THEMES: unknown theme ${key}`); return theme;
});
const VIEWS = ['fresh-app', 'agent-audit', 'agent-code', 'agent-diffs', 'agent-chat', 'agent-permission', 'agent-nested', 'agent-running', 'agent-grid',
  'new-agent', 'mods', 'phone-access', 'settings', 'continuity', 'local-models', 'audio-mode', 'jump-to', 'switch-agent'];
(async () => {
  const s = new Session('standalone-gallery'), result = { shots: [], missing: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const out = process.env.GALLERY_OUT; if (out) fs.mkdirSync(out, { recursive: true });
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode'), cli = fx('account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true }); fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  let cdp, theme = THEMES[0];
  const miss = (view, why) => { result.missing.push({ view, theme: theme[0], why: String(why).slice(0, 300) }); s.note(`MISSING ${view}-${theme[1]}`, why); };
  const shot = async (view, note, inWindow) => {
    const name = `${view}-${theme[1]}`;
    try {
      const file = inWindow ? await s.inToolWindow(inWindow, () => s.screenshot(name), 8000) : await s.screenshot(name);
      if (out) fs.copyFileSync(file, path.join(out, name + '.png'));
      result.shots.push({ view, theme: theme[0], file: name + '.png', note });
    } catch (error) { miss(view, error.message); }
  };
  const attempt = async (view, fn) => { try { await fn(); } catch (error) { miss(view, error.message); try { await cdp.key('Escape'); } catch {} } };
  const runs = [];
  try {
    const web = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    fs.mkdirSync(path.join(web, 'src/auth'), { recursive: true });
    fs.writeFileSync(path.join(web, 'src/auth/session.ts'), 'export function currentSession() {\n  return readCookie("session");\n}\n');
    git(web, 'add', '.'); git(web, 'commit', '-q', '-m', 'auth');
    const api = makeRepo(path.join(s.root, 'api-server'), { dirty: false });
    s.settings({ 'workbench.colorTheme': THEMES[0][0], 'overseer.sideBar.openOnStartup': true, 'overseer.agent.openIn': 'audit', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    fs.writeFileSync(modeFile, 'overseer');
    s.launch(web, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME,CLAUDE_FIXTURE_MODE_FILE', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    cdp = await s.connect();
    if (!s.quiet) throw Error('the gallery needs the hidden isolated launcher');
    const home = () => s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await (await home()).waitFor('window.__overseer.state().loaded === true', 30000);
    // Commands by id through the host probe (a webview may only ask for its named actions, AC-333).
    // Started, not awaited: a command that opens a window resolves only when that window is done.
    const command = async (name, args) => { await s.hostProbe.begin(name, args === undefined ? [] : [args]); await delay(300); };
    const setTheme = async t => { theme = t; await s.colorTheme(cdp, t[0], t[2]); await delay(1500); };
    const hasReview = sl => sl.some(col => col.some(l => /^\*?Agent: /.test(l)));

    // 1. A fresh app: no agents, so no Agent view; Overseer chat takes the main window's width.
    await until(() => s.editorSlots(), sl => sl.length === 1 && !hasReview(sl), 30000, 250);
    for (const t of THEMES) { await setTheme(t); await delay(1000); await shot('fresh-app', 'Fresh app, no agents: the Hierarchy on the left and Overseer chat alone, at the full width (no Agent view)'); }

    // Fixture agents: a finished Claude agent with edits, one waiting on a permission, a nested one, a running program.
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 300) { if (re.test(state(id)?.status || '')) return; await delay(300); } };
    const claude = async (repo, mode, title, prompt, re) => { fs.writeFileSync(modeFile, mode); const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title, prompt }); runs.push(t.run.id); await waitStatus(t.run.id, re); return t.run.id; };
    const showcase = await claude(web, 'showcase', 'Refresh sessions once', 'Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.', /completed|failed/);
    const perm = await claude(web, 'showcase-permission', 'Add a changelog entry', 'Add a changelog entry for the session refresh change.', /waiting_for_user/);
    const nested = await claude(api, 'nested', 'Split the payment service', 'Split the payment service into modules; delegate the refactor to a sub-agent.', /completed|failed/);
    const watch = s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'for i in $(seq 1 600); do echo "build step $i"; sleep 2; done'], prompt: '', title: 'Watch the build' }).run.id;
    runs.push(watch);
    fs.writeFileSync(modeFile, 'overseer');
    for (let i = 0; i < 40; i++) { try { if (s.ctl('gateway.enable', { port: 47000 + Math.floor(Math.random() * 2000) }).enabled) break; } catch {} await delay(250); }
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 60000, 250).catch(() => {});

    for (const t of THEMES) {
      await setTheme(t);
      await attempt('agent-audit', async () => { await s.selectRun(showcase); await s.agentView(showcase, { view: 'audit' }); await delay(800); await shot('agent-audit', 'Agent view: Audit of a finished agent, beside Overseer chat'); });
      await attempt('agent-code', async () => { const v = await s.agentView(showcase, { view: 'follow' }); await v.waitFor(`!!document.querySelector('#tree')`, 15000).catch(() => {});
        await v.eval(`(() => { for (const n of ['src','auth']) { const sm = [...document.querySelectorAll('#tree details.folder > summary')].find(x => x.textContent === n); if (sm && !sm.parentElement.open) sm.click(); } const f = document.querySelector('#tree .file[data-path="src/auth/session.ts"]'); if (f) f.click(); return true; })()`);
        await delay(1500); await shot('agent-code', 'Agent view: Code, a file picked from all files'); });
      await attempt('agent-diffs', async () => { const v = await s.agentView(showcase, { view: 'diffs' }); await v.waitFor(`document.querySelectorAll('.diff-file').length > 0`, 15000).catch(() => {}); await delay(1500); await shot('agent-diffs', 'Agent view: Diffs'); });
      await attempt('agent-chat', async () => { const v = await s.agentView(showcase, { view: 'chat' }); await v.waitFor(`!!document.querySelector('#agent-chat-view .msg')`, 15000).catch(() => {}); await delay(800); await shot('agent-chat', "Agent view: the agent's Chat"); });
      await attempt('agent-permission', async () => { await s.selectRun(perm); await s.agentView(perm, { view: 'audit' }); await delay(1200); await shot('agent-permission', 'An agent waiting on a permission request'); });
      await attempt('agent-nested', async () => { await s.selectRun(nested); await s.agentView(nested, { view: 'audit' });
        // The Hierarchy is Overseer's own list: every folded row unfolded from its chevron, in its page.
        await s.hierarchy(10000).then(f => f.eval(`(() => { for (const r of document.querySelectorAll('.alist-row[aria-expanded="false"]')) r.querySelector('.alist-twistie')?.click(); return true; })()`)).catch(() => {}); await delay(1200);
        await shot('agent-nested', 'A nested agent: its sub-agent in the Hierarchy'); });
      await attempt('agent-running', async () => { await s.selectRun(watch); await s.agentView(watch, { view: 'audit' }); await delay(1500); await shot('agent-running', 'A running agent'); });
      await attempt('agent-grid', async () => { await command('overseer.toggleGrid', { open: true });
        const g = await s.editorView(`document.body.dataset.gridOnly === '1' && document.querySelectorAll('.agent-grid-tile').length > 0`, 30000);
        await g.waitFor(`[...document.querySelectorAll('.agent-grid-tile')].every(t => t.getAttribute('aria-busy') === 'false')`, 20000).catch(() => {});
        await delay(1500); await shot('agent-grid', 'The Agent grid in its slot, tracking every agent'); });
      // Tool windows.
      const windowIds = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()).map(w=>w.id)`);
      const tool = async (view, cmd, args, title, note, ready) => attempt(view, async () => {
        const before = await windowIds();
        await command(cmd, args);
        await until(windowIds, ids => ids.length > before.length, 20000, 200);
        if (ready) await cdp.webview(ready, 20000);
        await delay(2500); await shot(view, note, title);
        // Every window the tool opened closes (by id: the app names them "Overseer — …"), so the next quick pick is over the main window.
        await s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&!${JSON.stringify(before)}.includes(w.id)).forEach(w=>w.close())`);
        const left = await until(windowIds, ids => ids.length <= before.length, 10000, 200);
        if (left.length > before.length) throw Error(`${view}: its window did not close`);
      });
      await tool('new-agent', 'overseer.newTask', undefined, /New Agent|Start an Agent/, 'New Agent: the full form, in its own window');
      await tool('mods', 'overseer.mods', undefined, /Mods/, 'Mods: a card per mod (name, one line, chips, the switch), in its own window', `document.body.dataset.tool === 'mods' && document.querySelectorAll('#mod-list .mod-row').length > 3`);
      await tool('phone-access', 'overseer.pairPhone', undefined, /Phone Access/, 'Pair a Phone / Phone Access, in its own window');
      await tool('settings', 'overseer.openSettings', 'overseer', /Settings/, 'Settings, a tab of the File window');
      // Quick picks over the main window.
      const quick = `(() => { const q = document.querySelector('.quick-input-widget'); return q && q.style.display !== 'none' && !!q.offsetParent; })()`;
      for (const [view, cmd, note] of [['continuity', 'overseer.continuity.show', 'Connection and Continuity (quick pick)'], ['local-models', 'overseer.continuity.localModels', 'Local Models (quick pick)'], ['audio-mode', 'overseer.audioMode', 'Audio Mode (quick pick)'], ['switch-agent', 'overseer.switchAgent', 'Switch Agent (quick pick)']]) {
        await attempt(view, async () => { await command(cmd); await cdp.waitFor(quick, 10000, view); await delay(800); await shot(view, note); await cdp.key('Escape'); await delay(500); });
      }
      // Jump To (⌥⌘M, also Overseer › Jump To): replaced the Where am I pin.
      await attempt('jump-to', async () => { await cdp.focusWorkbench(); await cdp.key('m', { meta: true, alt: true }); await cdp.waitQuickTitle('Jump To'); await delay(800);
        await shot('jump-to', 'Jump To (⌥⌘M, Overseer › Jump To): Hierarchy, Overseer Chat, Agent View, Agent Chat, Agent Grid'); await cdp.key('Escape'); await delay(500); });
    }
    const taken = new Set(result.shots.map(x => `${x.view}-${x.theme}`));
    for (const v of VIEWS) for (const t of THEMES) if (!taken.has(`${v}-${t[0]}`) && !result.missing.some(m => m.view === v && m.theme === t[0])) result.missing.push({ view: v, theme: t[0], why: 'not taken' });
    if (result.missing.length) result.error = `${result.missing.length} of ${VIEWS.length * THEMES.length} screenshots missing`;
    // The gallery's one check, as the release receipt reads it.
    result.checks = [{ name: `every gallery view is pictured in every theme (${VIEWS.length * THEMES.length} screenshots)`, ok: !result.missing.length, detail: { shots: result.shots.length, missing: result.missing } }];
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    if (out) fs.writeFileSync(path.join(out, 'gallery.json'), JSON.stringify(result, null, 2));
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    for (const id of runs) { try { s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    await s.quit().catch(() => {}); try { await s.stopDaemonAndWait(); } catch { s.stopDaemon(); }
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED', JSON.stringify({ shots: result.shots.length, missing: result.missing.length, error: result.error }), s.root);
    process.exit(result.error ? 1 : 0);
  }
})();
