// The owner's report, in the standalone app, with fixture harnesses only (no paid turns):
// 1. Auto chosen mid conversation stops the permission prompts: in an Agent's own chat (its
//    permission mode, at once, the waiting request included) and in Overseer's chat (the level Auto
//    answers agents left in their default mode).
// 2/3. Follow goes to each file and line the agent edits, a new untracked file included, in the main
//    window and in the popped-out Agent view window.
// 4. Audit: one compact row per action (chevron, timestamp with the exact time on hover, a one-line
//    summary) that expands inline to the full command, output or diff.
// 5. A file opened from Diffs shows inside the Agent view, replaces the one open before, saves, and
//    closes back to Diffs.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-owner-report'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const only = new Set((process.env.OWNER_REPORT_PARTS || 'follow,shell,auto,audit,file').split(','));
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), barrier = path.join(s.root, 'edit-barrier'), stdinLog = path.join(s.root, 'stdin');
  fs.mkdirSync(barrier, { recursive: true }); fs.mkdirSync(stdinLog, { recursive: true });
  const runs = [];
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, FIXTURE_EDIT_BARRIER: barrier, FIXTURE_STDIN_LOG_DIR: stdinLog, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_EDIT_BARRIER,FIXTURE_STDIN_LOG_DIR', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') });
    const cdp = await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const roles = async () => (((await nativeLists(s, [owner]))[owner]) || []).map(w => w.role);
    const state = () => s.ctl('state');
    const run = id => state().runs.find(r => r.id === id);
    const worktree = id => { const st = state(); const t = st.tasks.find(x => x.id === run(id).task_id); return st.workspaces.find(w => w.id === t.workspace_id).path; };
    const start = async (mode, title, prompt, wait = /running|waiting_for_user|completed/) => {
      fs.writeFileSync(modeFile, mode);
      const id = s.ctl('task.create', { repo, harness: 'claude', prompt, title }).run.id; runs.push(id);
      await until(() => run(id)?.status, st => wait.test(st || ''), 20000, 150);
      fs.writeFileSync(modeFile, 'overseer');
      return id;
    };
    const answers = id => { try { return fs.readFileSync(path.join(stdinLog, path.basename(worktree(id)) + '.log'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(m => m.type === 'control_response').map(m => m.response.response); } catch { return []; } };
    const followAt = frame => frame.eval(`({ view: document.body.dataset.view, path: document.body.dataset.followPath, source: document.body.dataset.followSource, shown: document.body.dataset.followShown || '' })`);

    // ---------- 2/3. Follow, main window then popped-out Agent view window.
    if (only.has('follow')) {
      const steps = [['a.txt', 200, 'edit'], ['fresh/new-file.txt', 1, 'add'], ['b.txt', 120, 'edit'], ['src/also-new.js', 1, 'add'], ['a.txt', 40, 'edit'], ['fresh/new-file.txt', 1, 'edit']];
      const prompt = steps.map(([f, l, op]) => `${op} ${f}:${l}`).join(' ');
      const editor = await start('editor', 'Editor', prompt, /running/);
      await s.selectRun(editor);
      let frame = await s.agentView(editor, { view: 'follow' });
      const seen = [];
      const walk = async (from, to, where) => {
        for (let i = from; i < to; i++) {
          const [file, line] = steps[i];
          fs.writeFileSync(path.join(barrier, `go-${i + 1}`), 'go');
          const got = await until(() => followAt(frame), v => v.view === 'follow' && v.path === file && v.source === 'agent' && Number(v.shown.split(':')[1]) === line && v.shown.startsWith(file + ':'), 15000, 100);
          seen.push({ where, file, line, got });
        }
      };
      await walk(0, 3, 'main');
      await s.screenshot('follow-main');
      check('Follow goes to each edited file and line in the main window, a new untracked file included', seen.every(v => v.got.path === v.file && v.got.shown.startsWith(`${v.file}:${v.line}:`)), seen);
      // Pop the Agent view out, then keep following there.
      await frame.eval(`document.getElementById('ov-window').click()`);
      await until(roles, r => r?.includes('agentview'), 20000, 150);
      frame = await s.agentView(editor, { view: 'follow' });
      const before = seen.length;
      await walk(3, steps.length, 'popped-out');
      await s.screenshot('follow-popped-out');
      check('Follow goes to each edited file and line in the popped-out Agent view window', seen.slice(before).every(v => v.got.path === v.file && v.got.shown.startsWith(`${v.file}:${v.line}:`)), seen.slice(before));
      await until(() => run(editor)?.status, st => st === 'completed', 20000, 150);
      await frame.eval(`document.getElementById('ov-window').click()`);
      await until(roles, r => r?.length === 1, 20000, 150);
      result.follow = seen;
    }

    // ---------- 2/3. Follow also goes where an agent edits through the shell (no edit tool reports it):
    // the owner's case, Follow first on README, then each file the shell writes, a new untracked one included.
    if (only.has('shell')) {
      const gate = n => path.join(s.root, `shell-go-${n}`);
      const wait = n => `while [ ! -e '${gate(n)}' ]; do sleep 0.1; done`;
      const script = [wait(1), "sed -i '' 's/^L150: original$/L150: shell edit/' a.txt", wait(2), "mkdir -p made && printf 'made by the shell\\nsecond line\\n' > made/by-shell.txt", wait(3), "sed -i '' 's/^L77: original$/L77: shell edit/' b.txt", wait(4)].join('; ');
      const shell = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], title: 'Shell editor', prompt: '' }).run.id; runs.push(shell);
      await s.selectRun(shell);
      const frame = await s.agentView(shell, { view: 'follow' });
      const first = await until(() => followAt(frame), v => !!v.path, 15000, 100);
      check('before any edit, Follow shows the fallback file (README here)', /README/.test(first.path || ''), first);
      const want = [['a.txt', 150], ['made/by-shell.txt', 1], ['b.txt', 77]], seen = [];
      for (const [i, [file, line]] of want.entries()) {
        fs.writeFileSync(gate(i + 1), 'go');
        const got = await until(() => followAt(frame), v => v.path === file && v.shown.startsWith(`${file}:${line}:`), 15000, 150);
        seen.push({ file, line, got });
      }
      await s.screenshot('follow-shell-edits');
      check('Follow goes to each file the agent changes through the shell, at the changed line, a new untracked file included', seen.every(v => v.got.path === v.file && v.got.shown.startsWith(`${v.file}:${v.line}:`)), seen);
      fs.writeFileSync(gate(4), 'go');
      result.shell = seen;
    }

    // ---------- 1. Auto mid conversation: an Agent's chat, then Overseer's chat.
    if (only.has('auto')) {
      const writer = await start('permission-twice', 'Writer', 'write two files', /waiting_for_user/);
      await s.selectRun(writer);
      const chat = await s.agentView(writer, { view: 'chat' });
      await chat.waitFor(`!document.getElementById('perm').hidden`, 15000);
      check('the Agent first asks for Write in Ask first', run(writer).attention?.kind === 'permission', run(writer).attention);
      await chat.eval(`document.querySelector('#agent-chat-view [aria-label="Model, effort and permissions"]').click()`);
      await chat.waitFor(`!!document.querySelector('.menu [id$="live-mode-auto"]')`, 5000);
      await s.screenshot('auto-menu');
      await chat.eval(`document.querySelector('.menu [id$="live-mode-auto"]').click()`);
      const done = await until(() => run(writer)?.status, st => st === 'completed', 20000, 150);
      const got = answers(writer);
      check('switching the running Agent to Auto answers its waiting request and the next one without asking', done === 'completed' && got.length === 2 && got.every(a => a.behavior === 'allow'), { done, got });
      check('the Agent chat shows Auto as its mode', await chat.waitFor(`document.querySelector('#agent-chat-view .live-mode-chip')?.dataset.mode === 'auto'`, 5000).then(() => true, () => false));
      const auto = s.ctl('events.list', { run_id: writer, limit: 500 }).events.filter(e => e.kind === 'permission' && e.payload.auto_allowed);
      check('the daemon records each request Auto allowed', auto.length >= 1, auto.map(e => e.payload));
      await s.screenshot('auto-agent-chat');
      // Overseer's chat: the level Auto covers agents left in their default mode.
      const second = await start('permission-twice', 'Second writer', 'write two files', /waiting_for_user/);
      const homeNow = await s.editorView(`document.body.dataset.gridOnly === ''`);
      // The level lives in the message box's "…" menu (no footer row).
      await homeNow.eval(`document.querySelector('[data-action="composer-more"]').click()`);
      await homeNow.waitFor(`!!document.getElementById('home-level-auto')`, 5000);
      await homeNow.eval(`document.getElementById('home-level-auto').click()`);
      const done2 = await until(() => run(second)?.status, st => st === 'completed', 20000, 150);
      const got2 = answers(second);
      check('setting Overseer\'s level to Auto mid conversation answers the waiting agent and stops its later prompts', done2 === 'completed' && got2.length === 2 && got2.every(a => a.behavior === 'allow'), { done2, got2 });
      s.ctl('overseer.level', { level: 'ask_first' });
    }
    // ---------- 4. Audit rows, and 5. a file opened from Diffs (both on one Agent that edited two files).
    if (only.has('audit') || only.has('file')) {
      for (const n of [1, 2, 3]) fs.writeFileSync(path.join(barrier, `go-${n}`), 'go');
      const edited = await start('editor', 'Two files', 'edit a.txt:10 edit b.txt:20 add notes/new.md:1', /running|completed/);
      await until(() => run(edited)?.status, st => st === 'completed', 20000, 150);
      await s.selectRun(edited);
      if (only.has('audit')) {
        const audit = await s.agentView(edited, { view: 'audit' });
        await audit.waitFor(`document.querySelectorAll('#audit-list .audit-summary').length >= 3`, 15000);
        const rows = await audit.eval(`[...document.querySelectorAll('#audit-list li')].map(li => ({ summary: li.querySelector('.audit-summary').textContent, time: li.querySelector('.audit-time').textContent, exact: li.querySelector('.audit-time').title, open: !li.querySelector('.audit-body').hidden, chevron: !!li.querySelector('.audit-chevron') }))`);
        await s.screenshot('audit-collapsed');
        const edits = rows.filter(r => /^Edited a\.txt \(\+1 −1\)$/.test(r.summary) || /^Edited b\.txt \(\+1 −1\)$/.test(r.summary));
        check('each Audit action is one row with a chevron, a timestamp (exact time on hover) and a one-line summary', edits.length === 2 && rows.every(r => r.chevron && !r.open) && rows.filter(r => r.summary !== 'Turn 1').every(r => /ago|just now/.test(r.time) && /\d{4}/.test(r.exact)), rows);
        check('a new file shows as written, with its line count', rows.some(r => /^Wrote notes\/new\.md \(\d+ lines?\)$/.test(r.summary)), rows.map(r => r.summary));
        await audit.eval(`[...document.querySelectorAll('#audit-list li')].find(li => /^Edited a.txt/.test(li.querySelector('.audit-summary').textContent)).querySelector('.audit-head').click()`);
        const open = await audit.eval(`(() => { const li = [...document.querySelectorAll('#audit-list li')].find(li => /^Edited a.txt/.test(li.querySelector('.audit-summary').textContent)); return { open: !li.querySelector('.audit-body').hidden, diff: [...li.querySelectorAll('.audit-diff span')].map(s => s.className + ' ' + s.textContent.trim()), output: li.querySelector('.audit-output')?.textContent }; })()`);
        await s.screenshot('audit-expanded');
        check('clicking a row expands it inline to the full change (its diff) and output', open.open && open.diff.some(l => /^audit-del − L10: original$/.test(l)) && open.diff.some(l => /^audit-add \+ L10: original \(edited by the agent\)$/.test(l)) && /updated/.test(open.output || ''), open);
      }
      if (only.has('file')) {
        const diffs = await s.agentView(edited, { view: 'diffs' });
        const clickTitle = rel => diffs.eval(`[...document.querySelectorAll('#diffs .diff-file')].find(r => r.querySelector('.file-path')?.textContent.trim() === ${JSON.stringify(rel)}).querySelector('.file-path').click()`);
        await diffs.waitFor(`document.querySelectorAll('#diffs .diff-file').length >= 3`, 20000);
        const groupsBefore = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
        await clickTitle('a.txt');
        await diffs.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'a.txt' && !!document.querySelector('#file-editor .view-lines')`, 10000);
        const inSurface = await diffs.eval(`({ diffsHidden: getComputedStyle(document.getElementById('diffs')).display === 'none', back: document.getElementById('file-back-label').textContent, view: document.body.dataset.view })`);
        const groupsAfter = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
        await s.screenshot('file-open-in-surface');
        check('a file opened from Diffs shows inside the Agent view, not in another editor group', inSurface.diffsHidden && inSurface.back === 'Back to Diffs' && groupsAfter === groupsBefore, { inSurface, groupsBefore, groupsAfter });
        await diffs.eval(`[...document.querySelectorAll('#tree .file')].find(f => f.dataset.path === 'b.txt').click()`);
        await diffs.waitFor(`document.body.dataset.filePath === 'b.txt'`, 10000);
        check('opening a second file replaces the first', await diffs.eval(`document.body.dataset.filePath === 'b.txt' && document.getElementById('file-path').textContent === 'b.txt'`));
        // Edit and save in the file view.
        const at = await s.webviewPoint(diffs, '#file-editor .view-lines'); await cdp.click(at.x + 40, at.y + 5);
        await cdp.key('ArrowUp', { meta: true });
        await cdp.type('Saved from the file view'); await cdp.key('Enter');
        await diffs.waitFor(`!document.getElementById('file-save').hidden`, 5000);
        await diffs.eval(`document.getElementById('file-save').click()`);
        await diffs.waitFor(`document.getElementById('file-state').textContent === 'Saved'`, 10000);
        check('editing and saving in the file view writes the file', fs.readFileSync(path.join(worktree(edited), 'b.txt'), 'utf8').startsWith('Saved from the file view\n'));
        await diffs.eval(`document.getElementById('file-back').click()`);
        await diffs.waitFor(`document.body.dataset.fileOpen !== '1'`, 5000);
        check('Back closes the file and returns to Diffs', await diffs.eval(`document.body.dataset.view === 'diffs' && getComputedStyle(document.getElementById('diffs')).display !== 'none' && getComputedStyle(document.getElementById('file-view')).display === 'none'`));
        await s.screenshot('file-closed-back-to-diffs');
      }
    }
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    for (const id of runs) { try { if (s.ctl('run.active', {}, { wait: false }).some(r => r.id === id)) s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
