// Packaged-UI scenario: the project is the repository and the agent is the worktree. A Claude Code
// session that ran in a linked worktree of a repository (as `claude --worktree` makes one), opened
// in Overseer, shows in the Hierarchy under the repository's project, beside an agent of
// Overseer's own. No project is named after the worktree's folder. The hidden isolated standalone
// app, fixture transcripts in its own desktop-linked account folder, the synthetic Claude Code
// fixture and a generic fixture program: no paid turn.
// 1. An agent of Overseer's own in the repository: one project, named after the repository.
// 2. Open the worktree's session (the command's picker, then Local): it is filed under the
//    repository and keeps working in its worktree.
// 3. An agent started in the worktree itself is filed under the repository too.
// 4. The Hierarchy shows one project with the three agents, and no project for the worktree.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, git, until, repoRoot } = require('./harness');

const SESSION = '5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e21';
const WORKTREE = 'quiet-harbor-1a2b3c';
const OWN = 'Add a health check', OPENED = 'Tidy the importer', STARTED = 'Sort the imports';
const projectDir = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/** A Claude Code 2.x session file with one prompt and its reply. */
function claudeSession(cwd, id, title, prompt) {
  const at = s => `2026-11-15T10:00:${String(s).padStart(2, '0')}.000Z`;
  return [
    { type: 'summary', summary: title, leafUuid: 'x' },
    { type: 'user', uuid: `${id}-1`, isSidechain: false, userType: 'external', sessionId: id, cwd, gitBranch: 'quiet-harbor', version: '2.1.311', timestamp: at(1), message: { role: 'user', content: prompt } },
    { type: 'assistant', uuid: `${id}-2`, isSidechain: false, sessionId: id, cwd, gitBranch: 'quiet-harbor', timestamp: at(2), message: { id: `${id}-20`, role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: `Done: ${prompt}` }] } },
  ];
}

(async () => {
  const s = new Session('worktree-session-project');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = fs.realpathSync(makeRepo(path.join(s.root, 'shop-api'), { dirty: false }));
    const worktree = path.join(repo, '.claude', 'worktrees', WORKTREE);
    git(repo, 'worktree', 'add', '-q', '-b', 'quiet-harbor', worktree);

    const file = path.join(s.standalone.systemHome, '.claude', 'projects', projectDir(worktree), SESSION + '.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, claudeSession(worktree, SESSION, OPENED, 'tidy the importer').map(l => JSON.stringify(l)).join('\n') + '\n');

    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE: 'history', CLAUDE_FIXTURE_SESSIONS_DIR: path.join(s.root, 'claude-sessions'), OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSIONS_DIR' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await s.openOverseerView();

    const projects = rows => rows.filter(r => r.level === 1 && r.expanded !== null && !['Needs you', 'To review', 'Archived'].includes(r.label)).map(r => r.label);
    const under = (rows, project) => rows.filter(r => r.group === project && r.level === 2).map(r => r.label);

    // ---- 1. An agent of Overseer's own in the repository.
    const own = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo ok >> a.txt'], prompt: '', title: OWN }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === own)?.status, status => status === 'completed', 60000, 250);
    let rows = await until(() => s.agentRows(), v => under(v, 'shop-api').includes(OWN), 30000, 250).catch(() => s.agentRows());
    check('1. Overseer\'s own agent is under a project named after the repository', JSON.stringify(projects(rows)) === JSON.stringify(['shop-api']) && under(rows, 'shop-api').includes(OWN), rows);

    // ---- 2. Open the session that ran in the linked worktree, Local.
    await cdp.command('Overseer: Open a Claude Code or Codex Session…');
    await cdp.waitQuickTitle('Open a Claude Code or Codex session', 20000);
    await cdp.pick('Open a Claude Code or Codex session', OPENED);
    await cdp.waitQuickTitle('where?', 20000);
    await cdp.pick('where?', 'Local');
    const run = await until(() => s.ctl('state').runs.find(r => r.title === OPENED), Boolean, 20000, 200).catch(() => null);
    const state = s.ctl('state');
    const task = run && state.tasks.find(t => t.id === run.task_id);
    const ws = run && state.workspaces.find(w => w.id === run.workspace_id);
    check('2. the opened session is filed under the repository and keeps its worktree as its folder', task && ws && task.repo_root === repo && ws.repo_root === repo && fs.realpathSync(ws.path) === worktree && ws.kind === 'current' && ws.branch === 'quiet-harbor',
      { task: task && task.repo_root, workspace: ws && { path: ws.path, repo_root: ws.repo_root, kind: ws.kind, branch: ws.branch } });

    // ---- 3. An agent started in the worktree itself.
    const started = s.ctl('task.create', { repo: worktree, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', 'echo ok >> a.txt'], prompt: '', title: STARTED });
    await until(() => s.ctl('state').runs.find(r => r.id === started.run.id)?.status, status => status === 'completed', 60000, 250);
    const filed = s.ctl('state').tasks.find(t => t.id === started.task.id);
    check('3. an agent started in the worktree is filed under the repository', filed && filed.repo_root === repo, filed && filed.repo_root);

    // ---- 4. The Hierarchy: one project, the three agents, no project for the worktree.
    rows = await until(() => s.agentRows(), v => [OPENED, STARTED].every(title => v.some(r => r.level === 2 && r.label === title)), 30000, 250).catch(() => s.agentRows());
    await s.screenshot('hierarchy');
    const agents = under(rows, 'shop-api');
    check('4. the Hierarchy shows one project, shop-api, with the three agents', JSON.stringify(projects(rows)) === JSON.stringify(['shop-api']) && [OWN, OPENED, STARTED].every(title => agents.includes(title)), rows);
    check('4. no project is named after the worktree\'s folder', !rows.some(r => r.label === WORKTREE), rows.map(r => r.label));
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
