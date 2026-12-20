// Packaged-UI scenario for AC-63 (history that stays tidy), fixture runs only: 300 finished runs;
// the side bar's agents list (Gate K) shows active and recent ones; search finds runs by title and by text that only
// appears in an agent's output, answering in under 200 ms; finished runs are archived and restored
// from the side bar (keyboard); bulk cleanup of archived worktrees removes only clean ones unless the
// user confirms discarding uncommitted work (branches are always kept); automatic archiving after
// the chosen age hides old finished runs.
// EXCLUSIVE: a latency check (search answers in under 200 ms) and archiving by keyboard; beside other scenarios it measured 208 ms, so it runs with the desktop to itself like the other latency checks.
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { seedCompletedHistory } = require('./seed-completed-history');
const { Session, makeRepo, latestVsix, delay, git, until } = require('./harness');

(async () => {
  const s = new Session('history');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'hist-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.history.autoArchiveDays': 0 });
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    // 300 finished runs, each printing a unique needle only its output contains.
    const t0 = Date.now();
    const tasks = [];
    const live = [5, 10, 11, 12];
    seedCompletedHistory(s, repo, { except: live });
    for (const i of live) {
      const n = String(i).padStart(3, '0');
      tasks[i] = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/echo', args: [`needle-${n} output line`], prompt: '', title: `History task ${n}`, workspace_mode: 'worktree' });
    }
    const liveIds = new Set(live.map(i => tasks[i].run.id));
    const completed = await until(
      () => s.ctl('state').runs.filter(run => liveIds.has(run.id) && run.status === 'completed'),
      runs => runs?.length === liveIds.size,
      60000,
      100,
    );
    assert.equal(completed?.length, liveIds.size, 'all real history fixture runs completed');
    assert.equal(s.ctl('state').runs.length, 300, 'the search benchmark has 300 runs');
    s.note('created 300 runs', { ms: Date.now() - t0 });

    // Gate K: the agents list is the Overseer side bar; search goes through its Search action.
    await s.hostProbe.command('workbench.view.extension.overseer');
    const labels = () => s.agentRows().then(rows => rows.filter(r => r.level === 2).map(r => r.label));
    const initial = await until(labels, rows => rows?.length > 0, 15000, 50);
    assert.ok(initial?.length > 0, 'the Agents view shows fixture history');
    const timeSearch = async (q, expectTitle) => {
      await cdp.command('Overseer: Search Agents'); await s.searchFocused();
      await cdp.key('a', { meta: true }); await cdp.key('Backspace');
      await cdp.call('Input.insertText', { text: q }, cdp.workbench);
      const t0 = Date.now(); let titles = [];
      for (let i = 0; i < 400; i++) { titles = await labels(); if (titles.length && titles.every(t => t === expectTitle)) break; await delay(5); }
      const ms = Date.now() - t0;
      await cdp.key('Enter'); await delay(200);
      return { ms: titles.length && titles.every(t => t === expectTitle) ? ms : -1, titles: titles.slice(0, 5) };
    };
    const shownAtStart = initial.length;
    const byTitle = await timeSearch('History task 123', 'History task 123');
    const byOutput = await timeSearch('needle-237', 'History task 237');
    await s.screenshot('search');
    check('with 300 runs, search answers in under 200 ms, by title and by text only in the agent output', byTitle.ms >= 0 && byTitle.ms < 200 && byOutput.ms >= 0 && byOutput.ms < 200, { shownAtStart, byTitle, byOutput });
    await s.hostProbe.command('overseer.clearAgentSearch');

    // Archive and restore from the side bar with the keyboard (Delete / ⌘⌫ on a finished agent's row).
    // The tree draws only the rows in view, so the old agent is found by search first.
    const target = tasks[5];
    const archivedAt = () => s.ctl('state').tasks.find(t => t.id === target.task.id).archived_ms;
    const filterTo = async title => {
      await cdp.command('Overseer: Search Agents');
      await s.searchFocused();
      await cdp.key('a', { meta: true });
      await cdp.key('Backspace');
      await cdp.call('Input.insertText', { text: title }, cdp.workbench);
      await cdp.waitFor(`document.activeElement?.matches('.quick-input-widget input') &&
        document.activeElement.value === ${JSON.stringify(title)}`, 5000, 'exact History search text');
      const matching = await until(labels, rows => rows.length === 1 && rows[0] === title, 15000, 50);
      if (matching.length !== 1 || matching[0] !== title) {
        throw new Error(`Search did not show ${title}: ${JSON.stringify(matching.slice(0, 5))}`);
      }
      await cdp.key('Enter');
    };
    const archiveShortcut = async () => {
      await s.hostProbe.command('overseer.focusHierarchy');
      // The Hierarchy is Overseer's own list: it has the keyboard, on that row.
      const focused = await until(async () => (await s.hierarchyFocused()) && (await s.agentRows()).some(r => r.focused && r.label === 'History task 005'), Boolean, 10000, 100);
      if (!focused) throw new Error('Timed out waiting for exact History row has keyboard focus');
      await cdp.key('Backspace', { meta: true });
    };
    await filterTo('History task 005');
    // Clicking an agent opens its chat (focus goes there); keyboard focus returns to the list for ⌘⌫.
    await s.clickAgentRow('History task 005', { settle: 1500 });
    await archiveShortcut();
    const archived = await until(archivedAt, Boolean, 10000, 100);
    if (!archived) throw Error('The sidebar keyboard shortcut did not archive History task 005');
    const hidden = await until(async () => !(await labels()).includes('History task 005'), Boolean, 10000, 100);
    await s.hostProbe.command('overseer.clearAgentSearch');
    // Archived agents show in the Archived group at the bottom of the list while its setting is on.
    const showArchived = on => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['overseer.sideBar.showArchived'] = on; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); };
    showArchived(true);
    await until(() => s.agentRows(), rows => !!rows && rows.some(r => r.level === 1 && r.label === 'Archived'), 15000, 100);
    await filterTo('History task 005');
    const inArchive = await labels();
    const groups = (await s.agentRows()).filter(r => r.level === 1).map(r => r.label);
    await s.screenshot('archived');
    // Clicking an agent opens its chat (focus goes there); keyboard focus returns to the list for ⌘⌫.
    await s.clickAgentRow('History task 005', { settle: 1500 });
    await archiveShortcut();
    const restored = await until(() => !archivedAt(), Boolean, 10000, 100);
    await s.hostProbe.command('overseer.clearAgentSearch');
    showArchived(false);
    check('a finished agent is archived from the side bar by keyboard (hidden, listed in the Archived group) and restored', !!archived && hidden && inArchive.includes('History task 005') && groups.includes('Archived') && restored, { archived, hidden, inArchive: inArchive.slice(0, 5), groups, restored });

    // Bulk cleanup of archived worktrees: clean ones only, unless discarding is confirmed.
    const [a, b, c] = [tasks[10], tasks[11], tasks[12]];
    fs.writeFileSync(path.join(c.workspace.path, 'uncommitted.txt'), 'work in progress\n');
    for (const t of [a, b, c]) s.ctl('task.archive', { task_id: t.task.id, archived: true });
    const dialog = async button => {
      const d = await cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim().startsWith(${JSON.stringify(button)})); if (!b) return null; const r = b.getBoundingClientRect(); return { text: d.innerText, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, 20000, 'dialog ' + button);
      await cdp.click(d.x, d.y); return d.text;
    };
    const cleanCommand = await s.hostProbe.begin('overseer.cleanupArchived');
    s.note('after cleanup command', await cdp.evalWorkbench(`({ dialog: document.querySelector('.monaco-dialog-box')?.innerText, toasts: [...document.querySelectorAll('.notification-toast')].map(t => t.innerText), quick: document.querySelector('.quick-input-widget')?.style.display, quickValue: document.querySelector('.quick-input-widget input')?.value })`));
    const text = await dialog('Remove 2 Clean');
    await s.hostProbe.finish(cleanCommand);
    const ws = id => s.ctl('state').workspaces.find(w => w.id === s.ctl('state').tasks.find(t => t.id === id).workspace_id);
    const branches = git(repo, 'branch', '--list');
    const cleaned = { a: !!ws(a.task.id).removed_ms, b: !!ws(b.task.id).removed_ms, c: !!ws(c.task.id).removed_ms, cFile: fs.existsSync(path.join(c.workspace.path, 'uncommitted.txt')),
      branchesKept: [a, b].every(t => branches.includes(t.workspace.branch)) };
    await s.screenshot('cleanup');
    check('bulk cleanup removes only the clean archived worktrees; uncommitted work is kept unless confirmed; branches stay', cleaned.a && cleaned.b && !cleaned.c && cleaned.cFile && cleaned.branchesKept && /uncommitted work/i.test(text), { cleaned, dialog: text.slice(0, 400) });
    // Confirming discards it (explicit second confirmation).
    const discardCommand = await s.hostProbe.begin('overseer.cleanupArchived');
    await dialog('Remove All');
    await dialog('Discard and Remove');
    await s.hostProbe.finish(discardCommand);
    check('discarding uncommitted work needs an explicit second confirmation, then the worktree is removed (branch kept)', !!ws(c.task.id).removed_ms && git(repo, 'branch', '--list').includes(c.workspace.branch), { removed: !!ws(c.task.id).removed_ms });

    // Automatic archiving after the chosen age (here ~2 seconds), applied after a reload.
    const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['overseer.history.autoArchiveDays'] = 0.00002;
    fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2));
    await delay(3000);
    cdp = await s.reload();
    let archivedCount = 0;
    for (let i = 0; i < 40; i++) { archivedCount = s.ctl('state').tasks.filter(t => t.archived_ms).length; if (archivedCount >= 300) break; await delay(500); }
    await s.openOverseerView();
    const shown = await until(async () => (await s.agentRows()).filter(r => r.level === 2).length, n => n === 0, 10000, 50);
    await s.screenshot('auto-archived');
    check('finished runs older than overseer.history.autoArchiveDays are archived automatically; the side bar shows active and recent agents only', archivedCount >= 300 && shown === 0, { archivedCount, shown });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) {
      try { await s.quit(); } finally { await s.stopDaemonAndWait(); }
    }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exitCode = failed ? 1 : 0;
  }
})();
