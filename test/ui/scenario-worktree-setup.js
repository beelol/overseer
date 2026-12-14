// Packaged-UI scenario: a new agent's worktree made the way the Claude and Codex apps make one,
// with SYNTHETIC fixture harnesses only (no paid turns).
// 1. The composer's one control is a Worktree checkbox, checked by default (unchecked, the agent
//    works in the project's own folder), the repository's last choice remembered.
// 2. Worktree: the repository's `.env` (gitignored, listed in `.worktreeinclude`) is in the agent's
//    worktree, the repository's setup command (`overseer.worktree.setup`) runs there before the
//    first turn and shows as a step in Audit and the Chat; a changed file opened from Diffs is the
//    worktree copy, labelled the agent's copy.
// 3. A setup that fails holds the agent with Continue without it / Run it again / Stop; Continue
//    starts it.
// 4. Unchecked: the agent works in the checkout, with no copy and no setup; the composer then
//    leaves Worktree unchecked for this repository.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, git, repoRoot } = require('./harness');

(async () => {
  const s = new Session('worktree-setup');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const cli = fx('account-cli.js');
  const modeFile = path.join(s.root, 'claude-mode');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  fs.writeFileSync(modeFile, 'editor');
  const SETUP_OK = 'echo "installing fixture dependencies"; sleep 3; echo ready > .setup-done';
  const SETUP_BAD = 'echo "npm ERR! fixture dependency missing" >&2; exit 3';
  const settings = setup => ({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.agent.openIn': 'audit',
    'overseer.worktree.setup': setup, 'window.title': '${activeEditorLong}' });
  try {
    const repo = makeRepo(path.join(s.root, 'shop'), { dirty: false });
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\nnode_modules/\n.setup-done\n');
    fs.writeFileSync(path.join(repo, '.worktreeinclude'), '.env\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'worktreeinclude');
    fs.writeFileSync(path.join(repo, '.env'), 'API_URL=http://localhost:3000\n');
    s.settings(settings(SETUP_OK));
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      CLAUDE_FIXTURE_MODE_FILE: modeFile, FIXTURE_EDIT_GAP_MS: '300', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME,CLAUDE_FIXTURE_MODE_FILE,FIXTURE_EDIT_GAP_MS' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const state = () => s.ctl('state');
    const runOf = id => state().runs.find(r => r.id === id);
    const wsOf = run => state().workspaces.find(w => w.id === run.workspace_id);
    const events = id => s.ctl('events.list', { run_id: id, limit: 2000 }).events;
    const waitRun = async (id, re, ms = 60000) => { for (let t = 0; t < ms; t += 300) { const st = runOf(id)?.status; if (re.test(st || '')) return runOf(id); await delay(300); } return runOf(id); };
    const key = async (k, o) => { await cdp.key(k, o); await delay(150); };

    await cdp.command('Overseer: Open Overseer View');
    let dash = await s.editorView();
    const C = '.view-composer:not([hidden])';
    const composerReady = () => dash.waitFor(`document.body.dataset.mode === 'composer' && !!document.querySelector('${C} [data-chip="mode"] .chip-label') && !document.querySelector('${C} [data-chip="repo"]').textContent.includes('Loading')`, 20000);
    await composerReady();
    const modeChip = () => dash.eval(`(() => { const c = document.querySelector('${C} [data-chip="mode"]'); return { label: c.querySelector('.chip-label').textContent, checked: c.querySelector('input[type=checkbox]').checked, title: c.title }; })()`);
    const pickClaude = async () => {
      await dash.eval(`document.querySelector('${C} [data-chip="target"]').focus()`);
      await key('Enter');
      await dash.waitFor(`!!document.querySelector('.menu')`, 5000);
      for (let i = 0; i < 12; i++) { if (await dash.eval(`document.activeElement?.querySelector('.menu-label')?.textContent === 'Claude Code'`)) break; await key('ArrowDown'); }
      await key('ArrowRight');
      // This computer's Claude Code sign-in is named by its account: its shortened email.
      const own = (s.ctl('state').profiles || []).find(p => p.id === 'system-claude')?.account || {};
      const signIn = own.email || own.name || 'Not signed in';
      for (let i = 0; i < 30; i++) { if (await dash.eval(`document.activeElement?.querySelector('.menu-label')?.textContent === ${JSON.stringify(signIn)}`)) break; await key('ArrowDown'); }
      await key('Enter'); await delay(300); await key('Escape');
    };
    const setWorktree = async on => {
      if ((await modeChip()).checked !== on) { const at = await s.webviewPoint(dash, `${C} [data-chip="mode"] input`); await cdp.click(at.x, at.y); }
      await delay(300);
    };
    const start = async text => {
      const at = await s.webviewPoint(dash, `${C} #task`); await cdp.click(at.x, at.y); await delay(200);
      await cdp.type(text); await delay(200);
      const before = new Set(state().runs.map(r => r.id));
      await key('Enter');
      for (let i = 0; i < 60; i++) { const run = state().runs.find(r => !before.has(r.id) && !r.parent_run_id && r.harness === 'claude'); if (run) return run; await delay(300); }
      return null;
    };

    // ---- 1. One control: a Worktree checkbox, checked by default; its tooltip says what each means.
    await pickClaude();
    const first = await modeChip();
    check('the composer offers one Worktree checkbox, checked by default (as the Claude and Codex apps)', first.label === 'Worktree' && first.checked && /Checked: the agent gets its own worktree/.test(first.title) && /project's own folder/.test(first.title), first);
    await s.screenshot('composer-worktree-checkbox');

    // ---- 2. Worktree: .env copied, the setup runs first and is a step, Diffs opens the agent's copy.
    const agent = await start('edit README.md:1');
    check('a Worktree agent started from the composer', !!agent, agent?.id);
    const ws = agent && wsOf(agent);
    check('it works in its own worktree, not the checkout', ws && ws.kind === 'worktree' && ws.path !== repo, ws);
    // worktrees/<project-name>/<worktree-name>.
    check('its worktree is in a folder named after the project', ws && path.basename(path.dirname(ws.path)) === path.basename(repo) && path.basename(path.dirname(path.dirname(ws.path))) === 'worktrees', ws && ws.path);
    // The agent's chat is its Agent view's (Overseer's own chat stays beside it).
    const running = agent && await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(agent.id)} && [...document.querySelectorAll('.worktree-setup')].some(e => /Setting up the worktree/.test(e.textContent))`, 15000).then(() => true, () => false);
    if (running) await s.screenshot('setup-running-in-chat');
    check('while the setup runs, the chat says so', running);
    const done = agent && await waitRun(agent.id, /completed|failed|interrupted|waiting_for_user/);
    check('the agent finished after its setup', done?.status === 'completed', done && { status: done.status, reason: done.exit_reason });
    check('.env from .worktreeinclude is in its worktree', ws && fs.existsSync(path.join(ws.path, '.env')) && fs.readFileSync(path.join(ws.path, '.env'), 'utf8') === 'API_URL=http://localhost:3000\n');
    check('the setup command ran in the worktree', ws && fs.existsSync(path.join(ws.path, '.setup-done')) && !fs.existsSync(path.join(repo, '.setup-done')));
    const order = agent ? events(agent.id).map(e => e.kind === 'worktree_setup' ? 'setup:' + e.payload.phase : e.kind) : [];
    check('the setup finished before the agent\'s first turn', order.indexOf('setup:completed') > -1 && order.indexOf('setup:completed') < order.indexOf('turn_started'), order.filter(k => /setup|turn_started|worktree_files/.test(k)));
    if (agent) {
      await s.selectAgent('edit README.md:1', { settle: 1500, runId: agent.id });
      const audit = await s.agentView(agent.id, { view: 'audit', ms: 30000 });
      // Audit rows are one line each: "Worktree setup: <command>" with the state beside it.
      const step = await audit.waitFor(`(() => { const rows = [...document.querySelectorAll('#audit-list li')].map(li => { const sum = li.querySelector('.audit-summary')?.textContent || '', at = sum.indexOf(': '); return { title: at < 0 ? sum : sum.slice(0, at), detail: at < 0 ? '' : sum.slice(at + 2), state: li.querySelector('.audit-state')?.textContent }; }); const setup = rows.find(r => r.title === 'Worktree setup'); const files = rows.find(r => r.title === 'Worktree files'); return setup && files && /Done|completed/.test(setup.state || '') && { setup, files }; })()`, 30000).catch(() => null);
      await s.screenshot('audit-setup-step');
      check('Audit shows the files copied and the setup as normal steps', step && /installing|echo/.test(step.setup.detail) && /Copied \.env from \.worktreeinclude/.test(step.files.detail), step);
      const review = await s.agentView(agent.id, { view: 'diffs', ms: 30000 });
      await review.waitFor(`[...document.querySelectorAll('.diff-file .file-path')].some(e => e.textContent === 'README.md')`, 30000);
      const at = await s.webviewPoint(review, `.diff-file .file-path`);
      await cdp.click(at.x, at.y);
      // The standalone app opens it in the agent's own Agent view, which is the label:
      // the window and the view name the agent, and the text is its worktree copy.
      const firstLine = fs.readFileSync(path.join(ws.path, 'README.md'), 'utf8').split('\n')[0];
      const shown = await review.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'README.md' && (document.getElementById('file-editor')?.textContent || '').replace(/\\u00a0/g, ' ').includes(${JSON.stringify(firstLine)}) && { path: document.body.dataset.filePath, run: document.body.dataset.runId }`, 20000).catch(() => null);
      const title = await cdp.evalWorkbench('document.title');
      await s.screenshot('diffs-opens-agent-copy');
      check('a changed file opened from Diffs is the worktree copy, shown in the agent\'s own Agent view', !!shown && shown.run === agent.id && /edit README\.md:1/.test(title), { shown, title, firstLine });
    }

    // ---- 3. A failed setup holds the agent; Continue without it starts it.
    s.settings(settings(SETUP_BAD));
    await delay(2500);
    await cdp.command('Overseer: New Agent'); await delay(800);
    dash = await s.editorView();
    await composerReady();
    const failing = await start('edit a.txt:1');
    const held = failing && await waitRun(failing.id, /waiting_for_user|completed|failed/);
    check('a failed setup holds the agent and says why', held?.status === 'waiting_for_user' && held.attention?.kind === 'setup_failed' && /exit 3/.test(held.attention.message), held && { status: held.status, attention: held.attention });
    if (failing) {
      const chat = await s.agentView(failing.id, { view: 'chat', ms: 30000 });
      const card = await chat.waitFor(`(() => { const c = [...document.querySelectorAll('.worktree-setup.error-block')].pop(); return c && { text: c.textContent, buttons: [...c.querySelectorAll('button')].map(b => b.textContent) }; })()`, 20000).catch(() => null);
      await s.screenshot('setup-failed-card');
      check('the chat shows the failure, its output, and Continue / Run again / Stop', card && /The setup failed \(exit 3\)/.test(card.text) && /npm ERR!/.test(card.text) && card.buttons.join('|') === 'Continue without it|Run it again|Stop the agent', card);
      check('nothing started silently', !fs.readFileSync(path.join(wsOf(failing).path, 'a.txt'), 'utf8').includes('(edited by the agent)'));
      const go = await s.webviewPoint(chat, `.worktree-setup.error-block button[data-setup="continue"]`);
      await cdp.click(go.x, go.y);
      const after = await waitRun(failing.id, /completed|failed|interrupted/);
      check('Continue without it starts the agent', after?.status === 'completed' && fs.readFileSync(path.join(wsOf(failing).path, 'a.txt'), 'utf8').includes('(edited by the agent)'), after?.status);
    }

    // ---- 4. Local: in the checkout, no copy, no setup; Local is this repository's choice next time.
    s.settings(settings(SETUP_OK));
    await delay(2500);
    await cdp.command('Overseer: New Agent'); await delay(800);
    dash = await s.editorView();
    await composerReady();
    await setWorktree(false);
    const chosen = await modeChip();
    check('unchecking Worktree in the control', !chosen.checked && /Unchecked: the agent works in the project's own folder/.test(chosen.title), chosen);
    const local = await start('edit c.txt:1');
    const localDone = local && await waitRun(local.id, /completed|failed|interrupted|waiting_for_user/);
    const lws = local && wsOf(local);
    check('a Local agent works in the checkout itself', lws && lws.kind === 'current' && lws.path === repo && localDone?.status === 'completed' && fs.readFileSync(path.join(repo, 'c.txt'), 'utf8').includes('(edited by the agent)'), lws);
    check('a Local agent gets no copy and no setup', local && !events(local.id).some(e => e.kind === 'worktree_setup' || e.kind === 'worktree_files') && !fs.existsSync(path.join(repo, '.setup-done')));
    git(repo, 'checkout', '--', 'c.txt');
    await cdp.command('Overseer: New Agent'); await delay(800);
    dash = await s.editorView();
    await composerReady();
    const again = await modeChip();
    await s.screenshot('composer-remembers-local');
    check('the composer keeps this repository\'s last choice (Worktree unchecked) next time', !again.checked, again);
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
