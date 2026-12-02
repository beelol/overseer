// The owner's report (third part), in the standalone app with the Claude fixture
// replaying Claude Code 2.1.311's AskUserQuestion shapes (no paid turns):
// 1. An agent's own question shows as a real question card in its Chat, by the composer: the
//    question, one button per option and a free-text answer. Clicking an option answers it and
//    the agent continues.
// 2. The question is relayed into the Overseer chat: which agent, the question, its options, with
//    option buttons; a button there answers it.
// 3. A message queued while the agent works is delivered as the answer to its next question.
// 4. The owner answers in the Overseer chat in their own words ("take the first one"): Overseer
//    answers the agent with option 1 and confirms in one line, with no click in the agent's chat.
// 5. Overseer's message for the owner to a waiting agent is its answer; to an idle agent it starts
//    a turn. Neither is ever left "held". After the owner's Stop, Overseer's retry takes the pause
//    away (the cause of the owner's stuck "Queue paused").
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-agent-question'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), stdinLog = path.join(s.root, 'stdin'), script = path.join(s.root, 'native-script.json');
  fs.mkdirSync(stdinLog, { recursive: true });
  const Q = 'How do you want me to handle the build?';
  const OPTIONS = [{ label: 'Build in foreground', description: 'Run make build-release so you can watch' }, { label: 'Skip the build', description: 'Commit without building' }];
  const ask = tag => {
    const input = { questions: [{ question: Q, header: 'Build', multiSelect: false, options: OPTIONS }] };
    return [
      { emit: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: Q }, { type: 'tool_use', id: `toolu-${tag}`, name: 'AskUserQuestion', input }] } } },
      { emit: { type: 'control_request', request_id: `req-${tag}`, request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: `toolu-${tag}` } } },
      { mark: `ASKED-${tag}` },
      { await_reply: `req-${tag}`, await_ms: 120000, result_for: `toolu-${tag}`, mark_answers: `ANSWER-${tag}:` },
    ];
  };
  let run;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.311', FIXTURE_NATIVE_REQUESTS_FILE: script, FIXTURE_STDIN_LOG_DIR: stdinLog, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_STDIN_LOG_DIR', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    s.launch(repo, env); await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const state = () => s.ctl('state');
    const status = id => state().runs.find(r => r.id === id)?.status;
    const output = (id, prefix) => (s.ctl('events.list', { run_id: id, limit: 1000 }).events.find(e => e.kind === 'output' && String(e.payload.text || '').startsWith(prefix)) || {}).payload?.text;
    const question = id => (s.ctl('run.requests', { run_id: id }).requests || []).find(r => r.family === 'questions' && r.lifecycle === 'pending');
    const answered = (tag, label) => `ANSWER-${tag}:` + JSON.stringify({ [Q]: label });
    const gate = path.join(s.root, 'go-2');
    fs.writeFileSync(script, JSON.stringify({ steps: [...ask('1'), { mark: 'WORKING' }, { gate }, ...ask('2'), ...ask('3'), ...ask('4'), ...ask('5'), { mark: 'DONE' }] }));
    fs.writeFileSync(modeFile, 'native-pending');
    s.ctl('overseer.session');
    // A task Overseer started: its question reaches Overseer's chat (one bubbling rule, daemon/src/overseer/bubbling.rs).
    run = s.ctl('task.create', { repo, harness: 'claude', prompt: 'From Overseer: integrate the changes', title: 'Integrate fixture changes' }).run.id;
    await until(() => question(run), Boolean, 30000, 150);
    fs.writeFileSync(modeFile, 'overseer');

    // ---------- 1. The question card in the agent's Chat, by the composer.
    await s.selectRun(run);
    const chat = await s.agentView(run, { view: 'chat' });
    await chat.waitFor(`!!document.querySelector('.native-request.native-question .native-question-option')`, 20000);
    const shown = await chat.eval(`(() => { const c = document.querySelector('.native-request.native-question'); const turns = document.querySelector('.conv-turns');
      return { text: c.textContent.replace(/\\s+/g, ' ').trim(), options: [...c.querySelectorAll('.native-question-option')].map(b => b.textContent.replace(/\\s+/g, ' ').trim()),
        other: !!c.querySelector('.native-question-other input'), afterTurns: !!(turns && (turns.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)),
        placeholder: document.getElementById('prompt')?.placeholder || '' }; })()`);
    check('the agent\'s Chat shows the question, one button per option and a free-text answer, below its turns', shown.text.includes(Q) && shown.options.length === 2 && /1\. Build in foreground/.test(shown.options[0]) && /2\. Skip the build/.test(shown.options[1]) && shown.other && shown.afterTurns, shown);
    check('the composer says the reply answers its question, never "Queue paused"', /Answer its question/.test(shown.placeholder) && !/Queue paused/.test(shown.placeholder), shown.placeholder);
    await chat.eval(`document.querySelector('.native-request.native-question')?.scrollIntoView({ block: 'center' })`);
    await s.screenshot('agent-chat-question-card');

    // ---------- 2. Relayed into the Overseer chat with its options.
    const relayed = await until(() => home.eval(`[...document.querySelectorAll('.home-card.question-card')].filter(c => c.getClientRects().length && !c.closest('[hidden]')).map(c => ({ text: c.textContent.replace(/\\s+/g, ' ').trim(), buttons: [...c.querySelectorAll('.question-option')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled })) }))`), list => list.length >= 1 && list[0].buttons.length === 2, 20000, 200);
    check('the Overseer chat shows (not hidden) which agent asks, the question and its options as buttons', relayed && /Integrate fixture changes asks: How do you want me to handle the build\?/.test(relayed[0].text) && /1\. Build in foreground/.test(relayed[0].buttons[0].text) && !relayed[0].buttons[0].disabled, relayed);
    await home.eval(`document.querySelector('.home-card.question-card')?.scrollIntoView({ block: 'center' })`);
    await s.screenshot('overseer-chat-relayed-question');

    // Clicking an option in the agent's Chat answers it; the agent continues.
    await chat.eval(`document.querySelector('.native-request.native-question .native-question-option[data-native-option="option-0"]').click()`);
    const a1 = await until(() => output(run, 'ANSWER-1:'), Boolean, 20000, 150);
    const worked = await until(() => output(run, 'WORKING'), Boolean, 20000, 150);
    check('clicking an option answers AskUserQuestion with that option and the agent continues', a1 === answered('1', 'Build in foreground') && !!worked, { a1, worked });
    await s.screenshot('agent-chat-answered');

    // ---------- 3. A message queued while it works answers its next question.
    const queued = s.ctl('run.queue', { run_id: run, text: 'Skip the build, we test it later', source: 'owner' });
    fs.writeFileSync(gate, 'go');
    const a2 = await until(() => output(run, 'ANSWER-2:'), Boolean, 20000, 150);
    const left = s.ctl('run.queued', { run_id: run });
    check('a message queued while the agent works is delivered as the answer to its next question', queued.delivery === 'queued' && a2 === answered('2', 'Skip the build — Skip the build, we test it later') && (left.queued || []).length === 0 && left.paused !== true, { queued, a2, left });

    // ---------- 4a. An option button on the Overseer chat's relayed card answers the next one.
    const q3 = await until(() => question(run), q => q && q.key, 20000, 150);
    await until(() => home.eval(`[...document.querySelectorAll('.home-card.question-card')].some(c => c.dataset.request === ${JSON.stringify(q3.key)} && [...c.querySelectorAll('.question-option')].some(b => !b.disabled))`), Boolean, 20000, 200);
    await home.eval(`[...document.querySelectorAll('.home-card.question-card')].find(c => c.dataset.request === ${JSON.stringify(q3.key)}).querySelector('.question-option[data-option="2"]').click()`);
    const a3 = await until(() => output(run, 'ANSWER-3:'), Boolean, 20000, 150);
    check('an option button on the Overseer chat\'s card answers the agent', a3 === answered('3', 'Skip the build'), a3);

    // ---------- 4b. The owner answers in the Overseer chat in their own words.
    const q4 = await until(() => question(run), q => q && q.key !== q3.key, 20000, 150);
    await until(() => home.eval(`[...document.querySelectorAll('.home-card.question-card')].some(c => c.dataset.request === ${JSON.stringify(q4.key)})`), Boolean, 20000, 200);
    const said = s.ctl('overseer.send', { text: 'take the first one', surface: 'vscode' });
    const a4 = await until(() => output(run, 'ANSWER-4:'), Boolean, 20000, 150);
    const told = await until(() => home.eval(`[...document.querySelectorAll('.home-card, .home-msg')].map(c => c.textContent.replace(/\\s+/g, ' ').trim()).filter(t => /Told Integrate fixture changes: option 1/.test(t))`), l => l.length >= 1, 20000, 200);
    check('the owner\'s own words in the Overseer chat answer the agent (option 1) with a one-line confirmation, no click in its chat', said.handled === true && a4 === answered('4', 'Build in foreground') && !!told, { said, a4, told });
    await s.screenshot('overseer-chat-answered-for-owner');

    // ---------- 5. Overseer's message for the owner: the answer to a waiting agent, never held.
    await until(() => question(run), q => q && q.key !== q4.key, 20000, 150);
    const t0 = Date.now();
    const p = s.ctl('overseer.propose', { actions: [{ action: 'message', agent: run, text: "Owner's answer to your build-step question: yes, take the first option. Build at low priority." }], source: 'test' });
    if (p.state === 'open') s.ctl('overseer.answer', { id: p.proposal, yes: true, surface: 'vscode', by: 'owner' });
    const a5 = await until(() => output(run, 'ANSWER-5:'), Boolean, 10000, 100);
    const card = s.ctl('overseer.card', { id: p.proposal });
    check('Overseer\'s message to an agent waiting on its question is its answer within seconds, never held', String(a5 || '').startsWith(`ANSWER-5:{"${Q}":"Build in foreground — Owner's answer`) && Date.now() - t0 < 10000 && !JSON.stringify(card).includes('"held"'), { a5, card, ms: Date.now() - t0 });
    await until(() => output(run, 'DONE'), Boolean, 20000, 150);

    // The owner's Stop pauses the queue; Overseer's retry (the owner asked for it) takes the pause
    // away, and the agent runs again: nothing is left behind "Queue paused".
    s.ctl('run.interrupt', { run_id: run });
    await until(() => status(run), st => !/running|waiting_for_user|starting|queued/.test(st || ''), 20000, 150);
    const pausedByStop = s.ctl('run.queued', { run_id: run }).paused === true;
    const turns = id => (s.ctl('events.list', { run_id: id, limit: 2000 }).events || []).filter(e => e.kind === 'turn_started').length;
    const before = turns(run);
    fs.writeFileSync(script, JSON.stringify({ steps: [{ mark: 'RETRIED' }] })); fs.writeFileSync(modeFile, 'native-pending');
    const retry = s.ctl('overseer.propose', { actions: [{ action: 'retry', agent: run }], source: 'test' });
    if (retry.state === 'open') s.ctl('overseer.answer', { id: retry.proposal, yes: true, surface: 'vscode', by: 'owner' });
    const retried = await until(() => turns(run), n => n > before, 10000, 100);
    const queue = s.ctl('run.queued', { run_id: run });
    const bar = await until(() => chat.eval(`!document.body.textContent.includes('Queue paused')`), Boolean, 10000, 200);
    check('after the owner\'s Stop, Overseer\'s retry runs the agent again and its queue is no longer paused', pausedByStop && retried > before && queue.paused !== true && !!bar, { pausedByStop, before, retried, queue, bar });
    fs.writeFileSync(modeFile, 'overseer');
    try { s.ctl('run.interrupt', { run_id: run }); } catch {}

    // Overseer's message to an idle agent (its turn finished) starts a turn within seconds, never held.
    const idle = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo done'], title: 'Idle fixture', prompt: '' }).run.id;
    await until(() => status(idle), st => st === 'completed', 20000, 150);
    const idleBefore = turns(idle), t1 = Date.now();
    const m = s.ctl('overseer.propose', { actions: [{ action: 'message', agent: idle, text: 'Carry on and report.' }], source: 'test' });
    if (m.state === 'open') s.ctl('overseer.answer', { id: m.proposal, yes: true, surface: 'vscode', by: 'owner' });
    const idleStarted = await until(() => turns(idle), n => n > idleBefore, 10000, 100);
    const idleCard = s.ctl('overseer.card', { id: m.proposal });
    check('Overseer\'s message to an idle agent starts a turn within seconds and is never held', idleStarted > idleBefore && Date.now() - t1 < 10000 && (idleCard.rows || []).every(r => r.state !== 'held'), { idleStarted, idleBefore, rows: idleCard.rows });
    await s.screenshot('after-retry-and-idle-message');

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { if (run && s.ctl('run.active', {}, { wait: false }).some(r => r.id === run)) s.ctl('run.interrupt', { run_id: run }, { wait: false }); } catch {}
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
