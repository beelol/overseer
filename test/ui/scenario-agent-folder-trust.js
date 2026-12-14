// Agents' folders and Workspace Trust, in the
// standalone app with Workspace Trust on, as the app's own profile has it (every other scenario
// switches it off), and the Claude fixture (no paid turns).
// What the editor underneath does: its built-in Git asks once per repository, about the folder that
// holds the repository's .git (the repository the owner chose, never the agent's worktree), and
// remembers the answer. Every worktree of that repository shares that .git, so no worktree is asked
// about again. Overseer adds nothing to that: no trust card, no word of the editor underneath.
// 1. An agent in a worktree Overseer made, in a repository this profile has never opened: the
//    editor's one question names the repository's folder; the agent's chat has no trust card and
//    names no editor, before and after the repository opens. Its chat is kept in Overseer Dark and
//    Overseer Light.
// 2. A second agent, in a new worktree of the same repository: no question and no card.
// 3. A folder opened by hand, unrelated to any agent: the editor opens it in Restricted Mode (its
//    status entry, which the main window's status bar hides, and its banner offering to trust the folder). Nothing
//    Overseer did trusted it.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('agent-folder-trust'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  // The editor's modal question, if one is on screen: its words and its buttons (the first is its yes).
  const QUESTION = `(() => { const d = [...document.querySelectorAll('.monaco-dialog-box')].find(d => d.getClientRects().length); if (!d) return null;
    return { text: d.innerText, buttons: [...d.querySelectorAll('.dialog-buttons .monaco-button')].map(b => { const r = b.getBoundingClientRect(); return { label: b.textContent.trim(), yes: !b.classList.contains('secondary'), x: r.left + r.width / 2, y: r.top + r.height / 2 }; }) }; })()`;
  // Every question the editor puts up from here on, kept as it appears.
  const WATCH = `(() => { window.__ovAsked = []; const seen = () => { for (const d of document.querySelectorAll('.monaco-dialog-box')) { const t = d.innerText; if (t && !window.__ovAsked.includes(t)) window.__ovAsked.push(t); } };
    new MutationObserver(seen).observe(document.body, { childList: true, subtree: true, characterData: true }); seen(); return true; })()`;
  // What an agent's chat says about trust: Overseer's own trust card, and any name of the editor underneath.
  const SAID = `(() => { const cards = [...document.querySelectorAll('.notice-card.notice-trust, [data-notice-kind="trust"]')].map(c => c.textContent);
    return { cards, editorNamed: /VSCodium|VS Code|Visual Studio Code/.test(document.body.innerText), chat: !!document.querySelector('.turn, .msg, .assistant, .conversation') }; })()`;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    const byHand = path.join(s.root, 'opened-by-hand'); fs.mkdirSync(byHand); fs.writeFileSync(path.join(byHand, 'notes.txt'), 'notes\n');
    s.settings({ 'security.workspace.trust.enabled': true, 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'showcase');
    // OVERSEER_TEST_TRUST: the harness leaves Workspace Trust on for this window (no --disable-workspace-trust).
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_TEST_TRUST: '1' };
    s.launch(undefined, env); let cdp = await s.connect();
    const drawnDark = `/vs-dark/.test(document.querySelector('.monaco-workbench').className)`;
    if (!(await cdp.evalWorkbench(drawnDark))) await s.colorTheme(cdp, 'Overseer Dark', drawnDark);
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const state = () => s.ctl('state');
    const status = id => state().runs.find(r => r.id === id)?.status;
    const workspaceOf = id => state().workspaces.find(w => w.id === state().runs.find(r => r.id === id).workspace_id);
    const frameRect = async frame => {
      const inner = await frame.eval('({ iw: innerWidth, ih: innerHeight })');
      const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
      const origin = frame.context.origin || '';
      const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - inner.iw) < 3 && Math.abs(x.h - inner.ih) < 3) || frames[0];
      return { x: f.x, y: f.y, width: f.w, height: f.h };
    };
    await cdp.evalWorkbench(WATCH);
    const trusted = await cdp.evalWorkbench(`!document.querySelector('[id="status.workspaceTrust"]')`);
    check('Workspace Trust is on and the app\'s own window is trusted (no Restricted Mode mark)', trusted && JSON.parse(fs.readFileSync(path.join(s.profile, 'User/settings.json'), 'utf8'))['security.workspace.trust.enabled'] === true, { trusted });

    // ---------- 1. An agent in a worktree Overseer made, in a repository this profile never opened.
    const mine = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', prompt: 'Fix the login form', title: 'Fix login' }).run.id;
    await until(() => status(mine), st => st === 'completed', 60000, 250);
    const ws = workspaceOf(mine);
    check('Overseer made the agent a worktree of its own, outside the repository', ws && ws.kind === 'worktree' && fs.realpathSync(ws.repo_root) === fs.realpathSync(repo) && !fs.realpathSync(ws.path).startsWith(fs.realpathSync(repo) + path.sep), ws && { kind: ws.kind, path: ws.path, repo_root: ws.repo_root });
    await s.selectRun(mine, { settle: 0 });
    // The editor's question holds the Agent view's review until it is answered: whichever comes first.
    const opened = `document.body.dataset.embedded !== 'true' && document.body.dataset.runId === ${JSON.stringify(mine)} && document.body.dataset.rendererState === 'ready' && document.querySelectorAll('.diff-file').length > 0`;
    const first = await Promise.race([
      cdp.waitFor(QUESTION, 60000, 'the editor\'s question about the repository').then(question => ({ question }), () => null),
      cdp.webview(opened, 60000).then(() => ({ opened: true }), () => null),
    ]);
    const question = first && first.question;
    const label = p => p.replace(/^\/(Users|home)\/[^/]+/, '~');
    check("the editor's own question is about the repository the owner chose (the folder that holds its .git), not about the agent's worktree", question && [repo, fs.realpathSync(repo)].some(p => question.text.includes(p) || question.text.includes(label(p))) && ![ws.path, fs.realpathSync(ws.path)].some(p => question.text.includes(p) || question.text.includes(label(p))), { first, repo, worktree: ws.path });
    if (question) {
      await s.screenshot('the-editors-question-about-the-repository');
      const yes = question.buttons.find(b => b.yes) || question.buttons[0];
      await cdp.click(yes.x, yes.y);
      await cdp.waitFor(`![...document.querySelectorAll('.monaco-dialog-box')].some(d => d.getClientRects().length)`, 20000, 'the question closed');
    }
    // The repository is open once the agent's Diffs list its files (the review reads them through it).
    const review = await s.agentView(mine, { view: 'diffs', ms: 60000 });
    await review.waitFor("document.querySelectorAll('.diff-file').length > 0", 60000);
    const chat = await s.agentView(mine, { view: 'chat' });
    await chat.waitFor(`document.body.innerText.trim().length > 40`, 20000).catch(() => {});
    const said = await chat.eval(SAID);
    check("the agent's chat has no trust card", said.cards.length === 0, said.cards);
    check("nothing in the agent's chat names the editor underneath", !said.editorNamed, await chat.eval(`(document.body.innerText.match(/[^\\n]*(VSCodium|VS Code|Visual Studio Code)[^\\n]*/g) || [])`));
    const toasts = await cdp.evalWorkbench(`[...document.querySelectorAll('.notifications-toasts .notification-toast, .notification-list-item-message')].map(n => n.textContent).filter(t => /trust/i.test(t))`);
    check('no toast speaks of trust either', toasts.length === 0, toasts);
    const picture = async theme => { await s.screenshot(`agent-chat-${theme}-window`); return s.screenshot(`agent-chat-${theme}`, await frameRect(chat)); };
    await chat.eval(`(() => { const e = document.scrollingElement || document.body; e.scrollTop = e.scrollHeight; for (const x of document.querySelectorAll('*')) if (x.scrollHeight > x.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(x).overflowY)) x.scrollTop = x.scrollHeight; })()`);
    await chat.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await picture('dark');
    await s.colorTheme(cdp, 'Overseer Light', `!/vs-dark/.test(document.querySelector('.monaco-workbench').className)`);
    await chat.waitFor(`!document.body.classList.contains('vscode-dark')`, 20000).catch(() => {});
    await chat.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await picture('light');
    await s.colorTheme(cdp, 'Overseer Dark', drawnDark);

    // ---------- 2. A second agent, in a new worktree of the same repository: nothing is asked.
    const askedSoFar = (await cdp.evalWorkbench('window.__ovAsked')).length;
    const second = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', prompt: 'Add tests for the parser', title: 'Add tests' }).run.id;
    await until(() => status(second), st => st === 'completed', 60000, 250);
    const ws2 = workspaceOf(second);
    await s.selectRun(second, { settle: 0 });
    const review2 = await s.agentView(second, { view: 'diffs', ms: 60000 }).catch(() => null);
    const listed = review2 ? await review2.waitFor("document.querySelectorAll('.diff-file').length > 0", 60000).then(() => true, () => false) : false;
    const asked2 = (await cdp.evalWorkbench('window.__ovAsked')).slice(askedSoFar);
    check("a second agent's worktree of the same repository opens (its Diffs list its files) and the editor asks nothing", listed && ws2.path !== ws.path && asked2.length === 0, { listed, worktree: ws2.path, asked: asked2 });
    const chat2 = await s.agentView(second, { view: 'chat' });
    await chat2.waitFor(`document.body.innerText.trim().length > 40`, 20000).catch(() => {});
    const said2 = await chat2.eval(SAID);
    check("the second agent's chat has no trust card and names no editor", said2.cards.length === 0 && !said2.editorNamed, said2);
    await s.screenshot('second-agent-chat');
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);

    // ---------- 3. A folder opened by hand: the editor's own trust question and Restricted Mode, as before.
    await s.quit();
    s.launch(byHand, env); cdp = await s.connect();
    // What the editor does with a folder it was never told to trust: Restricted Mode, with its status
    // entry (present only in Restricted Mode; the main window hides non-Overseer status items) and its banner.
    const restricted = () => cdp.evalWorkbench(`(() => { const shown = e => !!e && e.getClientRects().length > 0; return { mark: !!document.querySelector('[id="status.workspaceTrust"]'), banner: shown(document.querySelector('.part.banner')), folder: document.title }; })()`);
    const hand = await until(restricted, x => !!x && x.mark && x.banner, 60000, 250);
    check('a folder opened by hand opens in Restricted Mode, with the editor\'s own mark and its banner offering to trust it: nothing Overseer did trusted it', hand && hand.mark && hand.banner, hand);
    await s.screenshot('folder-opened-by-hand-restricted');
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
