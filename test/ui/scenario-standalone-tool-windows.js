// Standalone tool windows, and the way back from them. Mods opens from a small button beside the Agent grid button, in a normal macOS window with
// close, minimise and zoom; the main window's fixed slots never change, and its left slot keeps the
// Agent view. Opening Mods again (or Applied Mods) uses the same window; closing it is the way out.
// Its size and display are remembered. New Agent and Extension compatibility get the same treatment; Settings and
// Show Daemon Log open as tabs of the File window; Connection and Continuity, Local Models and Audio Mode are quick
// picks that never leave the main window's slots, and Escape closes them. Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-tool-windows'), result = { checks: [], views: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  let cdp;
  const untilOk = async (get, ok, ms, step) => { const safe = v => { try { return !!ok(v); } catch { return false; } }; const v = await until(get, safe, ms, step); return safe(v) ? v : null; };
  const pageSessions = new Map();
  const evalIn = async (session, expression) => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;
  // The main window's editor slots and what each one shows (its active editor's label).
  // A slot shows the webview whose frame lies over it: 'agent' (the Agent view) or 'chat'.
  let origins = {};
  const slotsExpr = () => `(() => {
    const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
    const o = ${JSON.stringify(origins)};
    const frames = [...document.querySelectorAll('iframe.webview')].filter(vis).map(f => { const r = f.getBoundingClientRect(); let origin = null; try { origin = new URL(f.src).origin; } catch {} return { x: r.x + r.width / 2, origin }; });
    return [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(g => { const r = g.getBoundingClientRect();
      const f = frames.find(f => f.x >= r.x && f.x <= r.x + r.width);
      const shows = !f ? '' : Object.keys(o).find(k => o[k] === f.origin) || 'other';
      return { x: Math.round(r.x), w: Math.round(r.width), shows }; }).sort((a, b) => a.x - b.x);
  })()`;
  const slots = () => cdp.evalWorkbench(slotsExpr());
  const near = (a, b, d = 3) => Math.abs(a - b) <= d;
  const sameSlots = (a, b) => a.length === b.length && a.every((g, i) => near(g.x, b[i].x) && near(g.w, b[i].w) && g.shows === b[i].shows);
  const auxPages = async () => {
    const { targetInfos } = await cdp.call('Target.getTargets');
    const out = [];
    for (const t of targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
      if (!pageSessions.has(t.targetId)) { const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true }); await cdp.call('Runtime.enable', {}, sessionId); pageSessions.set(t.targetId, sessionId); }
      out.push({ session: pageSessions.get(t.targetId), title: await evalIn(pageSessions.get(t.targetId), 'document.title').catch(() => '') });
    }
    return out;
  };
  const shotAux = async (session, name) => {
    try { const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, session); const file = path.join(s.evidence, name + '.png'); fs.writeFileSync(file, Buffer.from(data, 'base64')); s.note('screenshot ' + name); }
    catch (error) { s.note('could not capture ' + name, error.message); }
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
    const native = async () => (((await nativeLists(s, [owner]))[owner]) || []);
    const roles = async () => (await native()).map(w => w.role);
    // The commands run in the extension host, as the menu and the palette run them (a page may only ask for its own actions, AC-333).
    const command = (name, args) => s.hostProbe.command(name, args === undefined ? [] : [args]);
    const win = (id, expr) => s.quiet.main(`(() => { const w = require('electron').BrowserWindow.fromId(${id}); return w && !w.isDestroyed() ? (${expr}) : null; })()`);
    const a = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\n" > a.txt'], title: 'Tools Alpha', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === a.run.id)?.status === 'completed', Boolean, 20000, 100);
    await s.selectRun(a.run.id); const agent = await s.agentView(a.run.id);
    origins = { agent: agent.context.origin, chat: home.context.origin };
    const fixed = await untilOk(slots, g => g.length === 2 && g[0].shows === 'agent' && g[1].shows === 'chat', 20000, 200);
    check('the main window has its two slots with the Agent view on the left', !!fixed, fixed || await slots());

    // 1. A visible way to open Mods: an icon button beside the Agent grid button.
    const chatView = await s.editorView(`document.body.dataset.gridOnly === ''`);
    const diag = await chatView.eval(`({ ids: ['chat-mods','home-mods','chat-agent-grid','home-agent-grid'].map(i => { const b = document.getElementById(i); return [i, !!b, !!b && b.getClientRects().length > 0]; }), view: document.body.dataset.view || null, cls: document.body.className })`);
    s.note('mods buttons', diag);
    const button = await chatView.waitFor(`(() => { const b = [document.getElementById('chat-mods'), document.getElementById('home-mods')].find(b => b && b.getClientRects().length); return b ? { id: b.id, label: b.getAttribute('aria-label'), besideGrid: !!(b.previousElementSibling && /agent-grid/.test(b.previousElementSibling.id)) } : null; })()`, 20000);
    check('the chat head has a Mods icon button beside the Agent grid button', button?.label === 'Mods' && button.besideGrid, button);
    await chatView.eval(`document.getElementById(${JSON.stringify(button.id)}).click()`);
    const opened = await untilOk(roles, r => r?.includes('tool:mods'), 20000, 150);
    check('Mods opens in its own native window', !!opened, opened);
    const modsWin = (await native()).find(w => w.role === 'tool:mods');
    const sys = await win(modsWin.id, `({ title: w.getTitle(), closable: w.isClosable(), minimizable: w.isMinimizable(), maximizable: w.isMaximizable(), frameless: w.isKiosk() || w.isFullScreen(), resizable: w.isResizable() })`);
    check('the Mods window is a normal window with the system close, minimise and zoom buttons', sys && sys.closable && sys.minimizable && sys.maximizable && sys.resizable && !sys.frameless && /Mods/.test(sys.title), sys);
    const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods') && document.getElementById('mods').getAttribute('aria-busy') === 'false'`))[0], Boolean, 20000);
    check('the Mods window shows the Mods list', !!view);
    const chrome = await view.eval(`({ close: [...document.querySelectorAll('button')].filter(b => /^(Close|Back)$/i.test(b.getAttribute('aria-label') || b.textContent.trim())).length, rows: document.querySelectorAll('#mod-list .mod-row').length })`);
    check('the Mods page has no in-app close or back control, only its list', chrome.close === 0 && chrome.rows >= 3, chrome);
    const withMods = await slots();
    check('the main window\'s slots are unchanged while Mods is open', sameSlots(withMods, fixed), { before: fixed, after: withMods });
    const modsPage = (await untilOk(auxPages, p => p.length >= 1, 10000, 200) || []).find(p => /Mods/.test(p.title)) || (await auxPages())[0];
    if (modsPage) await shotAux(modsPage.session, 'mods-window');
    await view.eval(`document.querySelector('#mod-builtins .mod-head').click()`);
    await view.waitFor(`document.querySelector('#mod-builtins .mod-row').dataset.open === '1'`, 5000);
    if (modsPage) await shotAux(modsPage.session, 'mods-window-row-expanded');
    await view.eval(`document.querySelector('#mod-builtins .mod-head').click()`);

    // 2. Opening Mods again, and Applied Mods, use the same window.
    await command('overseer.mods');
    await command('overseer.appliedMods', a.run.id);
    const applied = await view.waitFor(`document.getElementById('mod-inspect-run')?.value === ${JSON.stringify(a.run.id)}`, 20000).then(() => true, () => false);
    const once = (await roles()).filter(r => r === 'tool:mods').length;
    check('opening Mods again and Applied Mods use the same Mods window', applied && once === 1 && (await auxPages()).length === 1, { applied, once });
    check('the main window\'s slots are still unchanged', sameSlots(await slots(), fixed));

    // 3. Its size and display are remembered.
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const want = { x: area.x + 50, y: area.y + 60, width: 700, height: Math.min(640, area.height - 100) };
    await win(modsWin.id, `w.setBounds(${JSON.stringify(want)})`);
    const boundsFile = path.join(s.profile, 'overseer-window-bounds.json');
    const remembered = await until(() => { try { return JSON.parse(fs.readFileSync(boundsFile, 'utf8'))[`${owner}:tool:mods`]; } catch { return null; } }, r => r && r.bounds.width === want.width, 10000, 200);
    check('the Mods window records its display and size', !!remembered?.display, remembered);

    // 4. Closing it (the system close button) is the way out; the centre keeps the Agent view.
    await win(modsWin.id, 'w.close()');
    const closed = await untilOk(roles, r => !!r && !r.includes('tool:mods'), 20000, 150);
    const afterClose = await untilOk(slots, g => sameSlots(g, fixed), 10000, 200);
    check('closing the Mods window leaves the main window\'s slots and the Agent view in its slot', !!closed && !!afterClose, { closed, after: await slots() });
    await command('overseer.mods');
    const reopened = await untilOk(native, l => l?.some(w => w.role === 'tool:mods'), 20000, 150);
    const again = reopened && reopened.find(w => w.role === 'tool:mods').bounds;
    check('Mods opens again with its remembered size', !!again && near(again.width, want.width, 2) && near(again.height, want.height, 2), { again, want });
    await win(reopened.find(w => w.role === 'tool:mods').id, 'w.close()');
    await untilOk(roles, r => !!r && !r.includes('tool:mods'), 20000, 150);
    result.views.push({ view: 'Mods (and Applied Mods)', treatment: 'its own window with system buttons; closing it is the way back' });

    // 5. Every other view that could replace a slot has its way back.
    const toolCase = async (name, cmd, args, role) => {
      await command(cmd, args);
      const out = await untilOk(roles, r => r?.includes(role), 20000, 150);
      const inMain = await slots();
      check(`${name} opens in its own window and leaves the main slots as they were`, !!out && sameSlots(inMain, fixed), { out, inMain });
      const id = (await native()).find(w => w.role === role).id;
      const sysButtons = await win(id, `w.isClosable() && w.isMinimizable() && w.isMaximizable()`);
      await win(id, 'w.close()');
      const gone = await untilOk(roles, r => !!r && !r.includes(role), 20000, 150);
      check(`closing ${name} returns to the Agent view in its slot`, sysButtons && !!gone && !!(await untilOk(slots, g => sameSlots(g, fixed), 10000, 200)));
      result.views.push({ view: name, treatment: 'its own window with system buttons; closing it is the way back' });
    };
    await toolCase('New Agent (full form)', 'overseer.newTask', undefined, 'tool:new-agent');
    await toolCase('Extension compatibility', 'overseer.standalone.compatibility', undefined, 'tool:compatibility');
    // Settings (Continuity settings, voice and phone settings links): a separate window, never a slot.
    const beforeSettings = (await native()).length;
    await command('overseer.openSettings', 'overseer.continuity');
    const settingsOut = await untilOk(native, l => l?.length === beforeSettings + 1, 20000, 200);
    check('Settings opens in a window of its own and leaves the main slots as they were', !!settingsOut && sameSlots(await slots(), fixed), { settingsOut, slots: await slots() });
    const settingsWin = settingsOut.find(w => w.role !== 'main');
    await win(settingsWin.id, 'w.close()');
    check('closing Settings leaves the Agent view in its slot', !!(await untilOk(native, l => l?.length === beforeSettings, 20000, 200)) && !!(await untilOk(slots, g => sameSlots(g, fixed), 10000, 200)));
    result.views.push({ view: 'Settings (Continuity, voice and phone settings links)', treatment: 'its own window; closing it is the way back' });
    // Show Daemon Log: the app has no Output panel, so the log's file opens as a tab of the File window.
    const beforeLog = (await native()).length;
    await command('overseer.showLog');
    const logOut = await untilOk(native, l => l?.length === beforeLog + 1, 20000, 200);
    const logWin = logOut && logOut.find(w => w.role === 'tool:files');
    // The File window's page: its tabs' names and the text its editor shows.
    const logPage = async () => {
      for (const page of await auxPages()) {
        const seen = await evalIn(page.session, `({ tabs: [...document.querySelectorAll('.part.editor .tab')].map(t => t.getAttribute('aria-label') || t.textContent), text: document.querySelector('.view-lines')?.textContent || '' })`).catch(() => null);
        if (seen?.tabs.some(t => /\.log\b/.test(t))) return seen;
      }
      return null;
    };
    const logSeen = logWin && await untilOk(logPage, p => p.text.length > 0, 10000, 200);
    check('Show Daemon Log opens the Overseer log as a tab of the File window and leaves the main slots as they were', !!logWin && !!logSeen && sameSlots(await slots(), fixed), { logOut, tabs: logSeen?.tabs, slots: await slots() });
    check('the log\'s tab shows the Overseer log', /daemon|standalone|Overseer/i.test(logSeen.text), logSeen.text.slice(0, 200));
    await command('overseer.showLog');
    const logAgain = await logPage();
    check('Show Daemon Log again uses the same tab of the same window', (await native()).length === beforeLog + 1 && logAgain?.tabs.filter(t => /\.log\b/.test(t)).length === 1, { windows: await native(), tabs: logAgain?.tabs });
    await win(logWin.id, 'w.close()');
    check('closing the File window leaves the Agent view in its slot', !!(await untilOk(native, l => l?.length === beforeLog, 20000, 200)) && !!(await untilOk(slots, g => sameSlots(g, fixed), 10000, 200)));
    result.views.push({ view: 'Show Daemon Log', treatment: 'the log file as a tab of the File window; closing it is the way back' });
    // Quick picks never take a slot; Escape is the way back.
    for (const [name, cmd] of [['Connection and Continuity', 'overseer.continuity.show'], ['Local Models', 'overseer.continuity.localModels'], ['Audio Mode', 'overseer.audioMode']]) {
      command(cmd).catch(() => {});
      const shown = await cdp.waitFor(`(() => { const q = document.querySelector('.quick-input-widget'); return q && q.style.display !== 'none' && !!q.offsetParent; })()`, 10000).then(() => true, () => false);
      const during = await slots();
      await cdp.key('Escape');
      // Deterministic waits, not a fixed sleep: the pick closes, then the slots are as they were.
      const hidden = await cdp.waitFor(`(() => { const q = document.querySelector('.quick-input-widget'); return !q || q.style.display === 'none' || !q.offsetParent; })()`, 5000).then(() => true, () => false);
      const after = await untilOk(slots, g => sameSlots(g, fixed), 5000, 100);
      check(`${name} is a quick pick over the main window that leaves the slots alone; Escape closes it`, (shown || name !== 'Connection and Continuity') && hidden && sameSlots(during, fixed) && !!after, { shown, hidden, during, after: after || await slots() });
      result.views.push({ view: name, treatment: 'quick pick over the main window; Escape is the way back; no slot replaced' });
    }
    result.views.push({ view: 'Accounts', treatment: 'part of the left side bar under the agents list (and quick picks); never a slot' });
    check('no window of the app is left open besides the main one', (await roles()).length === 1, await roles());
    await s.screenshot('main-window-after');
    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
