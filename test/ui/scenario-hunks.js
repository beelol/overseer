// Packaged-UI scenario for AC-42 (hunk Accept / Reject in the live review). Generic-harness
// runs make deterministic edits; LIVE=1 adds a tiny live Codex (gpt-6-luna) run whose edits
// span two files. Checks disk contents after Reject, no Git staging on Accept (undo/redo of Accept
// and Reject in the Diffs editor is scenario-review's, AC-42), staged and untracked files, conflicts with a concurrent agent write,
// reviewed state across refresh and window reload (and clearing when the hunk changes), and
// both worktree and current-checkout workspaces.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, git, until } = require('./harness');

const EDIT = `sed -i '' -e 's/^L10: original$/L10: agent edit/' -e 's/^L100: original$/L100: agent edit/' -e 's/^L200: original$/L200: agent edit/' a.txt
sed -i '' -e 's/^L50: original$/L50: agent edit/' -e 's/^L250: original$/L250: agent edit/' b.txt
printf 'new one\\nnew two\\nnew three\\n' > new.txt
printf 'scratch\\n' > scratch.txt
echo done`;

(async () => {
  const s = new Session('hunks');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const line = (file, n) => fs.readFileSync(file, 'utf8').split('\n')[n - 1];
  try {
    const repo = makeRepo(path.join(s.root, 'hunk-demo'), { dirty: false });
    const repoC = makeRepo(path.join(s.root, 'current-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const sh = (r, mode, title, script) => s.ctl('task.create', { repo: r, workspace_mode: mode, harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: '', title });
    const wt = sh(repo, 'worktree', 'hunk worktree', EDIT);
    const cur = sh(repoC, 'current', 'hunk current', `sed -i '' -e 's/^L20: original$/L20: agent edit/' -e 's/^L30: original$/L30: agent edit/' a.txt; echo done`);
    const W = wt.workspace.path, C = cur.workspace.path;
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    for (const t of [wt, cur]) for (let i = 0; i < 40 && runState(t.run.id).status !== 'completed'; i++) await delay(300);
    git(W, 'add', 'b.txt'); // b.txt's agent edits are staged
    const indexBefore = git(W, 'diff', '--cached');

    await s.openOverseerView();
    // AC-72/AC-74: selecting a managed Agent opens it in Chat, even one already showing Diffs. Wait
    // for that before explicit Diffs navigation, so a late Chat cannot replace the chosen Diffs.
    const selectRun = async title => {
      await s.selectAgent(title);
      const runId = s.ctl('state').runs.find(r => s.ctl('state').tasks.find(t => t.id === r.task_id)?.title === title)?.id;
      const agent = await cdp.webview(`document.body.dataset.embedded !== 'true' && document.body.dataset.runId === ${JSON.stringify(runId)} && !!document.querySelector('#view-mode')`, 30000);
      await agent.waitFor(`document.body.dataset.view === 'chat'`, 15000);
    };
    const visited = new Set();
    const reviewOf = async ws => {
      const frame = await cdp.webview(`document.body.dataset.workspace === ${JSON.stringify(ws)} && !!document.querySelector('#view-mode [data-view="diffs"]')`, 30000);
      if (!visited.has(ws)) {
        check('new Agent opens Chat before explicit Diffs navigation', await frame.eval(`document.body.dataset.view === 'chat'`), { workspace: ws });
        visited.add(ws);
      }
      if (await frame.eval(`document.body.dataset.view !== 'diffs'`)) {
        const p = await s.webviewPoint(frame, '#view-mode [data-view="diffs"]');
        await cdp.click(p.x, p.y);
      }
      // Accept and Reject show only with Diffs' Hide accepted on; an accepted hunk then hides.
      await frame.waitFor(`document.body.dataset.view === 'diffs'`, 20000);
      await frame.eval(`document.body.dataset.hideAccepted === '1' || document.getElementById('hide-accepted').click()`);
      await frame.waitFor(`document.body.dataset.view === 'diffs' && !!document.querySelector('.hunk-actions')`, 20000);
      return frame;
    };
    const fileState = (frame, file) => frame.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); return e ? { hidden: e.hidden, hunks: Number(e.dataset.hunks || 0), reviewed: Number(e.dataset.reviewed || 0), load: e.dataset.loadState } : null; })()`);
    // Accepted: counted, or (Hide accepted) a wholly accepted file has left the list.
    const accepted = st => !!st && (st.reviewed === 1 || st.hidden);
    const waitFile = (frame, file, pred, ms = 15000) => frame.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); if (!e) return ${pred.includes('missing') ? 'true' : 'false'}; const hunks = Number(e.dataset.hunks || 0), reviewed = Number(e.dataset.reviewed || 0); return e.dataset.loadState === 'rendered' && (${pred}); })()`, ms);
    // Clicks a hunk button: `which` is 'accept' or 'reject', hunk chosen by the text of its first modified line.
    const hunkButton = async (frame, file, text, which, before) => {
      const fileSelector = '#tree button[data-path=' + JSON.stringify(file) + ']';
      await frame.waitFor(`!!document.querySelector(${JSON.stringify(fileSelector)})`, 15000);
      await frame.eval(`document.querySelector(${JSON.stringify(fileSelector)}).click()`);
      await frame.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); if (!e || e.dataset.loadState !== 'rendered') return false;
        const lines = [...e.querySelectorAll('.editor.modified .view-line')];
        const target = lines.find(l => l.textContent.replace(/\u00a0/g, ' ').includes(${JSON.stringify(text)})); if (!target) return false;
        const top = target.getBoundingClientRect().top;
        const bars = [...e.querySelectorAll('.hunk-actions')].sort((a, b) => Math.abs(a.getBoundingClientRect().top - top) - Math.abs(b.getBoundingClientRect().top - top));
        const bar = bars[0]; if (!bar) return false; document.querySelectorAll('#hunk-btn').forEach(b => b.removeAttribute('id'));
        const b = bar.querySelector('.hunk-${which}'); b.id = 'hunk-btn'; document.getElementById('diffs').scrollTop += bar.getBoundingClientRect().top - 200; return true; })()`, 20000);
      // webviewPoint already requires two stable, attached, hit-tested frames.
      const p = await s.webviewPoint(frame, '#hunk-btn');
      if (before) before(); // e.g. the agent writes right before the click reaches the host
      await cdp.click(p.x, p.y);
      await delay(300);
    };

    // ---------------- worktree run
    await selectRun('hunk worktree');
    let r = await reviewOf(W);
    await waitFile(r, 'a.txt', 'hunks === 3'); await waitFile(r, 'b.txt', 'hunks === 2');
    check('review shows several hunks across two files', true, { a: await fileState(r, 'a.txt'), b: await fileState(r, 'b.txt') });
    await s.screenshot('hunks-before');
    // Reject the L100 hunk: only that region returns to the base.
    await hunkButton(r, 'a.txt', 'L100: agent edit', 'reject');
    await waitFile(r, 'a.txt', 'hunks === 2');
    for (let i = 0; i < 20 && line(path.join(W, 'a.txt'), 100) !== 'L100: original'; i++) await delay(250);
    check('Reject restores only that hunk on disk (other hunks and files untouched)', line(path.join(W, 'a.txt'), 100) === 'L100: original' && line(path.join(W, 'a.txt'), 10) === 'L10: agent edit' && line(path.join(W, 'a.txt'), 200) === 'L200: agent edit' && line(path.join(W, 'b.txt'), 50) === 'L50: agent edit',
      { l10: line(path.join(W, 'a.txt'), 10), l100: line(path.join(W, 'a.txt'), 100), l200: line(path.join(W, 'a.txt'), 200) });
    // Accept the L10 hunk: reviewed, nothing staged or written.
    const aBefore = fs.readFileSync(path.join(W, 'a.txt'), 'utf8');
    await hunkButton(r, 'a.txt', 'L10: agent edit', 'accept');
    await waitFile(r, 'a.txt', 'reviewed === 1');
    check('Accept marks the hunk reviewed without writing or staging', fs.readFileSync(path.join(W, 'a.txt'), 'utf8') === aBefore && git(W, 'diff', '--cached') === indexBefore, await fileState(r, 'a.txt'));
    await s.screenshot('accepted-and-rejected');
    // The standalone app opens a file from Diffs in the Agent view itself (one file
    // at a time, edited and saved there, Back returns to Diffs); no native editor opens. Undo and redo
    // of a Reject are the Diffs editor's own (AC-42, checked in scenario-review). Here: the file shows
    // the saved Reject, is editable there, and Back returns to the review with its hunks as they were.
    const hunksBefore = await r.eval(`Number([...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt').dataset.hunks)`);
    await r.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt').querySelector('.file-path').id = 'open-a'`);
    const pa = await s.webviewPoint(r, '#open-a'); await cdp.click(pa.x, pa.y);
    const opened = await r.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'a.txt' && /L1: original/.test((document.getElementById('file-editor')?.textContent || '').replace(/\\u00a0/g, ' ')) && document.body.dataset.fileFrom === 'diffs'`, 15000).then(() => true, () => false);
    const native = (await s.hostProbe.tabs()).filter(t => /^a\.txt/.test(t.label));
    check('a.txt opens in the Agent view (Back to Diffs), its text shown there; no native editor opens; disk keeps the Reject', opened && !native.length && line(path.join(W, 'a.txt'), 100) === 'L100: original',
      { opened, native, back: await r.eval(`document.getElementById('file-back-label')?.textContent`) });
    await r.eval(`document.getElementById('file-back')?.click()`);
    await r.waitFor(`document.body.dataset.fileOpen !== '1'`, 10000).catch(() => {});
    check('Back returns to Diffs with the review\'s hunks as they were', await waitFile(r, 'a.txt', `hunks === ${hunksBefore}`, 10000).then(() => true, () => false), { hunksBefore });
    await selectRun('hunk worktree');
    r = await reviewOf(W);
    // Staged file: Reject changes the working tree only; the index keeps the staged edit.
    await hunkButton(r, 'b.txt', 'L50: agent edit', 'reject');
    await waitFile(r, 'b.txt', 'hunks === 1');
    for (let i = 0; i < 20 && line(path.join(W, 'b.txt'), 50) !== 'L50: original'; i++) await delay(250);
    check('staged file: Reject restores the working tree hunk and leaves the index unchanged', line(path.join(W, 'b.txt'), 50) === 'L50: original' && git(W, 'diff', '--cached') === indexBefore && /L50: agent edit/.test(git(W, 'diff', '--cached')), { l50: line(path.join(W, 'b.txt'), 50) });
    // Untracked files: accept one, reject the other (a new file has no base content, so it becomes empty).
    await hunkButton(r, 'new.txt', 'new one', 'accept');
    await waitFile(r, 'new.txt', 'reviewed === 1 || e.hidden'); // under Hide accepted a wholly accepted file leaves the list
    await hunkButton(r, 'scratch.txt', 'scratch', 'reject');
    for (let i = 0; i < 20 && fs.readFileSync(path.join(W, 'scratch.txt'), 'utf8') !== ''; i++) await delay(250);
    check('untracked files: Accept marks reviewed; Reject restores the (empty) base content', accepted(await fileState(r, 'new.txt')) && fs.readFileSync(path.join(W, 'scratch.txt'), 'utf8') === '', { scratch: JSON.stringify(fs.readFileSync(path.join(W, 'scratch.txt'), 'utf8')) });
    // Concurrent agent write during Reject: the agent changes the hunk after the review showed it
    // and before the click reaches VS Code. Detected as a conflict; the agent's text is kept.
    const agentWrite = text => () => fs.writeFileSync(path.join(W, 'a.txt'), fs.readFileSync(path.join(W, 'a.txt'), 'utf8').replace(/^L200: [^\n]*$/m, text));
    let conflict;
    for (let attempt = 0; attempt < 3 && !conflict; attempt++) {
      const shown = line(path.join(W, 'a.txt'), 200);
      await hunkButton(r, 'a.txt', shown, 'reject', agentWrite(`L200: agent edit v${attempt + 2}`)).catch(() => null);
      await delay(2500);
      const note = await r.eval(`document.getElementById('notice').textContent`);
      if (/conflict/.test(note)) conflict = { note, disk: line(path.join(W, 'a.txt'), 200) };
      else s.note('reject race lost (review refreshed first); retrying', { note, disk: line(path.join(W, 'a.txt'), 200) });
    }
    check('concurrent agent edit during Reject is a conflict and is not overwritten', conflict && /agent edit v\d/.test(conflict.disk), conflict);
    // Concurrent agent write during Accept.
    await r.eval(`document.getElementById('notice').textContent = ''`);
    let acceptConflict;
    for (let attempt = 0; attempt < 3 && !acceptConflict; attempt++) {
      const shown = line(path.join(W, 'a.txt'), 200);
      await hunkButton(r, 'a.txt', shown, 'accept', agentWrite(`L200: agent accept race ${attempt}`)).catch(() => null);
      await delay(2500);
      const note = await r.eval(`document.getElementById('notice').textContent`);
      if (/changed while you were accepting/.test(note)) acceptConflict = note;
    }
    const aState = await fileState(r, 'a.txt');
    check('concurrent agent edit during Accept is a conflict (not marked reviewed)', !!acceptConflict && aState.reviewed === 1, { acceptConflict, aState });
    // Reviewed state: survives Refresh; clears when the hunk changes again.
    await r.eval(`document.getElementById('refresh').click()`);
    await delay(2000);
    check('reviewed state survives a refresh', (await fileState(r, 'a.txt')).reviewed === 1 && accepted(await fileState(r, 'new.txt')), { a: await fileState(r, 'a.txt'), n: await fileState(r, 'new.txt') });
    fs.writeFileSync(path.join(W, 'a.txt'), fs.readFileSync(path.join(W, 'a.txt'), 'utf8').replace('L10: agent edit', 'L10: agent edit again'));
    await waitFile(r, 'a.txt', 'reviewed === 0', 10000).catch(() => {});
    check('a reviewed hunk that changes again is no longer reviewed', (await fileState(r, 'a.txt')).reviewed === 0, await fileState(r, 'a.txt'));
    await s.screenshot('after-conflicts');
    // Reload keeps reviewed state.
    // Use the shared actual-document reload acknowledgement rather than an
    // eight-second guess. Tab and review restoration are still observed below.
    cdp = await s.reload();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'after reload');
    // No tabs to click in the standalone app: the agents list brings the restored Agent back.
    await selectRun('hunk worktree');
    r = await reviewOf(W);
    await waitFile(r, 'new.txt', 'reviewed === 1 || e.hidden', 20000).catch(() => {});
    check('reviewed state survives a window reload', accepted(await fileState(r, 'new.txt')), await fileState(r, 'new.txt'));
    await s.screenshot('after-reload');

    // ---------------- current-checkout run
    await s.openOverseerView();
    await selectRun('hunk current');
    const rc = await reviewOf(C);
    await waitFile(rc, 'a.txt', 'hunks === 2');
    await hunkButton(rc, 'a.txt', 'L20: agent edit', 'reject');
    await waitFile(rc, 'a.txt', 'hunks === 1');
    await hunkButton(rc, 'a.txt', 'L30: agent edit', 'accept');
    await waitFile(rc, 'a.txt', 'reviewed === 1 || e.hidden'); // the last change accepted: under Hide accepted the file leaves the list
    for (let i = 0; i < 20 && line(path.join(C, 'a.txt'), 20) !== 'L20: original'; i++) await delay(250);
    check('current-checkout mode: Reject writes the checkout, Accept marks reviewed', line(path.join(C, 'a.txt'), 20) === 'L20: original' && line(path.join(C, 'a.txt'), 30) === 'L30: agent edit' && !git(C, 'diff', '--cached'), { l20: line(path.join(C, 'a.txt'), 20), l30: line(path.join(C, 'a.txt'), 30) });
    await s.screenshot('current-checkout');

    // ---------------- optional live run (tiny Codex prompt)
    if (process.env.LIVE) {
      const live = s.ctl('task.create', { repo, harness: 'codex', profile_id: 'system-codex', model: process.env.CODEX_MODEL || 'gpt-6-luna', title: 'hunk live',
        prompt: 'Edit files in place with apply_patch only. In a.txt change the line "L40: original" to "L40: codex edit" and the line "L140: original" to "L140: codex edit". In b.txt change the line "L90: original" to "L90: codex edit". Change nothing else. Then reply exactly: done' });
      for (let i = 0; i < 360 && ['queued', 'starting', 'running'].includes(runState(live.run.id).status); i++) await delay(500);
      const L = live.workspace.path;
      await s.openOverseerView();
      await selectRun('hunk live');
      const rl = await reviewOf(L);
      await waitFile(rl, 'a.txt', 'hunks === 2', 30000); await waitFile(rl, 'b.txt', 'hunks === 1', 30000);
      await hunkButton(rl, 'a.txt', 'L140: codex edit', 'reject');
      await waitFile(rl, 'a.txt', 'hunks === 1');
      await hunkButton(rl, 'b.txt', 'L90: codex edit', 'accept');
      await waitFile(rl, 'b.txt', 'reviewed === 1');
      for (let i = 0; i < 20 && line(path.join(L, 'a.txt'), 140) !== 'L140: original'; i++) await delay(250);
      check('LIVE Codex run: Reject one hunk, Accept another; disk matches', runState(live.run.id).status === 'completed' && line(path.join(L, 'a.txt'), 140) === 'L140: original' && line(path.join(L, 'a.txt'), 40) === 'L40: codex edit' && line(path.join(L, 'b.txt'), 90) === 'L90: codex edit',
        { status: runState(live.run.id).status, l40: line(path.join(L, 'a.txt'), 40), l140: line(path.join(L, 'a.txt'), 140), l90: line(path.join(L, 'b.txt'), 90) });
      await s.screenshot('live-codex');
    }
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
