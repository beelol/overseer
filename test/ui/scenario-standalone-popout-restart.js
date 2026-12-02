// Standalone app: every piece that was popped out when the app quit comes back in its own window, on the
// same display and at the same size (the popped-out Agent view did not come
// back and Reset refused with "Agentview has not restored its window identity yet"). When a piece truly
// cannot come back (its Agent was archived, or its display is gone) it is in its main-window slot again,
// with no error and nothing left stuck. The restart is repeated three times in a row.
//
//   OVERSEER_STANDALONE_TEST_BUILD=/private/tmp/.../standalone-x OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 HOME=/var/empty node test/ui/scenario-standalone-popout-restart.js
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-popout-restart'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  const button = (frame, label) => frame.waitFor(`(() => { const b = document.getElementById('ov-window'); return b && !b.hidden && b.getClientRects().length && b.getAttribute('aria-label') === ${JSON.stringify(label)} ? b.getAttribute('aria-label') : null; })()`, 20000).catch(() => null);
  const press = frame => frame.eval(`document.getElementById('ov-window').click()`);
  // Every warning or error the app showed: none is expected on any relaunch here.
  const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notification-list-item')].map(t => t.innerText.replace(/\\s+/g, ' ').slice(0, 300)).filter(t => /Overseer/i.test(t))`).catch(() => []);
  // Each pop-out finishes laying out the main window (and the focus it hands back) before the next.
  const settle = () => new Promise(resolve => setTimeout(resolve, 2500));
  const close = (p, q) => !!p && ['x', 'y', 'width', 'height'].every(k => Math.abs(p[k] - q[k]) <= 2);
  const NAMES = { agentview: 'Agent view', grid: 'Agent grid', overseer: 'Overseer chat', agentchat: 'Agent chat' };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'window.restoreWindows': 'all', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    s.launch(repo, env); cdp = await s.connect();
    if (!s.quiet) throw Error('Native pop-out checks need the hidden isolated launcher');
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const list = async () => ((await nativeLists(s, [owner]))[owner]) || [];
    const roles = async () => (await list()).map(w => w.role).sort();
    const command = async (name, args) => (await s.editorView(`document.body.dataset.gridOnly === ''`)).eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);
    const boundsFile = path.join(s.profile, 'overseer-window-bounds.json');
    const savedBounds = () => { try { return JSON.parse(fs.readFileSync(boundsFile, 'utf8')); } catch { return {}; } };
    const relaunch = async () => {
      await s.quit(); s.launch(repo, env); cdp = await s.connect();
      await s.waitOnline();
      await s.editorView(`document.body.dataset.ready === '1'`, 60000).catch(() => {});
    };
    const a = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\n" > a.txt'], title: 'Restore Alpha', prompt: '' });
    const b = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "beta line\n" > b.txt'], title: 'Restore Beta', prompt: '' });
    await until(() => s.ctl('state').runs.filter(r => [a.run.id, b.run.id].includes(r.id)).every(r => r.status === 'completed'), Boolean, 20000, 100);
    await s.selectRun(a.run.id);

    // Every popped-out piece gets its own place and size on the primary display, which the coordinator
    // records; then the app quits and relaunches, `rounds` times in a row. Each piece must come back in
    // its own window where it was, with no extra window and no warning.
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const restarts = async (pieces, rounds, label) => {
      const want = {};
      for (const [i, piece] of pieces.entries()) {
        want[piece] = { x: area.x + 20 + i * 60, y: area.y + 30 + i * 40, width: 560 + i * 30, height: Math.min(700, area.height - 200) - i * 20 };
        const id = (await list()).find(w => w.role === piece).id;
        await s.quiet.main(`require('electron').BrowserWindow.fromId(${id}).setBounds(${JSON.stringify(want[piece])})`);
      }
      const recorded = await until(savedBounds, saved => pieces.every(p => { const r = saved[`${owner}:${p}`]; return r && r.bounds.width === want[p].width && r.bounds.height === want[p].height; }), 10000, 200);
      check(`${label}: every popped-out window records its display and size`, pieces.every(p => recorded[`${owner}:${p}`]?.display), pieces.map(p => recorded[`${owner}:${p}`]?.bounds));
      for (let round = 1; round <= rounds; round++) {
        await relaunch();
        const back = await untilOk(list, l => pieces.every(p => l.some(w => w.role === p)), 45000, 300);
        const got = Object.fromEntries(pieces.map(p => [p, back?.find(w => w.role === p)?.bounds]));
        for (const piece of pieces) check(`${label}, relaunch ${round}: the ${NAMES[piece]} comes back in its own window where it was`, close(got[piece], want[piece]), { got: got[piece], want: want[piece], roles: back?.map(w => w.role) });
        await new Promise(resolve => setTimeout(resolve, 2000));
        const now = await list();
        check(`${label}, relaunch ${round}: no extra window comes back`, now.length === pieces.length + 1 && now.every(w => w.role), now.map(w => ({ role: w.role, title: w.title })));
        const shown = await toasts();
        check(`${label}, relaunch ${round}: no warning is shown`, shown.length === 0, shown);
      }
    };

    // 1. The Agent grid and the Agent view pop out with their own buttons; Overseer chat stays in the
    // main window. The grid opens in its middle slot first, then pops out.
    await s.agentView(a.run.id);
    await command('overseer.toggleGrid');
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    const column = (tabs, type) => tabs.find(t => new RegExp(type + '$').test(t.viewType || ''))?.column;
    await untilOk(() => s.hostProbe.tabs(), tabs => column(tabs, 'overseer\\.review') === 1 && column(tabs, 'overseer\\.grid') === 2 && column(tabs, 'overseer\\.center') === 3, 15000, 200);
    await button(grid, 'Pop out'); await press(grid);
    check('the Agent grid pops out', !!(await untilOk(roles, r => r.includes('grid'), 60000, 250)));
    await settle();
    const view = await s.agentView(a.run.id);
    await button(view, 'Pop out'); await press(view);
    check('the Agent view pops out beside it', !!(await untilOk(roles, r => r.join() === 'agentview,grid,main', 30000, 200)), await roles());
    await settle();

    // 2. Three relaunches in a row.
    await restarts(['agentview', 'grid'], 3, 'Agent view and grid out');
    check('after the relaunches the Agent view window shows its Agent', !!(await s.agentView(a.run.id, { ms: 30000 })));

    // 3. Both go back; the Agent chat pops out of the Agent view's Chat tab, and Overseer chat pops out.
    const outView = await s.agentView(a.run.id);
    await button(outView, 'Send back'); await press(outView);
    await untilOk(roles, r => !r.includes('agentview'), 20000, 200);
    await settle();
    const outGrid = await s.editorView(`document.body.dataset.gridOnly === '1'`);
    await button(outGrid, 'Send back'); await press(outGrid);
    check('the Agent view and the grid are back in the main window', !!(await untilOk(roles, r => r.join() === 'main', 20000, 200)), await roles());
    await settle();
    const chatTab = await s.agentView(a.run.id, { view: 'chat' });
    await chatTab.waitFor(`(() => { const b = document.getElementById('agent-chat-window'); return b && !b.hidden && b.getClientRects().length ? b.getAttribute('aria-label') : null; })()`, 20000);
    await chatTab.eval(`document.getElementById('agent-chat-window').click()`);
    check('the Agent chat pops out', !!(await untilOk(roles, r => r.join() === 'agentchat,main', 30000, 200)), await roles());
    await settle();
    const chat = await s.editorView(`document.body.dataset.gridOnly === ''`);
    await button(chat, 'Pop out'); await press(chat);
    check('Overseer chat pops out beside it', !!(await untilOk(roles, r => r.join() === 'agentchat,main,overseer', 30000, 200)), await roles());
    await settle();
    await restarts(['agentchat', 'overseer'], 3, 'Agent chat and Overseer chat out');

    // Send both back, then pop out only the Agent view for the next cases.
    const acA = await cdp.webview(`document.body.dataset.agentChatWindow === '1' && document.body.dataset.runId === ${JSON.stringify(a.run.id)}`, 20000);
    await button(acA, 'Send back'); await press(acA);
    await untilOk(roles, r => !r.includes('agentchat'), 20000, 200);
    await settle();
    const homeOut = await s.editorView(`document.body.dataset.gridOnly === ''`);
    await button(homeOut, 'Send back'); await press(homeOut);
    await untilOk(roles, r => r.join() === 'main', 20000, 200);
    await settle();
    const again = await s.agentView(a.run.id);
    await button(again, 'Pop out'); await press(again);
    check('only the Agent view is out', !!(await untilOk(roles, r => r.join() === 'agentview,main', 30000, 200)), await roles());
    await settle();

    // 3. The Agent view's Agent is archived while the app is closed: on relaunch the Agent view is in its
    // main-window slot again, with no error, and Reset has nothing stuck to refuse.
    await s.quit();
    s.ctl('task.archive', { task_id: a.run.task_id, archived: true });
    s.launch(repo, env); cdp = await s.connect(); await s.waitOnline();
    await s.editorView(`document.body.dataset.ready === '1'`, 60000);
    const archivedRoles = await untilOk(roles, r => r.join() === 'main', 30000, 300);
    check('with its Agent archived, the Agent view does not come back in its own window', !!archivedRoles, await roles());
    await new Promise(resolve => setTimeout(resolve, 3000));
    check('with its Agent archived, the Agent view window stays closed', (await roles()).join() === 'main', await roles());
    const remembered = (await s.hostProbe.tabs()).filter(t => /overseer\.review$/.test(t.viewType || ''));
    check('with its Agent archived, the Agent view is back in its main-window slot, on the left', remembered.filter(t => /Restore Alpha/.test(t.label)).every(t => t.column === 1), remembered);
    let shown = await toasts();
    check('with its Agent archived, no warning is shown', shown.length === 0, shown);
    await command('overseer.windows.reset');
    await new Promise(resolve => setTimeout(resolve, 2500));
    shown = await toasts();
    check('Reset then runs without an error', shown.length === 0 && (await roles()).join() === 'main', { shown, roles: await roles() });
    s.ctl('task.archive', { task_id: a.run.task_id, archived: false });

    // 4. The Agent view pops out again, for the display check below.
    await s.selectRun(b.run.id);
    const viewB = await s.agentView(b.run.id);
    await button(viewB, 'Pop out'); await press(viewB);
    check('the Agent view pops out again', !!(await untilOk(roles, r => r.includes('agentview'), 30000, 200)));
    await until(savedBounds, saved => !!saved[`${owner}:agentview`]?.bounds, 10000, 200);

    // 5. Its display is gone: the saved record names a display that is not connected, far away from any.
    await s.quit();
    const gone = savedBounds(), rec = gone[`${owner}:agentview`];
    gone[`${owner}:agentview`] = { ...rec, display: '987654', frame: { x: 20000, y: 20000, width: 1111, height: 777 }, bounds: { x: 20100, y: 20100, width: rec.bounds.width, height: rec.bounds.height } };
    fs.writeFileSync(boundsFile, JSON.stringify(gone, null, 2));
    s.launch(repo, env); cdp = await s.connect(); await s.waitOnline();
    await s.editorView(`document.body.dataset.ready === '1'`, 60000);
    const slotBack = await untilOk(async () => ({ roles: await roles(), tabs: await s.hostProbe.tabs() }), x => x.roles.join() === 'main' && x.tabs.some(t => /overseer\.review$/.test(t.viewType || '') && /Restore Beta/.test(t.label)), 45000, 300);
    check('with its display gone, the Agent view is back in its main-window slot', !!slotBack, { roles: await roles() });
    await new Promise(resolve => setTimeout(resolve, 1500));
    shown = await toasts();
    check('with its display gone, no warning is shown', shown.length === 0, shown);

    // 6. The app is killed, not quit (an update or a crash), right after the Agent view popped out:
    // Code OSS may not have saved its window. It still comes back in its own window, with no warning.
    await s.selectRun(b.run.id);
    const viewK = await s.agentView(b.run.id);
    await button(viewK, 'Pop out'); await press(viewK);
    check('the Agent view pops out before the app is killed', !!(await untilOk(roles, r => r.join() === 'agentview,main', 30000, 200)), await roles());
    const wantKilled = { x: area.x + 50, y: area.y + 50, width: 600, height: Math.min(640, area.height - 200) };
    await s.quiet.main(`require('electron').BrowserWindow.fromId(${(await list()).find(w => w.role === 'agentview').id}).setBounds(${JSON.stringify(wantKilled)})`);
    await until(savedBounds, saved => saved[`${owner}:agentview`]?.bounds.width === wantKilled.width, 10000, 200);
    await s.quiet.main(`setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50), true`).catch(() => {});
    await s.quit();
    s.launch(repo, env); cdp = await s.connect(); await s.waitOnline();
    const killedBack = await untilOk(list, l => l.some(w => w.role === 'agentview'), 45000, 300);
    check('after the app was killed the Agent view comes back in its own window where it was', close(killedBack?.find(w => w.role === 'agentview')?.bounds, wantKilled), { got: killedBack?.map(w => ({ role: w.role, bounds: w.bounds })), want: wantKilled });
    await new Promise(resolve => setTimeout(resolve, 2000));
    const afterKill = await list();
    check('after the app was killed no extra window comes back', afterKill.length === 2 && afterKill.every(w => w.role), afterKill.map(w => ({ role: w.role, title: w.title })));
    shown = await toasts();
    check('after the app was killed no warning is shown', shown.length === 0, shown);

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { s.note('notifications', await toasts()); } catch {} try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
