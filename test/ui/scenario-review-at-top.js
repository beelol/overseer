// Packaged-UI scenario for AC-254's placement, fixture programs
// and the Claude Code fixture only, no paid turns. Two agents need you, three finish and are not
// reviewed, one finished and was reviewed. The Hierarchy shows Needs you (unchanged) and, beside it,
// To review: the same header with its plain number, one row per agent with its unreviewed mark, its
// state and how long ago it ended, newest first. Opening one from its row opens its Agent and its row
// leaves the group; the reviewed agent is never listed. With the window unfocused each finish writes
// one notification saying it is ready to review, with its click link (no real banner: a logger is the
// notify command; scenario-notify-agents opens such a link). Screenshots in Overseer Dark and Overseer Light.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('review-at-top');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const log = path.join(s.root, 'notifications.log');
  const notify = path.join(s.root, 'notify.sh');
  fs.writeFileSync(notify, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$1" "$2" "$3" >> '${log}'\n`, { mode: 0o755 });
  const lines = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  try {
    const site = makeRepo(path.join(s.root, 'site'), { dirty: false });
    const notes = makeRepo(path.join(s.root, 'notes'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    s.launch(site, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_NOTIFY_COMMAND: notify });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 60000) => { for (let t = 0; t < ms; t += 250) { if (re.test(run(id)?.status || '')) return run(id).status; await delay(250); } return run(id)?.status; };
    // The window's focus as the daemon hears it (as scenario-notify-agents): unfocused, a finish notifies.
    const setFocus = async on => {
      await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: on }, cdp.workbench);
      await cdp.evalWorkbench(`document.hasFocus = () => ${on}; window.dispatchEvent(new Event(${JSON.stringify(on ? 'focus' : 'blur')})); document.hasFocus()`);
      await s.quiet?.main(`require('electron').BrowserWindow.getAllWindows().forEach(w => w.emit(${JSON.stringify(on ? 'focus' : 'blur')})), true`);
      return until(() => s.ctl('notices.get'), st => st.vscode_focused === on, 20000, 300);
    };
    // An agent that edits a file in its worktree and finishes: its review has a change.
    const finisher = (repo, title) => s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${title}" >> a.txt`], prompt: '', title }).run.id;
    const asker = async (repo, title) => { fs.writeFileSync(modeFile, 'permission'); const id = s.ctl('task.create', { repo, harness: 'claude', prompt: 'write perm.txt', title }).run.id; await waitStatus(id, /waiting_for_user/); return id; };

    await cdp.command('View: Show Overseer'); await delay(1500);
    // The Hierarchy's rows in order, each with the group it is under (the last top-level row above it).
    const rows = () => cdp.evalWorkbench(`(() => {
      const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      if (!pane) return [];
      let group = '';
      return [...pane.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent).map(r => {
        const level = Number(r.getAttribute('aria-level')), label = r.querySelector('.label-name')?.textContent.trim();
        if (level === 1) group = label;
        const icon = r.querySelector('.custom-view-tree-node-item-icon');
        return { label, level, group: level === 1 ? '' : group, description: r.querySelector('.label-description')?.textContent.trim() || '', aria: r.getAttribute('aria-label'), expanded: r.getAttribute('aria-expanded'),
          codicon: (icon?.className.match(/codicon-([a-z-]+)/) || [])[1] || '', iconColor: icon ? getComputedStyle(icon).color : '',
          badge: (() => { for (const e of [r.querySelector('.monaco-icon-label'), r.querySelector('.label-name'), r.querySelector('.monaco-icon-label-container')]) { const c = e && getComputedStyle(e, '::after').content; if (c && c !== 'none' && c !== 'normal') return c.replace(/^"|"$/g, ''); } return ''; })() };
      });
    })()`);
    const under = (v, group) => v.filter(r => r.group === group && r.level === 2);
    const header = (v, label) => v.find(r => r.level === 1 && r.label === label);
    const repoAgent = (v, title) => v.find(r => r.level === 2 && r.label === title && !['Needs you', 'To review'].includes(r.group));
    const settle = async pred => { let v; for (let i = 0; i < 160; i++) { v = await rows(); if (pred(v)) return v; await delay(250); } return v; };
    const sideBar = async () => { const b = await cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.sidebar')?.getBoundingClientRect(); return r && { x: Math.max(0, r.left), y: Math.max(0, r.top), width: Math.min(r.width, 420), height: Math.min(r.height, 560) }; })()`); return b && b.width > 0 ? b : undefined; };
    const shot = async (label, clip) => s.screenshot(label, clip ? await sideBar() : undefined);

    // ---------- The fixture: one reviewed, two that need you, three finished and not reviewed.
    const seen = finisher(notes, 'Notes index');
    await waitStatus(seen, /completed/);
    s.ctl('review.seen', { marks: { [seen]: Date.now() } });
    const asks = [await asker(site, 'Write the changelog'), await asker(notes, 'Add the release notes')];
    // Focused first, then not (as scenario-notify-agents): the window's focus changes, so the extension reports it.
    await setFocus(true);
    const unfocused = await setFocus(false);
    const done = [];
    for (const [repo, title] of [[site, 'Site header'], [site, 'Site footer'], [notes, 'Notes search']]) { const id = finisher(repo, title); done.push(id); await waitStatus(id, /completed/); await delay(400); }
    await until(() => lines().filter(l => /Finished/.test(l)).length >= 3, Boolean, 30000, 200);
    await delay(800); // a repeat would be a failure: it gets the same time to show
    const got = lines();
    await setFocus(true);
    const titles = ['Site header', 'Site footer', 'Notes search'];
    const line = (title, id, repo) => got.filter(l => l.startsWith(title + '|')).length === 1 && got.some(l => l.startsWith(`${title}|Finished, ready to review · ${repo}|`) && l.endsWith(`://beelol.overseer/open-agent?run=${id}`));
    check('with the window unfocused, each agent that finishes posts one notification saying it is ready to review, with the link that opens it',
      unfocused.vscode_focused === false && line('Site header', done[0], 'site') && line('Site footer', done[1], 'site') && line('Notes search', done[2], 'notes') && got.filter(l => /Finished/.test(l)).length === 3, got);
    fs.writeFileSync(path.join(s.evidence, 'notifications.log'), got.join('\n') + '\n');

    // ---------- Both groups at the top of the Hierarchy.
    let v = await settle(x => under(x, 'Needs you').length === 2 && under(x, 'To review').length === 3 && under(x, 'To review').every(r => r.badge === '✦'));
    const top = v.filter(r => r.level === 1).map(r => r.label);
    check('the Hierarchy starts with Needs you, then To review, then the repositories', top[0] === 'Needs you' && top[1] === 'To review' && top.slice(2).every(l => ['site', 'notes'].includes(l)), top);
    const needsHead = header(v, 'Needs you'), reviewHead = header(v, 'To review');
    check('Needs you is unchanged: its header and plain count (2), its two agents with what they ask',
      needsHead?.description === '2' && needsHead.codicon === 'bell-dot' && under(v, 'Needs you').map(r => r.label).sort().join() === 'Add the release notes,Write the changelog' && under(v, 'Needs you').every(r => r.description === 'Approve'),
      { needsHead, rows: under(v, 'Needs you') });
    check('To review is drawn as Needs you is: a header with its plain count (3), its icon in a theme colour, expanded',
      reviewHead?.description === '3' && reviewHead.codicon === 'sparkle' && reviewHead.expanded === 'true' && needsHead.expanded === 'true' && /^rgb/.test(reviewHead.iconColor) && reviewHead.iconColor !== needsHead.iconColor && /^To review/.test(reviewHead.aria || ''),
      { reviewHead, needsHead });
    const listed = under(v, 'To review');
    check('its rows: the three not reviewed, newest first, each with its unreviewed mark (✦), its state and how long ago it ended; the reviewed one is not listed',
      listed.map(r => r.label).join() === 'Notes search,Site footer,Site header' && listed.every(r => r.badge === '✦' && /^Done · (now|\d+m)$/.test(r.description) && /^To review: /.test(r.aria || '')) && !listed.some(r => r.label === 'Notes index'),
      listed);
    check('every agent keeps its own row in its repository: the reviewed one ✓, the others ✦',
      repoAgent(v, 'Notes index')?.badge === '✓' && titles.every(t => repoAgent(v, t)?.badge === '✦'), titles.concat('Notes index').map(t => [t, repoAgent(v, t)?.badge]));
    // The repositories keep their own badges (AC-256); nothing else counts what is left to review.
    check('no overall "to review" count was added: the top-level rows are the two groups and the repositories, the groups\' headers show plain numbers, and no row is a counts line',
      v.filter(r => r.level === 1).every(r => ['Needs you', 'To review', 'site', 'notes'].includes(r.label)) && /^\d+$/.test(needsHead.description) && /^\d+$/.test(reviewHead.description) && !v.some(r => /^\d+ (working|needs you|to review|reviewed|failed)/.test(r.label || '')), v.filter(r => r.level === 1));
    await shot('both-groups-dark', true);
    await shot('both-groups-window-dark');
    await s.colorTheme(cdp, 'Overseer Light', `document.querySelector('.monaco-workbench')?.classList.contains('vs') === true`);
    await delay(1200);
    v = await settle(x => under(x, 'To review').length === 3);
    check('in Overseer Light the same two groups, in its own colours', header(v, 'To review')?.description === '3' && header(v, 'Needs you')?.description === '2' && header(v, 'To review').iconColor !== reviewHead.iconColor, { review: header(v, 'To review'), needs: header(v, 'Needs you') });
    await shot('both-groups-light', true);
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench')?.classList.contains('vs-dark') === true`);
    await delay(1000);

    // ---------- Opening one from its row: its Agent opens and its row leaves the group.
    const point = await cdp.waitFor(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      let group = ''; for (const r of pane.querySelectorAll('.monaco-list-row')) { if (!r.offsetParent) continue; const label = r.querySelector('.label-name')?.textContent.trim();
        if (r.getAttribute('aria-level') === '1') { group = label; continue; }
        if (group === 'To review' && label === 'Site footer') { const b = r.getBoundingClientRect(); return { x: b.left + 80, y: b.top + b.height / 2 }; } } return null; })()`, 20000, 'the To review row');
    await cdp.click(point.x, point.y);
    const agent = await s.agentView(done[1]);
    const opened = await agent.eval(`document.body.dataset.runId`);
    v = await settle(x => under(x, 'To review').length === 2 && repoAgent(x, 'Site footer')?.badge === '✓');
    check('a click on its row opens that agent (its Agent, where its review is) and clears its mark: the row leaves To review, the others stay',
      opened === done[1] && under(v, 'To review').map(r => r.label).join() === 'Notes search,Site header' && header(v, 'To review')?.description === '2' && repoAgent(v, 'Site footer')?.badge === '✓' && (s.ctl('state').reviewed || {})[done[1]] >= run(done[1]).ended_ms,
      { opened, rows: under(v, 'To review'), mark: repoAgent(v, 'Site footer'), daemon: (s.ctl('state').reviewed || {})[done[1]] });
    check('Needs you does not move when a review is opened', header(v, 'Needs you')?.description === '2' && under(v, 'Needs you').length === 2, under(v, 'Needs you'));
    await shot('after-one-review-dark', true);
    await shot('after-one-review-window-dark');
    await s.colorTheme(cdp, 'Overseer Light', `document.querySelector('.monaco-workbench')?.classList.contains('vs') === true`);
    await delay(1200);
    await settle(x => under(x, 'To review').length === 2);
    await shot('after-one-review-light', true);
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench')?.classList.contains('vs-dark') === true`);
    await delay(1000);

    // ---------- The rest reviewed (the daemon's marks, as from the terminal): the group goes.
    // (A notification's click opening its agent is scenario-notify-agents's check, on the same link.)
    s.ctl('review.seen', { marks: { [done[0]]: Date.now(), [done[2]]: Date.now() } });
    v = await settle(x => !header(x, 'To review'));
    check('once nothing is left to review the group disappears; Needs you stays', !header(v, 'To review') && header(v, 'Needs you')?.description === '2', v.filter(r => r.level === 1));
    for (const id of asks) s.ctl('run.interrupt', { run_id: id });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
  } finally {
    s.writeLog();
    try { await s.quit(); } catch {}
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
