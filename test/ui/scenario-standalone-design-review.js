// AC-66, the owner's marks, in the hidden isolated standalone app with fixture agents
// only (no paid turn). Each change has its checks and its screenshots in Overseer Dark and Overseer Light:
// 1. No Agent view while there is no Agent: Overseer chat takes its width; New Agent opens an empty
//    Agent view; closing or popping out the Agent view gives its width back.
// 2. The Agent grid wide: at most 3 by 3, and its pages count what the filters leave.
// 3. Mods: a card per mod (name, one line, chips bottom left, the switch) and formatted details.
// 4. Jump to (⌥⌘M and Overseer › Jump To), with no pin and no full form.
// 5. An agent asking for permission, everywhere it shows: where the request sits in each.
// GALLERY_OUT copies each screenshot there as <view>-<theme>.png.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, repoRoot, git, until } = require('./harness');
const THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`]];
(async () => {
  const s = new Session('standalone-design-review'), result = { checks: [], shots: [], permission: {} };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const out = process.env.GALLERY_OUT; if (out) fs.mkdirSync(out, { recursive: true });
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode'), cli = fx('account-cli.js');
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true }); fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  let cdp, theme = THEMES[0];
  const shot = async (view, inWindow) => {
    const name = `${view}-${theme[1]}`;
    try {
      const file = inWindow ? await s.inToolWindow(inWindow, () => s.screenshot(name), 8000) : await s.screenshot(name);
      if (out) fs.copyFileSync(file, path.join(out, name + '.png'));
      result.shots.push({ view, theme: theme[0], file: name + '.png' });
    } catch (error) { s.note('MISSING ' + name, error.message); result.shots.push({ view, theme: theme[0], missing: error.message.slice(0, 200) }); }
  };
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
    if (!s.quiet) throw Error('this scenario needs the hidden isolated launcher');
    const home = () => s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await (await home()).waitFor('window.__overseer.state().loaded === true', 30000);
    // Commands by id through the host probe (a webview may only ask for its named actions, AC-333).
    // Started, not awaited: a command that opens a window resolves only when that window is done.
    const command = async (name, args) => { await s.hostProbe.begin(name, args === undefined ? [] : [args]); await delay(300); };
    const setTheme = async t => { theme = t; await s.colorTheme(cdp, t[0], t[2]); await delay(1500); };
    const bothThemes = async (view, inWindow, before) => { for (const t of THEMES) { await setTheme(t); if (before) await before(); await shot(view, inWindow); } await setTheme(THEMES[0]); };
    // The main window's editor groups, left to right: their widths and the editor area's.
    const layout = () => cdp.evalWorkbench(`(() => { const part = document.querySelector('.part.editor'); const groups = [...part.querySelectorAll('.editor-group-container')].filter(g => g.offsetParent && !g.closest('.auxiliary')); return { part: Math.round(part.getBoundingClientRect().width), groups: groups.map(g => Math.round(g.getBoundingClientRect().width)) }; })()`);
    const slots = () => s.editorSlots();
    const hasReview = sl => sl.some(col => col.some(l => /^\*?Agent: /.test(l)));
    const isNew = sl => sl.some(col => col.some(l => /^\*?New agent$/.test(l)));
    const waitSlots = (pred, ms = 20000) => until(slots, pred, ms, 250);

    // ---------- 1. A fresh app: Overseer chat takes all the width the Agent view would.
    const fresh = await waitSlots(sl => sl.length === 1 && !hasReview(sl), 30000);
    const freshLayout = await layout();
    check('a fresh app has no Agent view: Overseer chat alone in the main window, the full width', fresh?.length === 1 && freshLayout.groups.length === 1 && freshLayout.groups[0] >= freshLayout.part - 4, { fresh, freshLayout });
    await bothThemes('fresh-app');
    // New Agent: an empty Agent view, with the composer set to start an agent.
    await command('overseer.newAgent');
    const opened = await waitSlots(sl => sl.length === 2 && isNew(sl));
    const newView = await cdp.webview(`document.body.dataset.overseerInspectionNew === '1'`, 15000);
    // The Agent view and Overseer chat share the width in their proportions (two thirds, one third).
    const newLayout = await until(layout, l => l.groups.length === 2 && l.groups[0] > l.groups[1] * 1.5, 10000, 250) || await layout();
    check('New Agent opens an empty Agent view left of Overseer chat, in the Agent view\'s share', opened?.length === 2 && isNew([opened[0]]) && newLayout.groups.length === 2 && newLayout.groups[0] > newLayout.groups[1] * 1.5 && await newView.eval(`/A new agent starts here/.test(document.body.innerText) && document.querySelectorAll('#view-mode .seg').length === 4`), { opened, newLayout });
    await bothThemes('new-agent-empty-view');
    await newView.eval(`document.getElementById('new-agent-close').click()`);
    const closedNew = await waitSlots(sl => sl.length === 1 && !isNew(sl));
    check('closing the empty Agent view gives its width back to Overseer chat', closedNew?.length === 1, closedNew);

    // ---------- Fixture agents: two Claude fixtures (one finished, one asking for a permission) and eleven programs.
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 300) { if (re.test(state(id)?.status || '')) return true; await delay(300); } return false; };
    const claude = async (repo, mode, title, prompt, re) => { fs.writeFileSync(modeFile, mode); const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title, prompt }); runs.push(t.run.id); await waitStatus(t.run.id, re); return t.run.id; };
    const showcase = await claude(web, 'showcase', 'Refresh sessions once', 'Expired sessions trigger a refresh in every tab. Make them refresh once and add tests.', /completed|failed/);
    const perm = await claude(web, 'showcase-permission', 'Add a changelog entry', 'Add a changelog entry for the session refresh change.', /waiting_for_user/);
    fs.writeFileSync(modeFile, 'overseer');
    const names = ['Lint the parser', 'Watch the build', 'Profile cold start', 'Port the CLI flags', 'Tidy the fixtures', 'Bump the lockfile', 'Trace slow queries', 'Draft release notes', 'Check the migrations', 'Split the router', 'Index the docs'];
    // Five keep working and six finish at once: the daemon runs at most nine agents at a time.
    for (const [i, title] of names.entries()) runs.push(s.ctl('task.create', { repo: i % 2 ? api : web, harness: 'generic', program: '/bin/sh', args: ['-c', i < 5 ? `for i in $(seq 1 900); do echo "step $i"; sleep 2; done` : `echo "${title}: done"`], prompt: '', title }).run.id);
    await until(() => s.ctl('state').runs.filter(r => runs.includes(r.id) && r.status === 'running').length, n => n >= 5, 60000, 500);
    await until(() => s.ctl('state').runs.filter(r => runs.includes(r.id) && r.status === 'completed').length, n => n >= 7, 60000, 500);
    const total = runs.length;

    // Selecting an Agent brings the Agent view back; Close Agent View gives its width to Overseer chat.
    await s.selectRun(showcase); await s.agentView(showcase, { view: 'audit' });
    const shown = await waitSlots(sl => hasReview(sl));
    check('selecting an Agent opens its Agent view again', !!shown, shown);
    await bothThemes('agent-selected');
    await command('overseer.closeAgentView');
    const closedView = await waitSlots(sl => !hasReview(sl) && sl.length === 1);
    const closedLayout = await layout();
    check('Close Agent View: Overseer chat takes the Agent view\'s width', closedView?.length === 1 && closedLayout.groups.length === 1 && closedLayout.groups[0] >= closedLayout.part - 4, { closedView, closedLayout });
    await bothThemes('agent-view-closed');
    // Popped out: main keeps Overseer chat alone, at the full width.
    await s.selectRun(showcase); await waitSlots(sl => hasReview(sl));
    await command('overseer.windows.popOutAgentView');
    const popped = await waitSlots(sl => !hasReview(sl), 30000);
    const poppedLayout = await layout();
    check('Agent view popped out: Overseer chat takes its width in the main window', !!popped && poppedLayout.groups.length === 1 && poppedLayout.groups[0] >= poppedLayout.part - 4, { popped, poppedLayout });
    await bothThemes('agent-view-popped-out');
    await command('overseer.windows.returnAgentView');
    await waitSlots(sl => hasReview(sl), 30000);

    // ---------- 2. The Agent grid wide: its own window, 2560 by 1440.
    await command('overseer.toggleGrid', { open: true });
    await s.editorView(`document.body.dataset.gridOnly === '1'`, 30000);
    await command('overseer.windows.detachGrid');
    await until(() => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && /^Overseer — Agent grid/.test(w.getTitle())).length`), n => n >= 1, 30000, 300);
    await s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && /^Overseer — Agent grid/.test(w.getTitle())).forEach(w => w.setBounds({ x: 0, y: 0, width: 2560, height: 1440 }))`);
    await delay(1500);
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && document.querySelectorAll('.agent-grid-tile').length > 0`, 30000);
    const board = () => grid.eval(`(() => { const b = document.querySelector('.agent-grid-board'); const tiles = [...b.querySelectorAll('.agent-grid-tile')]; const lefts = new Set(tiles.map(t => Math.round(t.getBoundingClientRect().left))); const tops = new Set(tiles.map(t => Math.round(t.getBoundingClientRect().top))); return { tiles: tiles.length, columns: lefts.size, rows: tops.size, width: Math.round(b.getBoundingClientRect().width), page: document.getElementById('grid-page').textContent }; })()`);
    const wide = await until(board, b => b.tiles === 9, 30000, 500);
    check('the wide grid shows at most 3 by 3 and pages the rest', wide?.tiles === 9 && wide.columns === 3 && wide.rows === 3 && wide.page === `Page 1 of ${Math.ceil(total / 9)} · ${total} agents`, wide);
    await grid.waitFor(`[...document.querySelectorAll('.agent-grid-tile')].every(t => t.getAttribute('aria-busy') === 'false')`, 30000).catch(() => {});
    await bothThemes('grid-wide', /^Overseer — Agent grid/);
    await grid.eval(`document.getElementById('grid-next').click()`);
    const second = await until(board, b => /^Page 2/.test(b.page), 10000, 300);
    check('the second page holds the rest', second?.tiles === total - 9, second);
    await bothThemes('grid-wide-page-2', /^Overseer — Agent grid/);
    // Filtered to the working agents: the pages count what the filter leaves.
    await grid.eval(`(() => { const s = document.querySelector('.agent-grid-head select'); s.value = 'running'; s.dispatchEvent(new Event('change')); })()`);
    const working = s.ctl('state').runs.filter(r => runs.includes(r.id) && r.status === 'running').length;
    const filtered = await until(board, b => /^Page 1/.test(b.page) && b.page.includes(`${working} agents`), 10000, 300);
    check('filters apply first, then the pages', filtered?.page === `Page 1 of ${Math.ceil(working / 9)} · ${working} agents` && filtered.tiles === Math.min(9, working), { filtered, working });
    await bothThemes('grid-wide-filtered', /^Overseer — Agent grid/);
    await grid.eval(`(() => { const s = document.querySelector('.agent-grid-head select'); s.value = 'all'; s.dispatchEvent(new Event('change')); })()`);
    await command('overseer.windows.returnGrid');
    await delay(2000);
    // The grid back in its slot of a wide main window (2560 wide), beside the Agent view and Overseer chat.
    await s.quiet.main(`(() => { const w = require('electron').BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && !/^Overseer — /.test(w.getTitle())); w && w.setBounds({ x: 0, y: 0, width: 2560, height: 1440 }); })()`);
    await delay(2500);
    const inMain = await s.editorView(`document.body.dataset.gridOnly === '1' && document.querySelectorAll('.agent-grid-tile').length > 0`, 30000);
    result.gridInMain = await inMain.eval(`(() => { const tiles = [...document.querySelectorAll('.agent-grid-tile')]; return { tiles: tiles.length, columns: new Set(tiles.map(t => Math.round(t.getBoundingClientRect().left))).size, width: Math.round(document.querySelector('.agent-grid-board').getBoundingClientRect().width) }; })()`);
    s.note('grid in a wide main window', result.gridInMain);
    await bothThemes('grid-main-window-wide');

    // ---------- 3. Mods: cards and their details.
    await command('overseer.mods');
    const mods = await cdp.webview(`document.body.dataset.tool === 'mods' && document.querySelectorAll('.mod-row').length > 3`, 30000);
    const cards = await mods.eval(`[...document.querySelectorAll('#mod-list .mod-row')].map(r => ({ name: r.querySelector('.mod-name')?.textContent, nameSize: parseFloat(getComputedStyle(r.querySelector('.mod-name')).fontSize), summarySize: parseFloat(getComputedStyle(r.querySelector('.mod-summary')).fontSize), chips: r.querySelectorAll('.mod-tags .mod-tag').length, chipsBelow: r.querySelector('.mod-tags').getBoundingClientRect().top > r.querySelector('.mod-summary').getBoundingClientRect().top, switches: r.querySelectorAll('.mod-line > .mod-switch').length, card: getComputedStyle(r).borderTopStyle !== 'none' && parseFloat(getComputedStyle(r).borderTopLeftRadius) > 0 }))`);
    check('each mod is a card: a prominent name, its line under it, chips below, one switch', cards.length >= 4 && cards.every(c => c.name && c.nameSize > c.summarySize && c.chips >= 4 && c.chipsBelow && c.switches === 1 && c.card), cards);
    check('the Mods title has a subheader', await mods.eval(`/\\d+ mods · \\d+ on/.test(document.querySelector('.mod-subtitle')?.textContent || '')`));
    await bothThemes('mods-list', /Mods/);
    await mods.eval(`document.querySelector('[data-mod="available-caveman"] .mod-head, [data-mod*="caveman"] .mod-head')?.click()`);
    await mods.eval(`document.querySelector('[data-mod="available-less-tool-noise"] .mod-head')?.click()`);
    const parts = await mods.waitFor(`(() => { const r = document.querySelector('[data-mod="available-less-tool-noise"]'); if (!r || r.querySelector('.mod-body').hidden) return null; return [...r.querySelectorAll('.mod-body .mod-sub')].map(h => h.textContent); })()`, 10000).catch(() => null);
    check('a mod\'s details: what it does, its hooks, its files and permissions, its source and pin', Array.isArray(parts) && ['What it does', 'Hooks', 'Files and permissions', 'Source and pin'].every(p => parts.includes(p)), parts);
    await mods.eval(`document.querySelector('[data-mod="available-less-tool-noise"]').scrollIntoView({ block: 'start' })`);
    await bothThemes('mods-details', /Mods/);
    await mods.eval(`document.querySelector('[data-mod="claude-settings"] .mod-head')?.click(); document.querySelector('[data-mod="claude-settings"]').scrollIntoView({ block: 'start' })`);
    await bothThemes('mods-details-builtin', /Mods/);
    await s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && /^Mods/.test(w.getTitle())).forEach(w => w.close())`);
    await delay(1000);

    // ---------- 4. Jump to: ⌥⌘M, and the Overseer app menu.
    const jumpRows = async () => { await cdp.focusWorkbench(); await cdp.key('m', { meta: true, alt: true }); await cdp.waitQuickTitle('Jump To'); return cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map(r => r.getAttribute('aria-label') || r.textContent.trim())`); };
    const rowsShown = await jumpRows();
    check('Jump to lists every piece once, with no full form and no editor groups', ['Hierarchy', 'Overseer Chat', 'Agent View', 'Agent Chat', 'Agent Grid'].every(t => rowsShown.filter(r => r.includes(t)).length === 1) && !rowsShown.some(r => /Full form|Editor group/.test(r)), rowsShown);
    await cdp.key('Escape');
    await bothThemes('jump-to', undefined, async () => { await jumpRows(); await delay(500); });
    await cdp.key('Escape');
    const menu = await s.quiet.main(`(() => { const m = require('electron').Menu.getApplicationMenu(); const j = m && m.getMenuItemById('overseer-jump'); return j ? j.submenu.items.filter(i => i.type !== 'separator').map(i => [i.label, i.accelerator || '']) : null; })()`);
    check('the Overseer app menu has Jump To with each piece', Array.isArray(menu) && ['Hierarchy', 'Overseer Chat', 'Agent View', 'Agent Chat', 'Agent Grid', 'Jump To…'].every(l => menu.some(i => i[0] === l)), menu);
    await s.quiet.main(`require('electron').Menu.getApplicationMenu().getMenuItemById('overseer-jump-grid').click()`);
    const toGrid = await until(() => s.focusedEditor().catch(() => ''), l => l === 'Agent grid', 15000, 250);
    check('Overseer › Jump To › Agent Grid goes to the grid', toGrid === 'Agent grid', toGrid);
    // Each target is a command of the palette too ("Overseer: Jump to Overseer Chat" and so on).
    await cdp.command('Overseer: Jump to Overseer Chat');
    const toChat = await until(() => s.focusedEditor().catch(() => ''), l => l === 'Overseer', 15000, 250);
    await cdp.command('Overseer: Jump to Agent Grid');
    const toGridAgain = await until(() => s.focusedEditor().catch(() => ''), l => l === 'Agent grid', 15000, 250);
    check('the command palette has Overseer: Jump to Overseer Chat and Jump to Agent Grid', toChat === 'Overseer' && toGridAgain === 'Agent grid', { toChat, toGridAgain });
    const pins = await (await home()).eval(`[...document.querySelectorAll('button')].filter(b => /Where am I/.test(b.getAttribute('aria-label') || b.title || '')).length`);
    check('no Where am I pin in Overseer chat', pins === 0, pins);

    // ---------- 5. The permission ask, everywhere it shows.
    await s.selectRun(perm);
    const audit = await s.agentView(perm, { view: 'audit' });
    result.permission.audit = await audit.eval(`(() => { const rows = [...document.querySelectorAll('.audit-row, [data-audit-row], tr, .row')].map(r => r.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean); const i = rows.findIndex(t => /Permission|Needs you/.test(t)); return { rows: rows.length, at: i, text: rows[i] }; })()`).catch(error => ({ error: error.message }));
    await bothThemes('permission-audit');
    const chat = await s.agentView(perm, { view: 'chat' });
    await delay(1500);
    // Where the ask sits in the agent's Chat: its card in the conversation (in order) and the answer bar by the composer.
    result.permission.chat = await chat.eval(`(() => { const doc = document; const frames = [doc, ...[...doc.querySelectorAll('iframe')].map(f => { try { return f.contentDocument; } catch { return null; } }).filter(Boolean)];
      for (const d of frames) { const scroll = d.querySelector('.chat-scroll'); if (!scroll) continue;
        const items = [...d.querySelectorAll('#conv .turn, #conv .perm-card, #conv .msg, #conv .steps, #conv .native-request')];
        const card = d.querySelector('#conv .perm-card, #conv .native-request'), bar = d.querySelector('#perm');
        const r = el => el && el.getBoundingClientRect(), s = r(scroll);
        return { cardIndex: card ? items.indexOf(card) : -1, cardInLastTurn: !!card && card.closest('.turn') === [...d.querySelectorAll('#conv .turn')].pop(), items: items.length,
          cardTop: card ? Math.round(r(card).top - s.top) : null, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight, scrollTop: Math.round(scroll.scrollTop),
          bar: bar ? { hidden: bar.hidden, top: Math.round(r(bar).top), text: bar.innerText } : null, firstItem: items[0]?.innerText.slice(0, 80) }; }
      return { error: 'no chat in this view' }; })()`).catch(error => ({ error: error.message }));
    await bothThemes('permission-agent-chat');
    const homeView = await home();
    result.permission.overseerChat = await homeView.eval(`(() => { const list = document.getElementById('home-conv'); const cards = [...list.querySelectorAll('.home-card, .proposal, .msg')]; const i = cards.findIndex(c => /changelog/i.test(c.textContent) && /permission|Allow|Write/i.test(c.textContent)); const needs = document.getElementById('home-needs');
      return { cards: cards.length, at: i, text: i >= 0 ? cards[i].innerText.replace(/\\s+/g, ' ').slice(0, 160) : null, needsPill: needs && !needs.hidden ? needs.getAttribute('aria-label') : null, needsPillTop: needs ? Math.round(needs.getBoundingClientRect().top) : null }; })()`).catch(error => ({ error: error.message }));
    await bothThemes('permission-overseer-chat');
    await command('overseer.toggleGrid', { open: true });
    const gridMain = await s.editorView(`document.body.dataset.gridOnly === '1'`, 30000);
    await gridMain.eval(`(() => { const i = document.querySelector('.agent-grid-search'); i.value = 'changelog'; i.dispatchEvent(new Event('input')); })()`);
    await gridMain.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 1`, 10000).catch(() => {});
    result.permission.grid = await gridMain.eval(`(() => { const t = [...document.querySelectorAll('.agent-grid-tile')].find(t => /changelog/i.test(t.getAttribute('aria-label') || '')); return t ? { detail: t.querySelector('.agent-grid-detail')?.textContent, index: Number(t.style.order) } : null; })()`).catch(error => ({ error: error.message }));
    await bothThemes('permission-grid');
    s.note('permission placement', result.permission);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    if (out) fs.writeFileSync(path.join(out, 'design-review.json'), JSON.stringify(result, null, 2));
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    for (const id of runs) { try { s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    await s.quit().catch(() => {}); try { await s.stopDaemonAndWait(); } catch { s.stopDaemon(); }
    const failed = result.checks.filter(c => !c.ok).length;
    console.log(result.error || failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', JSON.stringify({ checks: result.checks.length, failed, shots: result.shots.length }), s.root);
    process.exit(result.error || failed ? 1 : 0);
  }
})();
