// Packaged-UI review scenario (mock OpenCode + generic fixture runs, no paid tokens):
// two repositories with identical filenames, agent switching, attribution of user vs agent
// edits (Follow follows only the followed agent, AC-29), live refresh timing (incl. a missed watcher
// event), current-checkout editing with the Diffs editor's undo/redo and hunk Accept/Reject as steps
// of that history (AC-32, AC-42), draft conflicts across reload (AC-33), and unsafe/unsupported file states.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, startMock, writeOpenCodeConfig, latestVsix, delay, until, git } = require('./harness');
// The standalone fixture daemon disables OpenCode unless a scenario names it; this one runs a mock OpenCode profile.
const openCodeForStandalone = s => { if (!s.standalone) return {}; try { return { OVERSEER_OPENCODE_PATH: require('child_process').execFileSync('/usr/bin/which', ['opencode'], { encoding: 'utf8' }).trim() }; } catch { return {}; } };

(async () => {
  const s = new Session('review');
  const result = { checks: [], timings: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fixtureRuns = new Set();
  const diffsGate = path.join(s.root, 'review-b-diffs-ready');
  const mock = startMock(s.root, { MOCK_STEP_DELAY_MS: '2000', MOCK_REVIEW_DIFFS_GATE: diffsGate });
  const outside = path.join(s.root, 'outside.txt');
  fs.writeFileSync(outside, 'outside the workspace\n');
  try {
    const repoA = makeRepo(path.join(s.root, 'repoA'), { dirty: false });
    const repoB = makeRepo(path.join(s.root, 'repoB'), { dirty: false });
    s.settings({ 'files.watcherExclude': { '**/unwatched/**': true } });
    s.install(latestVsix());
    s.launch(repoA, openCodeForStandalone(s));
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const profile = s.ctl('profile.create', { name: 'OpenCode mock', harness: 'opencode' });
    fs.mkdirSync(path.join(profile.home, 'config/opencode'), { recursive: true });
    writeOpenCodeConfig(path.join(profile.home, 'config/opencode'), await mock.port());
    const taskA = s.ctl('task.create', { repo: repoA, harness: 'opencode', profile_id: profile.id, model: 'mock/mock-coder', prompt: 'sequence 10', title: 'A seq' });
    fixtureRuns.add(taskA.run.id);
    const wsA = taskA.workspace.path;
    // B starts once A's turn has ended (after the Follow checks below): a fresh OpenCode profile
    // migrates its database on first start, and B's gated request must not wait out A's whole turn.
    let taskB, wsB;

    // Gate K: agents are selected in the Overseer side bar.
    const selectRun = title => s.selectAgent(title, { settle: 1500 });
    const reviewFor = ws => cdp.webview(`document.body.dataset.workspace === ${JSON.stringify(ws)} && !!document.getElementById('view-mode')`, 30000);
    const toView = async (frame, view) => {
      const p = await s.webviewPoint(frame, `#view-mode [data-view="${view}"]`);
      await cdp.click(p.x, p.y);
      await frame.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`, 10000);
    };
    const activityCount = run => s.ctl('events.list', { run_id: run.id, limit: 2000 }).events.filter(e => e.kind === 'file_activity').length;

    // Each managed Agent opens Chat. Follow is an explicit per-agent tab.
    for (let i = 0; i < 60 && !(s.ctl('workspace.changes', { workspace_id: taskA.workspace.id }).files > 0); i++) await delay(250);
    await selectRun('A seq');
    let reviewA = await reviewFor(wsA);
    check('selecting run A opens its exact workspace outside the open folder', await reviewA.eval(`document.body.dataset.workspace === ${JSON.stringify(wsA)}`), wsA);
    check('selecting an existing managed Agent opens Chat', await reviewA.eval(`document.body.dataset.view === 'chat'`));
    await toView(reviewA, 'follow');
    await reviewA.waitFor(`document.body.dataset.followState === 'shown' && document.body.dataset.followSource === 'agent' && /^[ab]\\.txt$/.test(document.body.dataset.followPath || '')`, 30000);
    // AC-29: Follow follows only the agent being followed. While its turn runs,
    // a file written in its worktree (here by a shell, as the agent's own shell command would) is its
    // edit, and Follow goes there.
    const runStatus = run => s.ctl('state').runs.find(r => r.id === run.id)?.status;
    const followSeen = async (ms, stop) => {
      const seen = [], t0 = Date.now();
      while (Date.now() - t0 < ms) { const t = await reviewA.eval(`document.body.dataset.followPath || ''`); if (seen[seen.length - 1] !== t) seen.push(t); if (stop?.(t)) break; await delay(150); }
      return seen;
    };
    const statusAtTurnWrite = runStatus(taskA.run);
    fs.writeFileSync(path.join(wsA, 'turn-write.txt'), "written during the agent's turn\n");
    const duringTurn = await followSeen(15000, t => t === 'turn-write.txt');
    check("Follow goes to a file written in the worktree while the agent's turn runs", statusAtTurnWrite === 'running' && duringTurn.includes('turn-write.txt'), { statusAtTurnWrite, duringTurn });
    // The turn ends. A file the owner writes now is listed and marked, and never moves Follow.
    const idleStatus = await until(() => runStatus(taskA.run), st => !['queued', 'starting', 'running', 'waiting_for_user'].includes(st), 90000, 250);
    await delay(2500); // past the moment a turn's last write still counts as its own
    fs.writeFileSync(path.join(wsA, 'user-note.txt'), 'written by the user, not the agent\n');
    const seen = await followSeen(6000);
    check('a write while the agent is idle (the owner\'s own) never moves Follow', idleStatus === 'completed' && seen.length >= 1 && !seen.some(t => t.includes('user-note')), { idleStatus, seen });
    try {
      await reviewA.waitFor(`!!document.querySelector('#tree .file[data-path="user-note.txt"]')`, 30000);
    } catch (error) {
      s.note('user file tree did not update', {
        disk: fs.existsSync(path.join(wsA, 'user-note.txt')),
        git: git(wsA, 'status', '--porcelain', '--', 'user-note.txt'),
        renderer: await reviewA.eval(`({ view: document.body.dataset.view, nav: document.body.dataset.nav,
          checking: document.body.dataset.checking, files: document.querySelectorAll('#tree .file').length })`),
      });
      throw error;
    }
    const idleMarked = await reviewA.waitFor(`!!document.querySelector('#tree .file.idle-write[data-path="user-note.txt"] .idle-marker') && /changed while the agent was idle/.test(document.querySelector('#tree .file[data-path="user-note.txt"]').getAttribute('aria-label'))`, 15000).then(() => true, () => false);
    check('the idle write is listed and marked in the file list as written while the agent was idle', idleMarked, await reviewA.eval(`document.body.dataset.idleWrites || ''`));
    // Its code shows the change marked, as any changed file does.
    await reviewA.eval(`document.querySelector('#tree .file[data-path="user-note.txt"]').click()`);
    const noteShown = await reviewA.waitFor(`document.body.dataset.followPath === 'user-note.txt' && document.body.dataset.followState === 'shown' && JSON.parse(document.body.dataset.followMarks || '{}').added >= 1 && /idle/.test(document.getElementById('follow-why').textContent)`, 15000)
      .then(() => true, () => false);
    check('the idle write opens from the list with its change marked in the code', noteShown, await reviewA.eval(`({ path: document.body.dataset.followPath, marks: document.body.dataset.followMarks, why: document.getElementById('follow-why').textContent })`));
    // Follow is a toggle in the code view: off keeps the file, the list and the marks; on goes to the agent.
    const followView = () => reviewA.eval(`({ on: document.body.dataset.followOn, path: document.body.dataset.followPath, source: document.body.dataset.followSource, state: document.body.dataset.followState,
      files: document.querySelectorAll('#tree .file').length, marks: JSON.parse(document.body.dataset.followMarks || '{}'), nav: document.body.dataset.nav, idle: !!document.querySelector('#tree .file.idle-write'), why: document.getElementById('follow-why').textContent })`);
    await reviewA.eval(`document.getElementById('follow-toggle').click()`);
    const offShown = await until(followView, v => v.on === '0' && /Follow is off/.test(v.why), 10000, 150);
    check('following off in the Code view (its eye) keeps the file, the file list and the edit marks', offShown && offShown.path === 'user-note.txt' && offShown.state === 'shown' && offShown.files > 0 && offShown.nav === 'all' && offShown.marks.added >= 1 && offShown.idle, offShown || await followView());
    await reviewA.eval(`document.getElementById('follow-toggle').click()`);
    const onAgain = await until(followView, v => v.on === '1' && v.source === 'agent' && /^[ab]\.txt$|^turn-write\.txt$/.test(v.path), 15000, 150);
    check('following on again (the eye) goes to the agent, with the list and marks still there', onAgain && onAgain.files > 0 && onAgain.idle && onAgain.state === 'shown', onAgain || await followView());
    check('user file still listed in the live review', true, 'user-note.txt listed');
    const topA = await reviewA.eval(`document.getElementById('diffs').scrollTop`);
    await s.screenshot('run-a-following');

    taskB = s.ctl('task.create', { repo: repoB, harness: 'opencode', profile_id: profile.id, model: 'mock/mock-coder', prompt: 'sequence 12', title: 'B seq' });
    fixtureRuns.add(taskB.run.id); wsB = taskB.workspace.path;
    s.note('workspaces', { wsA, wsB });
    for (let i = 0; i < 120 && !(s.ctl('workspace.changes', { workspace_id: taskB.workspace.id }).files > 0); i++) await delay(250);
    await selectRun('B seq');
    const reviewB = await reviewFor(wsB);
    check('selecting run B shows its exact workspace', await reviewB.eval(`document.body.dataset.workspace === ${JSON.stringify(wsB)}`));
    check('agent switch does not inherit Follow', await reviewB.eval(`document.body.dataset.view === 'chat'`));
    await toView(reviewB, 'diffs');
    // Release B's next real tool call only after the initial Diffs comparison is rendered.
    await reviewB.waitFor(`!!document.body.dataset.version && !!document.querySelector('.diff-file[data-load-state="rendered"]')`, 20000);
    const editsBefore = activityCount(taskB.run);
    const versionBefore = await reviewB.eval(`document.body.dataset.version`);
    const topB1 = await reviewB.eval(`document.getElementById('diffs').scrollTop`);
    fs.writeFileSync(diffsGate, '');
    await reviewB.waitFor(`document.body.dataset.version !== ${JSON.stringify(versionBefore)} && [...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === 'b.txt')`, 20000);
    const editsAfter = await until(() => activityCount(taskB.run), count => count > editsBefore, 20000);
    const topB2 = await reviewB.eval(`document.getElementById('diffs').scrollTop`);
    check('Diffs stays in place while B actually keeps editing', topB1 === topB2 && editsAfter > editsBefore && await reviewB.eval(`document.body.dataset.view === 'diffs'`), { topB1, topB2, editsBefore, editsAfter });
    await s.screenshot('run-b-selected');
    // Wait for both runs to finish their edits.
    const finished = () => s.ctl('state').runs.filter(run => [taskA.run.id, taskB.run.id].includes(run.id))
      .filter(run => !['queued', 'starting', 'running'].includes(run.status)).length === 2;
    if (!await until(finished, Boolean, 90000, 250)) throw new Error('Both review fixture runs must finish');
    // AC-25: identical relative filenames; an edit in B's review lands only in B.
    const aBefore = fs.readFileSync(path.join(wsA, 'a.txt'), 'utf8');
    await reviewB.waitFor(`[...document.querySelectorAll('.diff-file')].some(e => e.querySelector('.file-path')?.textContent === 'a.txt' && e.dataset.loadState === 'rendered')`, 20000);
    // A row is drawn ('rendered') before Monaco has diffed it: until then it shows the whole file
    // unfolded, and the first diff folds the unchanged lines and adds the hunk strip and the removed
    // line above a change, moving the line under a click already aimed at it (about 40 px). Aim only
    // once the row is no longer busy (scrolled into view first: a row far off screen is released and
    // loads again only once it is near), and type only once the caret is in that row on that line.
    const editLine = async (frame, file, text, pattern) => {
      const row = `[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)})`;
      const line = e => `[...${e}.querySelectorAll('.editor.modified .view-lines .view-line')].filter(l => !l.closest('.view-zones')).find(l => ${pattern}.test(l.textContent))`;
      const target = `(() => { const e = ${row}; if (!e) return false; e.scrollIntoView(); if (e.dataset.loadState !== 'rendered' || e.getAttribute('aria-busy') !== 'false') return false; const l = ${line('e')}; if (!l) return false; l.scrollIntoView({ block: 'center' }); l.id = 'edit-target'; e.querySelector('.save-file').id = 'save-target'; return true; })()`;
      // The caret is on the line: the editor has focus and its current-line highlight is level with it.
      const caret = `(() => { const e = ${row}, l = e && ${line('e')}, c = e?.querySelector('.editor.modified .view-overlays .current-line');
        return !!(l && c && e.querySelector('.editor.modified').contains(document.activeElement) && Math.abs(c.getBoundingClientRect().top - l.getBoundingClientRect().top) < 3); })()`;
      let placed = false;
      for (let attempt = 1; attempt <= 3 && !placed; attempt++) {
        let p;
        await until(async () => {
          if (!await frame.eval(target)) return false;
          try { p = await s.webviewPoint(frame, '#edit-target'); return true; }
          catch (error) { if (!/element not found/.test(error.message)) throw error; return false; }
        }, Boolean, 15000, 100);
        if (!p) throw Error('The live edit target did not settle');
        await cdp.click(p.x - 20, p.y);
        placed = !!await until(() => frame.eval(caret), Boolean, 1500, 50);
        if (!placed) s.note('edit click missed its line; aiming again', { file, attempt });
      }
      if (!placed) throw Error('The caret never reached the edit target in ' + file);
      await cdp.key('End');
      await cdp.type(text);
      await delay(800);
      s.note('edit diagnostics', await frame.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); return { target: document.getElementById('edit-target')?.textContent, active: document.activeElement.className, save: e.querySelector('.save-file').disabled, status: e.querySelector('.edit-status').textContent, notice: document.getElementById('notice').textContent, typed: [...e.querySelectorAll('.view-line')].some(l => l.textContent.includes(${JSON.stringify(text.trim())})) }; })()`));
      await s.screenshot('edit-' + file.replace(/\W/g, ''));
    };
    await editLine(reviewB, 'a.txt', ' EDIT-IN-B', '/agent.edit/');
    const saveB = await s.webviewPoint(reviewB, '#save-target', { hit: 5000 }); // the button shows once the edit registers
    await cdp.click(saveB.x, saveB.y);
    await until(() => fs.readFileSync(path.join(wsB, 'a.txt'), 'utf8').includes('EDIT-IN-B'), Boolean, 20000);
    check('review edit wrote only B worktree', fs.readFileSync(path.join(wsB, 'a.txt'), 'utf8').includes('EDIT-IN-B') && fs.readFileSync(path.join(wsA, 'a.txt'), 'utf8') === aBefore && !fs.readFileSync(path.join(repoB, 'a.txt'), 'utf8').includes('EDIT-IN-B'), 'A unchanged, source repoB unchanged');

    // AC-31: refresh timing without manual refresh.
    const listed = (frame, pathName, present = true) => frame.eval(`[...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === ${JSON.stringify(pathName)}) === ${present}`);
    const timeUntil = async (label, act, frame, pred, limit = 8000) => {
      const t0 = Date.now(); await act();
      while (Date.now() - t0 < limit) { if (await pred()) { result.timings[label] = Date.now() - t0; s.note('timing', { label, ms: result.timings[label] }); return result.timings[label]; } await delay(50); }
      result.timings[label] = null; s.note('timing', { label, ms: null }); return null;
    };
    // The file list redraws as the review refreshes (replacing its rows): tag the row and find it
    // again until the tag is still there when it is measured.
    const tagged = (frame, tag, selector) => until(async () => { await frame.eval(tag); return s.webviewPoint(frame, selector); }, Boolean, 15000, 200);
    const selA = await tagged(reviewB, `[...document.querySelectorAll('#tree .file')].find(b => b.textContent.includes('a.txt')).id = 'sel-a'`, '#sel-a');
    await cdp.click(selA.x, selA.y);
    await until(() => reviewB.eval(`document.querySelector('#tree .file.active')?.textContent || ''`), t => t.includes('a.txt'), 10000);
    const selectedBefore = await reviewB.eval(`document.querySelector('#tree .file.active')?.textContent`);
    const tWrite = await timeUntil('write new file', () => fs.writeFileSync(path.join(wsB, 'x1.txt'), 'new\n'), reviewB, () => listed(reviewB, 'x1.txt'));
    const revBefore = await reviewB.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'b.txt')?.dataset.revision`);
    const tAtomic = await timeUntil('atomic replace', () => { fs.writeFileSync(path.join(wsB, '.b.tmp'), 'atomically replaced\n'); fs.renameSync(path.join(wsB, '.b.tmp'), path.join(wsB, 'b.txt')); }, reviewB,
      async () => (await reviewB.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'b.txt')?.dataset.revision`)) !== revBefore && await reviewB.eval(`[...document.querySelectorAll('.view-line')].some(l => /atomically/.test(l.textContent))`));
    // Staging shows in the review's Staged scope (AC-75 replaced the Workspace Dirty view).
    const setScope = async (frame, v) => { await frame.eval(`(() => { const e = document.getElementById('scope'); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('change')); return true; })()`); await frame.waitFor(`document.body.dataset.scope === ${JSON.stringify(v)}`, 10000); };
    await setScope(reviewB, 'staged'); await delay(800);
    const tStage = await timeUntil('staging (review Staged scope)', () => git(wsB, 'add', 'x1.txt'), reviewB, () => listed(reviewB, 'x1.txt'));
    await setScope(reviewB, 'all'); await reviewB.waitFor(`[...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === 'x1.txt') && document.querySelectorAll('.diff-file').length > 1`, 10000);
    const tRename = await timeUntil('rename', () => git(wsB, 'mv', 'x1.txt', 'x2.txt'), reviewB, async () => await listed(reviewB, 'x2.txt') && await listed(reviewB, 'x1.txt', false));
    const tDelete = await timeUntil('delete', () => fs.rmSync(path.join(wsB, 'c.txt')), reviewB, () => reviewB.eval(`[...document.querySelectorAll('.diff-file')].some(e => e.querySelector('.file-path').textContent === 'c.txt' && /D/.test(e.querySelector('.status').textContent))`));
    const tBranch = await timeUntil('branch change', () => { git(wsB, 'switch', '-q', '-c', 'review-branch'); fs.writeFileSync(path.join(wsB, 'after-switch.txt'), 'x\n'); }, reviewB, () => listed(reviewB, 'after-switch.txt'));
    const tMissed = await timeUntil('missed watcher event (excluded folder)', () => { fs.mkdirSync(path.join(wsB, 'unwatched'), { recursive: true }); fs.writeFileSync(path.join(wsB, 'unwatched/y.txt'), 'y\n'); }, reviewB, () => listed(reviewB, 'unwatched/y.txt'), 12000);
    check('ordinary changes refresh within 2 s', [tWrite, tAtomic, tRename, tDelete, tBranch].every(t => t !== null && t <= 2000) && tStage !== null && tStage <= 2000, result.timings);
    check('missed watcher event reconciled within 5 s', tMissed !== null && tMissed <= 5000, tMissed);
    const selectedAfter = await reviewB.eval(`document.querySelector('#tree .file.active')?.textContent`);
    check('navigator selection preserved across live refreshes', selectedBefore && selectedBefore === selectedAfter, { selectedBefore, selectedAfter });
    await s.screenshot('refresh');

    // AC-34: unsafe/unsupported files keep truthful states.
    fs.symlinkSync(outside, path.join(wsB, 'escape.txt'));
    fs.writeFileSync(path.join(wsB, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    fs.writeFileSync(path.join(wsB, 'big.txt'), 'y'.repeat(3 * 1024 * 1024));
    await reviewB.waitFor(`['escape.txt','latin1.txt','big.txt'].every(p => [...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === p))`, 10000);
    const stateOf = async name => {
      await reviewB.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(name)}); e.scrollIntoView(); })()`);
      // Its body has been read and drawn (rendered, deferred or unsupported), however long that takes.
      await until(() => reviewB.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(name)})?.dataset.loadState || ''`), st => ['rendered', 'deferred', 'unsupported'].includes(st), 20000);
      return reviewB.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(name)}); return { load: e.dataset.loadState, problem: e.querySelector('.file-problem')?.textContent || '', card: e.querySelector('.large-diff')?.textContent || '', encoding: e.querySelector('.file-encoding')?.textContent || '', save: e.querySelector('.save-file').disabled, readOnly: !!e.querySelector('.editor.modified .monaco-editor.read-only, .monaco-editor.readonly') }; })()`);
    };
    const esc = await stateOf('escape.txt'), latin = await stateOf('latin1.txt'), big = await stateOf('big.txt');
    s.note('file states', { esc, latin, big });
    check('escaping symlink is not editable in the review', esc.save && (esc.readOnly || esc.problem || esc.load === 'rendered'), esc);
    // Not UTF-8: shown in Windows-1252 with a note, read only, never a decoder error.
    check('a non-UTF-8 text file renders read only with its encoding noted', latin.load === 'rendered' && /1252/.test(latin.encoding) && latin.save && !/not valid/i.test(latin.problem), latin);
    check('oversized file shows the preview limit', /2 MiB|limit/i.test(big.problem + big.card), big);
    // Try to type into the escaping symlink row: it must stay read-only and never write outside.
    await reviewB.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'escape.txt'); const l = [...e.querySelectorAll('.editor.modified .view-lines .view-line')].pop(); l.scrollIntoView({ block: 'center' }); l.id = 'sym-line'; })()`);
    const sp = await s.webviewPoint(reviewB, '#sym-line');
    await cdp.click(sp.x, sp.y); await cdp.key('End'); await cdp.type('HACK'); await delay(800);
    const symAfter = await reviewB.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'escape.txt'); return { typed: [...e.querySelectorAll('.view-line')].some(l => /HACK/.test(l.textContent)), save: e.querySelector('.save-file').disabled }; })()`);
    check('symlink escaping the workspace cannot be edited in the review', !symAfter.typed && symAfter.save, symAfter);
    check('symlink target outside workspace untouched', fs.readFileSync(outside, 'utf8') === 'outside the workspace\n');
    // Merge conflict: marked Conflicted in the review's file list.
    fs.writeFileSync(path.join(wsB, 'conflict.txt'), 'base\n');
    git(wsB, 'add', '-A'); git(wsB, 'commit', '-q', '-m', 'scenario checkpoint');
    git(wsB, 'branch', 'other');
    fs.writeFileSync(path.join(wsB, 'conflict.txt'), 'ours\n'); git(wsB, 'commit', '-q', '-m', 'ours', 'conflict.txt');
    git(wsB, 'switch', '-q', 'other'); fs.writeFileSync(path.join(wsB, 'conflict.txt'), 'theirs\n'); git(wsB, 'commit', '-q', '-m', 'theirs', 'conflict.txt');
    git(wsB, 'switch', '-q', 'review-branch');
    s.note('merge', cp.spawnSync('git', ['merge', 'other'], { cwd: wsB, encoding: 'utf8' }).stdout.trim());
    const conflictShown = await reviewB.waitFor(`[...document.querySelectorAll('#tree .file.conflicted')].some(b => /conflict\\.txt/.test(b.getAttribute('aria-label') || '') && /conflicted/.test(b.getAttribute('aria-label')))`, 30000).then(() => true, () => false);
    const conflictListed = await reviewB.waitFor(`[...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === 'conflict.txt')`, 30000).catch(() => false);
    // What the daemon and the review's tree had, so a miss says which side it was.
    const conflictSeen = !(conflictShown && conflictListed) && { daemon: s.ctl('workspace.status', { workspace_id: taskB.workspace.id }).conflicted, tree: await reviewB.eval(`[...document.querySelectorAll('#tree .file')].map(b => b.className + ' ' + b.getAttribute('aria-label'))`) };
    check('merge conflict shown as Conflicted and listed in the review', conflictShown && conflictListed, { conflictShown, conflictListed, conflictSeen });
    await s.screenshot('conflict');
    // Rename during an unsaved review edit: the draft is not silently lost.
    await reviewB.waitFor(`[...document.querySelectorAll('.diff-file')].some(e => e.querySelector('.file-path')?.textContent === 'a.txt' && e.dataset.loadState === 'rendered')`, 20000);
    await editLine(reviewB, 'a.txt', ' DRAFT-BEFORE-RENAME', '/EDIT.IN.B/');
    git(wsB, 'mv', '-f', 'a.txt', 'a-renamed.txt');
    // No tab strip in the standalone app (STANDALONE-AC-03): unsaved editors come from the host probe.
    const draftSomewhere = !!await until(async () => (await s.hostProbe.tabs()).some(t => /a\.txt|Untitled/.test(t.label) && t.dirty), Boolean, 20000, 200);
    const docs = (await s.hostProbe.tabs()).map(t => t.label + (t.dirty ? ' (unsaved)' : '')).join(' | ');
    check('draft survives a rename during edit (kept as a dirty buffer)', draftSomewhere, docs);
    await s.screenshot('rename-during-edit');
    await s.screenshot('unsupported-files');

    // AC-32/33: current checkout — review edit + save, native undo/redo, draft vs external write, reload recovery.
    const cur = s.ctl('task.create', { repo: repoA, harness: 'generic', workspace_mode: 'current', program: '/bin/sh', args: ['-c', 'echo "L2: current run edit" > run.txt'], prompt: '', title: 'C current' });
    await until(() => s.ctl('state').runs.find(x => x.id === cur.run.id).status, st => st === 'completed', 60000, 300);
    // Two hunks since the task started: L5 (edited and saved below) and L40 (rejected below).
    fs.writeFileSync(path.join(repoA, 'a.txt'), fs.readFileSync(path.join(repoA, 'a.txt'), 'utf8').replace('L5: original', 'L5: user change before review').replace('L40: original', 'L40: agent hunk'));
    await selectRun('C current');
    const reviewC = await reviewFor(repoA);
    check('current checkout Agent is the exact repository', await reviewC.eval(`document.body.dataset.workspace === ${JSON.stringify(repoA)}`));
    // AC-263: a finished agent in the owner's checkout opens on Since task start, and says so.
    const opened = await reviewC.waitFor(`document.getElementById('compare')?.dataset.mode && ({ mode: document.getElementById('compare').dataset.mode, note: document.getElementById('compare-note').textContent })`, 20000).catch(() => null);
    check("current checkout review opens on Since task start and says it includes the folder's other edits", opened && opened.mode === 'task_start' && /includes any edits made in this folder/.test(opened.note), opened);
    await toView(reviewC, 'follow');
    const note = await until(() => reviewC.eval(`[document.getElementById('follow-head').innerText, document.getElementById('follow-problem').innerText].join(' ')`), t => /Filesystem evidence only|does not report its current file/.test(t || ''), 5000);
    check('filesystem-only harness visibly explains the Follow limitation', /Filesystem evidence only|does not report its current file/.test(note || ''), note);
    s.note('visible generic Follow state', await reviewC.eval(`({ header: document.getElementById('follow-head').innerText, problem: document.getElementById('follow-problem').innerText, path: document.body.dataset.followPath })`));
    await toView(reviewC, 'diffs');
    await reviewC.waitFor(`[...document.querySelectorAll('.diff-file')].some(e => e.querySelector('.file-path')?.textContent === 'a.txt' && e.dataset.loadState === 'rendered')`, 20000);
    await editLine(reviewC, 'a.txt', ' SAVED-FROM-REVIEW', '/user.change/');
    const saveC = await s.webviewPoint(reviewC, '#save-target', { hit: 5000 });
    await cdp.click(saveC.x, saveC.y);
    await until(() => fs.readFileSync(path.join(repoA, 'a.txt'), 'utf8').includes('SAVED-FROM-REVIEW'), Boolean, 20000);
    check('current-checkout review edit saved to the checkout path', fs.readFileSync(path.join(repoA, 'a.txt'), 'utf8').includes('SAVED-FROM-REVIEW'));
    // AC-32, AC-33, AC-42: the Diffs editor's own undo and redo, with hunk
    // Accept and Reject as steps of the same history, and an unsaved draft that survives an agent's
    // write and a reload. All of it in the Agent view's Diffs tab: no native editor, no editor tab.
    const aPath = path.join(repoA, 'a.txt');
    const diskLine = n => fs.readFileSync(aPath, 'utf8').split('\n')[n - 1];
    const aRow = `[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path')?.textContent === 'a.txt')`;
    const rowText = frame => frame.eval(`(() => { const e = ${aRow}; return e ? [...e.querySelectorAll('.editor.modified .view-lines .view-line')].map(l => l.textContent.replace(/\\u00a0/g, ' ')).join('\\n') : ''; })()`);
    const rowState = () => reviewC.eval(`(() => { const e = ${aRow}; return e ? { edit: e.dataset.editState, undo: Number(e.dataset.undo || 0), redo: Number(e.dataset.redo || 0), reviewed: Number(e.dataset.reviewed || 0), hunks: Number(e.dataset.hunks || 0), load: e.dataset.loadState } : null; })()`);
    // Each key goes once the editor has settled (its last write acknowledged).
    const settled = () => until(rowState, st => st?.edit === 'ready', 10000, 100);
    const undoKey = async () => { await settled(); await cdp.key('z', { meta: true }); };
    const redoKey = async () => { await settled(); await cdp.key('z', { meta: true, shift: true }); };
    // Clicks a hunk's button ('accept' or 'reject'), the hunk found by the text of its first changed line.
    const hunkButton = async (frame, text, which) => {
      await frame.waitFor(`(() => { const e = ${aRow}; if (!e || e.dataset.loadState !== 'rendered') return false;
        const lines = [...e.querySelectorAll('.editor.modified .view-line')];
        const target = lines.find(l => l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)})); if (!target) { [...e.querySelectorAll('.hunk-actions')].forEach(b => b.scrollIntoView({ block: 'center' })); return false; }
        const top = target.getBoundingClientRect().top;
        const bar = [...e.querySelectorAll('.hunk-actions')].sort((a, b) => Math.abs(a.getBoundingClientRect().top - top) - Math.abs(b.getBoundingClientRect().top - top))[0]; if (!bar) return false;
        document.querySelectorAll('#hunk-btn').forEach(b => b.removeAttribute('id'));
        bar.querySelector('.hunk-${which}').id = 'hunk-btn'; document.getElementById('diffs').scrollTop += bar.getBoundingClientRect().top - 200; return true; })()`, 20000);
      const p = await s.webviewPoint(frame, '#hunk-btn');
      await cdp.click(p.x, p.y);
    };
    // Accept and Reject show with Diffs' Hide accepted on.
    await reviewC.eval(`document.body.dataset.hideAccepted === '1' || document.getElementById('hide-accepted').click()`);
    await reviewC.waitFor(`(() => { const e = ${aRow}; return !!e && e.dataset.loadState === 'rendered' && e.querySelectorAll('.hunk-actions').length >= 2; })()`, 20000);
    // Reject the L40 hunk; ⌘Z brings it back on disk, ⇧⌘Z rejects it again, ⌘Z brings it back.
    await hunkButton(reviewC, 'L40: agent hunk', 'reject');
    const rejected = await until(() => diskLine(40), l => l === 'L40: original', 10000, 100);
    await undoKey();
    const unrejected = await until(() => diskLine(40), l => l === 'L40: agent hunk', 10000, 100);
    await redoKey();
    const rerejected = await until(() => diskLine(40), l => l === 'L40: original', 10000, 100);
    await undoKey();
    const back = await until(() => diskLine(40), l => l === 'L40: agent hunk', 10000, 100);
    check('Reject is a step of the Diffs editor\'s history: ⌘Z brings the hunk back on disk, ⇧⌘Z rejects it again', rejected && unrejected && rerejected && back && diskLine(5).includes('SAVED-FROM-REVIEW'),
      { rejected, unrejected, rerejected, back, l5: diskLine(5), state: await rowState() });
    await s.screenshot('diffs-reject-undo');
    // Accept the L5 hunk; ⌘Z takes the accept back, ⇧⌘Z accepts it again; nothing is written.
    const beforeAccept = fs.readFileSync(aPath, 'utf8');
    await settled();
    await hunkButton(reviewC, 'SAVED-FROM-REVIEW', 'accept');
    const acceptedOnce = await until(rowState, st => st?.reviewed === 1, 10000, 100);
    await undoKey();
    const unaccepted = await until(rowState, st => st?.reviewed === 0, 10000, 100);
    await redoKey();
    const reaccepted = await until(rowState, st => st?.reviewed === 1, 10000, 100);
    await undoKey();
    const unacceptedAgain = await until(rowState, st => st?.reviewed === 0, 10000, 100);
    check('Accept is a step too: ⌘Z un-marks the hunk, ⇧⌘Z marks it again, and the file is not written', acceptedOnce && unaccepted && reaccepted && unacceptedAgain && fs.readFileSync(aPath, 'utf8') === beforeAccept,
      { acceptedOnce, unaccepted, reaccepted, unacceptedAgain });
    await reviewC.eval(`document.body.dataset.hideAccepted === '1' && document.getElementById('hide-accepted').click()`);
    await reviewC.waitFor(`document.body.dataset.hideAccepted !== '1'`, 10000);
    // Type, ⌘Z, ⇧⌘Z in the Diffs editor itself.
    await editLine(reviewC, 'a.txt', ' DIFFS-DRAFT', '/SAVED.FROM.REVIEW/');
    const drafted = t => /DIFFS.DRAFT/.test(t || '');
    const typed = drafted(await until(() => rowText(reviewC), drafted, 10000));
    await undoKey();
    const undone = !drafted(await until(() => rowText(reviewC), t => !drafted(t), 10000));
    await redoKey();
    const redone = drafted(await until(() => rowText(reviewC), drafted, 10000));
    check('Diffs editor undo/redo of typing on the selected file', typed && undone && redone, { typed, undone, redone, state: await rowState() });
    await s.screenshot('diffs-draft');
    // The agent writes the same line while the draft is unsaved: both versions are kept.
    const disk = fs.readFileSync(aPath, 'utf8');
    fs.writeFileSync(aPath, disk.replace(/L5: [^\n]*/, 'L5: AGENT-EXTERNAL-WRITE'));
    await delay(2500);
    const draftKept = drafted(await rowText(reviewC));
    const diskHasAgent = fs.readFileSync(aPath, 'utf8').includes('AGENT-EXTERNAL-WRITE') && !fs.readFileSync(aPath, 'utf8').includes('DIFFS-DRAFT');
    check('same-line external write does not overwrite the unsaved draft; both versions exist', draftKept && diskHasAgent, { draftKept, diskHasAgent });
    const draftListed = await reviewC.waitFor(`[...document.querySelectorAll('#tree .file')].some(b => /^a\\.txt, .*unsaved/.test(b.getAttribute('aria-label') || '') && !!b.querySelector('.marker.codicon-circle-filled'))`, 8000).then(() => true, () => false);
    await s.screenshot('unsaved-marker');
    check('unsaved draft marked in the review file list (AC-75 replaced Workspace Dirty)', draftListed);
    // Reload the window; the draft must survive.
    const cdp2 = await s.reload();
    await cdp2.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status after reload');
    const recovered = !!await until(async () => (await s.hostProbe.tabs()).some(t => /a\.txt/.test(t.label) && t.dirty), Boolean, 20000, 200).catch(() => false);
    check('pending draft recovered after reload', recovered);
    await s.screenshot('after-reload');
    await s.clickAgentRow('C current').catch(() => {});
    const reviewAfter = await cdp2.webview(`document.body.dataset.workspace === ${JSON.stringify(repoA)} && document.querySelectorAll('.diff-file').length > 0`, 30000).catch(() => undefined);
    check('review restored after reload', !!reviewAfter);
    const primaryPreserved = await s.editorView(`!!window.__overseer && window.__overseer.mode() === 'composer'`).then(() => true, () => false);
    const markerRestored = !!reviewAfter && await reviewAfter.waitFor(`[...document.querySelectorAll('#tree .file')].some(b => /^a\\.txt, .*unsaved/.test(b.getAttribute('aria-label') || ''))`, 10000).then(() => true, () => false);
    check('Agent marker restores without taking over primary Overseer chat', primaryPreserved && markerRestored, { primaryPreserved, markerRestored });
    if (reviewAfter) {
      if (await reviewAfter.eval(`document.body.dataset.view !== 'diffs'`)) { const p = await s.webviewPoint(reviewAfter, '#view-mode [data-view="diffs"]'); await cdp2.click(p.x, p.y); }
      const draftShown = await until(async () => { await reviewAfter.eval(`(() => { const e = ${aRow}; e?.scrollIntoView(); })()`); return rowText(reviewAfter); }, drafted, 20000, 300);
      check('after the reload the Diffs editor shows the draft again', drafted(draftShown), (draftShown || '').slice(0, 300));
    }
    await s.screenshot('review-after-reload');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message));
    result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    if (!process.env.KEEP_OPEN) {
      try {
        if (fixtureRuns.size) {
          const active = () => s.ctl('run.active', {}, { wait: false }).filter(run => fixtureRuns.has(run.id));
          for (const run of active()) s.ctl('run.interrupt', { run_id: run.id }, { wait: false });
          if (!await until(() => !active().length, Boolean, 10000, 100)) {
            throw new Error('Review fixture runs did not stop before daemon shutdown');
          }
        }
      } catch (error) {
        result.error ||= error.message;
        s.note('cleanup: ' + error.message);
      } finally {
        try { await s.quit(); } finally { try { await s.stopDaemonAndWait(); } finally { mock.child.kill(); } }
      }
    }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
