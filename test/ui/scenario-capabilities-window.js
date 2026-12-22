// Show Harness Capabilities, from the Hierarchy's … menu, opens a read-only page in the File window,
// as Show Daemon Log does. The main window keeps its pieces, the page is never unsaved, and its
// window closes with nothing asked. The hidden standalone app, no agents needed (no paid turn).
// Screenshots in Overseer Dark and Light.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');
// The page's window: the File window, which Overseer names "Files".
const PAGE_WINDOW = /Harness capabilities|Overseer — Files/i;

(async () => {
  const s = new Session('capabilities-window');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await s.openOverseerView();
    const windows = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.isVisible()).map(w => ({ id: w.id, title: w.getTitle() }))`);
    const mainTitle = () => cdp.evalWorkbench('document.title');
    // The sidebar can be ready before the main editor exists. Compare the actual
    // Overseer layout before and after opening the page.
    const ready = groups => groups?.flat().includes('*Overseer');
    const slots = await until(() => s.editorSlots(), ready, 15000, 150);
    if (!ready(slots)) throw new Error('The main Overseer editor did not open');
    const before = { slots, title: await mainTitle() };
    const mainIds = (await windows()).map(w => w.id);

    // ---------- The Hierarchy's … menu, Show Harness Capabilities (a menu drawn in the window).
    const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
    const ITEMS = `(() => { const out = []; const walk = root => { for (const e of root.querySelectorAll('*')) { if (e.classList && e.classList.contains('action-label') && e.closest('.monaco-menu') && e.getBoundingClientRect().width > 0) out.push(e); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(document); return out; })()`;
    const CAPS = `${ITEMS}.find(a => /^Show Harness Capabilities/.test(a.getAttribute('aria-label') || a.textContent.trim()))`;
    const at = `(() => { const a = ${CAPS}; if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`;
    // Startup can dismiss the menu after its item first appears. Reopen only
    // before choosing the item. A missing window after a choice must still fail.
    const focusState = `(() => {
      const a = ${CAPS};
      if (!a) return 'gone';
      return a.closest('.action-item')?.classList.contains('focused') ? 'focused' : null;
    })()`;
    let chosen = false;
    for (let attempt = 0; attempt < 4 && !chosen; attempt++) {
      if (attempt && await cdp.evalWorkbench(`${ITEMS}.length > 0`)) await cdp.key('Escape');
      const more = await cdp.waitFor(`(() => { const p = ${pane}; const a = p && [...p.querySelectorAll('.pane-header .actions .action-label')].find(a => /More Actions/.test(a.getAttribute('aria-label') || ''));
        if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 10000, 'the … menu');
      await cdp.move(more.x, more.y);
      await cdp.click(more.x, more.y);
      const item = await until(() => cdp.evalWorkbench(at), Boolean, 4000, 150);
      if (!item) continue;
      await cdp.move(item.x, item.y);
      const state = await until(() => cdp.evalWorkbench(focusState), Boolean, 2600, 100);
      if (state === 'gone') continue;
      if (state === 'focused') await cdp.key('Enter');
      else {
        const now = await cdp.evalWorkbench(at);
        if (!now) continue;
        await cdp.click(now.x, now.y);
      }
      chosen = true;
    }
    if (!chosen) throw new Error('Could not choose Show Harness Capabilities in the … menu');
    if (!(await until(() => cdp.evalWorkbench(`${ITEMS}.length === 0`), Boolean, 3000, 100))) s.note('the menu stayed open after choosing Show Harness Capabilities');
    const page = await until(async () => (await s.hostProbe.tabs()).find(t => /Harness capabilities/i.test(t.label)), Boolean, 15000, 250);
    const own = w => (w || []).find(x => !mainIds.includes(x.id) && PAGE_WINDOW.test(x.title));
    const win = await until(windows, own, 10000, 250);
    await delay(800);
    const after = { slots: await s.editorSlots(), title: await mainTitle() };
    check('the page opens in a window of its own: the main window keeps its pieces and its title',
      !!page && !/Harness capabilities/i.test(after.title) && !!own(win) && after.slots.flat().filter(l => !/Harness capabilities/i.test(l)).join() === before.slots.flat().join(),
      { page, before, after, windows: win });
    check('the page is read-only, so it is never unsaved', page && page.dirty === false, page);
    await s.screenshot('main-window-after');
    const pageWindow = own(win);
    if (pageWindow) await s.inToolWindow(PAGE_WINDOW, () => s.screenshot('capabilities-window'), 5000).catch(error => s.note('window shot', error.message));
    // The same two pictures in Overseer Light.
    const settingsFile = path.join(s.profile, 'User/settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), 'workbench.colorTheme': 'Overseer Light' }, null, 2)); await delay(2500);
    await s.screenshot('main-window-after-light');
    if (pageWindow) await s.inToolWindow(PAGE_WINDOW, () => s.screenshot('capabilities-window-light'), 5000).catch(error => s.note('window shot', error.message));

    // ---------- Its window closes with nothing asked, and the main window is as it was.
    // The main window's title as it is now (it may have changed since startup, as other work lands), to compare after the close.
    const titleBeforeClose = await mainTitle();
    if (pageWindow) await s.quiet.main(`require('electron').BrowserWindow.fromId(${pageWindow.id})?.close(), true`);
    const gone = pageWindow ? await until(windows, w => !w.some(x => x.id === pageWindow.id), 10000, 250) : await windows();
    const dialog = await cdp.evalWorkbench(`!!document.querySelector('.monaco-dialog-box')`);
    const titleAfterClose = await mainTitle();
    check('its window closes with no question asked, and the main window is unchanged',
      !!pageWindow && !gone.some(x => x.id === pageWindow.id) && gone.some(x => mainIds.includes(x.id)) && !dialog && titleAfterClose === titleBeforeClose, { gone, dialog, titleBeforeClose, titleAfterClose });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch {}
  }
  const failed = result.checks.filter(c => !c.ok);
  if (result.error || failed.length) { console.log('SCENARIO FAILED', result.error || '', failed.map(c => c.name).join('; ')); process.exit(1); }
  console.log(`SCENARIO PASSED ${result.checks.length} checks`, s.root);
  process.exit(0);
})();
