// Hidden standalone app, synthetic contacts and a local stand-in that records its received prompts.
const fs = require('node:fs');
const path = require('node:path');
const { Session, makeRepo, latestVsix, until, git, repoRoot } = require('./harness');

(async () => {
  const s = new Session('review-comment');
  const result = { checks: [] };
  function check(name, ok) {
    result.checks.push({ name, ok });
    if (!ok) throw Error(name);
    s.note('PASS ' + name);
  }
  try {
    const repo = makeRepo(path.join(s.root, 'contacts'), { dirty: false });
    const before = 'const count = rows => rows.length;';
    const after = 'const count = rows => rows.filter(r => r.active).length;';
    fs.writeFileSync(path.join(repo, 'contacts.js'), before + '\n');
    git(repo, 'add', 'contacts.js');
    git(repo, 'commit', '-qm', 'Count contacts');
    const mode = path.join(s.root, 'claude-mode');
    fs.writeFileSync(mode, 'history');
    s.settings({ 'workbench.colorTheme': process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE',
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const task = s.ctl('task.create', { repo, workspace_mode: 'worktree', harness: 'claude',
      title: 'Count active contacts', prompt: 'write contacts.js ' + after });
    const id = task.run.id;
    const status = () => s.ctl('state').runs.find(run => run.id === id)?.status;
    const completed = () => until(status, value => value === 'completed', 30000);
    const trace = () => fs.readFileSync(path.join(s.root, 'claude-sessions', 'trace.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    await completed();
    await s.selectRun(id);
    const view = await s.agentView(id, { view: 'chat' });
    async function click(selector) {
      const point = await s.webviewPoint(view, selector, { hit: 8000 });
      await cdp.click(point.x, point.y);
    }
    async function capture(label, selector) {
      const point = await s.webviewPoint(view, selector);
      const size = await view.eval(`(() => {
        const r = document.querySelector('${selector}').getBoundingClientRect();
        return { width: r.width, height: Math.min(r.height, innerHeight - r.y) };
      })()`);
      await s.screenshot(label, { x: point.x - Math.min(size.width / 2, 40), y: point.y - Math.min(size.height / 2, 12), ...size });
    }
    const prefix = 'Keep the existing API.';
    await click('#agent-chat-view #prompt');
    await cdp.type(prefix);
    await view.waitFor(`document.getElementById('prompt').value === ${JSON.stringify(prefix)}`, 10000);
    await click('[data-view="diffs"].seg');
    await view.waitFor(`!!document.querySelector('.file-review')?.offsetWidth`, 20000);
    await capture('review-file', '.diff-file');
    await click('.file-review');
    await view.waitFor(`!!document.querySelector('.hunk-comment')?.offsetWidth`, 15000);
    const actions = await view.eval(`[...document.querySelectorAll('.hunk-actions button')].filter(b => b.offsetWidth).map(b => b.textContent.trim())`);
    check('Review exposes Accept, Reject and Comment for the change', actions.join(',') === 'Accept,Reject,Comment');
    await capture('review-actions', '.diff-file');
    await click('.hunk-comment');
    await view.waitFor(`document.body.dataset.view === 'chat' && document.activeElement?.id === 'prompt'`, 15000);
    const expected = [prefix, '', 'Review contacts.js', '@@ -1,1 +1,1 @@', '-' + before, '+' + after, '', ''].join('\n');
    check('Comment keeps the unsent draft and quotes only the selected lines', await view.eval(`document.getElementById('prompt').value`) === expected);
    check('Comment has not sent anything yet', trace().length === 1);
    const comment = 'Add a test for inactive contacts.';
    await cdp.type(comment);
    await view.waitFor(`document.getElementById('prompt').value.endsWith(${JSON.stringify(comment)})`, 10000);
    await capture('review-draft', '#agent-chat-view .composer');
    await click('#agent-chat-view #send');
    const received = await until(trace, turns => turns.length === 2, 20000);
    await completed();
    check('Send delivers the exact review once to the same agent', received[1].prompt === expected + comment &&
      received[1].session === received[0].session && trace().length === 2);
    check('Comment leaves code and the index untouched',
      fs.readFileSync(path.join(task.workspace.path, 'contacts.js'), 'utf8') === after + '\n' &&
      git(task.workspace.path, 'diff', '--cached') === '');
  } catch (error) {
    result.error = error.message;
    s.note('ERROR ' + error.stack);
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit();
    s.stopDaemon();
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED');
    process.exit(result.error ? 1 : 0);
  }
})();
