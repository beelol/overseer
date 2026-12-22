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
    // Archive the top row. No earlier selection summary can resize above
    // this point, and distinct files keep conflict badges out of the fixture.
    for (const title of ['Site pricing', 'Site header', 'Site search', 'Site footer']) {
      ids[title] = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${title}" > "${title}.txt"`], prompt: '', title }).run.id;
      await until(() => s.ctl('state').runs.find(r => r.id === ids[title])?.status, st => st === 'completed', 60000, 250);
      await delay(1100); // distinct end times: the newest first
    }
    // Reviewed, so each is listed once, in its repository, with its Archive button.
    s.ctl('review.seen', { marks: Object.fromEntries(Object.values(ids).map(id => [id, Date.now()])) });
    const archived = title => { const st = s.ctl('state'); const run = st.runs.find(r => r.id === ids[title]); return !!st.tasks.find(t => t.id === run.task_id)?.archived_ms; };
    await s.openOverseerView();
    const site = () => s.agentRows().then(v => v.filter(r => r.group === 'site' && r.level === 2).map(r => r.label));
    const ready = await until(site, v => v.length === 4 && v[0] === 'Site footer', 30000, 250);
    if (ready?.[0] !== 'Site footer') throw Error('The Archive target must be the first agent.');
    // Site footer is open in the Agent view.
    await s.selectAgent('Site footer', { runId: ids['Site footer'] });
    // The Hierarchy is Overseer's own list (a webview view): a row's point and its buttons (shown while
    // the pointer rests on the row) from its page.
    const buttonOf = (label, group, title) => s.agentRowPoint(label, { group, part: 'button:' + title });
    // The row and the button under a point. The pointer stirs by 1 px and back, as a resting hand does
    // (within the guard's 4 px), so the row under it shows its buttons as it would on screen.
    const under = async pt => {
      await cdp.move(pt.x - 1, pt.y); await cdp.move(pt.x, pt.y); await delay(400);
      const at = await s.hierarchyOrigin();
      return (await s.hierarchy()).eval(`(() => { const e = document.elementFromPoint(${pt.x} - ${at.x}, ${pt.y} - ${at.y}); const r = e && e.closest('.alist-row'); const a = e && e.closest('.alist-action');
        return { row: r?.dataset.label, button: a ? (a.getAttribute('aria-label') || a.title || '') : '', held: Number(document.body.dataset.heldClicks || 0) }; })()`);
    };

    // ---------- Archive Site footer with its row's Archive button.
    const button = await buttonOf('Site footer', 'site', 'Archive');
    await cdp.move(button.x, button.y); await delay(300);
    await cdp.click(button.x, button.y);
    await until(() => archived('Site footer'), Boolean, 10000, 100);
    const gone = await until(site, v => !v.includes('Site footer'), 2000, 100);
    // Removing the row and disposing its editor are separate host updates.
    const closed = slots => slots?.length && !slots.flat().some(label => /Site footer/.test(label));
    const slots = await until(() => s.editorSlots(), closed, 2000, 100);
    check('archiving hides the row at once and closes the archived agent\'s Agent view',
      !gone.includes('Site footer') && gone.length === 3 && closed(slots), { rows: gone, slots });
    await s.screenshot('right-after-archiving');

    // ---------- A second click where the button was, the pointer not moved: the next agent moved there.
    const next = await under(button);
    s.note('under the pointer after the rows moved', next);
    const before = Object.keys(ids).filter(archived);
    await cdp.click(button.x, button.y);
    await delay(2500);
    const after = Object.keys(ids).filter(archived);
    const held = await (await s.hierarchy()).eval('Number(document.body.dataset.heldClicks || 0)');
    check('a second click without moving the pointer does nothing: the agent whose Archive button moved under it stays',
      !!next.row && next.row !== 'Site footer' && /^Archive/.test(next.button) && held === next.held + 1 &&
      after.join() === before.join() && (await site()).includes(next.row), { under: next, held, before, after });

    // ---------- Moving the pointer, then clicking, archives as ever.
    await cdp.move(button.x + 40, button.y + 30); await delay(200);
    // The new selection's summary can move the next button again. Intentionally
    // target that same agent after the guard has blocked the stationary click.
    const moved = await buttonOf(next.row, 'site', 'Archive');
    await cdp.move(moved.x, moved.y); await delay(400);
    const now = await under(moved);
    if (now.row !== next.row || !/^Archive/.test(now.button)) throw Error('The intended Archive button moved before the click');
    await cdp.click(moved.x, moved.y);
    const acted = await until(() => archived(next.row), Boolean, 10000, 100);
    check('moving the pointer, then clicking, acts as ever', !!acted, { under: now });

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
