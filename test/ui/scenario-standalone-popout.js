// Standalone pop-out (STANDALONE-AC-11), as the owner simplified it: exactly three pieces
// (the Agent view, the Agent grid and Overseer chat) each have ONE Pop out button inside their own
// view, and ONE Send back button there once they are out. A popped-out window shows its piece with no
// Code OSS chrome (no tab strip, tab headers or breadcrumbs). The main window keeps its fixed slots,
// left to right Agent view | Agent grid | Overseer chat: popping a piece out
// gives its space to the rest in the same order, Send back restores its slot, clicking "Agent grid"
// while the grid is out focuses its window and moves nothing, Overseer chat is never displaced from
// the right, and split, move and join commands change nothing. The left side bar is always Overseer's agents list, with no
// activity bar and no titles but "Hierarchy" and "Accounts", whatever Code OSS view a shortcut or command asks for. The Agent view window
// follows the selected Agent, a grid tile opens its Agent there, and the Agent view window comes back
// with its size and place after a restart. The Agent's own Chat pops out of its Agent view on its own: Follow stays in main while that chat and Overseer's chat are both shown, it follows
// the selected Agent, remembers its size, and Send back returns it to the Chat tab. The app's built-in look applies: no chrome settings are written.
// Hidden fixture windows only.
const fs = require('fs'), path = require('path'), Module = require('module');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { fitWidths } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const s = new Session('standalone-popout'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    // These buttons belong to the standalone app; VS Code keeps its own floating review (scenario-popout).
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  const pageSessions = new Map();
  const evalIn = async (session, expression) => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;
  // What Code OSS chrome a workbench document shows, and the main window's editor slots.
  const chromeExpr = `(() => {
    const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
    const count = q => [...document.querySelectorAll(q)].filter(vis).length;
    return { tabs: count('.part.editor .tabs-and-actions-container, .part.editor .editor-group-container > .title, .part.editor .tab'),
      breadcrumbs: count('.part.editor .breadcrumbs-control'), activity: count('.part.activitybar'),
      sideTitle: count('.part.sidebar > .composite.title'), sectionTitles: [...document.querySelectorAll('.part.sidebar .pane-header h3.title, .part.sidebar .pane-header .twisty')].filter(vis).map(t => (t.closest('.pane-header').querySelector('h3.title')?.textContent || '').trim()).filter((t, i, all) => all.indexOf(t) === i),
      side: [...document.querySelectorAll('.part.sidebar .composite')].filter(vis).map(e => e.id),
      groups: [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), y: Math.round(r.y), h: Math.round(r.height) }; }).sort((a, b) => a.x - b.x),
      editor: (() => { const r = document.querySelector('.part.editor')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width) } : null; })() };
  })()`;
  const mainChrome = () => cdp.evalWorkbench(chromeExpr);
  // Every auxiliary workbench page of the app.
  const auxWindows = async () => {
    const { targetInfos } = await cdp.call('Target.getTargets');
    const out = [];
    for (const t of targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
      if (!pageSessions.has(t.targetId)) {
        const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        await cdp.call('Runtime.enable', {}, sessionId); pageSessions.set(t.targetId, sessionId);
      }
      const session = pageSessions.get(t.targetId);
      const chrome = await evalIn(session, chromeExpr).catch(() => null);
      if (chrome && chrome.editor) out.push({ session, chrome });
    }
    return out;
  };
  const near = (a, b, d = 3) => Math.abs(a - b) <= d;
  const sameLayout = (a, b) => a.groups.length === b.groups.length && a.groups.every((g, i) => near(g.x, b.groups[i].x) && near(g.w, b.groups[i].w));
  // The piece's own button inside its view: label, then the owner's click.
  const button = async (frame, label) => {
    const seen = await frame.waitFor(`(() => { const b = document.getElementById('ov-window'); return b && !b.hidden && b.getClientRects().length && b.getAttribute('aria-label') === ${JSON.stringify(label)} ? b.getAttribute('aria-label') : null; })()`, 20000).catch(() => null);
    return seen;
  };
  // One screenshot of a popped-out window, for the owner to see.
  const shotAux = async (session, name) => {
    try { const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, session); const file = path.join(s.evidence, name + '.png'); fs.writeFileSync(file, Buffer.from(data, 'base64')); s.note('screenshot ' + path.relative(path.resolve(__dirname, '../..'), file)); }
    catch (error) { s.note('could not capture ' + name, error.message); }
  };
  const press = frame => frame.eval(`document.getElementById('ov-window').click()`);
  // The main window's slots, left to right, from the actual editor groups: each column's pieces.
  const pieceOf = t => /overseer\.grid$/.test(t.viewType || '') ? 'grid' : /overseer\.center$/.test(t.viewType || '') ? 'chat'
    : /overseer\.review$/.test(t.viewType || '') || /^overseer-inspection:/.test(t.uri || '') ? 'agentView' : 'file';
  const slotOrder = async () => {
    const count = (await mainChrome()).groups.length, tabs = await s.hostProbe.tabs();
    return [...Array(count)].map((_, i) => [...new Set(tabs.filter(t => t.column === i + 1).map(pieceOf))].filter(p => p !== 'file').sort().join('+') || 'empty').join(' | ');
  };
  // The three slots share the main window in fixed proportions: Agent view widest, Overseer chat on the right.
  const shares = c => { const span = c.groups.reduce((sum, g) => sum + g.w, 0); return c.groups.map(g => g.w / span); };
  // The defaults are 47/29/24, each piece kept to its minimum width on a narrow window (the app's own rule).
  const fixedShares = c => { const span = c.groups.reduce((sum, g) => sum + g.w, 0), want = fitWidths(['agentView', 'grid', 'chat'], {}, span).map(w => w / span); return c.groups.length === 3 && shares(c).every((share, i) => Math.abs(share - want[i]) < 0.03); };
  const expectSlots = async (name, want) => {
    const got = await untilOk(slotOrder, order => order === want, 15000, 200) || await slotOrder();
    check(name, got === want, { want, got, groups: (await mainChrome()).groups });
  };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    // No chrome settings: the app's built-in look (standalone/bootstrap-extension) decides.
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'window.restoreWindows': 'all', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    s.launch(repo, env); cdp = await s.connect();
    if (!s.quiet) throw Error('Native pop-out checks need the hidden isolated launcher');
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const roles = async () => (((await nativeLists(s, [owner]))[owner]) || []).map(w => w.role);
    const command = async (name, args) => (await s.editorView(`document.body.dataset.gridOnly === ''`)).eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);
    const nativeTitles = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().map(w => w.getTitle())`);
    const a = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\n" > a.txt'], title: 'Portrait Alpha', prompt: '' });
    const b = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "beta line\n" > b.txt'], title: 'Portrait Beta', prompt: '' });
    await until(() => s.ctl('state').runs.filter(r => [a.run.id, b.run.id].includes(r.id)).every(r => r.status === 'completed'), Boolean, 20000, 100);
    await s.selectRun(a.run.id);
    await s.agentView(a.run.id);

    // 0. The main window: Overseer's own look, the agents list on the left, the fixed slots.
    const fixed = await untilOk(mainChrome, c => c.groups.length === 2, 20000, 200);
    await s.screenshot('main-window');
    // Only the agents list's "Hierarchy" and the "Accounts" section have titles (AC-310).
    check('the main window shows no activity bar, no side bar title, no section title but "Hierarchy" and "Accounts" and no tab strip', !!fixed && !fixed.activity && !fixed.sideTitle && fixed.sectionTitles.join().toLowerCase() === 'hierarchy,accounts' && !fixed.tabs && !fixed.breadcrumbs, fixed);
    check('the left side bar is the Overseer agents list', fixed.side.length === 1 && /overseer/.test(fixed.side[0]), fixed.side);
    await expectSlots('the main window starts as Agent view | Overseer chat', 'agentView | chat');
    const themeClass = await cdp.evalWorkbench(`document.querySelector('.monaco-workbench').className`);
    check('the theme is Overseer Dark without a setting', /overseer/i.test(themeClass) && /vs-dark/.test(themeClass) && !/light/i.test(themeClass), themeClass);
    // Code OSS's views cannot take the side bar: ⇧⌘E, View: Show Explorer, Search, Source Control, Extensions.
    for (const title of ['View: Show Explorer', 'View: Toggle Primary Side Bar Visibility', 'View: Close Primary Side Bar', 'View: Toggle Terminal']) {
      await cdp.command(title).catch(error => s.note('command refused', { title, error: error.message }));
      await new Promise(r => setTimeout(r, 400));
      const side = (await mainChrome()).side;
      check(`after "${title}" the side bar still shows only Overseer`, side.length === 1 && /overseer/.test(side[0]), side);
    }
    // "View: Toggle Terminal" makes its terminal a tab of the File window, never a panel or a slot; its tab closes and the window goes with it.
    const withTerminal = await untilOk(roles, list => list.includes('tool:files'), 15000, 200) || await roles();
    const terminalTabs = (await s.hostProbe.tabs()).filter(t => pieceOf(t) === 'file');
    const afterTerminal = await mainChrome();
    check('the terminal opens as a File window tab and the main window keeps its slots', withTerminal.slice().sort().join() === 'main,tool:files' && terminalTabs.length === 1 && sameLayout(afterTerminal, fixed) && await slotOrder() === 'agentView | chat', { roles: withTerminal, tabs: terminalTabs.map(t => t.label), groups: afterTerminal.groups });
    for (const t of terminalTabs) await s.hostProbe.closeEditors('^' + t.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', true);
    const closedTerminal = await untilOk(roles, list => list.join() === 'main', 15000, 200) || await roles();
    check('closing the terminal\'s tab closes the File window', closedTerminal.join() === 'main', closedTerminal);
    // ⇧⌘E (Explorer) from the keyboard.
    await cdp.key('E', { meta: true, shift: true }).catch(error => s.note('key refused', error.message));
    await new Promise(r => setTimeout(r, 400));
    for (const title of ['View: Show Explorer', 'View: Toggle Primary Side Bar Visibility']) await cdp.command(title).catch(() => {});
    const afterViews = await mainChrome();
    check('⇧⌘E and the Explorer commands cannot replace the agents list', afterViews.side.length === 1 && /overseer/.test(afterViews.side[0]), afterViews.side);
    // The fixed slots: Split, Move into New Window, Join and closing a piece's group change nothing.
    for (const title of ['View: Split Editor Right', 'View: Join All Editor Groups', 'View: Close All Editors', 'View: Close Editor']) await cdp.command(title).catch(error => s.note('command refused', { title, error: error.message }));
    // Dragging a piece to another group: its tab is not there to drag (no tab strip), and a drop overlay never shows.
    const dragHandles = await cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .tab[draggable="true"]')].filter(e => e.getClientRects().length && e.getBoundingClientRect().height > 0).length`);
    check('no piece has a tab to drag into another group', dragHandles === 0, dragHandles);
    await new Promise(r => setTimeout(r, 600));
    const stillFixed = await mainChrome();
    const fixedRoles = await roles();
    check('split, move, join and close leave the fixed layout as it was', sameLayout(stillFixed, fixed) && fixedRoles.length === 1, { before: fixed.groups, after: stillFixed.groups, roles: fixedRoles, titles: await nativeTitles() });

    // 1. The Agent view pops out with the button in its own toolbar.
    const workView = await s.agentView(a.run.id);
    check('the Agent view has a Pop out button inside its own toolbar', await button(workView, 'Pop out'));
    await press(workView);
    const popped = await untilOk(roles, r => r?.includes('agentview') && r.length === 2, 20000, 150);
    check('Pop out gives the Agent view its own native window', !!popped?.includes('agentview'), popped);
    const workWin = await untilOk(auxWindows, w => w.length === 1, 15000, 200);
    const workChrome = workWin?.[0]?.chrome;
    check('the popped-out Agent view window has no tab strip, tab headers or breadcrumbs', !!workChrome && !workChrome.tabs && !workChrome.breadcrumbs && !workChrome.activity, workChrome);
    const mainWorkOut = await untilOk(mainChrome, c => c.groups.length === 1, 10000, 200);
    check('Overseer chat takes the main window\'s editor space while the Agent view is out', !!mainWorkOut && near(mainWorkOut.groups[0].w, fixed.groups[0].w + fixed.groups[1].w, 8), { before: fixed.groups, after: mainWorkOut?.groups });
    const outView = await s.agentView(a.run.id);
    check('the popped-out Agent view window has a Send back button inside its view', await button(outView, 'Send back'));
    const diffs = await s.agentView(a.run.id, { view: 'diffs' });
    const listed = await diffs.waitFor(`(() => { const t = (document.getElementById('tree')?.innerText || '') + (document.getElementById('diffs')?.innerText || ''); return /a\\.txt|alpha line/.test(t) ? t.slice(0, 200) : null; })()`, 20000).catch(() => null);
    check('the popped-out Agent view shows its Diffs with the Agent\'s file', typeof listed === 'string', listed);
    await s.agentView(a.run.id, { view: 'audit' });
    check('the Agent view window title names the Agent it shows', (await untilOk(nativeTitles, t => t.some(x => /Agent view: Portrait Alpha/.test(x)), 10000, 150) || []).length > 0);
    await s.screenshot('agent-view-popped-main');
    await shotAux(workWin[0].session, 'popped-agent-view-window');

    // 2. Selecting another Agent: the Agent view window follows; the chat stays put.
    await s.selectRun(b.run.id, { settle: 0 });
    const followed = await untilOk(nativeTitles, t => t.some(x => /Agent view: Portrait Beta/.test(x)), 20000, 200);
    check('the popped-out Agent view window follows the selected Agent', !!followed && (await roles()).length === 2 && (await mainChrome()).groups.length === 1, followed);

    // 3. The Agent grid opens in its slot, LEFT of Overseer chat (it went on
    // the right), pops out with its own button, stays live and opens tiles in the Agent view window.
    await command('overseer.toggleGrid');
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    await expectSlots('with the Agent view out, the Agent grid opens left of Overseer chat, never in its place', 'grid | chat');
    check('the Agent grid has a Pop out button in its own header', await button(grid, 'Pop out'));
    await press(grid);
    const withGrid = await untilOk(roles, r => r?.includes('grid') && r.includes('agentview') && r.length === 3, 60000, 250);
    check('Pop out gives the Agent grid its own native window', !!withGrid, withGrid);
    await expectSlots('with the grid out too, Overseer chat has the main window', 'chat');
    const gridOut = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    check('the popped-out grid has a Send back button inside its view', await button(gridOut, 'Send back'));
    const auxNow = await untilOk(auxWindows, w => w.length === 2, 15000, 200);
    if (auxNow) { const titles = await Promise.all(auxNow.map(w => evalIn(w.session, 'document.title').catch(() => ''))); const gi = titles.findIndex(t => /grid/i.test(t)); await shotAux(auxNow[gi >= 0 ? gi : 1].session, 'popped-grid-window'); }
    check('no popped-out window shows a tab strip, tab headers or breadcrumbs', !!auxNow && auxNow.every(w => !w.chrome.tabs && !w.chrome.breadcrumbs), auxNow?.map(w => w.chrome));
    await gridOut.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 2`, 20000);
    const c = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "gamma\n" > c.txt'], title: 'Portrait Gamma', prompt: '' });
    check('the popped-out grid keeps updating live', await gridOut.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 3`, 20000).then(() => true, () => false));
    await until(() => s.ctl('state').runs.find(r => r.id === c.run.id)?.status === 'completed', Boolean, 20000, 100);
    await gridOut.eval(`[...document.querySelectorAll('.agent-grid-tile')].find(t => t.dataset.run === ${JSON.stringify(a.run.id)}).querySelector('.agent-grid-tile-head button').click()`);
    const fromTile = await untilOk(nativeTitles, t => t.some(x => /Agent view: Portrait Alpha/.test(x)), 20000, 200);
    check('a grid tile opens its Agent in the popped-out Agent view window', !!fromTile, fromTile);
    // The owner's report: clicking "Agent grid" while it is popped out (the chat's header button, then
    // the command) focuses the grid's own window and never moves it into the main window.
    const mainBefore = await mainChrome();
    const chatHead = await s.editorView(`document.body.dataset.gridOnly === ''`);
    await chatHead.eval(`document.getElementById('chat-agent-grid').click()`);
    await new Promise(r => setTimeout(r, 1500));
    await command('overseer.toggleGrid');
    await new Promise(r => setTimeout(r, 1500));
    const rolesAfterClick = await roles(), mainAfterClick = await mainChrome();
    check('clicking Agent grid while it is popped out keeps it in its own window', rolesAfterClick.includes('grid') && rolesAfterClick.length === 3 && (await auxWindows()).length === 2, rolesAfterClick);
    check('clicking Agent grid while it is popped out leaves the main window\'s slots unchanged', sameLayout(mainAfterClick, mainBefore) && await slotOrder() === 'chat', { before: mainBefore.groups, after: mainAfterClick.groups, order: await slotOrder() });
    await press(gridOut);
    const gridBack = await untilOk(roles, r => !!r && !r.includes('grid') && r.length === 2, 20000, 150);
    check('Send back brings the grid back to the main window', !!gridBack, gridBack);
    await expectSlots('the grid comes back to its slot, left of Overseer chat', 'grid | chat');

    // 4. Send back the Agent view: it comes back to its slot on the left, the grid in the middle.
    const back = await s.agentView(a.run.id);
    await button(back, 'Send back'); await press(back);
    const returned = await untilOk(roles, r => !!r && r.length === 1, 20000, 150);
    const layoutBack = await untilOk(mainChrome, c => c.groups.length === 3, 10000, 200);
    check('Send back returns the Agent view to the main window', !!returned && !!layoutBack, { roles: returned, after: layoutBack?.groups });
    await expectSlots('the main window is Agent view | Agent grid | Overseer chat, left to right', 'agentView | grid | chat');
    await s.screenshot('main-window-three-slots');
    // All three in main: the grid pops out (its space shared by the others, in order), "Agent grid"
    // focuses its window and moves nothing, and Send back restores the middle slot.
    // The three slots share the main window in their fixed proportions (Agent view widest, the chat on the right).
    const threeSlots = await untilOk(mainChrome, fixedShares, 10000, 200);
    check('the three slots share the main window in their fixed proportions', !!threeSlots, (await mainChrome()).groups);
    const gridIn = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000);
    await button(gridIn, 'Pop out'); await press(gridIn);
    check('the grid pops out of the middle slot', !!(await untilOk(roles, r => r?.includes('grid') && r.length === 2, 30000, 200)));
    await expectSlots('with the grid out, the Agent view and Overseer chat keep their order', 'agentView | chat');
    const twoSlots = await mainChrome();
    await (await s.editorView(`document.body.dataset.gridOnly === ''`)).eval(`document.getElementById('chat-agent-grid').click()`);
    await new Promise(r => setTimeout(r, 1500));
    check('clicking Agent grid while it is out moves nothing in the main window', sameLayout(await mainChrome(), twoSlots) && await slotOrder() === 'agentView | chat' && (await roles()).includes('grid'), { before: twoSlots.groups, after: (await mainChrome()).groups });
    const gridOut2 = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000);
    await button(gridOut2, 'Send back'); await press(gridOut2);
    await untilOk(roles, r => !!r && r.length === 1, 20000, 150);
    await expectSlots('Send back restores the grid\'s middle slot', 'agentView | grid | chat');
    const middleBack = await untilOk(mainChrome, c => c.groups.length === 3 && sameLayout(c, threeSlots), 10000, 200);
    check('Send back restores the three slots\' bounds', !!middleBack, { before: threeSlots.groups, after: (await mainChrome()).groups });
    const again = await s.agentView(a.run.id);
    await button(again, 'Pop out'); await press(again);
    const reOut = await untilOk(roles, r => r?.includes('agentview'), 20000, 150);
    const mainTabs = [await s.editorView(`document.body.dataset.gridOnly === ''`, 5000).then(() => true, () => false)].filter(Boolean);
    const reTitles = await nativeTitles();
    check('popping out again right after Send back moves the Agent, not the conversation', !!reOut && reTitles.some(x => /Agent view: Portrait Alpha/.test(x)) && !reTitles.some(x => /Overseer conversation/.test(x)) && mainTabs.length >= 1, { roles: reOut, titles: reTitles });

    // 5. The Agent view window's size and place survive a restart (on this Mac's one fixture display).
    const list = (await nativeLists(s, [owner]))[owner];
    const workId = list.find(w => w.role === 'agentview').id;
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const want = { x: area.x + 30, y: area.y + 40, width: 640, height: Math.min(900, area.height - 80) };
    await s.quiet.main(`require('electron').BrowserWindow.fromId(${workId}).setBounds(${JSON.stringify(want)})`);
    const boundsFile = path.join(s.profile, 'overseer-window-bounds.json');
    const remembered = await until(() => { try { return JSON.parse(fs.readFileSync(boundsFile, 'utf8'))[`${owner}:agentview`]; } catch { return null; } }, r => r && r.bounds.width === want.width && r.bounds.height === want.height, 10000, 200);
    check('the Agent view window records its display and size', !!remembered?.display, remembered);
    await s.quit(); s.launch(repo, env); cdp = await s.connect(); pageSessions.clear();
    await s.waitOnline();
    // Waits for the restored window itself and its saved place, not only its role (the role is bound a
    // moment before the coordinator applies the saved bounds), so the check is not timing-dependent.
    const close = (p, q) => !!p && ['x', 'y', 'width', 'height'].every(k => Math.abs(p[k] - q[k]) <= 2);
    const restoredList = await untilOk(async () => (await nativeLists(s, [owner]))[owner], l => close(l.find(w => w.role === 'agentview')?.bounds, want), 40000, 300);
    const restored = restoredList?.map(w => w.role) || await roles();
    const restoredBounds = (restoredList || (await nativeLists(s, [owner]))[owner]).find(w => w.role === 'agentview')?.bounds;
    check('after a restart the Agent view window comes back where it was', !!restoredBounds && close(restoredBounds, want), { restored, restoredBounds, want });
    const afterRestart = await s.agentView(a.run.id);
    await button(afterRestart, 'Send back'); await press(afterRestart);
    check('Send back after a restart returns the Agent view', !!(await untilOk(roles, r => !!r && r.length === 1, 20000, 150)));
    const again2 = await s.agentView(a.run.id);
    await button(again2, 'Pop out'); await press(again2);
    await untilOk(roles, r => r?.includes('agentview'), 20000, 150);
    const againBounds = (await until(async () => (await nativeLists(s, [owner]))[owner].find(w => w.role === 'agentview'), Boolean, 10000, 150))?.bounds;
    check('popping out again uses the remembered display and size', !!againBounds && close(againBounds, want), { againBounds, want });
    const last = await s.agentView(a.run.id);
    await button(last, 'Send back'); await press(last);
    await untilOk(roles, r => r?.length === 1, 20000, 150);
    const fixedAfterRestart = await untilOk(mainChrome, fixedShares, 10000, 200) || await mainChrome();
    await expectSlots('after a restart the slots are still Agent view | Agent grid | Overseer chat', 'agentView | grid | chat');

    // 6. Overseer chat pops out with its own button: the Agent view and the grid share its space, in
    // order; Send back restores the slots, the chat on the right.
    const homeNow = await s.editorView(`document.body.dataset.gridOnly === ''`);
    check('the chat has a Pop out button in its own header', await button(homeNow, 'Pop out'));
    await press(homeNow);
    const chatOut = await untilOk(roles, r => r?.includes('overseer') && r.length === 2, 20000, 150);
    const mainChatOut = await untilOk(mainChrome, c => c.groups.length === 2, 10000, 200);
    const span = c => c.groups[c.groups.length - 1].x + c.groups[c.groups.length - 1].w - c.groups[0].x;
    check('the Agent view and the grid take Overseer chat\'s space while it is out', !!chatOut && !!mainChatOut && near(span(mainChatOut), span(fixedAfterRestart), 8), { roles: chatOut, before: fixedAfterRestart.groups, after: mainChatOut?.groups });
    await expectSlots('with Overseer chat out, the Agent view and the grid keep their order', 'agentView | grid');
    const chatWin = await s.editorView(`document.body.dataset.gridOnly === ''`);
    check('the popped-out chat has a Send back button inside its view', await button(chatWin, 'Send back'));
    const chatAux = await untilOk(auxWindows, w => w.length === 1, 15000, 200);
    if (chatAux) await shotAux(chatAux[0].session, 'popped-chat-window');
    check('the popped-out chat window has no tab strip, tab headers or breadcrumbs', !!chatAux && !chatAux[0].chrome.tabs && !chatAux[0].chrome.breadcrumbs, chatAux?.[0]?.chrome);
    await press(chatWin);
    const chatBack = await untilOk(roles, r => !!r && r.length === 1, 20000, 150);
    const layoutChat = await untilOk(mainChrome, c => c.groups.length === 3 && sameLayout(c, fixedAfterRestart), 10000, 200) || await mainChrome();
    check('Send back brings the chat back into its fixed slot', !!chatBack && !!layoutChat && sameLayout(layoutChat, fixedAfterRestart), { before: fixedAfterRestart.groups, after: layoutChat?.groups });
    await expectSlots('Overseer chat is back on the right', 'agentView | grid | chat');
    await s.screenshot('main-window-after');

    // 7. The Agent's own Chat pops out of its Agent view. The Agent view stays in main and shows Follow; the Chat tab says the chat is out.
    await s.selectRun(a.run.id);
    const chatTab = await s.agentView(a.run.id, { view: 'chat' });
    const chatPop = await chatTab.waitFor(`(() => { const b = document.getElementById('agent-chat-window'); return b && !b.hidden && b.getClientRects().length ? b.getAttribute('aria-label') : null; })()`, 20000).catch(() => null);
    check('the Agent view\'s Chat has a Pop out button', chatPop === 'Pop out', chatPop);
    const slotsBefore = await untilOk(mainChrome, c => c.groups.length === 3, 10000, 200);
    await chatTab.eval(`document.getElementById('agent-chat-window').click()`);
    const agentChatOut = await untilOk(roles, r => r?.includes('agentchat') && r.length === 2, 30000, 200);
    check('Pop out gives the Agent\'s Chat its own native window', !!agentChatOut, agentChatOut);
    const chatWindow = runId => cdp.webview(`document.body.dataset.agentChatWindow === '1' && document.body.dataset.runId === ${JSON.stringify(runId)}`, 20000);
    const acA = await chatWindow(a.run.id);
    const acTitle = await acA.waitFor(`document.querySelector('#app #title')?.textContent || null`, 20000).catch(() => null);
    check('the Agent Chat window shows that Agent\'s own conversation', acTitle === 'Portrait Alpha', acTitle);
    check('the Agent Chat window has a Send back button inside its view', await button(acA, 'Send back'));
    check('the Agent Chat window title names its Agent', (await untilOk(nativeTitles, t => t.some(x => /Agent chat: Portrait Alpha/.test(x)), 10000, 150) || []).length > 0);
    const acAux = await untilOk(auxWindows, w => w.length === 1, 15000, 200);
    check('the Agent Chat window has no tab strip, tab headers or breadcrumbs', !!acAux && !acAux[0].chrome.tabs && !acAux[0].chrome.breadcrumbs && !acAux[0].chrome.activity, acAux?.[0]?.chrome);
    const tabSaysOut = await chatTab.waitFor(`document.body.dataset.agentChatOut === '1' && !document.getElementById('agent-chat-out').hidden && !!document.getElementById('agent-chat-back').getClientRects().length && !document.querySelector('#agent-chat-body #title')`, 15000).then(() => true, () => false);
    check('the Chat tab shows the chat is out, with a button to bring it back, and renders no second copy', tabSaysOut);
    const slotsChatOut = await untilOk(mainChrome, c => c.groups.length === 3, 10000, 200);
    check('the main window keeps its fixed slots while the Agent Chat is out', !!slotsChatOut && sameLayout(slotsChatOut, slotsBefore), { before: slotsBefore?.groups, after: slotsChatOut?.groups });
    const follow = await s.agentView(a.run.id, { view: 'follow' });
    check('the main window\'s Agent view shows Follow while the Agent Chat is out', await follow.eval(`document.body.dataset.view === 'follow' && document.getElementById('follow-view').getClientRects().length > 0`));
    check('Overseer\'s chat stays in the main window beside them', (await roles()).filter(r => r !== 'main').join() === 'agentchat' && (await mainChrome()).groups.length === 3);
    await expectSlots('the Agent Chat popping out leaves the slots as they were', 'agentView | grid | chat');
    await s.screenshot('agent-chat-out-main-follow-and-chat');
    await shotAux(acAux[0].session, 'agent-chat-window');

    // Overseer's chat pops out on its own as well: Overseer chat, Agent Chat and Follow, all at once.
    const home2 = await s.editorView(`document.body.dataset.gridOnly === ''`);
    await button(home2, 'Pop out'); await press(home2);
    const three = await untilOk(roles, r => r?.includes('overseer') && r.includes('agentchat') && r.length === 3, 30000, 200);
    check('Overseer\'s chat and the Agent Chat are each in their own window, the Agent view in main', !!three && (await untilOk(mainChrome, c => c.groups.length === 2, 10000, 200)) !== null, three);
    const followStill = await s.agentView(a.run.id);
    check('Follow is still on screen in the main window', await followStill.eval(`document.body.dataset.view === 'follow' && document.getElementById('follow-view').getClientRects().length > 0`));
    await s.screenshot('three-windows-main-follow');
    const threeAux = await untilOk(auxWindows, w => w.length === 2, 15000, 200);
    if (threeAux) for (const [i, w] of threeAux.entries()) await shotAux(w.session, `three-windows-aux-${i + 1}`);
    const chatOut2 = await s.editorView(`document.body.dataset.gridOnly === ''`);
    await button(chatOut2, 'Send back'); await press(chatOut2);
    check('Overseer\'s chat goes back on its own; the Agent Chat stays out', !!(await untilOk(roles, r => !!r && !r.includes('overseer') && r.includes('agentchat') && r.length === 2, 20000, 150)));

    // Following: selecting another Agent switches the Agent Chat window to that Agent's chat.
    await s.selectRun(b.run.id, { settle: 0 });
    const followedChat = await untilOk(nativeTitles, t => t.some(x => /Agent chat: Portrait Beta/.test(x)), 20000, 200);
    const acB = await chatWindow(b.run.id).catch(() => null);
    const acBTitle = acB && await acB.waitFor(`document.querySelector('#app #title')?.textContent || null`, 20000).catch(() => null);
    check('the Agent Chat window follows the newly selected Agent', !!followedChat && acBTitle === 'Portrait Beta' && (await roles()).length === 2, { followedChat, acBTitle });
    const bTab = await s.agentView(b.run.id, { view: 'chat' });
    check('the newly selected Agent\'s Chat tab shows its chat is out', await bTab.waitFor(`document.body.dataset.agentChatOut === '1' && !document.querySelector('#agent-chat-body #title')`, 15000).then(() => true, () => false));

    // Its display and size are remembered for the next pop-out.
    const acId = (await nativeLists(s, [owner]))[owner].find(w => w.role === 'agentchat').id;
    const wantChat = { x: area.x + 60, y: area.y + 50, width: 520, height: Math.min(760, area.height - 100) };
    await s.quiet.main(`require('electron').BrowserWindow.fromId(${acId}).setBounds(${JSON.stringify(wantChat)})`);
    const chatRemembered = await until(() => { try { return JSON.parse(fs.readFileSync(boundsFile, 'utf8'))[`${owner}:agentchat`]; } catch { return null; } }, r => r && r.bounds.width === wantChat.width && r.bounds.height === wantChat.height, 10000, 200);
    check('the Agent Chat window records its display and size', !!chatRemembered?.display, chatRemembered);

    // Send back: the chat returns to the Agent view's Chat tab.
    await button(acB, 'Send back'); await press(acB);
    const chatHome = await untilOk(roles, r => !!r && r.length === 1, 20000, 150);
    const bBack = await s.agentView(b.run.id);
    const backInTab = await bBack.waitFor(`document.body.dataset.view === 'chat' && document.body.dataset.agentChatOut !== '1' && document.getElementById('agent-chat-out').hidden && document.querySelector('#agent-chat-body #title')?.textContent === 'Portrait Beta'`, 20000).then(() => true, () => false);
    check('Send back returns the chat to the Agent view\'s Chat tab', !!chatHome && backInTab, chatHome);
    check('no Agent Chat window is left after Send back', (await untilOk(auxWindows, w => w.length === 0, 10000, 200)) !== null);
    const slotsBack = await untilOk(mainChrome, c => c.groups.length === 3, 10000, 200);
    check('the fixed slots are as they were after the Agent Chat comes back', !!slotsBack && sameLayout(slotsBack, slotsBefore), { before: slotsBefore?.groups, after: slotsBack?.groups });
    // Popping it out again uses the remembered display and size; Send back once more.
    const bTab2 = await s.agentView(b.run.id, { view: 'chat' });
    await bTab2.waitFor(`!document.getElementById('agent-chat-window')?.hidden`, 15000);
    await bTab2.eval(`document.getElementById('agent-chat-window').click()`);
    const againChat = await until(async () => (await nativeLists(s, [owner]))[owner].find(w => w.role === 'agentchat'), Boolean, 30000, 200);
    check('popping the Agent Chat out again uses its remembered display and size', !!againChat && close(againChat.bounds, wantChat), { bounds: againChat?.bounds, wantChat });
    const acB2 = await chatWindow(b.run.id);
    await button(acB2, 'Send back'); await press(acB2);
    check('Send back again leaves only the main window', !!(await untilOk(roles, r => !!r && r.length === 1, 20000, 150)));

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { s.note('notifications', await cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notification-list-item')].map(t => t.innerText.replace(/\\s+/g, ' ').slice(0, 300))`)); } catch {} try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
