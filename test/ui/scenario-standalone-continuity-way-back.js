// Continuity's way back, in the packaged standalone app (AC-93, AC-295, AC-318). SYNTHETIC Codex,
// Claude Code, OpenCode and Ollama (fixtures/fake-harness): no login, harness or model runs, zero
// paid turns. Three cases, each in the agent's own thread:
//   (limit)   ChatGPT A answers with a usage limit that resets in 5 seconds: the agent switches to
//             ChatGPT B in the same thread (the Continuity switch card "Switched this agent to …")
//             and stays there: nothing jumps back between cloud accounts, before or after A's reset;
//   (network) the connection is lost, the agent continues on a local model, and once the
//             connection and B have held for 20 seconds Overseer switches it to Codex by itself;
//   (reset)   A and B both at their limits and local fallback on: the agent continues on a local
//             model; once the limits have reset and B has held for 20 seconds, the same.
// Each move to and from the local model looks exactly like an account switch:
// one agent in the Hierarchy (no "Earlier:" rows) and one chat with the whole history, with only
// the Continuity card "Switched this agent to …" (never "back", no buttons) between the runs; no
// "This agent continues the work of another", "Continued from …" or handoff prompt.
// The 20 seconds are counted on the daemon's simulated clock (a fixture network), moved at once.
// Pictures of the threads in Overseer Dark and Overseer Light. Hidden fixture windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process'), net = require('net');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

const ONLINE = { system: 'connected', baseline: { by_name: true, by_ip: true }, providers: { openai: true, anthropic: true } };
const OFFLINE = { system: 'none' };
const freePort = () => new Promise(resolve => { const srv = net.createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); }); });
const writeWhole = (file, text) => { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };

(async () => {
  const s = new Session('standalone-continuity-way-back'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const netFile = path.join(s.root, 'net.json'), memFile = path.join(s.root, 'memory.json'), control = path.join(s.root, 'harness.json'), harnessLog = path.join(s.root, 'harness.log');
  const G = 2 ** 30;
  writeWhole(netFile, JSON.stringify(ONLINE));
  writeWhole(memFile, JSON.stringify({ total: 128 * G, available: 115 * G, pressure: 'normal' }));
  writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok' }));
  const sys = path.join(s.root, 'system-home'); fs.mkdirSync(path.join(sys, '.codex'), { recursive: true });
  const port = await freePort();
  const ollama = cp.spawn(fx('ollama-fixture.js'), ['serve'], { env: { ...process.env, OLLAMA_HOST: `127.0.0.1:${port}`, OLLAMA_FIXTURE_MODELS: path.join(repoRoot, 'fixtures/continuity/ui-models.json'), OLLAMA_FIXTURE_LOAD_MS: '200' }, stdio: 'ignore' });
  const env = {
    OVERSEER_CODEX_PATH: fx('continuity-harness.js'), OVERSEER_CLAUDE_PATH: fx('continuity-harness.js'), OVERSEER_OPENCODE_PATH: fx('opencode-serve-fixture.js'), OVERSEER_GEMINI_PATH: '/nonexistent/gemini',
    OVERSEER_OLLAMA_URL: `http://127.0.0.1:${port}`, OVERSEER_OLLAMA_CANDIDATES: fx('ollama-fixture.js'),
    OVERSEER_TEST_NET: netFile, OVERSEER_TEST_MEMORY: memFile, OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1',
    OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CONTINUITY_FIXTURE,CONTINUITY_LOG', CONTINUITY_FIXTURE: control, CONTINUITY_LOG: harnessLog,
    OVERSEER_CONTINUITY_PROBES: 'on', OVERSEER_TEST_CONTINUITY_TICK_MS: '400', OVERSEER_TEST_PROBE_MS: '400', OVERSEER_TEST_PROBE_IDLE_MS: '400',
    OVERSEER_TEST_RETRY_BASE_MS: '400', OVERSEER_TEST_RETRY_CAP_MS: '1600', OVERSEER_TEST_STALL_MS: '60000',
  };
  const runOf = id => s.ctl('state').runs.find(r => r.id === id);
  const events = (run, kind) => s.ctl('events.list', { run_id: run, limit: 5000 }).events.filter(e => e.kind === kind);
  const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
  // The last switch card: Continuity's mark and name, its line and its buttons (none).
  const backCard = `(() => { const c = [...document.querySelectorAll('#conv .switch-card')].pop(); if (!c || !c.offsetParent || c.dataset.reason !== 'back') return null;
    return { continuity: c.querySelector('.switch-title')?.textContent || null, mark: !!c.querySelector('.cont-mark'), style: c.classList.contains('account-switch'),
      line: c.querySelector('.switch-line')?.textContent.replace(/\\s+/g, ' ').trim() || null, buttons: c.querySelectorAll('button').length }; })()`;
  const anyOld = `[...document.querySelectorAll('#conv')].some(c => /Back online|Switch back|Stay here|Switched this agent back/.test(c.textContent))`;
  // What only a handoff showed: the chat of a move to or from a local model has none of it.
  const handoffWords = `(() => { const t = document.getElementById('conv')?.textContent || ''; return ['continues the work of another', 'Continued from', 'What the agent was told', 'Transitioning to', 'Open the first agent'].filter(w => t.includes(w)); })()`;
  const cardLines = `[...document.querySelectorAll('#conv .switch-card .switch-line')].map(n => n.textContent.replace(/\\s+/g, ' ').trim())`;
  const userBubbles = `[...document.querySelectorAll('#conv .msg.user')].map(n => n.textContent.trim())`;
  const switchCards = `[...document.querySelectorAll('#conv .sys.account-switch.switch-card')].map(c => (c.title || '').split('\\n')[0])`;
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'way-back'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const h = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await h.waitFor('window.__overseer.state().loaded === true', 30000);
    s.ctl('settings.set', { values: { enabled: true } });
    s.ctl('account.set_enabled', { id: 'system-codex', enabled: false });
    // Two groups, so lines name the group; both accounts sit with the local models, which take over only in the agent's own group (AC-325).
    s.ctl('account_group.add', { name: 'Work' });
    const make = name => { const a = s.ctl('account.create', { provider: 'openai', name, group_id: 'personal' }).account; const home = path.join(a.home, 'codex'); fs.mkdirSync(home, { recursive: true }); return { ...a, folder: home }; };
    const A = make('ChatGPT A'), B = make('ChatGPT B');
    // Only A answers with its usage limit (it resets 5 seconds later); everything else works.
    const limited = () => { const homes = {}; for (const p of [A.folder, fs.realpathSync(A.folder)]) homes[p] = 'quota-reset'; writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok', homes })); };
    const chatOf = async run => { await s.selectRun(run); return s.agentView(run, { view: 'chat', ms: 45000 }); };
    const pointerAway = async () => {
      const at = await cdp.evalWorkbench(`(() => { const e = document.querySelector('.part.editor') || document.body; const r = e.getBoundingClientRect(); return { x: Math.round(r.left + r.width * 0.6), y: Math.round(r.top + r.height * 0.2) }; })()`);
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none' }, cdp.workbench);
      await delay(300);
    };
    const pictures = async (label, chat, at) => {
      await chat.eval(`document.querySelector('${at}')?.scrollIntoView({ block: 'center' })`);
      await pointerAway();
      await s.screenshot(`${label}-dark`);
      await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await chat.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
      await cdp.renderedInput();
      await pointerAway();
      await s.screenshot(`${label}-light`);
      await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
      await chat.waitFor(`!${bright}`, 20000, 'the chat drawn in Overseer Dark');
      await cdp.renderedInput();
    };
    // A task on A whose turn ends on its limit; Continuity switches it to B in the same thread.
    const switched = async title => {
      limited();
      const t = s.ctl('task.create', { repo, harness: 'codex', profile_id: A.id, prompt: `write ${title.replace(/\W+/g, '-')}.txt continued; say done`, title, workspace_mode: 'current' });
      const went = await until(() => runOf(t.run.id), r => r && r.profile_id === B.id && r.status === 'completed', 60000, 200).catch(() => null);
      const sw = events(t.run.id, 'account_switch').find(e => e.payload.reason === 'limit');
      return { run: t.run.id, task: t.task.id, went, switched: !!sw };
    };

    // ---------- (limit) the switch for the limit, and no way back, even after A's reset time.
    const t = await switched('Limit switch');
    const sameThread = s.ctl('state').runs.filter(r => r.task_id === t.task).length === 1;
    check('(limit) at A\'s usage limit the agent switches to ChatGPT B in the same thread', !!t.went && sameThread, { went: t.went && t.went.profile_id, sameThread });
    let chat = await chatOf(t.run);
    const resets = (events(t.run, 'error').find(e => Number.isFinite(e.payload.resets_at_ms)) || {}).payload?.resets_at_ms;
    const until4 = (resets || Date.now()) + 4000;
    while (Date.now() < until4) await delay(250);
    const cards = await chat.eval(switchCards);
    const said = await chat.eval(`[...document.querySelectorAll('#conv .switch-card .switch-line')].map(n => n.textContent.trim())`);
    const notes = await chat.eval(`[...document.querySelectorAll('#conv .cont-note')].map(n => n.textContent)`);
    let card = await chat.eval(backCard);
    check('(limit) after A\'s reset time the thread shows only "Switched this agent to … ChatGPT B": no way-back card, nothing back online',
      Number.isFinite(resets) && card === null && cards.length === 1 && said.length === 1 && /^Switched this agent to\s*.*ChatGPT B/.test(said[0])
        && !notes.some(n => /Back online|limit has reset/.test(n)) && runOf(t.run).profile_id === B.id,
      { resets, card, cards, said, notes });
    await pictures('limit-switch', chat, '#conv .sys.account-switch.switch-card');

    // Overseer switches a local run back once its way back has held for 20 simulated seconds.
    const switchBack = async local => {
      await until(() => s.ctl('continuity.test_clock', { advance_ms: 0 }).held[local] !== undefined, Boolean, 60000, 300);
      s.ctl('continuity.test_clock', { advance_ms: 20000 });
      const back = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === local && h.reason === 'back_online')?.successor, Boolean, 60000, 300).catch(() => null);
      if (back) await until(() => runOf(back), r => r && !['queued', 'starting', 'running'].includes(r.status), 120000, 300).catch(() => null);
      return back;
    };
    const showsBack = async (label, back, { prompt, title }) => {
      const chat = await chatOf(back);
      const c = await until(() => chat.eval(backCard), x => !!x, 30000, 200).catch(() => null);
      const old = await chat.eval(anyOld);
      const words = await chat.eval(handoffWords), lines = await chat.eval(cardLines), bubbles = await chat.eval(userBubbles);
      // The way back goes to the cloud account the agent left for the local model (handoff.rs
      // way_back_target: its original account first, when it is ready). In (reset) both accounts are
      // at their limits, and how many times the agent went between them before the local model
      // depends on when each 5-second reset falls, so that account is read from the thread: the
      // switch before the one to Local models.
      const toLocal = lines.map(l => /Local models/.test(l)).lastIndexOf(true);
      const left = toLocal > 0 ? (/ChatGPT A$/.test(lines[toLocal - 1]) ? { ...A, name: 'ChatGPT A' } : /ChatGPT B$/.test(lines[toLocal - 1]) ? { ...B, name: 'ChatGPT B' } : null) : { ...B, name: 'ChatGPT B' };
      const leftLine = left && new RegExp(`^Switched this agent to\\s*Personal · ${left.name}$`);
      check(`(${label}) Overseer switched the agent to Codex on the account it left: the Continuity card "Switched this agent to Personal · ${left ? left.name : '?'}", the account-switch card, no buttons`,
        !!c && !!left && c.style && c.mark && c.continuity === 'Continuity' && leftLine.test(c.line || '') && c.buttons === 0 && !old && runOf(back).profile_id === left.id && runOf(back).harness === 'codex-app',
        { card: c, old, left: left && left.name, run: runOf(back) && { harness: runOf(back).harness, profile: runOf(back).profile_id } });
      // One thread like an account switch: the whole history, only the cards between the runs.
      check(`(${label}) the chat is one thread: the owner's message, the switch to the local model and the switch to Codex, no "continues the work of another" and no "Continued from"`,
        words.length === 0 && bubbles.length >= 1 && bubbles.every(b => b.includes(prompt)) && toLocal >= 0 && !!leftLine && leftLine.test(lines[lines.length - 1] || ''),
        { words, lines, bubbles });
      // The side bar's Hierarchy: one agent, no "Earlier:" rows under the task.
      const rows = await s.agentRows();
      const row = rows.filter(r => r.label === title).pop();
      check(`(${label}) the Hierarchy shows the task as one agent: no "Earlier:" rows`, !!row && !rows.some(r => /^Earlier:/.test(r.label || '')) && row.expanded !== 'true',
        { rows: rows.map(r => [r.label, r.level, r.expanded]) });
      // The Audit still lists each run (it is truthful): the task has three.
      check(`(${label}) the daemon kept each run for the Audit`, s.ctl('state').runs.filter(r => r.task_id === runOf(back).task_id).length === 3);
      await pictures(`back-after-${label}`, chat, '#conv .switch-card[data-reason="back"]');
    };

    // ---------- (network) the connection is lost: local, then back by itself.
    writeWhole(control, JSON.stringify({ codex: 'network', claude: 'ok' }));
    writeWhole(netFile, JSON.stringify(OFFLINE));
    await until(() => s.ctl('continuity.status').connection, c => c && c.state === 'offline', 30000, 300);
    const moved = s.ctl('task.create', { repo, harness: 'codex', profile_id: B.id, title: 'Connection lost', prompt: 'write net.txt done by the local model; say done', workspace_mode: 'current' });
    const successor = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === moved.run.id)?.successor, Boolean, 120000, 300).catch(() => null);
    check('(network) offline, the agent continues on a local model', !!successor && runOf(successor).harness === 'opencode-serve', { successor });
    if (successor) {
      await until(() => runOf(successor), r => r && !['queued', 'starting', 'running'].includes(r.status), 120000, 300).catch(() => null);
      writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok' }));
      writeWhole(netFile, JSON.stringify(ONLINE));
      const back = await switchBack(successor);
      check('(network) 20 seconds after the connection is back, Overseer switches the agent to Codex once', !!back && s.ctl('continuity.handoffs').handoffs.filter(h => h.predecessor === successor).length === 1, { back });
      if (back) await showsBack('connection', back, { prompt: 'write net.txt done by the local model', title: 'Connection lost' });
    }

    // ---------- (reset) every allowed account at its limit, local on: local, then back after the reset.
    s.ctl('settings.set', { values: { localFallbackEnabled: true } });
    // Claude Code comes next in the order (AC-315): off, so a local model is all that is left.
    s.ctl('account.set_enabled', { id: 'system-claude', enabled: false });
    { const homes = {}; for (const a of [A, B]) for (const p of [a.folder, fs.realpathSync(a.folder)]) homes[p] = 'quota-reset'; writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok', homes, reset_seconds: 5 })); }
    const both = s.ctl('task.create', { repo, harness: 'codex', profile_id: A.id, title: 'Limits reached', prompt: 'write limits.txt done by the local model; say done', workspace_mode: 'current' });
    const local = await until(() => s.ctl('continuity.handoffs').handoffs.find(h => h.predecessor === both.run.id)?.successor, Boolean, 120000, 300).catch(() => null);
    const gone = local && s.ctl('continuity.handoffs').handoffs.find(h => h.successor === local);
    check('(reset) with A and B at their limits and local fallback on, the agent continues on a local model', !!local && runOf(local).harness === 'opencode-serve' && /^quota_exhausted:/.test(gone.reason), { local, reason: gone && gone.reason });
    if (local) {
      await until(() => runOf(local), r => r && !['queued', 'starting', 'running'].includes(r.status), 120000, 300).catch(() => null);
      const resets = Math.max(...events(both.run.id, 'error').map(e => e.payload.resets_at_ms).filter(Number.isFinite));
      while (Date.now() < resets + 500) await delay(250);
      writeWhole(control, JSON.stringify({ codex: 'ok', claude: 'ok' }));
      const back = await switchBack(local);
      check('(reset) 20 seconds after the limits reset, Overseer switches the agent to Codex once', !!back && s.ctl('continuity.handoffs').handoffs.filter(h => h.predecessor === local).length === 1, { back, resets });
      if (back) await showsBack('limit-reset', back, { prompt: 'write limits.txt done by the local model', title: 'Limits reached' });
    }
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    for (const r of (() => { try { return s.ctl('state').runs; } catch { return []; } })()) if (['queued', 'starting', 'running', 'waiting_for_connection', 'waiting_for_user'].includes(r.status)) { try { s.ctl('run.interrupt', { run_id: r.id }); } catch {} }
    await s.quit().catch(() => {}); s.stopDaemon();
    ollama.kill();
    const failed = result.error || result.checks.some(c => !c.ok) || !result.checks.length;
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
