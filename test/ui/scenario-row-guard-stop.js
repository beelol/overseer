// Stopping an agent from its row in the Hierarchy: the stopped agent moves to
// To review at once. To review gains its row, so every row below moves down one and the agent above it
// has its own Stop button under the pointer: a second click without moving the pointer does nothing,
// and moving, then clicking, stops as ever (the row buttons' guard, shared with Archive). The hidden
// isolated standalone app, generic fixture programs only (no paid turn). Screenshots in Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('row-guard-stop');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const ids = {};
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    // One agent already finished and not reviewed, so To review is open with one row; three at work.
    ids['Site docs'] = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo docs >> a.txt'], prompt: '', title: 'Site docs' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === ids['Site docs'])?.status, st => st === 'completed', 60000, 250);
    for (const title of ['Site build', 'Site lint', 'Site tests']) {
      ids[title] = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${title}"; sleep 600`], prompt: '', title }).run.id;
      await until(() => s.ctl('state').runs.find(r => r.id === ids[title])?.status, st => st === 'running', 60000, 250);
      await delay(1100); // distinct start times: the newest first
    }
    const status = title => s.ctl('state').runs.find(r => r.id === ids[title])?.status;
    // Each agent's state (working or not, archived or not): a click that acts changes it.
    const snapshot = () => { const st = s.ctl('state'); return JSON.stringify(Object.fromEntries(Object.entries(ids).map(([t, id]) => { const run = st.runs.find(r => r.id === id); return [t, [run?.status, !!st.tasks.find(k => k.id === run?.task_id)?.archived_ms]]; }))); };
    const working = title => ['running', 'starting', 'waiting_for_user'].includes(status(title));
    await s.openOverseerView();
    const rows = () => s.agentRows();
    const inGroup = (v, group) => v.filter(r => r.group === group && r.level === 2).map(r => r.label);
    const shown = await until(rows, v => !!v && inGroup(v, 'site').length === 4 && inGroup(v, 'To review').length === 1, 30000, 250);
    // The middle one of the three at work, as the list shows them.
    const target = inGroup(shown, 'site').filter(t => t !== 'Site docs')[1];
    const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
    const rowAt = (label, group) => cdp.waitFor(`(() => { const p = ${pane}; let g = ''; for (const r of p.querySelectorAll('.monaco-list-row')) { if (!r.offsetParent) continue; const n = r.querySelector('.label-name')?.textContent.trim(); if (r.getAttribute('aria-level') === '1') { g = n; continue; }
      if (g === ${JSON.stringify(group)} && n === ${JSON.stringify(label)}) { const b = r.getBoundingClientRect(); return { x: b.left + 60, y: b.top + b.height / 2 }; } } return null; })()`, 10000, 'row ' + label);
    const buttonOf = async (label, group, title) => {
      const row = await rowAt(label, group);
      await cdp.move(row.x, row.y); await delay(400);
      return cdp.waitFor(`(() => { const e = document.elementFromPoint(${row.x}, ${row.y}); const r = e && e.closest('.monaco-list-row');
        const a = r && [...r.querySelectorAll('.actions .action-label')].find(a => (a.getAttribute('aria-label') || a.title || '').startsWith(${JSON.stringify(title)}));
        if (!a) return null; const b = a.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`, 8000, `${title} on ${label}`);
    };
    // The row and the button under a point. The pointer stirs by 1 px and back, as a resting hand does
    // (within the guard's 4 px), so the row under it shows its buttons as it would on screen.
    const under = async pt => { await cdp.move(pt.x - 1, pt.y); await cdp.move(pt.x, pt.y); await delay(400); return cdp.evalWorkbench(`(() => { const e = document.elementFromPoint(${pt.x}, ${pt.y}); const r = e && e.closest('.monaco-list-row'); const a = e && e.closest('.action-label');
      return { row: r?.querySelector('.label-name')?.textContent.trim(), button: a ? (a.getAttribute('aria-label') || a.title || '') : '' }; })()`); };

    // ---------- Stop it with its row's Stop button.
    const button = await buttonOf(target, 'site', 'Stop');
    await cdp.move(button.x, button.y); await delay(300);
    await cdp.click(button.x, button.y);
    await until(() => !working(target), Boolean, 15000, 100);
    const moved = await until(rows, v => !!v && inGroup(v, 'To review').includes(target), 2000, 100) || [];
    check('the stopped agent moves to To review at once', inGroup(moved, 'To review').includes(target) && !working(target), { target, toReview: inGroup(moved, 'To review'), status: status(target) });
    await s.screenshot('right-after-stopping');

    // ---------- A second click where the button was, the pointer not moved: the agent above moved there.
    const next = await under(button);
    s.note('under the pointer after the rows moved', next);
    const before = snapshot();
    await cdp.click(button.x, button.y);
    await delay(2500);
    const after = snapshot();
    check('a second click without moving the pointer does nothing to the agent whose button moved under it',
      !!next.row && next.row !== target && /^(Stop|Archive)/.test(next.button) && after === before, { under: next, before: JSON.parse(before), after: JSON.parse(after) });

    // ---------- Moving the pointer, then clicking, stops as ever.
    await cdp.move(button.x + 40, button.y + 30); await delay(200);
    await cdp.move(button.x, button.y); await delay(400);
    const now = await under(button);
    const still = snapshot();
    await cdp.click(button.x, button.y);
    const acted = await until(() => snapshot() !== still, Boolean, 15000, 100);
    check('moving the pointer, then clicking, acts as ever', !!acted && /^(Stop|Archive)/.test(now.button), { under: now, before: JSON.parse(still), after: JSON.parse(snapshot()) });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    // Nothing is left running.
    for (const id of Object.values(ids)) try { if (['running', 'starting', 'waiting_for_user'].includes(s.ctl('state').runs.find(r => r.id === id)?.status)) s.ctl('run.interrupt', { run_id: id }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch {}
  }
  const failed = result.checks.filter(c => !c.ok);
  if (result.error || failed.length) { console.log('SCENARIO FAILED', result.error || '', failed.map(c => c.name).join('; ')); process.exit(1); }
  console.log(`SCENARIO PASSED ${result.checks.length} checks`, s.root);
  process.exit(0);
})();
