// A Claude Code tool request's card says what it asks before the owner answers, in the standalone
// app, with the SYNTHETIC Claude fixture replaying Claude Code 2.1.311's request shapes (no real
// harness or model): a command request shows the whole command and its own description, and its
// "don't ask again" choice reads "Allow for this session", and what a choice also keeps is in its
// tooltip, never a caption under the buttons; a plan-mode request (ExitPlanMode) shows
// the plan as Markdown, answered Approve the plan or Keep planning; Allow for this session reaches the agent with the offered rule.
// The card's heading names the tool and what it wants ("Claude Code asks to use Bash"), and once answered the
// card is one line saying what was decided and by whom ("You allowed this once"), with nothing to press.
// OVERSEER_LAYOUT_THEME is "Overseer Dark" (default) or "Overseer Light". Hidden fixture windows only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');

const COMMAND = 'cd web &&\n  npm test -- --grep "cart total" --reporter dot';
const PLAN = '# Add a health check\n\n1. Add `GET /health` in `src/health.js`, answering 200 before the session check.\n2. Register it in `src/server.js`.\n3. Add a test in `test/health.test.js`.\n\nNothing else changes.';

(async () => {
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const short = /Light/.test(theme) ? 'light' : 'dark';
  const s = new Session(`standalone-request-cards-${short}`), result = { checks: [], theme };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), stdinLog = path.join(s.root, 'stdin');
  const scripts = { command: path.join(s.root, 'command.json'), plan: path.join(s.root, 'plan.json') };
  fs.mkdirSync(stdinLog, { recursive: true });
  // Claude Code's own order: the tool call in the assistant message, then its permission request.
  const ask = (tag, name, input, extra = {}) => ({ steps: [
    { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu-${tag}`, name, input }] } } },
    { emit: { type: 'control_request', request_id: `req-${tag}`, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: `toolu-${tag}`, ...extra } } },
    { await_reply: `req-${tag}`, await_ms: 120000, result_for: `toolu-${tag}` }] });
  fs.writeFileSync(scripts.command, JSON.stringify(ask('cmd', 'Bash', { command: COMMAND, description: 'Run the cart tests' },
    { permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'session' }] })));
  fs.writeFileSync(scripts.plan, JSON.stringify(ask('plan', 'ExitPlanMode', { plan: PLAN })));
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom', 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'native-pending');
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.311', FIXTURE_NATIVE_REQUESTS_FILE: scripts.command, FIXTURE_STDIN_LOG_DIR: stdinLog, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_STDIN_LOG_DIR', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    s.launch(repo, env);
    cdp = await s.connect();
    await s.waitOnline();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const pending = id => (s.ctl('run.requests', { run_id: id }).requests || []).find(r => r.lifecycle === 'pending');
    // An answered card: its one line, and anything left on it to press.
    const settled = async (view) => {
      await view.waitFor(`!!document.querySelector('.native-request.native-settled')`, 20000);
      return view.eval(`(() => { const c = document.querySelector('.native-request.native-settled'); return { decided: c.querySelector('.native-settled-decision')?.textContent, what: c.querySelector('.native-settled-what')?.textContent, lines: c.children.length, controls: c.querySelectorAll('button, input, select').length, text: c.textContent }; })()`);
    };
    const oneLine = (line, decided, what) => line.decided === decided && line.what === what && line.lines === 1 && line.controls === 0 && !/native|resolved|harness/i.test(line.text);
    // The pointer leaves the agents list (its row's tooltip) before each picture.
    const away = async () => { await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5, button: 'none' }, cdp.workbench).catch(() => {}); await delay(900); };
    const card = async (id) => {
      await s.selectRun(id);
      const view = await s.agentView(id, { view: 'chat' });
      await view.waitFor(`!!document.querySelector('.native-request .native-preview')`, 20000);
      await away();
      return view;
    };

    // ---------- A command: the whole command, its description, and the session choice in words.
    const a = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Run the cart tests', title: 'Cart tests', workspace_mode: 'worktree', permission_mode: 'manual' }).run.id;
    const asked = await until(() => pending(a), Boolean, 30000, 200);
    check('the daemon says what the command request runs, exactly', asked.preview?.kind === 'command' && asked.preview.text === COMMAND && asked.preview.exact === true && asked.preview.description === 'Run the cart tests', asked.preview);
    let view = await card(a);
    const shown = await view.eval(`(() => { const c = document.querySelector('.native-request'); return { heading: c.querySelector('h3')?.textContent.trim(), preview: c.querySelector('.native-preview pre')?.textContent, said: c.querySelector('.native-preview .muted')?.textContent, buttons: [...c.querySelectorAll('[data-native-choice]')].map(b => b.textContent), tips: [...c.querySelectorAll('[data-native-choice]')].map(b => b.title), caption: /Scope of this choice/.test(c.textContent) }; })()`);
    check('the card shows the whole command and its description', shown.preview === COMMAND && shown.said === 'Run the cart tests', shown);
    check('its heading names the tool and what it wants', shown.heading === 'Claude Code asks to use Bash', shown.heading);
    check('its choices read Allow once, Allow for this session, Decline', shown.buttons.join('|') === 'Allow once|Allow for this session|Decline', shown.buttons);
    check('what a choice also keeps is in its tooltip, with no caption under the buttons', !shown.caption && shown.tips[0] === 'Only this request' && shown.tips[1].includes('Bash(npm test:*)'), shown.tips);
    await s.screenshot(`command-card-${short}`);

    // ---------- Allow for this session reaches the agent with the rule Claude Code offered.
    await view.eval(`[...document.querySelectorAll('[data-native-choice]')].find(b => b.textContent === 'Allow for this session').click()`);
    const reply = await until(() => fs.readdirSync(stdinLog).flatMap(f => fs.readFileSync(path.join(stdinLog, f), 'utf8').split('\n')).map(l => { try { return JSON.parse(l); } catch { return null; } }).find(m => m && m.type === 'control_response' && m.response?.request_id === 'req-cmd'), Boolean, 20000, 200).catch(() => null);
    const answer = reply?.response?.response;
    check('Allow for this session allows it with the offered session rule', answer?.behavior === 'allow' && answer.updatedPermissions?.[0]?.destination === 'session' && answer.updatedPermissions[0].rules?.[0]?.ruleContent === 'npm test:*', answer);

    const kept = await settled(view);
    check('answered, the card is one line: the choice made and who made it, nothing to press', oneLine(kept, 'You chose "Allow for this session"', `Claude Code asked to use Bash: ${COMMAND.replace(/\s+/g, ' ')}`), kept);
    await away();
    await s.screenshot(`command-card-answered-${short}`);

    // ---------- A plan to approve (plan mode): the plan itself, as Markdown. The fixture reads its
    // script when its turn starts, so the next agent replays the plan request.
    const commandScript = fs.readFileSync(scripts.command);
    fs.writeFileSync(scripts.command, fs.readFileSync(scripts.plan));
    const c = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Plan a health check endpoint', title: 'Health check plan', workspace_mode: 'worktree', permission_mode: 'plan' }).run.id;
    const planned = await until(() => pending(c), Boolean, 30000, 200);
    check('the daemon says which plan the request asks to start, exactly', planned.preview?.kind === 'plan' && planned.preview.text === PLAN && planned.preview.exact === true, planned.preview);
    await s.selectRun(c);
    view = await s.agentView(c, { view: 'chat' });
    await view.waitFor(`!!document.querySelector('.native-request .native-plan')`, 20000);
    await away();
    const plan = await view.eval(`(() => { const c = document.querySelector('.native-request'), p = c.querySelector('.native-plan'); return { asks: c.querySelector('h3')?.textContent.trim(), heading: p.querySelector('h1, h2, h3')?.textContent, items: [...p.querySelectorAll('ol li')].length, code: [...p.querySelectorAll('code')].map(x => x.textContent), buttons: [...c.querySelectorAll('[data-native-choice]')].map(b => b.textContent) }; })()`);
    check('the card shows the plan as Markdown: its heading, its three steps and their code', plan.heading === 'Add a health check' && plan.items === 3 && plan.code.includes('GET /health'), plan);
    check('its answers read Approve the plan and Keep planning', plan.buttons.join('|') === 'Approve the plan|Keep planning', plan.buttons);
    check('its heading says the agent asks to start its plan', plan.asks === 'Claude Code asks to start its plan', plan.asks);
    await s.screenshot(`plan-card-${short}`);

    // ---------- Allow once: the card steps down to one line, with no dead buttons.
    fs.writeFileSync(scripts.command, commandScript);
    const d = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Run the cart tests again', title: 'Cart tests again', workspace_mode: 'worktree', permission_mode: 'manual' }).run.id;
    await until(() => pending(d), Boolean, 30000, 200);
    view = await card(d);
    await view.eval(`[...document.querySelectorAll('[data-native-choice]')].find(b => b.textContent === 'Allow once').click()`);
    const once = await settled(view);
    check('after Allow once the card is one line, "You allowed this once", with nothing to press', oneLine(once, 'You allowed this once', `Claude Code asked to use Bash: ${COMMAND.replace(/\s+/g, ' ')}`), once);
    const stored = (s.ctl('run.requests', { run_id: d }).requests || [])[0];
    check('the daemon keeps what was decided with the request', stored?.decided?.effect === 'allow_once' && stored.actor?.origin === 'local_owner', { decided: stored?.decided, actor: stored?.actor, lifecycle: stored?.lifecycle });
    await away();
    await s.screenshot(`allow-once-answered-${short}`);
  } catch (e) {
    check('no error', false, String(e && e.stack || e));
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { await s.quit(); } catch {}
    try { await s.stopDaemonAndWait(); } catch {}
    s.writeScenarioResult ? s.writeScenarioResult(result) : fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    s.writeLog();
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
