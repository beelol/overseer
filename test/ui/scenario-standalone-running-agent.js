// User stories "Use the agent like its own terminal app" (Codex) and "Write to an agent while it works"
// (Claude Code and Codex), with the keyboard in the standalone app. SYNTHETIC fixtures only
// (claude-fixture.js, codex-app-fixture.js), zero paid turns, hidden fixture windows only.
// 1. Codex: "/", a model and effort, a pasted image and "@READ" reach its turn; Up recalls; context meter.
// 2. While a turn runs: Enter steers (or queues, saying why, where the tool can't take it),
//    Ctrl+Enter queues until the turn ends, ⌥Enter stops the turn and sends.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nGO4IydHU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAJI2YD1ZaHIvAAAAAElFTkSuQmCC';
const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user'];
const SLASH_NOTE = 'Codex runs its / commands only in its own terminal. This message goes to Codex as written.';

(async () => {
  const s = new Session('standalone-running-agent'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  // Claude Code: its mode and version per agent; a steering turn works until <mode>.release exists.
  const claudeMode = path.join(s.root, 'claude-mode'), claudeVersion = path.join(s.root, 'claude-version');
  const claudeRelease = claudeMode + '.release', claudeTrace = path.join(s.root, 'claude-steer.jsonl');
  // Codex: one app server for the account, its mode read at each message; a turn works until the release exists.
  const codexMode = path.join(s.root, 'codex-mode'), codexRelease = path.join(s.root, 'codex-release'), codexTrace = path.join(s.root, 'codex-trace.txt');
  const sys = path.join(s.root, 'system-home'), catalogs = path.join(s.root, 'model-catalogs'), next = path.join(s.root, 'next-login');
  fs.writeFileSync(claudeMode, 'steer'); fs.writeFileSync(claudeVersion, '2.1.311');
  fs.writeFileSync(codexMode, 'metadata-models');
  // A synthetic Codex sign-in for this Mac, and its account's model/list rows as the pinned app server writes them.
  fs.mkdirSync(sys, { recursive: true }); fs.mkdirSync(catalogs, { recursive: true }); fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(fx('account-cli.js'), ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const level = e => ({ reasoningEffort: e, description: e });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map(level);
  fs.writeFileSync(path.join(catalogs, 'system-home'), JSON.stringify([
    { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', upgrade: null, displayName: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', hidden: false, isDefault: true,
      defaultReasoningEffort: 'low', supportedReasoningEfforts: [...levels, level('ultra')], inputModalities: ['text', 'image'] },
    { id: 'gpt-6-luna', model: 'gpt-6-luna', upgrade: null, displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', hidden: false, isDefault: false,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: levels, inputModalities: ['text', 'image'] }]));
  const rm = file => fs.rmSync(file, { force: true });
  const lines = file => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const claudeAt = at => lines(claudeTrace).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(e => e.at === at);
  const codexInputs = () => lines(codexTrace).filter(l => l.startsWith('steer_input:')).map(l => JSON.parse(l.slice('steer_input:'.length)));
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_CODEX_PATH: fx('codex-app-fixture.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: claudeMode, CLAUDE_FIXTURE_VERSION_FILE: claudeVersion, FIXTURE_STEER_TRACE: claudeTrace,
      CODEX_FIXTURE_MODE_FILE: codexMode, FIXTURE_MODEL_CATALOGS_DIR: catalogs, FIXTURE_STEER_RELEASE: codexRelease, FIXTURE_TRACE_FILE: codexTrace, FIXTURE_TOKEN_USAGE_REPEAT: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION_FILE,FIXTURE_STEER_TRACE,CODEX_FIXTURE_MODE_FILE,FIXTURE_MODEL_CATALOGS_DIR,FIXTURE_STEER_RELEASE,FIXTURE_TRACE_FILE,FIXTURE_TOKEN_USAGE_REPEAT,OVERSEER_TEST_SYSTEM_HOME',
      OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1' });
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;
    const turns = id => s.ctl('run.turns', { run_id: id }) || [];
    const said = id => s.ctl('events.list', { run_id: id, limit: 5000 }).events.filter(e => e.kind === 'output').map(e => e.payload.text || '');
    const idle = id => until(() => status(id), st => st && !ACTIVE.includes(st), 60000, 200);
    // The daemon has read the turn's start (the fixtures say "working on: <prompt>" once it began).
    const working = (id, prompt) => until(() => said(id).some(t => t.startsWith('working on: ') && t.endsWith(prompt)), Boolean, 30000, 200);
    const turnOf = (id, prompt) => until(() => turns(id).find(t => t.prompt === prompt && t.status !== 'running'), Boolean, 40000, 250);

    // The account's model list is read while no agent of it works: Codex answers model/list, then runs turns.
    await cdp.command('Overseer: Refresh Account Status');
    const listed = await until(() => lines(codexTrace).includes('model_read'), Boolean, 45000, 250);
    s.note('Codex model/list read', { listed });
    await delay(1500);
    fs.writeFileSync(codexMode, 'steer');
    fs.writeFileSync(codexRelease, 'go');

    /** Clicks into the reply box until it has the focus. */
    const focusBox = async view => {
      for (let i = 0; i < 3; i++) {
        const at = await s.webviewPoint(view, '#prompt'); await cdp.click(at.x, at.y);
        if (await view.waitFor(`document.activeElement?.id === 'prompt'`, 2000).then(() => true, () => false)) return;
      }
      throw new Error('the reply box never took the focus');
    };
    /** Types into the reply box and presses Enter with the given modifiers. */
    const write = async (view, text, keys) => {
      await focusBox(view); await cdp.type(text);
      await view.eval(`document.getElementById('prompt').dispatchEvent(new Event('input'))`);
      await cdp.key('Enter', keys || {});
    };
    const openChat = async (run, ready) => {
      await s.selectRun(run);
      const view = await s.agentView(run, { view: 'chat' });
      await view.waitFor(ready || `!!document.getElementById('prompt')`, 20000);
      return view;
    };
    const placeholder = view => view.eval(`document.getElementById('prompt').placeholder`);
    const queuedBox = view => view.eval(`(() => { const q = document.getElementById('queued'); return q && { hidden: q.hidden, text: q.textContent, why: [...q.querySelectorAll('.queued-row[data-why]')].map(r => r.dataset.why) }; })()`);
    const steeredShown = (view, text) => view.waitFor(`[...document.querySelectorAll('.msg.user.steered .text')].some(e => e.textContent === ${JSON.stringify(text)})`, 15000).then(() => true, () => false);
    const fallbackShown = view => view.waitFor(`(() => { const e = document.querySelector('[data-steer-fallback]'); return e ? e.textContent : null; })()`, 15000).catch(() => null);

    // ---------- 1. Codex's reply box, as Codex's own terminal app.
    const cx = s.ctl('task.create', { repo, harness: 'codex-app', profile_id: 'system-codex', title: 'Codex parser', prompt: 'Read the parser', workspace_mode: 'worktree' }).run.id;
    await idle(cx);
    const cxView = await openChat(cx);
    const meter = await cxView.waitFor(`(() => { const m = document.querySelector('.context-meter'); return m && !m.hidden ? { label: m.textContent, tip: m.title } : null; })()`, 20000).catch(() => null);
    check("the Codex agent's chat shows how full its context is, from Codex's own numbers", meter && /^\d+% context$/.test(meter.label) && /14k of 258k tokens/.test(meter.tip), meter);

    // "/": Codex runs its commands only in its own terminal; the message reaches Codex as typed.
    await focusBox(cxView); await cdp.type('/'); await delay(300);
    const slash = await cxView.eval(`(() => { const p = document.getElementById('agent-chat-slash-menu'); return { open: !!p && !p.hidden, items: p ? p.querySelectorAll('.slash-item').length : 0, note: p?.querySelector('.slash-note')?.textContent || '' }; })()`);
    await s.screenshot('codex-slash-note');
    check('"/" in a Codex agent\'s reply box says Codex runs its / commands only in its own terminal, with no commands offered', slash.open && slash.items === 0 && slash.note === SLASH_NOTE, slash);
    const before = codexInputs().length;
    await cdp.type('review the parser'); await cdp.key('Enter');
    const slashTurn = (await until(codexInputs, l => l.length > before, 20000, 200)).slice(before)[0];
    const slashText = slashTurn?.input?.find(i => i.type === 'text')?.text || '';
    check('the "/" message reaches Codex exactly as typed', slashText.split('\n\n').pop() === '/review the parser', { text: slashText });
    await idle(cx);

    // A pasted image, "@READ" picked as README.md, a model and an effort for this message.
    await cxView.eval(`(() => { const b = Uint8Array.from(atob(${JSON.stringify(RED_PNG)}), c => c.charCodeAt(0)); const f = new File([b], 'red.png', { type: 'image/png' });
      const dt = new DataTransfer(); dt.items.add(f); document.getElementById('prompt').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
    const pasted = await cxView.waitFor(`!!document.querySelector('.composer-tray .attach-chip img')`, 5000).then(() => true, () => false);
    await focusBox(cxView); await cdp.type('Compare the image with @READ');
    await cxView.eval(`document.getElementById('prompt').dispatchEvent(new Event('input'))`);
    const popup = await cxView.waitFor(`!document.querySelector('.mention-pop').hidden && [...document.querySelectorAll('.mention-item')].some(i => i.title === 'README.md')`, 10000).then(() => true, () => false);
    await cdp.key('Enter'); await delay(200);
    const typed = await cxView.eval(`document.getElementById('prompt').value`);
    const tune = `[...document.querySelectorAll('.composer-tools [data-action="tune"]')].find(b => b.offsetParent)`;
    const menuLabels = () => cxView.eval(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map(e => e.textContent)`);
    let offered = [];
    // The account's list reaches the chat through the app's model discovery: open the menu until it has it.
    for (let i = 0; i < 40 && !offered.includes('GPT-6-Luna'); i++) {
      await cxView.eval(`(() => { window.OverseerUI.closeMenu(); ${tune}.click(); })()`); await delay(250);
      offered = await menuLabels();
      if (!offered.includes('GPT-6-Luna')) await delay(500);
    }
    await s.screenshot('codex-model-menu');
    const pick = async label => {
      if (!(await cxView.eval(`!!document.querySelector('.menu')`))) { await cxView.eval(`${tune}.click()`); await delay(250); }
      await cxView.eval(`[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)})?.click()`); await delay(250);
    };
    await pick('GPT-6-Luna');
    await cxView.eval(`window.OverseerUI.closeMenu()`); await pick('high');
    const tray = await cxView.eval(`document.querySelector('.composer-tray').textContent`);
    check("a Codex agent's options menu lists its account's models and the chosen model's efforts", offered.includes('GPT-6-Luna') && offered.includes('high') && /GPT-6-Luna/.test(tray) && /high effort/.test(tray), { offered, tray });
    await s.screenshot('codex-composer-tools');
    const sent = codexInputs().length;
    await focusBox(cxView); await cdp.key('Enter');
    const turn = (await until(codexInputs, l => l.length > sent, 20000, 200)).slice(sent)[0];
    const text = turn?.input?.find(i => i.type === 'text')?.text || '';
    const images = (turn?.input || []).filter(i => i.type === 'localImage');
    check('the model and effort picked for this message reach Codex on its turn', turn?.model === 'gpt-6-luna' && turn?.effort === 'high', { model: turn?.model, effort: turn?.effort });
    check('a pasted image reaches Codex (a PNG file on its turn)', pasted && images.length === 1 && images[0].png === true && images[0].bytes > 0, images);
    check('"@READ" picks README.md from the list, and the file is named to Codex', popup && /@README\.md/.test(typed) && /@README\.md/.test(text) && /Files mentioned.*`README\.md`/.test(text), { typed, text });
    await idle(cx);
    // Up in the empty box brings back that message.
    await focusBox(cxView);
    const empty = await cxView.eval(`document.getElementById('prompt').value`);
    await cdp.key('ArrowUp');
    const recalled = await cxView.eval(`document.getElementById('prompt').value`);
    check('Up in the empty Codex reply box brings back the last message', empty === '' && recalled.startsWith('Compare the image with @README.md'), { empty, recalled });
    await cdp.key('ArrowDown');

    // ---------- 2. Writing to an agent while it works, with the keyboard.
    /**
     * Enter steers, Ctrl+Enter queues, ⌥Enter stops and sends, on one agent of `h`:
     * { label, run, view, hold(), release(), took(text): the fixture took it mid-turn }.
     */
    const whileItWorks = async h => {
      const { label, run, view } = h;
      h.hold();
      await write(view, 'Refactor the parser');
      await working(run, 'Refactor the parser');
      const words = await placeholder(view);
      check(`${label}: while it works, the reply box says Enter steers it`, /Steer it now/.test(words), words);
      const n = turns(run).length;
      // Enter: into the running turn.
      await write(view, 'check the tests too');
      const took = await until(() => h.took('check the tests too'), Boolean, 20000, 200);
      const shown = await steeredShown(view, 'check the tests too');
      check(`${label}: Enter sends the message into the running turn: the tool takes it mid-turn and the chat shows it`,
        took && shown && status(run) === 'running' && turns(run).length === n && said(run).includes('steered: check the tests too'), { took, shown, status: status(run), turns: turns(run).length });
      // Ctrl+Enter: queued for when the turn ends.
      await write(view, 'then update the docs', { ctrl: true });
      const queued = await view.waitFor(`(() => { const q = document.getElementById('queued'); return q && !q.hidden && q.textContent.includes('then update the docs') ? q.textContent : null; })()`, 10000).catch(() => null);
      const waiting = (s.ctl('run.queued', { run_id: run }).queued || []).map(m => m.text);
      await s.screenshot(`${h.key}-queued`);
      check(`${label}: Ctrl+Enter queues the message, shown as Queued, without giving it to the running turn`,
        /Queued/.test(queued || '') && waiting.includes('then update the docs') && !h.took('then update the docs') && status(run) === 'running', { queued, waiting });
      h.release();
      const delivered = await turnOf(run, 'then update the docs');
      await idle(run);
      await view.waitFor(`document.getElementById('queued').hidden`, 10000).catch(() => {});
      const after = await queuedBox(view);
      check(`${label}: the queued message is sent when the turn ends`, delivered && delivered.status === 'completed' && after?.hidden, { delivered, after, turns: turns(run).map(t => [t.n, t.prompt, t.status]) });
      // ⌥Enter: stop the turn and send at once.
      h.hold();
      await write(view, 'Now the lexer');
      await working(run, 'Now the lexer');
      await write(view, 'stop and fix the build', { alt: true });
      await working(run, 'stop and fix the build');
      h.release();
      await idle(run);
      const all = turns(run), at = all.findIndex(t => t.prompt === 'Now the lexer');
      check(`${label}: ⌥Enter stops the turn and sends the message at once`, at >= 0 && all[at].status === 'interrupted' && all[at + 1]?.prompt === 'stop and fix the build',
        all.map(t => [t.n, t.prompt, t.status]));
    };

    // Codex (turn/steer into its active turn).
    await whileItWorks({ key: 'codex', label: 'Codex', run: cx, view: cxView, hold: () => rm(codexRelease), release: () => fs.writeFileSync(codexRelease, 'go'),
      took: text => lines(codexTrace).includes('steered:' + text) });
    // Codex that turns turn/steer down: the message waits for the turn's end, and the chat says why.
    fs.writeFileSync(codexMode, 'steer-unsupported'); rm(codexRelease);
    await write(cxView, 'Tidy the imports');
    await working(cx, 'Tidy the imports');
    await write(cxView, 'not lost');
    const refused = await until(() => lines(codexTrace).includes('steer_refused:not lost'), Boolean, 20000, 200);
    const cxWhy = await cxView.waitFor(`(() => { const r = document.querySelector('#queued .queued-row[data-why]'); return r ? r.dataset.why : null; })()`, 15000).catch(() => null);
    const cxSaid = await fallbackShown(cxView);
    await s.screenshot('codex-steer-refused');
    check('Codex: a message Codex does not take mid-turn is queued, and the chat says why',
      refused && /Codex did not take it mid-turn/.test(cxWhy || '') && /Will be sent after this turn \(Codex did not take it mid-turn/.test(cxSaid || ''), { refused, why: cxWhy, said: cxSaid });
    fs.writeFileSync(codexRelease, 'go');
    const notLost = await turnOf(cx, 'not lost');
    check('Codex: that message is sent when the turn ends', notLost && notLost.status === 'completed', turns(cx).map(t => [t.n, t.prompt, t.status]));
    await idle(cx);
    fs.writeFileSync(codexMode, 'steer');

    // Claude Code 2.1.311 (a stream-json message folded into the running turn).
    fs.writeFileSync(claudeRelease, 'go');
    const cl = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Claude parser', prompt: 'Read the parser', workspace_mode: 'worktree' }).run.id;
    await idle(cl);
    const clView = await openChat(cl);
    await whileItWorks({ key: 'claude', label: 'Claude Code', run: cl, view: clView, hold: () => rm(claudeRelease), release: () => fs.writeFileSync(claudeRelease, 'go'),
      took: text => claudeAt('folded').some(e => e.text === text) });

    // A Claude Code version not checked for messages mid-turn: Enter queues it, and the chat says why.
    rm(claudeVersion); rm(claudeRelease);
    const old = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Claude older version', prompt: 'Sort the imports', workspace_mode: 'worktree' }).run.id;
    await working(old, 'Sort the imports');
    const oldView = await openChat(old);
    const oldWords = await placeholder(oldView);
    await write(oldView, 'after this');
    const oldWhy = await oldView.waitFor(`(() => { const r = document.querySelector('#queued .queued-row[data-why]'); return r ? r.dataset.why : null; })()`, 15000).catch(() => null);
    const oldSaid = await fallbackShown(oldView);
    await s.screenshot('claude-queued-why');
    check('Claude Code (a version not checked for it): Enter queues the message, and the reply box and the chat say why',
      /can't take messages mid-turn/.test(oldWords) && /not checked for messages mid-turn/.test(oldWhy || '') && /Will be sent after this turn \(this Claude Code version is not checked/.test(oldSaid || '')
        && !claudeAt('queued').some(e => e.text === 'after this') && status(old) === 'running', { placeholder: oldWords, why: oldWhy, said: oldSaid });
    fs.writeFileSync(claudeRelease, 'go');
    const oldSent = await turnOf(old, 'after this');
    check('Claude Code (that version): the message is sent when the turn ends', oldSent && oldSent.status === 'completed', turns(old).map(t => [t.n, t.prompt, t.status]));
    await idle(old);
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    // Let every fixture turn end, then stop anything still running.
    try { fs.writeFileSync(claudeRelease, 'go'); fs.writeFileSync(codexRelease, 'go'); } catch {}
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
