// Packaged-UI scenario for G3 of the standalone audit (fixtures only, no paid turn): an agent's
// reply box lists its harness's commands and skills when "/" is typed, and its chat head shows how
// full its context window is.
//   The Claude fixture reports, as Claude Code does, its commands in `system/init`
//   (`slash_commands`, `skills`, `terminal_slash_commands`), their descriptions in its `initialize`
//   answer, its main calls' usage and, in each result, the model's context window.
//   Typing "/" lists the commands and skills with their descriptions (never the terminal-only one);
//   typing filters; arrows move; Esc closes; Enter picks "/fix-issue " and the message, sent as
//   typed, reaches the fixture verbatim. The head's meter reads 62% after the first turn and turns
//   to the warning tone past Claude Code's own warning point after the next. Screenshots of both.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user'];
const VIEW = '#agent-chat-view';
const COMMANDS = [
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '<optional custom summarization instructions>', builtin: true },
  { name: 'context', description: 'Show current context usage', builtin: true },
  { name: 'cost', description: 'Show the total cost and duration of the current session', builtin: true },
  { name: 'init', description: 'Initialize a new CLAUDE.md file with codebase documentation', builtin: true },
  { name: 'review', description: 'Review a pull request', builtin: true },
  { name: 'statusline', description: "Set up Claude Code's status line UI", builtin: true },
  { name: 'fix-issue', description: 'Fix a GitHub issue by number (project command)', argumentHint: '<issue number>' },
  { name: 'deploy', description: 'Ship the current branch to staging (skill)' },
];
const OFFERED = ['compact', 'context', 'cost', 'init', 'review', 'fix-issue', 'deploy'];

(async () => {
  const s = new Session('slash-menu');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const systemHome = path.join(s.root, 'system-home');
  const sessionFile = path.join(systemHome, '.claude/fixture-session.json');
  const discoveryLog = path.join(s.root, 'command-discovery.jsonl');
  const session = used => fs.writeFileSync(sessionFile, JSON.stringify({ model: 'claude-fixture-opus', commands: COMMANDS, skills: ['deploy'], terminal: ['statusline'],
    context: { window: 200000, max_output: 32000, used }, discovery_log: discoveryLog }));
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    fs.mkdirSync(path.join(systemHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(systemHome, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
    session(124000);
    const mode = path.join(s.root, 'claude-mode'); fs.writeFileSync(mode, 'echo');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_TEST_SYSTEM_HOME: systemHome,
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: mode, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const runOf = id => s.ctl('state').runs.find(r => r.id === id);
    const turnsOf = id => s.ctl('run.turns', { run_id: id }) || [];
    // What reached the harness each turn: the echo fixture's text, from raw output.
    const echoed = id => {
      const out = [];
      for (const rec of s.ctl('run.raw_output', { run_id: id, max_bytes: 1024 * 1024 }).lines || []) for (const line of String(rec.d || '').split('\n')) {
        let m; try { m = JSON.parse(line); } catch { continue; }
        for (const c of (m.type === 'assistant' && m.message?.content) || []) if (c.type === 'text' && c.text.startsWith('ECHO ')) out.push(JSON.parse(c.text.slice(5)).text);
      }
      return out;
    };
    const id = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Fix the login bug', prompt: 'Fix the login bug' }).run.id;
    await until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 30000, 200);

    await cdp.command('Overseer: Switch Agent…'); await cdp.waitQuickTitle('Switch to agent'); await cdp.type('Fix the login bug'); await delay(400); await cdp.key('Enter'); await delay(1500);
    const chat = await s.agentView(id, { view: 'chat', ms: 30000 });
    await chat.waitFor(`!!document.querySelector('${VIEW} #prompt') && !document.querySelector('${VIEW} #prompt').disabled`, 20000);

    // The context meter after the first turn: 124k of a 200k window.
    const meter = () => chat.eval(`(() => { const m = document.getElementById('agent-chat-context-meter'); return m && { hidden: m.hidden || m.offsetParent === null, text: m.textContent, tone: m.dataset.tone, title: m.title, now: m.getAttribute('aria-valuenow'), width: m.querySelector('.context-fill')?.style.width }; })()`);
    await chat.waitFor(`document.getElementById('agent-chat-context-meter') && !document.getElementById('agent-chat-context-meter').hidden`, 15000);
    const first = await meter();
    check("the chat head shows the harness's context use: 62% of the window, with Claude Code's own compaction point", first && !first.hidden && first.text === '62% context' && first.tone === 'ok' && first.now === '62'
      && /124k of 200k tokens/.test(first.title) && /compacts on its own at about 167k tokens/.test(first.title), first);
    await s.screenshot('context-meter');

    // Type "/" in the reply box (real key input).
    for (let i = 0; i < 3; i++) {
      const at = await s.webviewPoint(chat, `${VIEW} #prompt`); await cdp.click(at.x, at.y);
      if (await chat.waitFor(`document.activeElement?.id === 'prompt'`, 2000).then(() => true, () => false)) break;
    }
    await cdp.type('/');
    const rows = () => chat.eval(`[...document.querySelectorAll('#agent-chat-slash-menu .slash-item')].map(r => ({ name: r.dataset.name, desc: r.querySelector('.slash-desc')?.textContent || '', hint: r.querySelector('.slash-hint')?.textContent || '', kind: r.querySelector('.slash-kind')?.textContent || '', selected: r.getAttribute('aria-selected') === 'true' }))`);
    const open = () => chat.eval(`!document.getElementById('agent-chat-slash-menu').hidden`);
    let listed = [];
    for (let i = 0; i < 40 && !(listed.length && listed.every(r => r.desc)); i++) { await delay(250); listed = await rows(); }
    await s.screenshot('slash-menu-open');
    check('"/" lists the commands and skills Claude Code reported, each with what it does', JSON.stringify(listed.map(r => r.name)) === JSON.stringify(OFFERED) && listed.every(r => r.desc), listed);
    check("a command bound to Claude Code's own terminal is not offered", !listed.some(r => r.name === 'statusline'), listed.map(r => r.name));
    check('items show their argument hint and kind', listed.find(r => r.name === 'fix-issue')?.hint === '<issue number>' && listed.find(r => r.name === 'deploy')?.kind === 'Skill' && listed.find(r => r.name === 'compact')?.kind === 'Built-in', listed);
    const discovered = fs.existsSync(discoveryLog) ? fs.readFileSync(discoveryLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    const ws = s.ctl('state').workspaces?.find(w => w.id === runOf(id).workspace_id);
    check("the descriptions were read from the harness in the agent's own worktree, as metadata (print mode, no prompt)",
      discovered.length > 0 && discovered.every(d => d.argv.includes('--print') && !d.argv.includes('-p')) && !!ws && discovered.some(d => fs.existsSync(d.cwd) && fs.realpathSync(d.cwd) === fs.realpathSync(ws.path)), { discovered, ws: ws?.path });

    // Typing filters; arrows move; Esc closes.
    await cdp.type('c');
    await delay(200);
    let filtered = await rows();
    check('typing filters the list ("/c": compact, context, cost first)', JSON.stringify(filtered.slice(0, 3).map(r => r.name)) === JSON.stringify(['compact', 'context', 'cost']) && filtered[0].selected, filtered.map(r => r.name));
    await cdp.key('ArrowDown'); await delay(150);
    filtered = await rows();
    check('ArrowDown moves the selection', filtered[1]?.selected && !filtered[0]?.selected, filtered.map(r => [r.name, r.selected]));
    await cdp.key('Escape'); await delay(200);
    const afterEsc = { open: await open(), value: await chat.eval(`document.querySelector('${VIEW} #prompt').value`) };
    check('Esc closes the menu and keeps the text', !afterEsc.open && afterEsc.value === '/c', afterEsc);
    // Start again: "/fi", Enter picks /fix-issue, then its argument, then Enter sends.
    await chat.eval(`(() => { const p = document.querySelector('${VIEW} #prompt'); p.value = ''; p.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await cdp.type('/'); await delay(150); await cdp.type('f'); await delay(100); await cdp.type('i'); await delay(250);
    filtered = await rows();
    check('"/fi" finds the project command first', filtered[0]?.name === 'fix-issue' && filtered[0].selected, filtered.map(r => r.name));
    await cdp.key('Enter'); await delay(250);
    const picked = { value: await chat.eval(`document.querySelector('${VIEW} #prompt').value`), open: await open(), turns: turnsOf(id).length };
    check('Enter picks: "/fix-issue " is in the reply box, the menu is closed and nothing was sent', picked.value === '/fix-issue ' && !picked.open && picked.turns === 1, picked);

    // Send it: the harness receives the command verbatim; the next turn reports a fuller window.
    session(160000);
    await cdp.type('482'); await delay(200);
    const sentBefore = echoed(id).length;
    await cdp.key('Enter');
    await until(() => turnsOf(id), t => t.length > 1, 20000, 200);
    await until(() => runOf(id), r => r && !ACTIVE.includes(r.status), 30000, 200);
    const got = (await until(() => echoed(id), a => a.length > sentBefore, 15000, 200)).pop();
    check('the message reaches Claude Code exactly as typed: "/fix-issue 482"', got === '/fix-issue 482', got);
    await chat.waitFor(`document.getElementById('agent-chat-context-meter')?.getAttribute('aria-valuenow') === '80'`, 15000).catch(() => {});
    const second = await meter();
    check("past Claude Code's warning point (147k) the meter turns to the warning tone and says how far auto-compact is", second && second.text === '80% context' && second.tone === 'warn'
      && /160k of 200k tokens/.test(second.title) && /about 167k tokens \(84%\): 7k to go/.test(second.title), second);
    await s.screenshot('context-meter-warning');

    // The New Agent composer: "/" offers the same commands for a new Claude agent, described by the
    // harness in the chosen repository; the command the agent reported as terminal-only stays out.
    await cdp.command('Overseer: New Agent'); await delay(800);
    const C = sel => `document.querySelector('.view-composer:not([hidden]) ${sel}')`;
    const dash = await s.editorView(`document.body.dataset.mode === 'composer' && !!${C('#task')}`);
    await dash.waitFor(`!${C('[data-chip="repo"]')}.textContent.includes('Loading')`, 20000);
    for (let i = 0; i < 3; i++) {
      const p = await s.webviewPoint(dash, '.view-composer:not([hidden]) #task'); await cdp.click(p.x, p.y);
      if (await dash.waitFor(`document.activeElement?.id === 'task'`, 2000).then(() => true, () => false)) break;
    }
    await cdp.type('/');
    const composerRows = () => dash.eval(`[...document.querySelectorAll('#composer-slash-menu .slash-item')].map(r => ({ name: r.dataset.name, desc: r.querySelector('.slash-desc')?.textContent || '', kind: r.querySelector('.slash-kind')?.textContent || '' }))`);
    let offered = [];
    for (let i = 0; i < 40 && !(offered.length && offered.every(r => r.desc)); i++) { await delay(250); offered = await composerRows(); }
    await s.screenshot('composer-slash-menu');
    const chosen = await dash.eval(`${C('[data-chip="target"]')}.getAttribute('aria-label') + ' · ' + ${C('[data-chip="repo"]')}.textContent`);
    check('the New Agent composer offers the same commands with descriptions for a Claude agent, without the terminal-only one',
      JSON.stringify(offered.map(r => r.name).sort()) === JSON.stringify([...OFFERED].sort()) && offered.every(r => r.desc) && offered.find(r => r.name === 'deploy')?.kind === 'Skill', { offered, chosen });
    await cdp.key('Escape');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { s.ctl('daemon.stop_all'); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
