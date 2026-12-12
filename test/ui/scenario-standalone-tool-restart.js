// A tool window open when the app quits: after a restart an extra
// blank "Overseer" window came back, 1024×768, empty but for Lock Group and Close Group. It was the
// Phone Access window (Show Devices) restored by the workbench as an empty editor group. A tool
// window comes back with its content or not at all. Each tool window (Phone Access, Mods, New Agent)
// is opened, the app quits and relaunches twice, and every window of the workspace afterwards must
// be a piece of Overseer or a tool showing its page: no empty editor group anywhere. Hidden fixture
// windows only; no paid turn.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-tool-restart'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'window.restoreWindows': 'all', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    let owner;
    const launch = async () => {
      s.launch(repo, env); cdp = await s.connect(); await s.waitOnline();
      const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
      await home.waitFor('window.__overseer.state().loaded === true', 30000);
      owner = await home.eval('document.body.dataset.standaloneOwner');
    };
    await launch();
    if (!s.quiet) throw Error('Native window checks need the hidden isolated launcher');
    const list = async () => (((await nativeLists(s, [owner]))[owner]) || []);
    // The commands run in the extension host, as the menu and the palette run them (a page may only ask for its own actions, AC-333).
    const command = name => s.hostProbe.command(name);
    // Every native window of the app, with what its workbench shows: editor groups, tabs and pages.
    const windows = () => s.quiet.main(`Promise.all(require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(async w => ({ id: w.id, title: w.getTitle(), bounds: w.getBounds(),
      parts: await Promise.race([w.webContents.executeJavaScript("({ groups: document.querySelectorAll('.part.editor .editor-group-container').length, tabs: document.querySelectorAll('.part.editor .tab').length, editors: document.querySelectorAll('.part.editor .editor-instance').length, webviews: document.querySelectorAll('iframe.webview, webview').length })").catch(() => null), new Promise(r => setTimeout(() => r(null), 1500))]) })))`);
    const empty = all => all.filter(w => w.parts && w.parts.tabs === 0 && w.parts.editors === 0);

    // 1. Phone Access (Show Devices), Mods and New Agent each open in a window of their own.
    for (const [cmd, role] of [['overseer.showDevices', 'tool:pairing'], ['overseer.mods', 'tool:mods'], ['overseer.newTask', 'tool:new-agent']]) {
      await command(cmd);
      check(`${cmd} opens its tool window`, !!(await untilOk(list, l => l.some(w => w.role === role), 30000, 250)), (await list()).map(w => w.role));
    }
    const before = await windows();
    s.note('windows before quitting', before);

    // 2. Quit with the tool windows open, relaunch, twice.
    for (let round = 1; round <= 2; round++) {
      await s.quit(); await launch();
      // The workbench restores auxiliary windows a moment after the extension starts, and Overseer
      // settles them on launch: wait until the window set has been stable for 3 s.
      let last = '', stableSince = Date.now(), now;
      for (const end = Date.now() + 45000; Date.now() < end;) {
        now = await windows();
        const key = JSON.stringify(now.map(w => [w.id, w.title, w.parts]));
        if (key !== last) { last = key; stableSince = Date.now(); }
        else if (Date.now() - stableSince >= 3000) break;
        await new Promise(r => setTimeout(r, 300));
      }
      s.note(`windows after relaunch ${round}`, now);
      await s.screenshot(`relaunch-${round}`);
      // Each other window as it looks, for the owner (an empty group shows only Lock Group and Close Group).
      for (const w of now.filter(w => w.parts && w.parts.groups === 1 && !/^Overseer — /.test(w.title))) {
        const png = await s.quiet.main(`require('electron').BrowserWindow.fromId(${w.id})?.capturePage().then(i => i.toPNG().toString('base64'))`).catch(() => null);
        if (png) fs.writeFileSync(path.join(s.evidence, `relaunch-${round}-window-${w.id}.png`), Buffer.from(png, 'base64'));
      }
      check(`relaunch ${round}: no empty window comes back (no editor group without its page)`, empty(now).length === 0, now);
      const roles = await list();
      check(`relaunch ${round}: every window of the workspace is Overseer's main window or a tool showing its page`,
        now.every(w => roles.some(r => r.id === w.id && r.role) || (w.parts && w.parts.webviews > 0)), { now, roles });
    }
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
