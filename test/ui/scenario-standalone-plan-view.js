// Plan view, in the standalone app: an agent's own plan as one live checklist just above its
// composer, from its harness's typed plan channel, updated in place as the harness reports changes.
//
// Claude Code uses a synthetic Messages API and fixture-only todo settings. The API holds the
// third list until this test has inspected the live state. Codex replays the plan events of
// a recorded turn with synthetic IDs. Neither path changes an actual agent's launch settings.
// Pictures in Overseer Dark and Light. Hidden isolated test host only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

const FIXTURE_CLAUDE = ['2.1.311', require('../../daemon/harness-pins.json').tools.claude.version];
const PLAN = '# Refresh sessions once\n\n1. Add a shared refresh coordinator in `src/session.js`.\n2. Route every tab through it.\n3. Add a test for two tabs expiring together.';
const STEPS = [['Add a shared refresh coordinator', 'Adding a shared refresh coordinator'], ['Route every tab through it', 'Routing every tab through it'], ['Test two tabs expiring together', 'Testing two tabs expiring together']];
const todos = upto => STEPS.map(([content, activeForm], i) => ({ content, activeForm, status: i < upto ? 'completed' : i === upto ? 'in_progress' : 'pending' }));

function realClaude() {
  for (const dir of (process.env.PATH || '').split(':')) {
    const bin = path.join(dir, 'claude');
    if (!fs.existsSync(bin)) continue;
    const empty = fs.mkdtempSync('/private/tmp/ovs-plan-claude-version-');
    try {
      const v = cp.execFileSync(bin, ['--version'], { env: { PATH: process.env.PATH, HOME: empty, CLAUDE_CONFIG_DIR: empty }, encoding: 'utf8', timeout: 30000 }).split(/\s+/)[0];
      if (FIXTURE_CLAUDE.includes(v)) return bin;
    } catch { return null; } finally { fs.rmSync(empty, { recursive: true, force: true }); }
  }
  return null;
}

(async () => {
  const s = new Session('standalone-plan-view'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const claude = realClaude();
  if (!claude) { check(`Claude Code ${FIXTURE_CLAUDE.join(' or ')} is on PATH`, false, 'missing fixture CLI'); }
  let api, cdp;
  try {
    if (!claude) throw new Error('no fixture Claude Code');
    const hold = path.join(s.root, 'api-hold'), codexHold = path.join(s.root, 'codex-hold');
    // The synthetic Messages API: replies in Claude Code's order, the 5th (the third list) held.
    const script = [
      { tool: { name: 'Write', input: { file_path: '${PLAN_FILE}', content: PLAN } } },
      { tool: { name: 'ExitPlanMode', input: {} } },
      { tool: { name: 'TodoWrite', input: { todos: todos(0) } } },
      { tool: { name: 'TodoWrite', input: { todos: todos(1) } } },
      { tool: { name: 'TodoWrite', input: { todos: todos(2) } } },
      { tool: { name: 'TodoWrite', input: { todos: todos(3) } } },
      { text: 'Sessions now refresh once: every tab goes through the shared coordinator, and the new test covers two tabs expiring together.' },
    ];
    api = cp.spawn(process.execPath, [path.join(repoRoot, 'fixtures/fake-anthropic/server.js'), '0'], { env: { ...process.env, FAKE_ANTHROPIC_SCRIPT: JSON.stringify(script),
      FAKE_ANTHROPIC_LOG: path.join(s.root, 'api.jsonl'), FAKE_ANTHROPIC_HOLD_STEP: '5', FAKE_ANTHROPIC_HOLD_FILE: hold }, stdio: ['ignore', 'pipe', 'ignore'] });
    const port = await new Promise((resolve, reject) => { api.stdout.once('data', d => resolve(String(d).trim().replace('listening ', ''))); api.once('exit', () => reject(new Error('the synthetic API stopped'))); });
    // The account's sign-in reads as the fixture's (no key is ever shown as an account); every
    // other call is the real CLI on the synthetic API.
    const wrapper = path.join(s.root, 'claude');
    fs.writeFileSync(wrapper, `#!/bin/sh\n[ "$1" = "auth" ] && exec "${process.execPath}" "${path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js')}" "$@"\nexec "${path.join(repoRoot, 'fixtures/fake-anthropic/claude-wrapper.sh')}" "$@"\n`, { mode: 0o755 });
    const config = path.join(s.root, 'claude-config'); fs.mkdirSync(config, { recursive: true });
    const system = path.join(s.root, 'system'); fs.mkdirSync(path.join(system, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(system, '.codex/auth.json'), '{}');
    const trace = path.join(s.root, 'codex-trace');
    const repo = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { CLAUDE_CODE_ENABLE_TASKS: '0', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', OVERSEER_CLAUDE_PATH: wrapper, FAKE_CLAUDE_BIN: claude, FAKE_CLAUDE_URL: `http://127.0.0.1:${port}`, FAKE_CLAUDE_CONFIG: config,
      OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'), FIXTURE_MODE: 'replay', FIXTURE_TRACE_FILE: trace,
      FIXTURE_REPLAY_FILE: path.join(repoRoot, 'fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-tool-live.jsonl'), FIXTURE_REPLAY_HOLD_AT: '3', FIXTURE_REPLAY_HOLD_FILE: codexHold,
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_SYSTEM_HOME: system,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FAKE_CLAUDE_BIN,FAKE_CLAUDE_URL,FAKE_CLAUDE_CONFIG,CLAUDE_CODE_ENABLE_TASKS,CLAUDE_CODE_ENABLE_TODO_TOOLS,FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_REPLAY_FILE,FIXTURE_REPLAY_HOLD_AT,FIXTURE_REPLAY_HOLD_FILE',
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const plan = id => { const ev = s.ctl('events.list', { run_id: id, after: 0, limit: 2000 }); const list = (Array.isArray(ev) ? ev : ev.events || []).filter(e => e.kind === 'plan'); return list[list.length - 1]?.payload; };
    const away = async () => { await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' }, cdp.workbench).catch(() => {}); await delay(700); };
    const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
    const both = async (label, view) => {
      await away(); await s.screenshot(`${label}-dark`);
      await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await view.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
      await away(); await s.screenshot(`${label}-light`);
      await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await view.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
    };
    const read = view => view.eval(`(() => { const p = document.querySelector('.plan-panel'); if (!p || p.hidden) return null;
      const r = p.getBoundingClientRect(), c = document.querySelector('.composer').getBoundingClientRect(), fold = p.querySelector('.plan-fold');
      return { head: fold.querySelector(':scope > summary').innerText.replace(/\\s+/g, ' ').trim(), open: fold.open, done: p.dataset.done, total: p.dataset.total,
        items: [...p.querySelectorAll('.plan-item')].map(li => li.className.replace('plan-item ', '') + ': ' + li.innerText.trim()),
        proposal: !!p.querySelector('.plan-proposal'), proposalOpen: !!p.querySelector('.plan-proposal')?.open, proposalHeading: p.querySelector('.plan-proposal-text h1')?.textContent || null,
        aboveComposer: r.bottom <= c.top + 1 && c.top - r.bottom < 48, inBottom: !!p.closest('.chat-bottom') }; })()`);

    // ---------- Claude Code in plan mode: the plan to approve, then its live todo list.
    const title = 'Refresh sessions once';
    const id = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', model: 'claude-haiku-5-5', title, prompt: 'Expired sessions refresh in every tab at once. Make them refresh once and share the result, and add a test.', workspace_mode: 'worktree', permission_mode: 'plan' }).run.id;
    const asked = await until(() => (s.ctl('run.requests', { run_id: id }).requests || []).find(r => r.lifecycle === 'pending'), Boolean, 60000, 200);
    const proposed = await until(() => plan(id), p => p && p.proposal, 30000, 200);
    check('the plan it asks to approve is its plan, as Claude Code wrote it to its plan file', proposed.proposal === PLAN && proposed.items.length === 0 && asked.preview?.kind === 'plan', { proposal: proposed.proposal, preview: asked.preview?.kind });
    s.ctl('run.request.answer', { run_id: id, request_key: asked.key, revision: asked.revision, answer: { kind: 'tool', allow: true } });
    const live = await until(() => plan(id), p => p && p.done === 1 && p.items.length === 3, 60000, 200);
    check('the daemon keeps the whole list from TodoWrite: 1 of 3 done, step 2 in progress in its own words', live.total === 3 && live.items[1].status === 'in_progress' && live.current === 'Routing every tab through it' && live.source === 'claude:TodoWrite', live);
    const launched = s.ctl('state').runs.find(r => r.id === id);
    check('a current model got TodoWrite through the opt-in (Claude Code ran every list call)', fs.readFileSync(path.join(s.root, 'api.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      .flatMap(r => (r.body.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : [])).filter(b => b.type === 'tool_result' && /^Todos have been modified successfully/.test(typeof b.content === 'string' ? b.content : '')).length >= 2, { model: launched?.model });

    await s.selectRun(id);
    const chat = await s.agentView(id, { view: 'chat' });
    await chat.waitFor(`document.querySelector('.plan-panel')?.dataset.done === '1'`, 30000);
    const shown = await read(chat);
    check('the chat shows the live checklist just above the composer, open, the step in progress in its own words', shown && shown.open && shown.aboveComposer && shown.inBottom && /Plan 1 of 3/.test(shown.head)
      && shown.items[0].startsWith('completed') && shown.items[1] === 'in_progress: Routing every tab through it' && shown.items[2].startsWith('pending') && shown.proposal && !shown.proposalOpen, shown);
    await both('plan-live', chat);
    // Overseer reads the same plan (its digest of the agent).
    const digest = s.ctl('agent.digest', { run_id: id });
    const text = typeof digest === 'string' ? digest : digest.text || JSON.stringify(digest);
    check("Overseer's digest of the agent carries its plan and its proposal", /plan \(the agent's own[^)]*\): 1 of 3 done · now: Routing every tab through it/.test(text) && /proposed plan \(the agent's own words\): # Refresh sessions once/.test(text), text.split('\n').filter(l => /plan/.test(l)));

    // The plan it proposed, under the checklist, opened by the owner.
    await chat.eval(`document.querySelector('.plan-proposal > summary').click()`);
    await chat.waitFor(`!!document.querySelector('.plan-proposal')?.open`, 5000);
    const opened = await read(chat);
    check('the plan it proposed opens under the checklist as Markdown', opened.proposalOpen && opened.proposalHeading === 'Refresh sessions once', opened);
    await both('plan-proposal-open', chat);
    await chat.eval(`document.querySelector('.plan-proposal > summary').click()`);

    // ---------- It finishes: the same panel, folded to one line.
    fs.writeFileSync(hold, 'go');
    await until(() => s.ctl('state').runs.find(r => r.id === id)?.status, st => st === 'completed', 60000, 250);
    await chat.waitFor(`document.querySelector('.plan-panel')?.dataset.done === '3'`, 30000);
    const after = await read(chat);
    check('finished, the plan folds to one line: Plan done, 3 of 3', after && !after.open && /Plan done 3 of 3/.test(after.head), after);
    check('one plan panel, updated in place (never a new card per update)', (await chat.eval(`document.querySelectorAll('.plan-panel').length`)) === 1);
    await both('plan-done', chat);

    // ---------- Codex: the recorded plan events.
    const cid = s.ctl('task.create', { repo, harness: 'codex', profile_id: 'system-codex', title: 'Three files', prompt: 'Create one.txt, two.txt and three.txt, keeping a plan.', workspace_mode: 'worktree' }).run.id;
    const codexLive = await until(() => plan(cid), p => p && p.done === 1, 60000, 200);
    check("Codex's turn/plan/updated is the same live checklist: 1 of 3, step 2 in progress", codexLive.total === 3 && codexLive.current === 'Create two.txt containing two' && codexLive.source === 'codex:turn/plan/updated', codexLive);
    const traced = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter(l => l.startsWith('thread_config:')).map(l => JSON.parse(l.slice('thread_config:'.length))) : [];
    check('The plan panel leaves Codex tool preferences alone', !traced.some(c => 'tools.update_plan.enabled' in c), traced);
    await s.selectRun(cid);
    const codexChat = await s.agentView(cid, { view: 'chat' });
    await codexChat.waitFor(`document.querySelector('.plan-panel')?.dataset.done === '1'`, 30000);
    const codexShown = await read(codexChat);
    check('the Codex agent\'s chat shows it just above the composer', codexShown && codexShown.open && codexShown.aboveComposer && codexShown.items[1] === 'in_progress: Create two.txt containing two', codexShown);
    await both('codex-plan-live', codexChat);
    fs.writeFileSync(codexHold, 'go');
    await until(() => s.ctl('state').runs.find(r => r.id === cid)?.status, st => st === 'completed', 60000, 250);
    await codexChat.waitFor(`document.querySelector('.plan-panel')?.dataset.done === '3'`, 30000);
    check('the Codex plan ends folded: Plan done, 3 of 3', /Plan done 3 of 3/.test((await read(codexChat))?.head || ''));
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    try { api?.kill(); } catch {}
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? `standalone-plan-view FAIL: ${failed.map(c => c.name).join('; ')}` : `standalone-plan-view: ${result.checks.length} checks PASS`);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
