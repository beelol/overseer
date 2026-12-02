// Packaged-UI scenario for AC-254, AC-255 and AC-256 (generic fixture programs, no paid tokens),
// across two repositories, site and notes:
//   AC-256  a repository whose last working agent finishes unreviewed keeps a nonzero badge before
//           and after; it reaches nothing only once every agent in it is reviewed or archived.
//   AC-254  six agents finish with none reviewed: each carries the "to review" mark (✦, not the
//           reviewed ✓), with a count per repository and in the Agents view's header; opening one
//           agent's review clears only its own mark. Screenshots at 6 unreviewed and at 3.
//   AC-255  retired by the owner: no counts line ("1 working · 2 needs you · …") in the
//           side bar or the grid's header. With 12 agents at their end the independent grid keeps
//           completed agents (AC-113), nine to a page, without marking them reviewed, and draws no counts line.
//   T-26    a review opened in the terminal (`review.seen` through the daemon) clears VS Code's mark
//           within 2 s; the reviews opened in VS Code are in the daemon's marks, which the TUI counts.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');

(async () => {
  const s = new Session('review-marks');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const site = makeRepo(path.join(s.root, 'site'), { dirty: false });
    const notes = makeRepo(path.join(s.root, 'notes'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(site, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (re.test(run(id)?.status || '')) return run(id).status; await delay(250); } return run(id)?.status; };
    // An agent that edits a file in its worktree and finishes (after `wait` seconds).
    const agent = (repo, title, wait = 0) => s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `sleep ${wait}; echo "${title}" >> a.txt`], prompt: '', title }).run.id;

    await cdp.command('View: Show Overseer'); await delay(2000);
    const rows = () => cdp.evalWorkbench(`(() => {
      const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      if (!pane) return { header: '', rows: [] };
      // Each row's group: the top-level row above it (a repository, Needs you or To review).
      let group = '';
      const list = [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent).map(r => ({ label: r.querySelector('.label-name')?.textContent.trim(), description: r.querySelector('.label-description')?.textContent.trim() || '', level: Number(r.getAttribute('aria-level')), aria: r.getAttribute('aria-label'),
        group: r.getAttribute('aria-level') === '1' ? (group = r.querySelector('.label-name')?.textContent.trim(), '') : group,
        badge: (() => { for (const e of [r.querySelector('.monaco-icon-label'), r.querySelector('.label-name'), r.querySelector('.monaco-icon-label-container')]) { const c = e && getComputedStyle(e, '::after').content; if (c && c !== 'none' && c !== 'normal') return c.replace(/^"|"$/g, ''); } return ''; })() }));
      // The view's own description (the "to review" count beside its title). The standalone app's chrome
      // hides it; VS Code shows it. It is read from the pane header either way.
      return { header: pane.querySelector('.pane-header .description')?.textContent.trim() || '', rows: list };
    })()`);
    const repoRow = (v, name) => v.rows.find(r => r.level === 1 && r.label === name);
    // An agent's own row, in its repository (the To review group at the top lists it too, AC-254).
    const agentRow = (v, title) => v.rows.filter(r => r.label === title && r.group !== 'To review').pop();
    const reviewGroup = v => ({ count: v.rows.find(r => r.level === 1 && r.label === 'To review')?.description, rows: v.rows.filter(r => r.group === 'To review').map(r => r.label) });
    const settle = async pred => { let v; for (let i = 0; i < 120; i++) { v = await rows(); if (pred(v)) return v; await delay(250); } return v; };

    // ---------- AC-256: the last working agent of notes finishes, unreviewed.
    const first = agent(notes, 'Notes index', 4);
    await waitStatus(first, /running/);
    let v = await settle(x => /1/.test(repoRow(x, 'notes')?.description || ''));
    const before = repoRow(v, 'notes')?.description;
    await waitStatus(first, /completed/);
    v = await settle(x => /to review/.test(repoRow(x, 'notes')?.description || ''));
    const after = repoRow(v, 'notes')?.description;
    check('a repository whose last working agent finishes unreviewed shows a nonzero badge before and after', /^1$/.test(before || '') && /^1 to review$/.test(after || ''), { before, after });

    // ---------- AC-254: six agents finish across the two repositories, none reviewed.
    const six = [first, agent(notes, 'Notes search'), agent(notes, 'Notes export'), agent(site, 'Site header'), agent(site, 'Site footer'), agent(site, 'Site pricing')];
    for (const id of six) await waitStatus(id, /completed/);
    // The badges (decorations) and the rows (the tree) redraw separately: wait for both.
    v = await settle(x => /6 to review/.test(x.header) && x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 6 && repoRow(x, 'site')?.description === '3 to review');
    const titles = ['Notes index', 'Notes search', 'Notes export', 'Site header', 'Site footer', 'Site pricing'];
    const marks = titles.map(t => ({ t, badge: agentRow(v, t)?.badge, aria: agentRow(v, t)?.aria }));
    check('six finished agents, none reviewed: each carries the "to review" mark (✦), and its accessible name says so', marks.every(m => m.badge === '✦' && /to review/.test(m.aria)), marks);
    check('the To review group at the top of the Hierarchy lists the six, with its plain number', reviewGroup(v).count === '6' && reviewGroup(v).rows.slice().sort().join() === titles.slice().sort().join(), reviewGroup(v));
    check('the count per repository and in the Agents view\'s header: 3 and 3, 6 overall', repoRow(v, 'site')?.description === '3 to review' && repoRow(v, 'notes')?.description === '3 to review' && /6 to review/.test(v.header), { site: repoRow(v, 'site')?.description, notes: repoRow(v, 'notes')?.description, header: v.header });
    // The owner removed the counts line: no row of the list reads as counts by state.
    const countsRow = x => x.rows.find(r => /^\d+ (working|needs you|to review|reviewed|failed)( · \d+ [a-z ]+)*$/.test(r.label || ''));
    check('the side bar has no counts line (removed by the owner, AC-255 retired)', !countsRow(v) && !v.rows.some(r => /^Agents: /.test(r.aria || '')), countsRow(v) || null);
    await s.screenshot('six-to-review');

    // Opening one agent's review clears only its own mark.
    // Select from the side bar directly: with no agent selected, Open Overseer View shows the
    // most recent agent in the center (overseer-window.js showDefault → focusedAgent), and a review
    // on screen counts as reviewed, which would clear a second mark this check is not about.
    await s.selectAgent('Site header', { settle: 2500 });
    const review = await s.agentView(six[3], { view: 'diffs' });
    await review.waitFor(`document.body.dataset.runId === ${JSON.stringify(six[3])} && document.getElementById('compare')?.checkVisibility()`, 10000);
    const reviewOpen = true;
    v = await settle(x => /5 to review/.test(x.header) && x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 5);
    const cleared = { own: agentRow(v, 'Site header')?.badge, others: titles.filter(t => t !== 'Site header').map(t => agentRow(v, t)?.badge), site: repoRow(v, 'site')?.description, notes: repoRow(v, 'notes')?.description, header: v.header, reviewOpen };
    check('opening one agent\'s review clears only its own mark: ✓ for it, ✦ for the other five, site 2 and notes 3', reviewOpen && cleared.own === '✓' && cleared.others.every(b => b === '✦') && cleared.site === '2 to review' && cleared.notes === '3 to review' && /5 to review/.test(cleared.header), cleared);
    for (const t of ['Site footer', 'Notes index']) await s.selectAgent(t, { settle: 2500 });
    v = await settle(x => /3 to review/.test(x.header) && x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 3);
    check('at three reviewed, three still carry the mark', v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 3 && /3 to review/.test(v.header), { header: v.header, marked: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').map(r => r.label) });
    await s.screenshot('three-to-review');

    // AC-256: the badge reaches nothing only once every agent in the repository is reviewed or archived.
    await s.selectAgent('Site pricing', { settle: 2500 });
    v = await settle(x => !repoRow(x, 'site')?.description);
    check('site\'s badge is empty once every agent in it is reviewed', repoRow(v, 'site') && repoRow(v, 'site').description === '', repoRow(v, 'site'));
    const notesTasks = s.ctl('state').tasks.filter(t => t.repo_root === notes && ['Notes search', 'Notes export'].includes(t.title));
    s.ctl('task.archive', { task_id: notesTasks[0].id, archived: true });
    v = await settle(x => repoRow(x, 'notes')?.description === '1 to review');
    const oneLeft = repoRow(v, 'notes')?.description;
    s.ctl('task.archive', { task_id: notesTasks[1].id, archived: true });
    v = await settle(x => !repoRow(x, 'notes')?.description);
    check('notes\'s badge counts down as its agents are archived and is empty when none is left to review', oneLeft === '1 to review' && repoRow(v, 'notes')?.description === '', { oneLeft, after: repoRow(v, 'notes')?.description });

    // ---------- 12 agents at their end, none working: the grid keeps them, with no counts line.
    const more = [[site, 'Site blog'], [notes, 'Notes tags'], [site, 'Site docs'], [notes, 'Notes sync'], [site, 'Site legal'], [notes, 'Notes print'], [site, 'Site search']].map(([r, t]) => agent(r, t));
    for (const id of more) await waitStatus(id, /completed/);
    const failedId = s.ctl('task.create', { repo: notes, harness: 'generic', program: '/bin/sh', args: ['-c', 'exit 3'], prompt: '', title: 'Notes backup' }).run.id;
    await waitStatus(failedId, /failed/);
    const Rollup = require(path.join(repoRoot, 'extension/media/rollup.js'));
    // Finished agents still to review, as the daemon's marks count them (the failed one is counted apart).
    const unreviewed = () => { const st = s.ctl('state'); return Rollup.counts(st, st.reviewed || {}).unreviewed; };
    v = await settle(x => x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 7 && /7 to review · 1 failed/.test(x.header));
    const done = s.ctl('state').runs.filter(r => !r.parent_run_id && ['completed', 'failed'].includes(r.status)).length;
    const marked = v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length;
    check('with 12 agents at their end (11 finished, 1 failed) and none working, the side bar marks the 7 the daemon counts unreviewed, with no counts line', done >= 12 && marked === 7 && unreviewed() === 7 && /7 to review · 1 failed/.test(v.header) && !countsRow(v), { done, marked, daemon: unreviewed(), header: v.header, counts: countsRow(v) || null });
    await s.screenshot('side-bar-no-counts-line');
    await cdp.command('Overseer: Toggle Agent Grid'); await delay(2000);
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`);
    await grid.waitFor(`document.querySelectorAll('.agent-grid-tile').length === 9 && /12 agents/.test(document.getElementById('grid-page').textContent)`, 15000);
    const gridHead = () => grid.eval(`(() => { const head = document.querySelector('.agent-grid-head');
      return { tiles: document.querySelectorAll('.agent-grid-tile').length, page: document.getElementById('grid-page').textContent, independent: document.body.dataset.gridOnly === '1',
        counts: !!document.querySelector('#grid-rollup, .grid-rollup, .rollup-part'), headText: head?.innerText.replace(/\s+/g, ' ').trim() || '' }; })()`);
    const first9 = await gridHead();
    check('the independent grid keeps completed agents, nine to a page, and its header has no counts line', first9.independent && first9.tiles === 9 && /Page 1 of 2 · 12 agents/.test(first9.page) && !first9.counts && !/\d+ (working|needs you|to review|reviewed|failed)/.test(first9.headText), first9);
    v = await settle(x => x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 7);
    check('opening the grid marks none of the completed agents reviewed', v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 7 && unreviewed() === 7, { marked: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length, daemon: unreviewed() });
    await s.screenshot('grid-header-no-counts-line');
    // The same view in Overseer Light: the side bar's top and the grid's header, still with no counts line.
    await s.colorTheme(cdp, 'Overseer Light', `document.querySelector('.monaco-workbench')?.classList.contains('vs') === true`);
    await delay(1500);
    const light = await gridHead();
    v = await rows();
    check('in Overseer Light the side bar and the grid header also have no counts line', !light.counts && !/\d+ (working|needs you|to review|reviewed|failed)/.test(light.headText) && !countsRow(v) && light.tiles === 9, { grid: light, counts: countsRow(v) || null });
    await s.screenshot('grid-header-no-counts-line-light');
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench')?.classList.contains('vs-dark') === true`);
    await delay(1000);

    // ---------- T-26: the daemon keeps the marks for every surface. A review opened in the terminal
    // (the TUI sends `review.seen` as below) clears VS Code's mark; one opened in VS Code reaches the daemon.
    const tags = more[1];
    v = await settle(x => agentRow(x, 'Notes tags')?.badge === '✦');
    const beforeTui = { badge: agentRow(v, 'Notes tags')?.badge, marked: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length };
    await s.screenshot('t26-before-terminal-review');
    const sentAt = Date.now();
    s.ctl('review.seen', { marks: { [tags]: sentAt } });
    v = await settle(x => agentRow(x, 'Notes tags')?.badge === '✓' && x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 6);
    const tookMs = Date.now() - sentAt;
    const afterTui = { badge: agentRow(v, 'Notes tags')?.badge, others: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length, header: v.header, tookMs };
    check('T-26: a review opened in the terminal (review.seen through the daemon) clears only that mark in the side bar within 2 s', beforeTui.badge === '✦' && afterTui.badge === '✓' && afterTui.others === 6 && /6 to review/.test(afterTui.header) && tookMs <= 2000, { beforeTui, afterTui });
    await s.screenshot('t26-after-terminal-review');
    const st = s.ctl('state');
    const opened = ['Site header', 'Site footer', 'Site pricing', 'Notes index'].map(t => st.runs.find(r => !r.parent_run_id && st.tasks.find(k => k.id === r.task_id)?.title === t));
    check('T-26: the reviews opened in the app are marked in the daemon, so the terminal counts what the side bar marks', opened.every(r => r && (st.reviewed || {})[r.id] >= (r.ended_ms || r.created_ms)) && unreviewed() === v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length, { daemon: unreviewed(), side: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length, marks: opened.map(r => r && [r.id, (st.reviewed || {})[r.id], r.ended_ms]) });
    // Archiving an unreviewed agent removes it from the grid and the marks without a counts line appearing.
    s.ctl('task.archive', { task_id: run(more[2]).task_id, archived: true });
    v = await settle(x => x.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 5);
    await grid.waitFor(`/11 agents/.test(document.getElementById('grid-page').textContent)`, 15000).catch(() => {});
    const archivedGrid = await gridHead();
    check('archiving an unreviewed agent updates the side bar\'s marks and the grid, still with no counts line', v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length === 5 && unreviewed() === 5 && /11 agents/.test(archivedGrid.page) && !archivedGrid.counts && !countsRow(v) && archivedGrid.tiles > 0 && archivedGrid.tiles <= 9, { grid: archivedGrid, marked: v.rows.filter(r => r.badge === '✦' && r.group !== 'To review').length });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
