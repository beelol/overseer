// Standalone app: the dividers between the main window's slots can be dragged. Checked with real mouse drags on the dividers of a hidden isolated app:
// 1. the defaults (about two thirds / one third, or 47/29/24 with the grid) after startup and after
//    the window is resized;
// 2. dragging the divider between the Agent view and Overseer chat changes their widths, which keep
//    their proportions when the window is resized, after a pop-out and Send back and after a relaunch;
// 3. with the grid, the Agent view and the chat keep the owner's proportion, the grid | chat divider
//    drags too, and the grid's pop-out and Send back keep the three widths;
// 4. no piece can be dragged narrower than its minimum (Overseer chat 280 px, the Agent view 360 px);
// 5. split, move, join and close commands still change nothing, and no piece has a tab to drag;
// 6. Reset Overseer Layout restores the default proportions.
//
//   OVERSEER_STANDALONE_TEST_BUILD=/private/tmp/.../standalone-x OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 HOME=/var/empty node test/ui/scenario-standalone-resize-slots.js
const fs = require('fs'), path = require('path'), Module = require('module');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
// The app's own sizing rule, for the expected widths (its editor API is not needed for it).
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { fitWidths, MIN_WIDTH } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const s = new Session('standalone-resize-slots'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const button = (frame, label) => frame.waitFor(`(() => { const b = document.getElementById('ov-window'); return b && !b.hidden && b.getClientRects().length && b.getAttribute('aria-label') === ${JSON.stringify(label)} ? b.getAttribute('aria-label') : null; })()`, 20000).catch(() => null);
  const press = frame => frame.eval(`document.getElementById('ov-window').click()`);
  // The main window's editor groups and the dividers between them, as the owner sees them.
  const layout = () => cdp.evalWorkbench(`(() => {
    const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
    const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width) }; }).sort((a, b) => a.x - b.x);
    const editor = document.querySelector('.part.editor').getBoundingClientRect();
    const sashes = [...document.querySelectorAll('.part.editor .monaco-sash.vertical')].filter(vis).map(e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, live: getComputedStyle(e).pointerEvents !== 'none' && !e.classList.contains('disabled') }; })
      .filter(p => p.x > editor.left + 4 && p.x < editor.right - 4).sort((a, b) => a.x - b.x);
    return { groups, sashes, width: groups.reduce((sum, g) => sum + g.w, 0), dragTabs: [...document.querySelectorAll('.part.editor .tab[draggable="true"]')].filter(vis).length };
  })()`);
  const shares = l => l.groups.map(g => g.w / l.width);
  const near = (a, b, d) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= d);
  const PIECES = { 2: ['agentView', 'chat'], 3: ['agentView', 'grid', 'chat'] };
  const defaults = l => fitWidths(PIECES[l.groups.length], {}, l.width).map(w => w / l.width);
  const atDefaults = l => !!l && l.groups.length >= 2 && near(shares(l), defaults(l), 0.012);
  // A real drag of one divider by the mouse, in steps, held still at the end, then released.
  const drag = async (index, dx) => {
    const l = await layout(), sash = l.sashes[index];
    if (!sash) throw Error(`no divider ${index}: ${JSON.stringify(l)}`);
    s.note('drag divider', { index, dx, at: sash, hit: await cdp.evalWorkbench(`(() => { const e = document.elementFromPoint(${sash.x}, ${sash.y}); return e ? e.tagName + '.' + e.className : null; })()`) });
    const send = (type, x, extra = {}) => cdp.call('Input.dispatchMouseEvent', { type, x, y: sash.y, button: 'left', ...extra }, cdp.workbench);
    await send('mouseMoved', sash.x, { button: 'none' });
    await send('mousePressed', sash.x, { clickCount: 1, buttons: 1 });
    for (let i = 1; i <= 10; i++) { await send('mouseMoved', sash.x + dx * i / 10, { buttons: 1 }); await wait(40); }
    await wait(200);
    await send('mouseReleased', sash.x + dx, { clickCount: 1 });
    // The app takes the new widths once the divider has held still.
    await wait(2500);
    return layout();
  };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'window.restoreWindows': 'all', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    s.launch(repo, env); cdp = await s.connect();
    if (!s.quiet) throw Error('Native window checks need the hidden isolated launcher');
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const roles = async () => (((await nativeLists(s, [owner]))[owner]) || []).map(w => w.role);
    const mainBounds = async bounds => {
      const id = (((await nativeLists(s, [owner]))[owner]) || []).find(w => w.role === 'main')?.id;
      if (!id) throw Error('no main window');
      await s.quiet.main(`require('electron').BrowserWindow.fromId(${id}).setBounds(${JSON.stringify(bounds)})`);
    };
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const sized = width => ({ x: area.x, y: area.y, width: Math.min(width, area.width), height: Math.min(900, area.height) });
    const command = async name => (await s.editorView(`document.body.dataset.gridOnly === ''`)).eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:[]})`);
    const relaunch = async () => { await s.quit(); s.launch(repo, env); cdp = await s.connect(); await s.waitOnline(); await s.editorView(`document.body.dataset.ready === '1'`, 60000).catch(() => {}); };
    const a = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\n" > a.txt'], title: 'Resize Alpha', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === a.run.id)?.status === 'completed', Boolean, 20000, 100);
    await s.selectRun(a.run.id);
    await s.agentView(a.run.id);

    // 1. The defaults after startup and after the window is resized.
    const start = await untilOk(layout, l => l.groups.length === 2 && atDefaults(l), 20000, 250) || await layout();
    await s.screenshot('defaults-after-startup');
    check('after startup the Agent view and Overseer chat have the default widths', atDefaults(start), { shares: shares(start), want: defaults(start), groups: start.groups });
    check('the divider between the Agent view and Overseer chat can be dragged', start.sashes.length === 1 && start.sashes[0].live, start.sashes);
    await mainBounds(sized(1700));
    const wide = await untilOk(layout, l => Math.abs(l.width - start.width) > 50 && atDefaults(l), 15000, 250) || await layout();
    check('after a window resize the defaults keep their proportions', Math.abs(wide.width - start.width) > 50 && atDefaults(wide), { before: start.groups, after: wide.groups, shares: shares(wide) });

    // 2. The owner drags the divider: their widths, kept through a resize, a pop-out and Send back.
    await wait(2000);
    const dragged = await drag(0, -260);
    check('dragging the divider makes the Agent view narrower and the chat wider', Math.abs((wide.groups[0].w - dragged.groups[0].w) - 260) < 25 && dragged.groups[1].w > wide.groups[1].w + 200, { before: wide.groups, after: dragged.groups });
    const chosen = shares(dragged);
    await wait(1500);
    const held = await layout();
    check('the dragged widths stay (nothing puts the old sizes back)', near(shares(held), chosen, 0.006), { chosen, now: shares(held) });
    await s.screenshot('dragged-divider');
    await mainBounds(sized(1300));
    const narrower = await untilOk(layout, l => Math.abs(l.width - dragged.width) > 50 && near(shares(l), chosen, 0.012), 15000, 250) || await layout();
    check('after a window resize the chosen widths keep their proportions', Math.abs(narrower.width - dragged.width) > 50 && near(shares(narrower), chosen, 0.012), { chosen, now: shares(narrower), groups: narrower.groups });
    await mainBounds(sized(1700));
    await untilOk(layout, l => Math.abs(l.width - dragged.width) < 4, 15000, 250);
    const view = await s.agentView(a.run.id);
    await button(view, 'Pop out'); await press(view);
    check('the Agent view pops out', !!(await untilOk(roles, r => r?.includes('agentview'), 20000, 200)));
    await untilOk(layout, l => l.groups.length === 1, 10000, 200);
    const outView = await s.agentView(a.run.id);
    await button(outView, 'Send back'); await press(outView);
    await untilOk(roles, r => r?.length === 1, 20000, 200);
    const back = await untilOk(layout, l => l.groups.length === 2 && near(shares(l), chosen, 0.012), 15000, 250) || await layout();
    check('after a pop-out and Send back the Agent view and the chat have the chosen widths', near(shares(back), chosen, 0.012), { chosen, now: shares(back), groups: back.groups });

    // The chosen widths survive a relaunch.
    await relaunch();
    const relaunched = await untilOk(layout, l => l.groups.length === 2 && near(shares(l), chosen, 0.012), 30000, 300) || await layout();
    await s.screenshot('chosen-after-relaunch');
    check('after a relaunch the chosen widths are kept', relaunched.groups.length === 2 && near(shares(relaunched), chosen, 0.012), { chosen, now: shares(relaunched), groups: relaunched.groups });

    // 3. The grid between them: the Agent view and the chat keep the owner's proportion to each other.
    await command('overseer.toggleGrid');
    await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    const three = await untilOk(layout, l => l.groups.length === 3 && Math.abs(l.groups[0].w / l.groups[2].w - chosen[0] / chosen[1]) < 0.06, 20000, 250) || await layout();
    check('with the grid open, the Agent view and the chat keep the chosen proportion', three.groups.length === 3 && Math.abs(three.groups[0].w / three.groups[2].w - chosen[0] / chosen[1]) < 0.06, { chosen, groups: three.groups });
    check('both dividers can be dragged with the grid open', three.sashes.length === 2 && three.sashes.every(x => x.live), three.sashes);
    const gridDragged = await drag(1, 120);
    check('dragging the grid | chat divider makes the grid wider and the chat narrower', gridDragged.groups[1].w > three.groups[1].w + 90 && gridDragged.groups[2].w < three.groups[2].w - 90 && Math.abs(gridDragged.groups[0].w - three.groups[0].w) < 6, { before: three.groups, after: gridDragged.groups });
    const chosen3 = shares(gridDragged);
    const gridView = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000);
    await button(gridView, 'Pop out'); await press(gridView);
    check('the grid pops out', !!(await untilOk(roles, r => r?.includes('grid'), 30000, 200)));
    await untilOk(layout, l => l.groups.length === 2, 10000, 200);
    const gridOut = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000);
    await button(gridOut, 'Send back'); await press(gridOut);
    await untilOk(roles, r => r?.length === 1, 20000, 200);
    const gridBack = await untilOk(layout, l => l.groups.length === 3 && near(shares(l), chosen3, 0.012), 15000, 250) || await layout();
    check('after the grid\'s pop-out and Send back the three slots have the chosen widths', near(shares(gridBack), chosen3, 0.012), { chosen3, now: shares(gridBack), groups: gridBack.groups });
    await s.screenshot('three-slots-chosen');

    // 4. Minimum widths: the chat and the Agent view cannot be squeezed to nothing.
    const squeezedChat = await drag(1, 2000);
    const chatMin = await untilOk(layout, l => l.groups[2].w >= MIN_WIDTH.chat - 3, 10000, 250) || await layout();
    check(`Overseer chat cannot be dragged narrower than ${MIN_WIDTH.chat} px`, Math.abs(chatMin.groups[2].w - MIN_WIDTH.chat) <= 3, { right: squeezedChat.groups, settled: chatMin.groups });
    await drag(0, -2000);
    const viewMin = await untilOk(layout, l => l.groups[0].w >= MIN_WIDTH.agentView - 3, 10000, 250) || await layout();
    check(`the Agent view cannot be dragged narrower than ${MIN_WIDTH.agentView} px`, Math.abs(viewMin.groups[0].w - MIN_WIDTH.agentView) <= 3, viewMin.groups);
    await s.screenshot('minimum-widths');

    // 5. Resizing is the only change: split, move, join and close still change nothing.
    const lockedBefore = await layout();
    for (const title of ['View: Split Editor Right', 'View: Join All Editor Groups', 'View: Close All Editors', 'View: Close Editor', 'View: Move Editor into Next Group', 'View: Move Editor Group Left', 'View: Reset Editor Group Sizes'])
      await cdp.command(title).catch(error => s.note('command refused', { title, error: error.message }));
    await wait(1500);
    const lockedAfter = await layout();
    check('split, move, join, close and even-widths commands leave the slots as they were', lockedAfter.groups.length === 3 && near(lockedAfter.groups.map(g => g.w), lockedBefore.groups.map(g => g.w), 3) && (await roles()).length === 1, { before: lockedBefore.groups, after: lockedAfter.groups });
    check('no piece has a tab to drag into another slot', lockedAfter.dragTabs === 0, lockedAfter.dragTabs);

    // 6. Reset Overseer Layout: the default proportions again.
    await cdp.command('Overseer: Reset Overseer Layout');
    const reset = await untilOk(layout, l => l.groups.length === 3 && atDefaults(l), 20000, 250) || await layout();
    await s.screenshot('after-reset');
    check('Reset Overseer Layout restores the default widths', reset.groups.length === 3 && atDefaults(reset), { shares: shares(reset), want: defaults(reset), groups: reset.groups });
    await relaunch();
    const resetRelaunched = await untilOk(layout, l => l.groups.length >= 2 && atDefaults(l), 30000, 300) || await layout();
    check('after Reset and a relaunch the defaults stay', atDefaults(resetRelaunched), { shares: shares(resetRelaunched), groups: resetRelaunched.groups });

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
