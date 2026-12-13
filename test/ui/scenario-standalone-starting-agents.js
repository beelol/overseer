// "Starting agents" stories, in the standalone app: "Choose the account and model" (Codex),
// "Choose the reasoning effort" (Claude Code and Codex) and "Pick the permission mode for new
// agents" (Claude Code and Codex). SYNTHETIC fixtures only, zero paid turns: claude-fixture.js
// (echo mode reports its argv) and codex-app-fixture.js (managed-models mode, FIXTURE_TRACE_FILE
// records each thread's approval and sandbox and each turn's model and effort). Every agent is
// started the owner's way: New Agent, the agent chip, the options menu or the permission chip,
// a typed task and Enter. Hidden windows only.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory'];
const Q = sel => `document.querySelector('.view-composer:not([hidden]) ${sel}')`;
const GROUP = name => `.menu-group[aria-label="${name}"]`;

(async () => {
  const s = new Session('standalone-starting-agents'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  // The Codex fixture reads its model list by profile key: the folder holding the account's CODEX_HOME.
  const sys = path.join(s.root, 'desktop-home'), next = path.join(s.root, 'next-login'), catalogs = path.join(s.root, 'model-catalogs');
  const trace = path.join(s.root, 'codex-trace.txt'), mode = path.join(s.root, 'claude-mode');
  fs.mkdirSync(path.join(sys, '.claude'), { recursive: true }); fs.mkdirSync(catalogs, { recursive: true });
  fs.writeFileSync(mode, 'echo');
  // This Mac's Claude Code sign-in and its models (Claude Code's own {value, displayName, resolvedModel} rows).
  fs.writeFileSync(path.join(sys, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@example.test', plan: 'max' }));
  fs.writeFileSync(path.join(sys, '.claude/fixture-models.json'), JSON.stringify([
    { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-fixture-default-1' },
    { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-1' }]));
  // This Mac's Codex sign-in, and the two models its app server lists (rows as model/list writes them).
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const level = e => ({ reasoningEffort: e, description: e });
  const levels = ['low', 'medium', 'high', 'xhigh', 'max'].map(level);
  fs.writeFileSync(path.join(catalogs, 'desktop-home'), JSON.stringify([
    { id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', upgrade: null, displayName: 'GPT-6.2-Sol', description: 'Fast, go-to model for coding and everyday work.', hidden: false, isDefault: true,
      defaultReasoningEffort: 'low', supportedReasoningEfforts: [...levels, level('ultra')], inputModalities: ['text', 'image'] },
    { id: 'gpt-6-luna', model: 'gpt-6-luna', upgrade: null, displayName: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', hidden: false, isDefault: false,
      defaultReasoningEffort: 'medium', supportedReasoningEfforts: levels, inputModalities: ['text', 'image'] }]));

  const runs = () => s.ctl('state', { include_hidden: true }).runs;
  const runOf = id => runs().find(r => r.id === id);
  const traceLines = () => (fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8').split('\n').filter(Boolean) : []);
  // What Claude Code was started with: the echo fixture's argv, from the run's own output.
  const argvOf = id => {
    const raw = s.ctl('run.raw_output', { run_id: id, max_bytes: 1024 * 1024 }).lines || [];
    let argv = null;
    for (const rec of raw) for (const line of String(rec.d || '').split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      for (const c of (m.type === 'assistant' && m.message?.content) || []) if (c.type === 'text' && c.text.startsWith('ECHO ')) argv = JSON.parse(c.text.slice(5)).argv;
    }
    return argv;
  };
  const flag = (argv, name) => { const at = (argv || []).indexOf(name); return at < 0 ? null : argv[at + 1]; };
  const identity = r => r && { id: r.id, harness: r.harness, profile: r.profile_id, model: r.model, effort: r.effort, mode: r.permission_mode, status: r.status };

  let cdp, view;
  const composer = async () => {
    await cdp.command('Overseer: New Agent');
    await delay(800);
    view = await s.editorView(`document.body.dataset.mode === 'composer' && !!${Q('#task')}`);
    await view.waitFor(`!${Q('[data-chip="repo"]')}.textContent.includes('Loading')`, 20000);
    return view;
  };
  const closeMenu = () => view.eval(`window.OverseerUI.closeMenu()`);
  // One harness's group of the agent chip's menu, opened as the owner does.
  const openGroup = async name => {
    await closeMenu();
    await view.eval(`${Q('[data-chip="target"]')}.click()`);
    await view.waitFor(`!!document.querySelector(${JSON.stringify(GROUP(name))})`, 10000);
    await view.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(name)}); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
    await view.waitFor(`document.querySelector(${JSON.stringify(GROUP(name))})?.checkVisibility()`, 10000);
  };
  const groupItems = name => view.eval(`(() => { let head = ''; const g = document.querySelector(${JSON.stringify(GROUP(name))}); if (!g) return []; return [...g.querySelectorAll('.menu-head, .menu-item')].flatMap(e => {
    if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
    return [{ head, label: e.querySelector('.menu-label')?.textContent || '', checked: e.getAttribute('aria-checked') === 'true', disabled: !!e.disabled }]; }); })()`);
  /** Picks a model in a harness's group (its first signed-in account comes with it). */
  const chooseModel = async (name, label) => {
    await openGroup(name);
    const ok = await view.eval(`(() => { let h = ''; for (const e of document.querySelector(${JSON.stringify(GROUP(name))}).querySelectorAll('.menu-head, .menu-item')) {
      if (e.classList.contains('menu-head')) { h = e.textContent; continue; }
      if (h.startsWith('Models') && e.querySelector('.menu-label')?.textContent === ${JSON.stringify(label)} && !e.disabled) { e.click(); return true; } } return false; })()`);
    if (!ok) throw Error(`no model ${label} under ${name}`);
    await delay(300); await closeMenu();
  };
  const chip = () => view.eval(`(() => { const l = ${Q('[data-chip="target"] .chip-label')}, r = ${Q('#composer-account')}; return { target: l.textContent.replace(/\\s+/g, ' ').trim(), runsOn: r && !r.hidden ? r.textContent : '' }; })()`);
  // The composer's options menu (Model, effort and permissions), read as { head: [labels] }.
  const tuneMenu = async () => {
    await closeMenu();
    await view.eval(`${Q('[data-action="tune"]')}.click()`);
    await view.waitFor(`!!document.querySelector('.menu .menu-head')`, 5000).catch(() => {});
    return view.eval(`(() => { let head = ''; const out = {}; for (const e of document.querySelectorAll('.menu .menu-head, .menu .menu-item')) { if (e.classList.contains('menu-head')) { head = e.textContent; continue; } (out[head] = out[head] || []).push(e.querySelector('.menu-label')?.textContent); } return out; })()`);
  };
  const pickEffort = async effort => {
    await tuneMenu();
    const ok = await view.eval(`(() => { let head = ''; for (const e of document.querySelectorAll('.menu .menu-head, .menu .menu-item')) { if (e.classList.contains('menu-head')) { head = e.textContent; continue; }
      if (head === 'Reasoning effort' && e.querySelector('.menu-label')?.textContent === ${JSON.stringify(effort)}) { e.click(); return true; } } return false; })()`);
    if (!ok) throw Error(`no effort ${effort} in the options menu`);
    await delay(300); await closeMenu();
  };
  const tray = () => view.eval(`[...document.querySelectorAll('.view-composer:not([hidden]) .composer-tray .opt-chip .chip-label')].map(e => e.textContent).join(' | ')`);
  /** Types the task and presses Enter in the task box; returns the run once it has finished. */
  const enter = async text => {
    await view.eval(`(() => { const t = ${Q('#task')}; t.focus(); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await view.waitFor(`!${Q('#start')}.disabled`, 10000);
    await view.eval(`${Q('#task')}.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
    const run = await until(() => runs().find(r => r.title === text && !r.parent_run_id), Boolean, 20000, 200);
    if (!run) return null;
    return until(() => runOf(run.id), r => r && !ACTIVE.includes(r.status), 45000, 250);
  };
  const header = async id => {
    await s.selectRun(id);
    const agent = await s.agentView(id);
    return until(() => agent.eval(`(() => { const e = document.getElementById('agent-mode'); return e && !e.hidden ? e.textContent : null; })()`), Boolean, 20000, 250).catch(() => null);
  };

  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js'), OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'),
      OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_TEST_SYSTEM_HOME: sys, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      FIXTURE_MODE: 'managed-models', FIXTURE_MODEL_CATALOGS_DIR: catalogs, FIXTURE_TRACE_FILE: trace, CLAUDE_FIXTURE_MODE_FILE: mode,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_MODEL_CATALOGS_DIR,FIXTURE_TRACE_FILE,CLAUDE_FIXTURE_MODE_FILE,OVERSEER_TEST_SYSTEM_HOME' });
    cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    await cdp.command('Overseer: Refresh Account Status');
    await composer();

    // ---------- Choose the account and model: a Codex agent on a picked model.
    // The account's list arrives through the daemon's model read; reopen the menu until it has it.
    let codexMenu = [];
    for (let i = 0; i < 40; i++) {
      await openGroup('Codex');
      codexMenu = await groupItems('Codex');
      if (codexMenu.some(m => m.label === 'GPT-6-Luna')) break;
      await closeMenu(); await delay(500);
    }
    const codexModels = codexMenu.filter(m => m.head.startsWith('Models')).map(m => m.label);
    check('the Codex group lists its account\'s own models, Default first', codexModels[0] === 'Default model' && codexModels.includes('GPT-6.2-Sol') && codexModels.includes('GPT-6-Luna'), codexMenu);
    await s.screenshot('codex-models');
    await chooseModel('Codex', 'GPT-6-Luna');
    await pickEffort('Default');
    const lunaChip = await chip();
    check('the agent chip reads Codex · GPT-6-Luna, on this Mac\'s Codex sign-in', lunaChip.target === 'Codex · GPT-6-Luna' && !!lunaChip.runsOn, lunaChip);
    let mark = traceLines().length;
    const luna = await enter('Codex on the picked model');
    const lunaTrace = traceLines().slice(mark);
    check('Enter starts a Codex agent on that account and model', luna?.harness === 'codex-app' && luna.profile_id === 'system-codex' && luna.model === 'gpt-6-luna' && luna.status === 'completed', identity(luna));
    check('Codex\'s app server was asked for that model on the agent\'s turn', lunaTrace.includes('turn_model:gpt-6-luna') && lunaTrace.includes('turn_profile:desktop-home'), lunaTrace);
    const lunaDefault = await until(() => s.ctl('client.preferences.get').agent_manual, m => m?.model === 'gpt-6-luna', 10000, 200).catch(() => null);
    check('the choice is the default next time', lunaDefault?.account === 'system-codex' && lunaDefault?.model === 'gpt-6-luna', lunaDefault);

    // ---------- Choose the reasoning effort: Claude Code.
    await composer();
    await chooseModel('Claude Code', 'Default model');
    const claudeEfforts = (await tuneMenu())['Reasoning effort'] || [];
    check('Claude Code\'s options menu offers its efforts, Default first', JSON.stringify(claudeEfforts) === JSON.stringify(['Default', 'low', 'medium', 'high', 'xhigh', 'max']), claudeEfforts);
    await s.screenshot('claude-efforts');
    await pickEffort('high');
    const claudeTray = await tray();
    check('the chosen effort shows under the task box', /\bhigh effort\b/.test(claudeTray), claudeTray);
    const high = await enter('Claude Code at high effort');
    const highArgv = high && argvOf(high.id);
    check('the Claude Code agent runs at that effort: its run and its --effort', high?.harness === 'claude' && high.effort === 'high' && flag(highArgv, '--effort') === 'high', { run: identity(high), argv: highArgv });

    // ---------- Choose the reasoning effort: Codex, on GPT-6-Luna (no "ultra").
    await composer();
    await chooseModel('Codex', 'GPT-6-Luna');
    const lunaEfforts = (await tuneMenu())['Reasoning effort'] || [];
    check('Codex\'s options menu offers only GPT-6-Luna\'s efforts', JSON.stringify(lunaEfforts) === JSON.stringify(['Default', 'low', 'medium', 'high', 'xhigh', 'max']), lunaEfforts);
    await pickEffort('xhigh');
    mark = traceLines().length;
    const xhigh = await enter('Codex at xhigh effort');
    const xhighTrace = traceLines().slice(mark);
    check('the Codex agent runs at that effort: its run and its turn/start effort', xhigh?.harness === 'codex-app' && xhigh.effort === 'xhigh' && xhighTrace.includes('turn_effort:xhigh') && xhighTrace.includes('turn_model:gpt-6-luna'), { run: identity(xhigh), trace: xhighTrace });
    await pickEffort('Default');

    // ---------- Pick the permission mode for new agents: Accept edits on the composer's chip.
    await composer();
    const permChip = () => view.eval(`${Q('#composer-permission .chip-label')}?.textContent || null`);
    const before = await permChip();
    await view.eval(`${Q('#composer-permission')}.click()`);
    await view.waitFor(`!!document.getElementById('composer-permission-acceptEdits')`, 10000);
    const offered = await view.eval(`['auto', 'acceptEdits', 'manual'].map(m => document.getElementById('composer-permission-' + m)?.querySelector('.menu-label')?.textContent || null)`);
    check('the permission chip starts on Auto and offers Auto, Accept edits and Ask first', before === 'Auto' && offered.join() === 'Auto,Accept edits,Ask first', { before, offered });
    await view.eval(`document.getElementById('composer-permission-acceptEdits').click()`);
    const saved = await until(() => s.ctl('permission.task_mode', {}).mode, m => m === 'acceptEdits', 15000, 250).catch(() => null);
    const after = await permChip();
    check('choosing Accept edits saves it for new agents', saved === 'acceptEdits' && after === 'Accept edits', { saved, after });
    await s.screenshot('permission-accept-edits');

    // Claude Code: started in Accept edits.
    await chooseModel('Claude Code', 'Default model');
    await pickEffort('Default');
    const claudeEdits = await enter('Claude Code in Accept edits');
    const editsArgv = claudeEdits && argvOf(claudeEdits.id);
    check('the Claude Code agent was started with --permission-mode acceptEdits', claudeEdits?.permission_mode?.mode === 'acceptEdits' && flag(editsArgv, '--permission-mode') === 'acceptEdits', { run: identity(claudeEdits), argv: editsArgv });
    const claudeHeader = claudeEdits && await header(claudeEdits.id);
    check('the Claude Code agent\'s header says Accept edits', claudeHeader === 'Accept edits', claudeHeader);
    await s.screenshot('claude-header-accept-edits');

    // Codex: the same saved mode, as its app server's approval policy and sandbox.
    await composer();
    const stillEdits = await permChip();
    await chooseModel('Codex', 'Default model');
    mark = traceLines().length;
    const codexEdits = await enter('Codex in Accept edits');
    const editsTrace = traceLines().slice(mark);
    check('the Codex agent\'s thread was started asking before untrusted commands, in its workspace sandbox', stillEdits === 'Accept edits' && codexEdits?.harness === 'codex-app' && codexEdits.permission_mode?.mode === 'acceptEdits'
      && editsTrace.includes('thread_approval:untrusted') && editsTrace.includes('thread_sandbox:workspace-write'), { chip: stillEdits, run: identity(codexEdits), trace: editsTrace });
    const codexHeader = codexEdits && await header(codexEdits.id);
    check('the Codex agent\'s header says Accept edits', codexHeader === 'Accept edits', codexHeader);
    await s.screenshot('codex-header-accept-edits');

    if (s.quiet) {
      const activations = await s.quiet.activations();
      check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
    }
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
