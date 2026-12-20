// An empty Hierarchy says why it is empty, with the way back (the Hierarchy's click-path audit: a search that matched nothing showed "No agents yet." and a New Agent button; the owner's
// review of the first fix: an empty filter said "matches" with no search on). The four
// cases: no agents at all ("No agents yet." and New Agent, as before); a search that finds nothing
// ("No agent matches this search."); a filter alone that finds nothing ("No agent has failed.", never
// "matches"); a search under a filter ("No failed agent matches this search."). Each way back brings
// every agent back. Archived agents have no filter (their own group, overseer.sideBar.showArchived).
// The hidden isolated standalone app, generic fixture programs only (no paid turn). Screenshots in
// Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('search-empty-state');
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
    const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
    // What the empty list says, and its buttons: the Hierarchy's own page (Overseer's list) draws them.
    const welcome = async () => { const frame = await s.hierarchy(5000).catch(() => null); return frame ? frame.eval(`(() => { const w = document.querySelector('.alist-empty');
      return w ? { text: [...w.querySelectorAll('p')].map(e => e.textContent.trim()).join(' '), buttons: [...w.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean) } : null; })()`).catch(() => null) : null; };
    const says = (w, text, button) => !!w && w.text === text && w.buttons.length === 1 && w.buttons[0] === button;

    // ---------- 1. No agents at all, no search, no filter: "No agents yet." and New Agent, as before.
    await s.openOverseerView();
    let w = await until(welcome, Boolean, 15000, 250);
    check('1. with no agents at all it still says "No agents yet." with the New Agent button', says(w, 'No agents yet.', 'New Agent'), w);
    await s.screenshot('no-agents-yet');

    for (const title of ['Site header', 'Site footer', 'Site pricing']) {
      const id = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${title}" >> a.txt`], prompt: '', title }).run.id;
      await until(() => s.ctl('state').runs.find(r => r.id === id)?.status, st => st === 'completed', 60000, 250);
    }
    const agents = () => s.agentRows().then(v => v.filter(r => r.level >= 2 && /^Site /.test(r.label || '')));
    await until(agents, v => v.length >= 3, 30000, 250);
    const press = async label => {
      const inner = await (await s.hierarchy()).waitFor(`(() => { const b = [...document.querySelectorAll('.alist-empty button')].find(b => b.textContent.trim() === ${JSON.stringify(label)});
        if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 10000);
      const at = await s.hierarchyOrigin();
      await cdp.click(at.x + inner.x, at.y + inner.y);
    };
    const header = async title => {
      const p = await cdp.waitFor(`(() => { const p = ${pane}; const a = p && [...p.querySelectorAll('.pane-header .actions .action-label')].find(a => (a.getAttribute('aria-label') || '').startsWith(${JSON.stringify(title)}));
        if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 10000, 'header ' + title);
      await cdp.click(p.x, p.y);
    };
    const back = async (label, what) => {
      await press(label);
      const v = await until(agents, x => x.length >= 3, 10000, 250);
      const left = await welcome();
      check(`${what}: its button brings every agent back`, v.length >= 3 && !left, { rows: v.map(r => r.label), welcome: left });
    };
    const search = async words => { await header('Search Agents'); await s.searchFocused(); await cdp.type(words); await delay(800); await cdp.key('Enter'); };
    const showWhen = text => until(welcome, x => !!x && x.text === text, 10000, 250);

    // ---------- 2. A search that finds nothing.
    await search('zzzz');
    w = await showWhen('No agent matches this search.');
    check('2. a search that finds nothing says "No agent matches this search." with Show All Agents', says(w, 'No agent matches this search.', 'Show All Agents'), w);
    await s.screenshot('search-finds-nothing');
    await back('Show All Agents', '2. after the search');

    // ---------- 3. A filter alone that finds nothing: Failed (no agent failed).
    const pickFilter = async label => {
      await s.hostProbe.begin('overseer.filterAgents', []);
      await cdp.waitFor(`!!document.querySelector('.quick-input-widget') && document.querySelector('.quick-input-widget').style.display !== 'none'`, 10000, 'filter menu');
      const row = await cdp.waitFor(`(() => { const r = [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r => r.offsetParent && (r.getAttribute('aria-label') || r.textContent).includes(${JSON.stringify(label)}));
        if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 40, y: b.top + b.height / 2 }; })()`, 10000, label);
      await cdp.click(row.x, row.y);
    };
    const filters = await (async () => { await s.hostProbe.begin('overseer.filterAgents', []); await cdp.waitFor(`!!document.querySelector('.quick-input-widget .monaco-list-row')`, 10000, 'filter menu');
      const labels = await cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].filter(r => r.offsetParent).map(r => (r.getAttribute('aria-label') || r.textContent).trim())`); await cdp.key('Escape'); await delay(300); return labels; })();
    check('3. the filters are All, Working, Needs you, To review, Done and Failed: archived agents have their own group, not a filter', !filters.some(f => /Archived/.test(f)) && filters.some(f => /Failed/.test(f)), filters);
    await pickFilter('Failed');
    w = await showWhen('No agent has failed.');
    check('3. the Failed filter alone says "No agent has failed." with Show All Agents, never "matches"', says(w, 'No agent has failed.', 'Show All Agents') && !/match/i.test(w.text), w);
    await s.screenshot('filter-finds-nothing');
    await back('Show All Agents', '3. after the Failed filter');

    // ---------- 4. A search under a filter: Failed, then a search that finds nothing.
    await pickFilter('Failed');
    await showWhen('No agent has failed.');
    await search('zzzz');
    w = await showWhen('No failed agent matches this search.');
    check('4. a search under the Failed filter says "No failed agent matches this search." with Show All Agents', says(w, 'No failed agent matches this search.', 'Show All Agents'), w);
    await s.screenshot('failed-search-finds-nothing');
    await back('Show All Agents', '4. after the search under the Failed filter');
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
