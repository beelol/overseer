// Archiving an agent from its row in the Hierarchy: the row goes at once and
// the archived agent's open Agent view closes. The rows below move up, so the next agent's own Archive
// button lands under the pointer: a second click without moving the pointer does nothing, and moving,
// then clicking, archives as ever. The Archived group (setting overseer.sideBar.showArchived, off by
// default) lists the archived agents at the bottom, each with Restore, and Restore puts the agent back.
// The hidden isolated standalone app, generic fixture programs only (no paid turn). Screenshots in
// Overseer Dark.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('row-guard-archive');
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
    const ids = {};
    for (const title of ['Site pricing', 'Site footer', 'Site header', 'Site search']) {
      ids[title] = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${title}" >> a.txt`], prompt: '', title }).run.id;
      await until(() => s.ctl('state').runs.find(r => r.id === ids[title])?.status, st => st === 'completed', 60000, 250);
      await delay(1100); // distinct end times: the newest first
    }
    // Reviewed, so each is listed once, in its repository, with its Archive button.
    s.ctl('review.seen', { marks: Object.fromEntries(Object.values(ids).map(id => [id, Date.now()])) });
    const archived = title => { const st = s.ctl('state'); const run = st.runs.find(r => r.id === ids[title]); return !!st.tasks.find(t => t.id === run.task_id)?.archived_ms; };
    await s.openOverseerView();
    const site = () => s.agentRows().then(v => v.filter(r => r.group === 'site' && r.level === 2).map(r => r.label));
    await until(site, v => v.length === 4, 30000, 250);
    // Site footer is open in the Agent view.
    await s.selectAgent('Site footer', { runId: ids['Site footer'] });
    const pane = `[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))`;
    const rowAt = (label, group) => cdp.waitFor(`(() => { const p = ${pane}; let g = ''; for (const r of p.querySelectorAll('.monaco-list-row')) { if (!r.offsetParent) continue; const n = r.querySelector('.label-name')?.textContent.trim(); if (r.getAttribute('aria-level') === '1') { g = n; continue; }
      if (g === ${JSON.stringify(group)} && n === ${JSON.stringify(label)}) { const b = r.getBoundingClientRect(); return { x: b.left + 60, y: b.top + b.height / 2 }; } } return null; })()`, 10000, 'row ' + label);
    // A row's button by its title, once the pointer rests on the row (the buttons show on hover).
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

    // ---------- Archive Site footer with its row's Archive button.
    const button = await buttonOf('Site footer', 'site', 'Archive');
    await cdp.move(button.x, button.y); await delay(300);
    await cdp.click(button.x, button.y);
    await until(() => archived('Site footer'), Boolean, 10000, 100);
    const gone = await until(site, v => !v.includes('Site footer'), 2000, 100);
    const slots = await s.editorSlots();
    check('archiving hides the row at once and closes the archived agent\'s Agent view',
      !gone.includes('Site footer') && gone.length === 3 && !slots.flat().some(label => /Site footer/.test(label)), { rows: gone, slots });
    await s.screenshot('right-after-archiving');

    // ---------- A second click where the button was, the pointer not moved: the next agent moved there.
    const next = await under(button);
    s.note('under the pointer after the rows moved', next);
    const before = Object.keys(ids).filter(archived);
    await cdp.click(button.x, button.y);
    await delay(2500);
    const after = Object.keys(ids).filter(archived);
    check('a second click without moving the pointer does nothing: the agent whose Archive button moved under it stays',
      !!next.row && next.row !== 'Site footer' && /^Archive/.test(next.button) && after.join() === before.join() && (await site()).includes(next.row), { under: next, before, after });

    // ---------- Moving the pointer, then clicking, archives as ever.
    await cdp.move(button.x + 40, button.y + 30); await delay(200);
    await cdp.move(button.x, button.y); await delay(400);
    const now = await under(button);
    await cdp.click(button.x, button.y);
    const acted = await until(() => !!ids[now.row] && archived(now.row), Boolean, 10000, 100);
    check('moving the pointer, then clicking, acts as ever', !!acted && /^Archive/.test(now.button), { under: now });

    // ---------- The Archived group, with its setting on: at the bottom, each agent with Restore.
    const settingsFile = path.join(s.profile, 'User/settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), 'overseer.sideBar.showArchived': true }, null, 2));
    const rows = await until(() => s.agentRows(), v => !!v && v.some(r => r.level === 1 && r.label === 'Archived'), 15000, 250) || [];
    const groups = rows.filter(r => r.level === 1).map(r => r.label);
    const inGroup = rows.filter(r => r.group === 'Archived' && r.level === 2).map(r => r.label);
    const restore = [];
    for (const label of inGroup) restore.push(await buttonOf(label, 'Archived', 'Restore').then(() => label, () => null));
    await cdp.move(10, 10); await delay(400);
    await s.screenshot('archived-group');
    check('with the setting on, an Archived group at the bottom lists the archived agents, each with Restore',
      groups[groups.length - 1] === 'Archived' && inGroup.includes('Site footer') && inGroup.length >= 2 && restore.every(Boolean), { groups, inGroup, restore });

    // ---------- Restore puts the agent back in its repository.
    if (inGroup.includes('Site footer')) {
      const back = await buttonOf('Site footer', 'Archived', 'Restore');
      await cdp.move(back.x, back.y); await delay(300);
      await cdp.click(back.x, back.y);
    }
    const restored = await until(() => !archived('Site footer'), Boolean, 10000, 100);
    const home = await until(site, v => v.includes('Site footer'), 10000, 250);
    check('Restore puts the agent back in its repository', !!restored && home.includes('Site footer'), { restored, rows: home });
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
