// Standalone app: the Accounts section stretches to the bottom of the left column. The side bar hides its 35 px title, but the workbench still lays its sections out as if it
// were there, which left an empty strip in the side bar's colour between Accounts and the status bar.
// Checked in a hidden isolated app with fixture accounts and fixture agents:
// 1. the Accounts list's scroll area ends at the status bar's top (±1 px), at two window heights,
//    with a short agents list and with a long one;
// 2. with many accounts the list scrolls, and its last account comes fully into view above the
//    status bar.
//
//   OVERSEER_STANDALONE_TEST_BUILD=/private/tmp/.../standalone-x OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 HOME=/var/empty node test/ui/scenario-standalone-accounts-fill.js
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-accounts-fill'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); if (!ok) throw Error(name); };
  const ACCOUNTS = 30, AGENTS = 24;
  let cdp;
  // The Accounts section's scroll area and the status bar, as the owner sees them. The section is a
  // native tree (its list scrolls virtually) or a web view (drawn over the section's body, clipped to
  // the sections' area; its page scrolls).
  let frame;
  const geometry = async () => {
    const g = await cdp.evalWorkbench(`(() => {
      const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0;
      const box = e => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
      const side = document.querySelector('.part.sidebar');
      const header = [...side.querySelectorAll('.pane-header')].find(h => /^Accounts/.test(h.getAttribute('aria-label') || ''));
      const pane = header && header.closest('.pane'), body = pane && pane.querySelector('.pane-body');
      const status = document.querySelector('.part.statusbar').getBoundingClientRect();
      const others = [...side.querySelectorAll('.pane')].filter(p => p !== pane);
      const out = { statusTop: status.top, sideBottom: side.getBoundingClientRect().bottom, agentRows: others.flatMap(p => [...p.querySelectorAll('.monaco-list-row')]).filter(vis).length };
      const list = pane && [...pane.querySelectorAll('.pane-body .monaco-list')].find(vis);
      if (list) {
        const scroller = list.querySelector('.monaco-scrollable-element'), r = scroller.getBoundingClientRect();
        // The list scrolls virtually: its rows container moves up inside it and is as tall as all rows.
        const content = list.querySelector('.monaco-list-rows').getBoundingClientRect();
        const rows = [...pane.querySelectorAll('.monaco-list-row')].filter(vis);
        // The lowest row drawn (rows are reused out of order as the list scrolls).
        const low = rows.length ? rows.reduce((a, b) => b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a) : null;
        return { ...out, kind: 'tree', list: box(scroller), scrollHeight: content.height, scrollTop: Math.round(r.top - content.top), rows: rows.length,
          lastRow: low && { label: low.getAttribute('aria-label'), ...box(low) } };
      }
      // A web view section: its frame is placed over the section's body by an anchor, inside a clipping layer.
      const anchor = body && (body.getAttribute('style') || '').match(/anchor-name:\\s*([^;]+)/);
      const overlay = anchor && [...document.querySelectorAll('.webview-overlay-content')].find(o => (o.getAttribute('style') || '').includes('position-anchor: ' + anchor[1].trim()));
      if (!overlay) return out;
      const o = overlay.getBoundingClientRect(), c = overlay.parentElement.getBoundingClientRect();
      const top = Math.max(o.top, c.top), bottom = Math.min(o.bottom, c.bottom);
      return { ...out, kind: 'webview', frameTop: o.top, list: { top, bottom, height: bottom - top } };
    })()`);
    // The Hierarchy is Overseer's own list (a webview view): its agents' rows, from its page.
    g.agentRows = (await s.agentRows()).length;
    if (g.kind !== 'webview') return g;
    frame = frame || await cdp.webview(`document.body.dataset.view === 'accounts'`, 5000).catch(() => undefined);
    if (!frame) return g;
    const inner = await frame.eval(`(() => {
      const page = document.scrollingElement, rows = [...document.querySelectorAll('.atree-row')].filter(r => r.getClientRects().length);
      const low = rows.length ? rows.reduce((a, b) => b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a) : null;
      return { scrollTop: page.scrollTop, scrollHeight: page.scrollHeight, viewport: innerHeight, rows: rows.length,
        lastRow: low && { label: low.textContent.trim().slice(0, 80), top: low.getBoundingClientRect().top, bottom: low.getBoundingClientRect().bottom } };
    })()`).catch(() => { frame = undefined; return null; });
    if (!inner) return g;
    return { ...g, scrollTop: inner.scrollTop, scrollHeight: inner.scrollHeight, viewport: inner.viewport, rows: inner.rows,
      lastRow: inner.lastRow && { ...inner.lastRow, top: inner.lastRow.top + g.frameTop, bottom: inner.lastRow.bottom + g.frameTop } };
  };
  const fills = g => !!g && !!g.list && Math.abs(g.list.bottom - g.statusTop) <= 1;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1' };
    s.launch(repo, env); cdp = await s.connect();
    if (!s.quiet) throw Error('Native window checks need the hidden isolated launcher');
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const mainBounds = async bounds => {
      const id = (((await nativeLists(s, [owner]))[owner]) || []).find(w => w.role === 'main')?.id;
      if (!id) throw Error('no main window');
      await s.quiet.main(`require('electron').BrowserWindow.fromId(${id}).setBounds(${JSON.stringify(bounds)})`);
    };
    const area = await s.quiet.main(`require('electron').screen.getPrimaryDisplay().workArea`);
    const sized = height => ({ x: area.x, y: area.y, width: Math.min(1500, area.width), height: Math.min(height, area.height) });
    const heights = [Math.min(760, area.height), Math.min(1000, area.height)];
    if (heights[1] - heights[0] < 100) throw Error(`the screen is too short for two window heights: ${JSON.stringify(area)}`);

    // Many fixture accounts (signed out: no logins are touched).
    for (let i = 1; i <= ACCOUNTS; i++) s.ctl('account.create', { provider: i % 2 ? 'openai' : 'anthropic', name: `Fixture account ${String(i).padStart(2, '0')}` });
    await cdp.command('Overseer: Refresh Account Status').catch(() => {});
    const loaded = await until(geometry, g => g && g.list && g.rows > 5 && g.scrollHeight > g.list.height + 100, 30000, 250);
    check('the Accounts section lists the fixture accounts and they overflow it', loaded && loaded.list && loaded.scrollHeight > loaded.list.height + 100, loaded);

    const measure = async (label, height) => {
      await mainBounds(sized(height));
      const g = await until(geometry, g => fills(g) && Math.abs(g.statusTop + 22 - height) < 120, 15000, 250).catch(() => null) || await geometry();
      await s.screenshot(`${label}-${height}`);
      result[`${label}-${height}`] = g;
      check(`${label}, window ${height} px tall: the Accounts list ends at the status bar's top (±1 px)`, fills(g), g);
      return g;
    };
    // 1. Short agents list, two window heights.
    for (const h of heights) await measure('short-agents', h);

    // 2. The list scrolls: its last account comes fully into view, above the status bar.
    // A real mouse wheel over the list, until it stops moving.
    const at = await geometry();
    const x = 120, y = Math.round((at.list.top + at.list.bottom) / 2);
    for (let i = 0; i < 12; i++) { await cdp.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 400 }, cdp.workbench); await new Promise(r => setTimeout(r, 60)); }
    const end = await until(geometry, g => g && g.scrollTop > 0 && Math.abs(g.scrollTop + g.list.height - g.scrollHeight) <= 1, 10000, 250).catch(() => null) || await geometry();
    await s.screenshot('scrolled-to-end');
    result.scrolled = end;
    // The last row is the lowest one drawn; at the end of the list it sits fully inside the list, above the
    // status bar, less than a row from the list's bottom (a web view page may keep a little padding there).
    check('a long Accounts list scrolls to its end, and its last row sits fully above the status bar', end.scrollTop > 0 && Math.abs(end.scrollTop + end.list.height - end.scrollHeight) <= 1 && end.lastRow && end.lastRow.bottom <= end.statusTop + 1 && end.lastRow.bottom >= end.list.bottom - 22 && fills(end), end);

    // 3. A long agents list: the Accounts section still reaches the status bar.
    for (let i = 1; i <= AGENTS; i++) s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'true'], title: `Fixture agent ${String(i).padStart(2, '0')}`, prompt: '' });
    const listed = await until(geometry, g => g && g.agentRows >= 8, 30000, 250).catch(() => null) || await geometry();
    check('the agents list fills with fixture agents', listed.agentRows >= 8, listed);
    for (const h of heights) await measure('long-agents', h);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
