// Packaged-UI scenario for AC-264 in the standalone app: the standalone app
// is the one Overseer layout, permanently: the agents list on the left, the Agent view wide in the
// middle (with the Agent grid beside it when open) and Overseer chat on the right, each in its fixed
// slot. There is no layout to toggle. Reset Overseer Layout (`overseer.resetLayout`) puts every piece
// back in its slot after the owner has moved things around. Fixture agents only, no paid turn.
//   1. The fixed slots at startup: agents list ("Hierarchy"), Agent view | Overseer chat at the
//      default widths, no tab rows and no other window.
//   2. Clutter: the Agent grid opened, a divider dragged, and a stray editor left in a fixed slot.
//      (Reset also gathers pieces popped out into their own windows, but it hands each window the
//      document focus first, which a hidden test window never gets: "That workspace window does not
//      have exclusive document focus". That part needs a visible, focused run.)
//   3. Reset Overseer Layout: every piece is back in its own slot of the one window (Agent view |
//      grid | Overseer chat at the default widths), the stray editor is closed, the agents list is in the side bar, and the right slot is still Overseer's conversation.
//   4. Screenshots at 1920×1080 and 1440×900 in the three Overseer themes.
const fs = require('fs'), path = require('path'), Module = require('module');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { fitWidths } = require('../../extension/src/standalone-windows'); Module._load = load;

(async () => {
  const s = new Session('overseer-window'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only (VS Code is retired)'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  let cdp;
  // The main window as the owner sees it: its slots (editor groups), dividers, tab rows and side bar.
  const layout = () => cdp.evalWorkbench(`(() => {
    const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
    const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; }).sort((a, b) => a.x - b.x);
    const editor = document.querySelector('.part.editor').getBoundingClientRect();
    const sashes = [...document.querySelectorAll('.part.editor .monaco-sash.vertical')].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })
      .filter(p => p.x > editor.left + 4 && p.x < editor.right - 4).sort((a, b) => a.x - b.x);
    const sections = [...document.querySelectorAll('.part.sidebar .pane-header')].filter(vis).map(h => (h.querySelector('.title')?.textContent || h.textContent).trim());
    const tabs = [...document.querySelectorAll('.part.editor .tabs-container .tab')].filter(vis).length;
    return { groups, sashes, width: groups.reduce((sum, g) => sum + g.w, 0), sections, tabs, frames: [...document.querySelectorAll('iframe.webview')].filter(vis).map(f => { const r = f.getBoundingClientRect(); return { src: f.src, x: r.x + r.width / 2 }; }) };
  })()`);
  const shares = l => l.groups.map(g => g.w / l.width);
  const PIECES = { 2: ['agentView', 'chat'], 3: ['agentView', 'grid', 'chat'] };
  const defaults = l => PIECES[l.groups.length] ? fitWidths(PIECES[l.groups.length], {}, l.width).map(w => w / l.width) : [];
  const atDefaults = l => !!l && !!PIECES[l.groups.length] && shares(l).every((x, i) => Math.abs(x - defaults(l)[i]) <= 0.012);
  // Which slot (0, 1, 2 from the left) holds the webview of `frame`, or -1 when it is not in the main window.
  const slotOf = (l, frame) => {
    const origin = frame?.context?.origin || '';
    const f = origin && l.frames.find(x => x.src.startsWith(origin));
    return f ? l.groups.findIndex(g => f.x > g.x && f.x < g.x + g.w) : -1;
  };
  const drag = async (index, dx) => {
    const l = await layout(), sash = l.sashes[index];
    if (!sash) throw Error(`no divider ${index}: ${JSON.stringify(l.sashes)}`);
    const send = (type, x, extra = {}) => cdp.call('Input.dispatchMouseEvent', { type, x, y: sash.y, button: 'left', ...extra }, cdp.workbench);
    await send('mouseMoved', sash.x, { button: 'none' });
    await send('mousePressed', sash.x, { clickCount: 1, buttons: 1 });
    for (let i = 1; i <= 10; i++) { await send('mouseMoved', sash.x + dx * i / 10, { buttons: 1 }); await wait(40); }
    await wait(200);
    await send('mouseReleased', sash.x + dx, { clickCount: 1 });
    await wait(2500); // the app takes the new widths once the divider has held still
    return layout();
  };
  try {
    const repo = makeRepo(path.join(s.root, 'ws-repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'window.restoreWindows': 'all' });
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    if (!s.quiet) throw Error('Native window checks need the hidden isolated launcher');
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const roles = async () => (((await nativeLists(s, [owner]))[owner]) || []).map(w => w.role);
    const host = s.hostProbe;
    const stray = async () => (await host.tabs()).filter(t => !/overseer\./.test(t.viewType || '') && !/^overseer-inspection:/.test(t.uri || ''));
    // A webview command with no arguments sends none (webview-commands.js refuses an args array).
    const command = name => home.eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)}})`);

    const finished = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "sed -i '' 's/^L3: original$/L3: done/' b.txt; echo done"], prompt: '', title: 'Finished edit' });
    await until(() => s.ctl('state').runs.find(r => r.id === finished.run.id)?.status, st => st === 'completed', 20000, 100);
    await s.selectRun(finished.run.id);
    const agent = await s.agentView(finished.run.id);

    // ---------- 1. The fixed slots.
    const start = await untilOk(layout, l => l.groups.length === 2 && atDefaults(l), 20000, 250) || await layout();
    const startRoles = await roles();
    check('the one Overseer layout at startup: the agents list, the Agent view | Overseer chat at the default widths, no tab row, one window',
      start.groups.length === 2 && atDefaults(start) && slotOf(start, agent) === 0 && slotOf(start, home) === 1 && start.sections.some(t => /^hierarchy$/i.test(t)) && start.tabs === 0 && startRoles.length === 1,
      { groups: start.groups, shares: shares(start), sections: start.sections, tabs: start.tabs, roles: startRoles, agent: slotOf(start, agent), chat: slotOf(start, home) });
    await s.screenshot('slots-at-startup');

    // ---------- 2. Clutter: the grid opened, a divider dragged, an untitled editor.
    await command('overseer.toggleGrid');
    await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    const three = await untilOk(layout, l => l.groups.length === 3, 20000, 250) || await layout();
    const dragged = await drag(0, -220);
    await host.command('workbench.action.files.newUntitledFile');
    const strayIn = await untilOk(stray, t => t.length === 1, 10000, 150);
    const cluttered = await layout();
    // An untitled editor opens as a tab of the File window (its own window), never in a slot.
    check('clutter: the grid opened, a divider dragged, an untitled editor in the File window, not a slot',
      three.groups.length === 3 && !atDefaults(dragged) && strayIn?.length === 1 && cluttered.groups.length === 3 && (await roles()).includes('tool:files'),
      { three: three.groups, dragged: shares(dragged), roles: await roles(), stray: strayIn, now: cluttered.groups });
    await s.screenshot('cluttered');

    // ---------- 3. Reset Overseer Layout: every piece back in its slot.
    await cdp.command('Overseer: Reset Overseer Layout');
    // One main window holds the pieces; the File window, with the owner's untitled editor, is left as it is.
    const oneWindow = await untilOk(roles, r => r?.filter(x => x !== 'tool:files').join() === 'main', 30000, 250);
    const afterReset = await stray();
    const reset = await untilOk(layout, l => l.groups.length === 3 && atDefaults(l), 20000, 250) || await layout();
    const agentBack = await s.agentView(finished.run.id).catch(() => null);
    const gridBack = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000).catch(() => null);
    const chatBack = await s.editorView(`document.body.dataset.gridOnly === ''`, 20000).catch(() => null);
    const placed = { agentView: slotOf(reset, agentBack), grid: slotOf(reset, gridBack), chat: slotOf(reset, chatBack) };
    await s.screenshot('after-reset');
    check('Reset puts every piece back in its slot: Agent view | Agent grid | Overseer chat in the one window at the default widths',
      !!oneWindow && reset.groups.length === 3 && atDefaults(reset) && placed.agentView === 0 && placed.grid === 1 && placed.chat === 2,
      { roles: await roles(), groups: reset.groups, shares: shares(reset), want: defaults(reset), placed });
    check('Reset leaves no tab row in the main window and the untitled editor in the File window', afterReset?.length === 1 && reset.tabs === 0 && (await roles()).includes('tool:files'), { stray: afterReset, tabs: reset.tabs, roles: await roles() });
    check('Reset leaves the agents list in the side bar', reset.sections.some(t => /^hierarchy$/i.test(t)), reset.sections);
    const conversation = chatBack && await chatBack.eval(`window.__overseer?.mode?.()`).catch(() => null);
    check("Overseer chat is still Overseer's conversation after Reset (not an agent's)", conversation === 'composer', conversation);

    // With the grid closed again the two slots return to their defaults too.
    await command('overseer.toggleGrid');
    const two = await untilOk(layout, l => l.groups.length === 2 && atDefaults(l), 20000, 250) || await layout();
    check('closing the grid leaves the Agent view | Overseer chat at the default widths', two.groups.length === 2 && atDefaults(two) && slotOf(two, agentBack) === 0 && slotOf(two, chatBack) === 1, { groups: two.groups, shares: shares(two) });

    // The look, at two window sizes in the three Overseer themes.
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const mainId = (((await nativeLists(s, [owner]))[owner]) || []).find(w => w.role === 'main')?.id;
    const themed = [];
    for (const [theme, tag] of [['Overseer Dark', 'dark'], ['Overseer Light', 'light'], ['Overseer', 'overseer']]) {
      s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'window.restoreWindows': 'all', 'workbench.colorTheme': theme });
      const ok = !!chatBack && await chatBack.waitFor(`document.body.dataset.vscodeThemeName === ${JSON.stringify(theme)}`, 15000).then(() => true, () => false);
      for (const [w, h] of [[1920, 1080], [1440, 900]]) {
        if (mainId) await s.quiet.main(`require('electron').BrowserWindow.fromId(${mainId}).setBounds(${JSON.stringify({ x: area.x, y: area.y, width: Math.min(w, area.width), height: Math.min(h, area.height) })})`);
        await wait(1200);
        await s.screenshot(`layout-${tag}-${w}x${h}`);
      }
      themed.push({ theme, ok });
    }
    check('the layout in the three Overseer themes at 1920×1080 and 1440×900 (screenshots)', themed.every(t => t.ok), themed);

    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); await s.stopDaemonAndWait().catch(() => s.stopDaemon());
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
