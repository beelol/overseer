// Standalone app: the main window is never blocked by its own earlier session (clicking Agent grid showed "That main window has a different workspace identity. Its
// views stay open." after the app's workspace storage was moved aside). The pieces are popped in and
// out, the app quits, its workspace storage is moved aside (so Overseer's window identity is made
// afresh), and the app comes back: Agent grid, Pop out and Send back must all still work, with no
// warning. The Agent grid also closes and opens again in its middle slot (it once could not
// be closed), and stays closed across a restart.
//
//   OVERSEER_STANDALONE_TEST_BUILD=/private/tmp/.../standalone-x OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 HOME=/var/empty node test/ui/scenario-standalone-owner-identity.js
const fs = require('fs'), path = require('path'), Module = require('module');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
const { fitWidths } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const s = new Session('standalone-owner-identity'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp, owner;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  const button = (frame, label) => frame.waitFor(`(() => { const b = document.getElementById('ov-window'); return b && !b.hidden && b.getClientRects().length && b.getAttribute('aria-label') === ${JSON.stringify(label)} ? b.getAttribute('aria-label') : null; })()`, 20000).catch(() => null);
  const press = frame => frame.eval(`document.getElementById('ov-window').click()`);
  const toasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notification-list-item')].map(t => t.innerText.replace(/\\s+/g, ' ').slice(0, 300)).filter(t => /Overseer/i.test(t))`).catch(() => []);
  const settle = (ms = 2500) => new Promise(resolve => setTimeout(resolve, ms));
  const list = async () => ((await nativeLists(s, [owner]))[owner]) || [];
  const roles = async () => (await list()).map(w => w.role).sort();
  const home = () => s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
  const command = async (name, args) => (await home()).eval(`window.overseerApi.postMessage({type:'command',command:${JSON.stringify(name)},args:${JSON.stringify(args)}})`);
  // Every Overseer page in each native window and the window identity it carries (diagnostics).
  const markers = () => s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(async w => ({ id: w.id, url: w.webContents.getURL().slice(-40), owners: (await Promise.all(w.webContents.mainFrame.framesInSubtree.filter(f => /vscode-webview/.test(f.url || '')).map(f => Promise.race([f.executeJavaScript('document.body?.dataset.standaloneOwner ? document.body.dataset.standaloneOwner + " " + (document.body.dataset.gridOnly === "1" ? "grid" : document.body.dataset.gridOnly === "" ? "overseer" : document.body.dataset.embedded === "true" ? "tile:" + document.body.dataset.runId : document.body.dataset.runId ? "agent:" + document.body.dataset.runId : document.body.dataset.tool || "other") : null').catch(() => null), new Promise(r => setTimeout(() => r(null), 1000))])))).filter(Boolean) })))`).catch(error => ({ error: error.message }));
  const tabs = () => s.hostProbe.tabs();
  const column = (all, type) => all.find(t => new RegExp(type + '$').test(t.viewType || ''))?.column;
  const sizes = async () => (await cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor > .content .split-view-view')].filter(v => v.querySelector('.editor-group-container')).map(v => Math.round(v.getBoundingClientRect().width))`).catch(() => [])) || [];
  const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
  const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
  // The owner's app opens without a folder: its window identity lives in the window's own storage.
  const folder = process.env.OWNERID_FOLDER === '1' ? repo : undefined;
  const launch = async () => {
    s.launch(folder, env); cdp = await s.connect(); await s.waitOnline();
    const frame = await home(); await frame.waitFor('window.__overseer.state().loaded === true', 30000);
    owner = await frame.eval('document.body.dataset.standaloneOwner');
    return frame;
  };
  try {
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'window.restoreWindows': 'all', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    await launch();
    if (!s.quiet) throw Error('Native pop-out checks need the hidden isolated launcher');
    const first = owner;
    const a = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\n" > a.txt'], title: 'Identity Alpha', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === a.run.id)?.status === 'completed', Boolean, 20000, 100);
    await s.selectRun(a.run.id);

    // 1. The pieces pop out and come back, then the grid stays in main and the Agent view stays out.
    await s.agentView(a.run.id);
    await command('overseer.toggleGrid');
    let grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000);
    await button(grid, 'Pop out'); await press(grid);
    check('before: the Agent grid pops out', !!(await untilOk(roles, r => r.includes('grid'), 60000, 250)), await roles());
    await settle();
    grid = await s.editorView(`document.body.dataset.gridOnly === '1'`);
    await button(grid, 'Send back'); await press(grid);
    check('before: the Agent grid goes back', !!(await untilOk(roles, r => !r.includes('grid'), 30000, 250)), await roles());
    await settle();
    let view = await s.agentView(a.run.id);
    await button(view, 'Pop out'); await press(view);
    check('before: the Agent view pops out', !!(await untilOk(roles, r => r.join() === 'agentview,main', 30000, 200)), await roles());
    await settle();

    // 2. Quit, move the workspace storage aside (Overseer's window identity is made afresh), relaunch.
    await s.quit();
    const storage = path.join(s.profile, 'User', 'workspaceStorage');
    fs.renameSync(storage, storage + '.ownerid-aside');
    s.note('workspace storage moved aside', fs.readdirSync(storage + '.ownerid-aside'));
    await launch();
    s.note('window identities after the relaunch', { before: first, now: owner, markers: await markers() });
    check('after the relaunch the window has a new identity', owner !== first && /^[a-f0-9]{24}$/.test(owner), { before: first, now: owner });
    await settle(3000);
    check('after the relaunch the main window is registered', !!(await untilOk(roles, r => r.includes('main'), 30000, 300)), await roles());

    // 3. Agent grid, Pop out and Send back work, with no warning.
    await command('overseer.toggleGrid');
    grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 45000).catch(() => null);
    await settle();
    let shown = await toasts();
    s.note('window identities after Agent grid', await markers());
    check('after the relaunch Agent grid opens with no warning', !!grid && shown.length === 0, shown);
    check('after the relaunch the grid is in its middle slot', !!(await untilOk(tabs, t => column(t, 'overseer\\.grid') === 2 && column(t, 'overseer\\.center') === 3, 15000, 200)), await tabs());
    await button(grid, 'Pop out'); await press(grid);
    check('after the relaunch the Agent grid pops out', !!(await untilOk(roles, r => r.includes('grid'), 30000, 250)), await roles());
    await settle();
    grid = await s.editorView(`document.body.dataset.gridOnly === '1'`);
    await button(grid, 'Send back'); await press(grid);
    check('after the relaunch the Agent grid goes back', !!(await untilOk(roles, r => !r.includes('grid'), 30000, 250)), await roles());
    await settle();
    view = await s.agentView(a.run.id);
    if (!(await roles()).includes('agentview')) { await button(view, 'Pop out'); await press(view); }
    check('after the relaunch the Agent view is out', !!(await untilOk(roles, r => r.includes('agentview'), 30000, 250)), await roles());
    await settle();
    view = await s.agentView(a.run.id);
    await button(view, 'Send back'); await press(view);
    check('after the relaunch the Agent view goes back', !!(await untilOk(roles, r => r.join() === 'main', 30000, 250)), await roles());
    await settle();
    shown = await toasts();
    check('after the relaunch no warning was shown', shown.length === 0, shown);

    // 4. The Agent grid closes: its × and the Agent grid button. Its space goes to the Agent view and
    // Overseer chat; opening it again puts it back in the middle slot; it stays closed across a restart.
    if (process.env.OWNERID_SKIP_CLOSE !== '1') {
      check('the grid is open in the middle', !!(await untilOk(tabs, t => column(t, 'overseer\\.grid') === 2, 15000, 200)), await tabs());
      // The window disappears before Send back finishes fitting the new group.
      const withGrid = await untilOk(sizes, widths => {
        if (widths.length !== 3) return false;
        const fitted = fitWidths(['agentView', 'grid', 'chat'], {}, widths.reduce((sum, w) => sum + w, 0));
        return widths.every((w, i) => Math.abs(w - fitted[i]) <= 12);
      }, 10000, 200);
      check('Send back restores the three fitted widths before the grid closes', !!withGrid, withGrid || await sizes());
      grid = await s.editorView(`document.body.dataset.gridOnly === '1'`);
      await grid.waitFor(`(() => { const b = document.getElementById('grid-close'); return b && !b.hidden && b.getClientRects().length ? true : null; })()`, 20000);
      await grid.eval(`document.getElementById('grid-close').click()`);
      const closed = await untilOk(tabs, t => !column(t, 'overseer\\.grid') && column(t, 'overseer\\.review') === 1 && column(t, 'overseer\\.center') === 2, 15000, 200);
      check('the grid\'s × closes it; the Agent view and Overseer chat stay', !!closed, await tabs());
      const without = await untilOk(sizes, x => x.length === 2 && Math.abs(x[0] + x[1] - withGrid.reduce((p, q) => p + q, 0)) <= 8, 10000, 250);
      check('its space goes to the Agent view and Overseer chat', !!without && without[0] > withGrid[0] && without[1] > withGrid[2], { withGrid, without });
      await command('overseer.toggleGrid');
      const reopened = await untilOk(tabs, t => column(t, 'overseer\\.review') === 1 && column(t, 'overseer\\.grid') === 2 && column(t, 'overseer\\.center') === 3, 15000, 200);
      check('Agent grid opens it again in its middle slot', !!reopened, await tabs());
      const back = await untilOk(sizes, x => x.length === 3 && x.every((w, i) => Math.abs(w - withGrid[i]) <= 12), 10000, 250);
      check('it is back at its remembered width', !!back, { withGrid, now: await sizes() });
      await settle(1500);
      await command('overseer.toggleGrid');
      check('the Agent grid button closes it again', !!(await untilOk(tabs, t => !column(t, 'overseer\\.grid') && column(t, 'overseer\\.center') === 2, 15000, 200)), await tabs());
      await settle(1500);
      await s.quit(); await launch(); await settle(4000);
      const after = await tabs();
      check('after a restart the grid stays closed', !column(after, 'overseer\\.grid') && column(after, 'overseer\\.review') === 1 && column(after, 'overseer\\.center') === 2, after);
      await command('overseer.toggleGrid');
      check('after a restart Agent grid opens it in its middle slot', !!(await untilOk(tabs, t => column(t, 'overseer\\.review') === 1 && column(t, 'overseer\\.grid') === 2 && column(t, 'overseer\\.center') === 3, 15000, 200)), await tabs());
      shown = await toasts();
      check('closing and opening the grid showed no warning', shown.length === 0, shown);
    }

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { s.note('notifications', await toasts()); s.note('markers', await markers()); } catch {} try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
