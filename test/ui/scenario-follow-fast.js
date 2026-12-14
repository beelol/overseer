// Follow keeps up with fast edits. A fixture Claude makes twelve
// edits about 120 ms apart across three files, a whole-file Write of an existing file and a new
// untracked file among them. Follow must visit every file, show every edit in order with the
// changed lines in the middle of the view, never show a file's last line unless it changed, and end
// on the final edit. Fixture harness only, no paid turns.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
(async () => {
  const s = new Session('follow-fast'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), barrier = path.join(s.root, 'edit-barrier');
  fs.mkdirSync(barrier, { recursive: true });
  let runId;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'editor');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, FIXTURE_EDIT_BARRIER: barrier, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_EDIT_BARRIER', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'extension').catch(() => {});
    // [file, line, op]: 12 edits; b.txt:150 rewrites the whole file with Write; fresh/burst.txt is new.
    const edits = [['a.txt', 40, 'edit'], ['a.txt', 42, 'edit'], ['b.txt', 100, 'edit'], ['fresh/burst.txt', 1, 'add'], ['b.txt', 102, 'edit'], ['a.txt', 200, 'edit'],
      ['b.txt', 150, 'rewrite'], ['fresh/burst.txt', 1, 'edit'], ['a.txt', 60, 'edit'], ['b.txt', 20, 'edit'], ['a.txt', 250, 'edit'], ['b.txt', 210, 'edit']];
    const prompt = edits.map(([f, l, op]) => `${op} ${f}:${l}`).join(' ');
    runId = s.ctl('task.create', { repo, harness: 'claude', prompt, title: 'Fast editor' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === runId)?.status, st => /running/.test(st || ''), 20000, 150);
    await s.selectRun(runId);
    const frame = await s.agentView(runId, { view: 'follow' });
    // The first file is on screen (its path shows earlier, while the editor still loads).
    await until(() => frame.eval(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(document.body.dataset.followShown || ''))))`), Boolean, 15000, 100);
    await frame.eval(`window.__followTrail = []`);
    // The burst: each step released about 120 ms after the one before (the fixture polls every 50 ms).
    const started = Date.now();
    for (let i = 1; i <= edits.length; i++) { fs.writeFileSync(path.join(barrier, `go-${i}`), 'go'); await delay(120); }
    const burstMs = Date.now() - started;
    const done = await until(() => s.ctl('state').runs.find(r => r.id === runId)?.status, st => st === 'completed', 20000, 150);
    // Follow drains what is waiting, then rests on the last edit.
    const settled = await until(() => frame.eval(`({ shown: document.body.dataset.followShown || '', range: document.body.dataset.followRange || '', trail: document.body.dataset.followTrail || '', log: window.__followTrail || [] })`),
      v => v.shown.startsWith('b.txt:') && !/waiting/.test(v.trail) && v.log.length && v.log.at(-1).path === 'b.txt' && v.log.at(-1).line <= 210 && 210 <= v.log.at(-1).end, 20000, 200);
    await delay(1500); // a disk refresh after the burst must not move Follow either
    const final = await frame.eval(`({ shown: document.body.dataset.followShown || '', range: document.body.dataset.followRange || '', trail: document.body.dataset.followTrail || '', header: document.getElementById('follow-trail').textContent, path: document.getElementById('follow-path').textContent, log: window.__followTrail || [] })`);
    await s.screenshot('follow-fast-final');
    const log = final.log;
    result.burstMs = burstMs; result.done = done; result.log = log; result.final = { ...final, log: undefined };
    check('the fixture made 12 edits across three files (a whole-file Write and a new file among them) faster than Follow can show them', done === 'completed' && burstMs < 12 * 300, { burstMs, done });
    check('Follow visits each file', ['a.txt', 'b.txt', 'fresh/burst.txt'].every(f => log.some(v => v.path === f)), log.map(v => v.path));
    // Every edit is on screen at some point, in order (edits to one file waiting together are one view).
    let j = 0; const missed = [];
    for (const [file, line] of edits) {
      let k = j; while (k < log.length && !(log[k].path === file && log[k].line <= line && line <= log[k].end)) k++;
      // On a busy Mac edits to one file can wait together: they are one earlier stop that covers both.
      const combined = log.some(v => v.combined > 0 && v.path === file && v.line <= line && line <= v.end);
      if (k < log.length) j = k; else if (!combined) missed.push([file, line]);
    }
    check('every edit is shown, in the order it was made, none skipped', !missed.length, { missed, views: log.map(v => `${v.path}:${v.line}-${v.end}`) });
    const centered = log.filter(v => {
      // Combined edits taller than the view show their start (browser.js revealLineNearTop).
      if (v.combined > 0 && v.end - v.line >= v.last - v.first) return v.first <= v.line && v.line <= v.last;
      const inView = v.first <= v.line && v.end <= v.last;
      const mid = (v.first + v.last) / 2, at = (v.line + v.end) / 2;
      return inView && (Math.abs(mid - at) <= 3 || v.first === 1 || v.last === v.count);
    });
    check('the changed lines are in view and centered (or the file is at its top)', centered.length === log.length, log.map(v => ({ at: `${v.path}:${v.line}-${v.end}`, view: `${v.first}-${v.last}/${v.count}` })));
    const bottom = log.filter(v => v.last >= v.count && v.end < v.count && v.first > 1);
    check('Follow never shows the last line of a file unless that line changed', !bottom.length, bottom);
    const newFile = log.filter(v => v.path === 'fresh/burst.txt');
    check('the new file is shown from its top', newFile.length && newFile.every(v => v.first === 1), newFile);
    const rewrite = log.find(v => v.path === 'b.txt' && v.line <= 150 && 150 <= v.end);
    check('the whole-file Write is shown where it changed (line 150), not at the end', !!rewrite && rewrite.first <= 150 && 150 <= rewrite.last && rewrite.last < rewrite.count, rewrite);
    const gaps = log.slice(1).map((v, i) => v.at - log[i].at);
    // Painted times drift on a busy Mac; test/unit/agent-follow-queue.js checks the pacing itself.
    check('each view stays long enough to be seen before the next', gaps.every(g => g >= 400), gaps);
    check('Follow ends on the final edit (b.txt:210)', final.shown.startsWith('b.txt:') && log.at(-1).path === 'b.txt' && log.at(-1).line <= 210 && 210 <= log.at(-1).end, { shown: final.shown, last: log.at(-1) });
    check('the header shows the file, the line, and edits waiting or combined', final.path === 'b.txt' && /^lines? \d+/.test(final.header) && log.some(v => /more waiting|edits combined/.test(v.trail || '')), { path: final.path, header: final.header, trails: log.map(v => v.trail) });
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { if (runId && s.ctl('run.active', {}, { wait: false }).some(r => r.id === runId)) s.ctl('run.interrupt', { run_id: runId }, { wait: false }); } catch {}
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
