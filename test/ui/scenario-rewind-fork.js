// Packaged-UI scenario for Rewind and Fork (standalone audit G4), with the synthetic Claude Code
// fixture's `history` mode (a session that remembers; no paid turns) in a disposable repository.
// 1. Two turns change files (the second changes a.txt, adds new.txt and deletes b.txt).
// 2. Rewind to here on the second message: a confirmation names every file that goes back; after
//    Rewind the files are exactly as before that message, the message is back in the reply box,
//    the chat no longer shows it and says what it put back. The edited message is sent: Claude's own
//    session resumes from just before it (the agent remembers the first message only).
// 3. More actions has Rewind last step and Fork; Cancel on the confirmation changes nothing.
// 4. Fork from here on the latest message: a new agent "<title> (fork)" in the Agents list, in its
//    own worktree with the files as they were before that message and the message in its reply box;
//    the original agent and its files are unchanged.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, git, repoRoot } = require('./harness');

(async () => {
  const s = new Session('rewind-fork');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'notes'), { dirty: false });
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n'); git(repo, 'add', 'b.txt'); git(repo, 'commit', '-qm', 'add b');
    const modeFile = path.join(s.root, 'claude-mode'); fs.writeFileSync(modeFile, 'history');
    const sessions = path.join(s.root, 'claude-sessions');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_SESSIONS_DIR: sessions, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_SESSIONS_DIR' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    const waitDone = async id => { await until(() => runState(id)?.status, st => ['completed', 'failed', 'interrupted'].includes(st), 30000, 200); return runState(id); };
    const trace = () => (fs.existsSync(path.join(sessions, 'trace.jsonl')) ? fs.readFileSync(path.join(sessions, 'trace.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
    const read = (dir, file) => (fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : null);
    const click = async (frame, selector) => { const p = await s.webviewPoint(frame, selector); await cdp.click(p.x, p.y); await delay(500); };
    const dialog = (button, ms = 20000) => cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); if (!d) return null; const b = [...d.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { text: d.innerText, x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, ms, 'dialog ' + button);
    const say = (frame, text) => frame.eval(`(() => { const p = document.querySelector('#agent-chat-view #prompt'); p.focus(); p.value = ${JSON.stringify(text)}; p.dispatchEvent(new Event('input', { bubbles: true })); return p.value; })()`);
    const bubbles = frame => frame.eval(`[...document.querySelectorAll('#agent-chat-view #conv .msg.user .text')].map(e => e.textContent)`);

    // ---- 1. Two turns that change files.
    const ONE = 'write a.txt one\nwrite keep.txt kept';
    const TWO = 'write a.txt two\nwrite new.txt new\ndelete b.txt';
    const created = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', title: 'Draft the notes', prompt: ONE });
    const run = created.run.id, ws = created.workspace.path;
    await waitDone(run);
    s.ctl('run.follow_up', { run_id: run, prompt: TWO });
    await until(() => s.ctl('run.turns', { run_id: run }), t => t.length === 2 && t[1].ended_ms, 30000, 200);
    await waitDone(run);
    check('fixture: the second turn changed a.txt, added new.txt and deleted b.txt', read(ws, 'a.txt') === 'two\n' && read(ws, 'new.txt') === 'new\n' && read(ws, 'b.txt') === null, git(ws, 'status', '--porcelain'));
    const branchHead = git(ws, 'rev-parse', 'HEAD').trim();
    await s.selectRun(run, { settle: 1500 });
    let chat = await s.agentView(run, { view: 'chat' });
    await chat.waitFor(`document.querySelectorAll('#agent-chat-view #conv .msg.user').length === 2 && document.querySelectorAll('#agent-chat-view #conv .msg-actions [data-action]').length === 4`, 20000);
    const offered = await chat.eval(`[...document.querySelectorAll('#agent-chat-view #conv .msg-actions [data-action]')].map(b => b.textContent.trim())`);
    check('each of your messages offers Rewind to here and Fork from here', JSON.stringify(offered) === JSON.stringify(['Rewind to here', 'Fork from here', 'Rewind to here', 'Fork from here']), offered);

    // ---- 2. Rewind to here on the second message.
    const second = (await chat.eval(`[...document.querySelectorAll('#agent-chat-view #conv .msg-actions [data-action="rewind"]')][1].dataset.turnId`));
    const rewindButton = `#agent-chat-view #conv .msg-actions [data-action="rewind"][data-turn-id="${second}"]`;
    const p = await s.webviewPoint(chat, rewindButton); await cdp.move(p.x, p.y); await delay(300);
    await s.screenshot('message-actions');
    await cdp.click(p.x, p.y);
    const confirm = await dialog('Rewind');
    await s.screenshot('rewind-confirmation');
    check('the confirmation names every file that goes back, and says how the conversation continues', /Rewind to before “write a\.txt two”\?/.test(confirm.text) && /a\.txt \(changed back\)/.test(confirm.text) && /new\.txt \(removed\)/.test(confirm.text) && /b\.txt \(put back\)/.test(confirm.text) && /Claude Code resumes its own session/.test(confirm.text) && /comes back in the reply box/.test(confirm.text), confirm.text);
    check('nothing changes before the yes', read(ws, 'a.txt') === 'two\n', read(ws, 'a.txt'));
    await cdp.click(confirm.x, confirm.y);
    await until(() => read(ws, 'a.txt'), v => v === 'one\n', 20000, 200).catch(() => null);
    check('Rewind puts the files back exactly: a.txt as before, new.txt gone, b.txt back, keep.txt kept', read(ws, 'a.txt') === 'one\n' && read(ws, 'new.txt') === null && read(ws, 'b.txt') === 'b\n' && read(ws, 'keep.txt') === 'kept\n' && git(ws, 'rev-parse', 'HEAD').trim() === branchHead, { status: git(ws, 'status', '--porcelain') });
    chat = await s.agentView(run, { view: 'chat' });
    const drafted = await chat.waitFor(`(() => { const v = document.querySelector('#agent-chat-view #prompt').value; return v === ${JSON.stringify(TWO)} ? v : null; })()`, 20000).catch(() => null);
    check('the rewound message is back in the reply box to edit', drafted === TWO, await chat.eval(`document.querySelector('#agent-chat-view #prompt').value`));
    const after = await chat.waitFor(`(() => { const l = document.querySelector('#agent-chat-view #conv .sys.rewound'); return l ? { line: l.textContent, title: l.title, bubbles: [...document.querySelectorAll('#agent-chat-view #conv .msg.user .text')].map(e => e.textContent) } : null; })()`, 20000).catch(() => null);
    await s.screenshot('chat-rewound');
    check('the chat drops the rewound message and says what it put back', after && after.line === 'Rewound to before your message · 3 files put back' && JSON.stringify(after.bubbles) === JSON.stringify([ONE]) && /new\.txt \(removed\)/.test(after.title), after);
    const EDITED = 'write a.txt edited';
    await say(chat, EDITED);
    await click(chat, '#agent-chat-view #send');
    await until(() => s.ctl('run.turns', { run_id: run }), t => t.length === 3 && t[2].ended_ms, 30000, 200);
    await waitDone(run);
    const resumed = trace().at(-1);
    const argv = resumed?.argv || [];
    check('the conversation resumes Claude\'s own session from just before the rewound message', argv.includes('--resume-session-at') && argv.includes('--fork-session') && argv[argv.indexOf('--resume') + 1] === trace()[0].session && JSON.stringify(resumed.remembered) === JSON.stringify([ONE]), { argv, remembered: resumed?.remembered });
    const reply = await chat.waitFor(`[...document.querySelectorAll('#agent-chat-view #conv .msg.agent')].map(e => e.textContent).find(t => /I remember “write a\.txt one”\.$/.test(t.trim())) || null`, 20000).catch(() => null);
    check('the agent\'s reply shows it remembers only the first message', !!reply && read(ws, 'a.txt') === 'edited\n', reply);

    // ---- 3. More actions: Rewind last step and Fork; Cancel changes nothing.
    await click(chat, '#agent-chat-view #more');
    const menu = await chat.eval(`[...document.querySelectorAll('.menu [role="menuitem"], .menu button, .menu .menu-item')].map(e => (e.id || '') + ':' + e.textContent.trim()).filter(t => /rewind|fork/i.test(t))`);
    await s.screenshot('more-actions');
    check('More actions has Rewind last step and Fork', menu.some(t => /^rewind-last:Rewind last step/.test(t)) && menu.some(t => /^fork:Fork into a new agent/.test(t)), menu);
    await click(chat, '#rewind-last');
    const last = await dialog('Cancel');
    check('Rewind last step asks about the latest message', /Rewind to before “write a\.txt edited”\?/.test(last.text) && /a\.txt \(changed back\)/.test(last.text), last.text);
    await cdp.click(last.x, last.y); await delay(800);
    check('Cancel changes nothing', read(ws, 'a.txt') === 'edited\n' && s.ctl('run.turns', { run_id: run }).filter(t => t.status === 'rewound').length === 1, git(ws, 'status', '--porcelain'));

    // ---- 4. Fork from here on the latest message.
    const original = { a: read(ws, 'a.txt'), status: git(ws, 'status', '--porcelain'), head: git(ws, 'rev-parse', 'HEAD').trim() };
    const latest = await chat.eval(`[...document.querySelectorAll('#agent-chat-view #conv .msg-actions [data-action="fork"]')].pop().dataset.turnId`);
    await click(chat, `#agent-chat-view #conv .msg-actions [data-action="fork"][data-turn-id="${latest}"]`);
    const fork = await until(() => s.ctl('state').runs.find(r => r.title === 'Draft the notes (fork)'), Boolean, 20000, 200).catch(() => null);
    const forkWs = fork && s.ctl('state').workspaces.find(w => w.id === fork.workspace_id);
    check('Fork from here makes a new agent in its own worktree, with the files as they were before that message', !!forkWs && forkWs.path !== ws && read(forkWs.path, 'a.txt') === 'one\n' && read(forkWs.path, 'keep.txt') === 'kept\n' && read(forkWs.path, 'b.txt') === 'b\n' && read(forkWs.path, 'new.txt') === null, forkWs && { path: forkWs.path, status: git(forkWs.path, 'status', '--porcelain') });
    check('the original agent and its files are unchanged', read(ws, 'a.txt') === original.a && git(ws, 'status', '--porcelain') === original.status && git(ws, 'rev-parse', 'HEAD').trim() === original.head && runState(run).title === 'Draft the notes', original);
    const rows = await until(() => s.agentRows(), r => r.some(x => x.label === 'Draft the notes (fork)'), 20000, 200).catch(() => s.agentRows());
    const forkChat = fork && await s.agentView(fork.id, { view: 'chat', ms: 30000 }).catch(() => null);
    const forkDraft = forkChat && await forkChat.waitFor(`(() => { const v = document.querySelector('#agent-chat-view #prompt').value; return v === ${JSON.stringify(EDITED)} ? v : null; })()`, 20000).catch(() => null);
    const forkConv = forkChat && await forkChat.waitFor(`(() => { const forked = document.querySelector('#agent-chat-view #conv .sys.forked')?.textContent; return forked ? { bubbles: [...document.querySelectorAll('#agent-chat-view #conv .msg.user .text')].map(e => e.textContent), forked, actions: document.querySelectorAll('#agent-chat-view #conv .msg-actions').length } : null; })()`, 20000).catch(() => null);
    await s.screenshot('fork-in-agents-list');
    check('the fork shows in the Agents list as "<title> (fork)"', rows.some(r => r.label === 'Draft the notes (fork)') && rows.some(r => r.label === 'Draft the notes'), rows.map(r => r.label));
    check("the fork opens with the conversation up to there and the message in its reply box", forkDraft === EDITED && forkConv && JSON.stringify(forkConv.bubbles) === JSON.stringify([ONE]) && /^Forked from Draft the notes/.test(forkConv.forked || '') && forkConv.actions === 0, { forkDraft, forkConv });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { s.note('toasts', await s.cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map(t => t.innerText)`)); } catch {}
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
