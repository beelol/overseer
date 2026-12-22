// Packaged-UI scenario for opening a session started in plain Claude Code or Codex (standalone
// audit G5), with fixture transcripts in a temporary desktop-linked account folder (its `.claude`
// and `.codex`, never the Mac's own), the synthetic Claude Code fixture's `history` mode and the
// synthetic Codex app-server fixture's `conversation` mode (sessions that remember; SYNTHETIC
// fixtures, zero paid turns), in a disposable repository.
// 1. The command "Open a Claude Code or Codex Session…" opens the picker (the composer's More options
//    no longer has it).
// 2. The picker lists this folder's sessions newest first (two Claude Code, one Codex; a session of
//    another folder is left out) with title or first prompt, when, messages, folder and branch,
//    and says which folders it read on this Mac.
// 3. Pick one, then Local: an agent waiting for your message, in your checkout, its chat showing
//    the earlier conversation (prompts, replies, a tool call) and where it came from.
// 4. Send a message: Claude Code's own session resumes there (`--resume <id>` in the session's
//    folder, the fixture trace), and the reply shows it remembers the earlier prompts.
// 5. Nothing was written in the account's folders.
// 6. The same for the Codex session: it opens with "Opened from Codex · 1 earlier turn above", and a
//    message resumes Codex's own thread on the account's app server (thread/resume with its id),
//    which remembers the earlier prompt. Codex appends the turn to that session's file, nothing else.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');

const OLD = '5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e01', NEW = '5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e02', ELSEWHERE = '5b0c41a2-8f53-4d7e-9a61-0a1b2c3d4e03';
const CODEX = '0199b2c4-1a2b-7c3d-8e4f-5a6b7c8d9e01';
const projectDir = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-');
const writeLines = (file, lines) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join('\n') + '\n'); };

/** A Claude Code 2.x session file: prompts, replies split into text and tool_use entries, a tool result, a command wrapper. */
function claudeSession(cwd, id, day, title, prompts) {
  const lines = [{ type: 'summary', summary: title, leafUuid: 'x' }];
  prompts.forEach((prompt, i) => {
    const at = s => `2026-11-${day}T10:${String(i).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`, u = n => `${id}-${i}-${n}`;
    lines.push(
      { type: 'user', uuid: u(1), isSidechain: false, userType: 'external', sessionId: id, cwd, gitBranch: 'main', version: '2.1.311', timestamp: at(1), message: { role: 'user', content: prompt } },
      { type: 'assistant', uuid: u(2), isSidechain: false, sessionId: id, cwd, gitBranch: 'main', timestamp: at(2), message: { id: u(20), role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: `Reading the notes for: ${prompt}` }] } },
      { type: 'assistant', uuid: u(3), isSidechain: false, sessionId: id, cwd, gitBranch: 'main', timestamp: at(3), message: { id: u(20), role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${i}`, name: 'Read', input: { file_path: `${cwd}/README.md` } }] } },
      { type: 'user', uuid: u(4), isSidechain: false, sessionId: id, cwd, timestamp: at(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${i}`, content: '# fixture' }] } },
      { type: 'user', uuid: u(5), isSidechain: false, isMeta: true, sessionId: id, cwd, timestamp: at(5), message: { role: 'user', content: '<command-name>/model</command-name>' } },
      { type: 'assistant', uuid: u(6), isSidechain: false, sessionId: id, cwd, gitBranch: 'main', timestamp: at(6), message: { id: u(60), role: 'assistant', content: [{ type: 'text', text: `Done: ${prompt}` }] } });
  });
  return lines;
}

function codexSession(cwd, id, prompt) {
  const at = s => `2026-11-12T09:00:${String(s).padStart(2, '0')}.000Z`;
  return [
    { timestamp: at(0), type: 'session_meta', payload: { id, timestamp: at(0), cwd, originator: 'codex_cli_rs', cli_version: '0.162.1', source: 'cli', instructions: null, git: { commit_hash: '0000000', branch: 'main', repository_url: null } } },
    { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] } },
    // Codex records a prompt as the model's input and as an event.
    { timestamp: at(2), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } },
    { timestamp: at(2), type: 'event_msg', payload: { type: 'user_message', message: prompt, images: [], kind: 'plain' } },
    { timestamp: at(3), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'One commit so far.' }] } },
  ];
}

/** Every file under `dir` with its size and modification time. */
function files(dir) {
  const out = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); const st = fs.statSync(p); out.push(`${p} ${st.size} ${st.mtimeMs}`); if (e.isDirectory()) walk(p); } };
  walk(dir);
  return out.sort();
}

(async () => {
  const s = new Session('resume-session');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = fs.realpathSync(makeRepo(path.join(s.root, 'notes'), { dirty: false }));
    const elsewhere = path.join(fs.realpathSync(s.root), 'elsewhere'); fs.mkdirSync(elsewhere);
    // The desktop-linked accounts' folder: the standalone build's own empty system home, else one of this scenario's.
    const system = s.standalone ? s.standalone.systemHome : path.join(s.root, 'system-home');
    const projects = path.join(system, '.claude', 'projects');
    writeLines(path.join(projects, projectDir(repo), OLD + '.jsonl'), claudeSession(repo, OLD, '10', 'Draft the release notes', ['draft the release notes', 'shorten the intro']));
    writeLines(path.join(projects, projectDir(repo), NEW + '.jsonl'), claudeSession(repo, NEW, '13', 'Fix the changelog links', ['fix the changelog links']));
    writeLines(path.join(projects, projectDir(elsewhere), ELSEWHERE + '.jsonl'), claudeSession(elsewhere, ELSEWHERE, '14', 'Another folder', ['not this folder']));
    const rollout = path.join(system, '.codex', 'sessions', '2026', '11', '12', `rollout-2026-11-12T09-00-00-${CODEX}.jsonl`);
    writeLines(rollout, codexSession(repo, CODEX, 'how many commits are there?'));
    // Only the harnesses' folders: in the standalone build the system home is also the app's home.
    const accountFiles = () => [...files(path.join(system, '.claude')), ...files(path.join(system, '.codex'))];
    const before = accountFiles();
    const sessions = path.join(s.root, 'claude-sessions'), codexTrace = path.join(s.root, 'codex-trace.txt');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      ...(s.standalone ? {} : { OVERSEER_TEST_SYSTEM_HOME: system }),
      CLAUDE_FIXTURE_MODE: 'history', CLAUDE_FIXTURE_SESSIONS_DIR: sessions, FIXTURE_MODE: 'conversation', FIXTURE_TRACE_FILE: codexTrace,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_SESSIONS_DIR,FIXTURE_MODE,FIXTURE_TRACE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const trace = () => (fs.existsSync(path.join(sessions, 'trace.jsonl')) ? fs.readFileSync(path.join(sessions, 'trace.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

    // ---- 1. More options becomes available when the composer has its account data.
    await cdp.command('Overseer: New Agent');
    const more = '.view-composer:not([hidden]) [data-action="composer-more"]:enabled';
    const dash = await s.editorView(`document.querySelector('${more}')?.checkVisibility()`);
    await dash.eval(`document.querySelector('${more}').click()`);
    const menu = await dash.waitFor(`(() => {
      const m = document.querySelector('.menu[aria-label="More options"]');
      if (!m?.checkVisibility()) return null;
      const items = [...m.querySelectorAll('[role="menuitem"], button, .menu-item')].map(e => e.textContent.trim()).filter(Boolean);
      return items.length ? items : null;
    })()`, 10000).catch(() => null);
    await s.screenshot('composer-more-options');
    // Owner: opening a Claude Code or Codex session left the composer; it is a command
    // (and the agents list's "…" menu). The composer's More options no longer offers it.
    check('the composer\'s More options no longer offers "Open a Claude Code or Codex session…" (it is a command)', !!menu && !menu.some(t => /Open a Claude Code or Codex session/i.test(t)), menu);
    await dash.eval(`window.OverseerUI?.closeMenu?.()`).catch(() => {});
    await cdp.command('Overseer: Open a Claude Code or Codex Session…');

    // ---- 2. The picker: this folder's sessions, newest first, and which folders it read.
    await cdp.waitQuickTitle('Open a Claude Code or Codex session', 20000);
    const picker = await cdp.waitFor(`(() => { const w = document.querySelector('.quick-input-widget'); const rows = [...w.querySelectorAll('.monaco-list-row')].map(r => r.getAttribute('aria-label') || r.textContent); return rows.length >= 3 ? { rows, placeholder: w.querySelector('input')?.getAttribute('placeholder') || '' } : null; })()`, 20000);
    await s.screenshot('session-picker');
    const at = text => picker.rows.findIndex(r => r.includes(text));
    check('the picker lists this folder\'s sessions newest first, from Claude Code and Codex, and not another folder\'s', at('Fix the changelog links') === 0 && at('how many commits are there?') === 1 && at('Draft the release notes') === 2 && at('Another folder') < 0 && picker.rows.length === 3, picker.rows);
    const old = picker.rows[at('Draft the release notes')] || '';
    check('each row shows when, the first prompt, how many messages, the folder and the branch', /Claude Code/.test(old) && /“draft the release notes”/.test(old) && /6 messages/.test(old) && old.includes('notes') && /main/.test(old) && /Codex/.test(picker.rows[1] || ''), old);
    check('the picker says which folders it read, on this Mac', /Read on this Mac from .*\.claude\/projects and .*\.codex\/sessions; nothing leaves it\./.test(picker.placeholder), picker.placeholder);

    // ---- 3. Pick the older Claude Code session, then Local.
    await cdp.pick('Open a Claude Code or Codex session', 'Draft the release notes');
    await cdp.waitQuickTitle('where?', 20000);
    const where = await cdp.quickInputState();
    await s.screenshot('continue-where');
    check('it offers Local (your checkout) first, and a worktree', /Local/.test(where?.rows?.[0] || '') && /Worktree/.test(where?.rows?.[1] || ''), where);
    await cdp.pick('where?', 'Local');
    const run = await until(() => s.ctl('state').runs.find(r => r.title === 'Draft the release notes'), Boolean, 20000, 200).catch(() => null);
    const ws = run && s.ctl('state').workspaces.find(w => w.id === run.workspace_id);
    check('an agent waiting for your message, in your checkout, continuing that session', run && run.status === 'completed' && run.native_id === OLD && ws && ws.kind === 'current' && fs.realpathSync(ws.path) === repo, run && { status: run.status, native: run.native_id, ws: ws && { kind: ws.kind, path: ws.path } });
    let chat = run && await s.agentView(run.id, { view: 'chat', ms: 30000 });
    const shown = chat && await chat.waitFor(`(() => { const line = document.querySelector('#agent-chat-view #conv .sys.session-opened'); return line ? { line: line.textContent, title: line.title, you: [...document.querySelectorAll('#agent-chat-view #conv .msg.user .text')].map(e => e.textContent), agent: [...document.querySelectorAll('#agent-chat-view #conv .msg.agent')].map(e => e.textContent.trim()), tools: document.querySelectorAll('#agent-chat-view #conv details.tool, #agent-chat-view #conv .tool').length, actions: document.querySelectorAll('#agent-chat-view #conv .msg-actions').length } : null; })()`, 20000).catch(() => null);
    await s.screenshot('resumed-agent-chat');
    check('the chat shows the earlier conversation: your prompts, the replies and a tool call', shown && JSON.stringify(shown.you) === JSON.stringify(['draft the release notes', 'shorten the intro']) && shown.agent.includes('Done: draft the release notes') && shown.agent.includes('Done: shorten the intro') && shown.tools >= 2 && shown.actions === 0, shown);
    check('the chat says where it came from and how your next message continues it', shown && /^Opened from Claude Code · 2 earlier turns above$/.test(shown.line) && /resumes Claude Code's own session/.test(shown.title), shown && { line: shown.line, title: shown.title });

    // ---- 4. Your message resumes Claude Code's own session there.
    await chat.eval(`(() => { const p = document.querySelector('#agent-chat-view #prompt'); p.focus(); p.value = 'what did we decide?'; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const send = await s.webviewPoint(chat, '#agent-chat-view #send'); await cdp.click(send.x, send.y);
    await until(() => s.ctl('run.turns', { run_id: run.id }), t => t.length === 1 && t[0].ended_ms, 30000, 200).catch(() => null);
    const resumed = trace().at(-1) || {};
    const argv = resumed.argv || [];
    check('the message resumes the session: --resume <its id> in the session\'s folder', argv[argv.indexOf('--resume') + 1] === OLD && !argv.includes('--fork-session') && resumed.cwd === repo, { argv, cwd: resumed.cwd });
    const reply = await chat.waitFor(`[...document.querySelectorAll('#agent-chat-view #conv .msg.agent')].map(e => e.textContent.trim()).find(t => /I remember “draft the release notes”, “shorten the intro”/.test(t)) || null`, 20000).catch(() => null);
    await s.screenshot('resumed-agent-replied');
    check('the agent remembers the earlier conversation', !!reply && JSON.stringify(resumed.remembered) === JSON.stringify(['draft the release notes', 'shorten the intro']), { reply, remembered: resumed.remembered });

    // ---- 5. Nothing written in the account's folders.
    check('nothing was written in the account\'s Claude Code and Codex folders', JSON.stringify(accountFiles()) === JSON.stringify(before), { before: before.length, after: accountFiles().length });

    // ---- 6. The Codex session: opened from the command, then continued on Codex's own thread.
    await cdp.command('Overseer: Open a Claude Code or Codex Session…');
    await cdp.pick('Open a Claude Code or Codex session', 'how many commits are there?');
    await cdp.waitQuickTitle('where?', 20000);
    await cdp.pick('where?', 'Local');
    const codexRun = await until(() => s.ctl('state').runs.find(r => r.native_id === CODEX), Boolean, 20000, 200).catch(() => null);
    const codexWs = codexRun && s.ctl('state').workspaces.find(w => w.id === codexRun.workspace_id);
    check('the Codex session opens as a Codex agent waiting for your message, in your checkout', codexRun && codexRun.harness === 'codex-app' && codexRun.status === 'completed' && codexRun.profile_id === 'system-codex' && codexWs && fs.realpathSync(codexWs.path) === repo,
      codexRun && { harness: codexRun.harness, status: codexRun.status, profile: codexRun.profile_id, ws: codexWs && codexWs.path });
    chat = codexRun && await s.agentView(codexRun.id, { view: 'chat', ms: 30000 });
    const codexShown = chat && await chat.waitFor(`(() => { const line = document.querySelector('#agent-chat-view #conv .sys.session-opened'); return line ? { line: line.textContent, title: line.title, you: [...document.querySelectorAll('#agent-chat-view #conv .msg.user .text')].map(e => e.textContent), agent: [...document.querySelectorAll('#agent-chat-view #conv .msg.agent')].map(e => e.textContent.trim()) } : null; })()`, 20000).catch(() => null);
    await s.screenshot('resumed-codex-chat');
    check('the chat shows the earlier Codex conversation and says "Opened from Codex · 1 earlier turn above"', codexShown && /^Opened from Codex · 1 earlier turn above$/.test(codexShown.line) && /resumes Codex's own session/.test(codexShown.title)
      && JSON.stringify(codexShown.you) === JSON.stringify(['how many commits are there?']) && codexShown.agent.includes('One commit so far.'), codexShown);
    await chat.eval(`(() => { const p = document.querySelector('#agent-chat-view #prompt'); p.focus(); p.value = 'and the last one?'; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const codexSend = await s.webviewPoint(chat, '#agent-chat-view #send'); await cdp.click(codexSend.x, codexSend.y);
    await until(() => s.ctl('run.turns', { run_id: codexRun.id }), t => t.length === 1 && t[0].ended_ms, 30000, 200).catch(() => null);
    const codexMarks = fs.existsSync(codexTrace) ? fs.readFileSync(codexTrace, 'utf8').split('\n').filter(Boolean) : [];
    const turnMark = codexMarks.filter(l => l.startsWith('turn_start:')).map(l => JSON.parse(l.slice('turn_start:'.length))).pop() || {};
    check('the message resumes Codex\'s own thread: thread/resume with the session\'s id, then its turn', codexMarks.includes('thread_resumed:' + CODEX) && !codexMarks.some(l => l.startsWith('thread_started:')) && turnMark.thread === CODEX && /and the last one\?$/.test(turnMark.text || ''), { marks: codexMarks, turn: turnMark });
    // The fixture answers with every prompt its thread has seen, read from the session's own file.
    const codexReply = await chat.waitFor(`[...document.querySelectorAll('#agent-chat-view #conv .msg.agent')].map(e => e.textContent.trim()).find(t => t.startsWith('seen: ') && t.includes('how many commits are there?') && t.includes('and the last one?')) || null`, 20000).catch(() => null);
    await s.screenshot('resumed-codex-replied');
    check('the Codex agent remembers the earlier conversation', !!codexReply, codexReply);
    const changed = accountFiles().filter(l => !before.includes(l));
    check('Codex added the turn to that session\'s own file; nothing else in the account\'s folders changed', changed.length === 1 && changed[0].startsWith(rollout + ' ') && accountFiles().length === before.length, changed);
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
