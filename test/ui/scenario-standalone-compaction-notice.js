// A harness compacting its conversation (shown only when the
// tool itself reports it), in the standalone app with fixture harnesses (no paid turns):
// 1. Claude Code (its fixture replays fixtures/harness-compaction/claude/auto.jsonl, built from the
//    pinned source; not yet recorded) compacts mid-turn: one Notice card in the agent's chat with
//    what it reported, nothing to answer.
// 2. It does not reach Overseer's chat, even for a task Overseer started (the bubbling table).
// 3. Codex's app server, replaying the compaction turn it really sent
//    (fixtures/harness-compaction/codex-app-server/manual.jsonl, recorded): exactly one card,
//    "Conversation compacted", with no trigger or tokens, since Codex reports neither.
// The pictures are of that recorded Codex compaction: its card and the whole window, in Overseer Dark
// and Overseer Light.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('standalone-compaction-notice'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const bright = `(() => { const m = getComputedStyle(document.body).backgroundColor.match(/\\d+/g); return !!m && (+m[0] + +m[1] + +m[2]) > 600; })()`;
  /** A readable crop of one element of a webview (its card, with a margin). */
  const crop = async (frame, selector, label, pad = 12) => {
    await frame.eval(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`);
    await frame.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const r = await frame.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, iw: innerWidth, ih: innerHeight }; })()`);
    if (!r) { s.note('no element to crop: ' + selector); return null; }
    const frames = await s.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const f = frames.find(x => origin && x.src.startsWith(origin)) || frames.find(x => Math.abs(x.w - r.iw) < 3 && Math.abs(x.h - r.ih) < 3) || frames[0];
    return s.screenshot(label, { x: Math.max(0, f.x + r.x - pad), y: Math.max(0, f.y + r.y - pad), width: r.w + 2 * pad, height: r.h + 2 * pad });
  };
  // The recorded Codex compaction turn: every notification after the app server took
  // thread/compact/start, as it sent them (the replay puts this thread's id for {{SESSION}}).
  const recorded = fs.readFileSync(path.join(repoRoot, 'fixtures/harness-compaction/codex-app-server/manual.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const replayFile = path.join(s.root, 'codex-compaction-turn.jsonl');
  fs.writeFileSync(replayFile, recorded.slice(recorded.findIndex(l => l.id === 'ovs-compact') + 1).filter(l => l.method).map(l => JSON.stringify(l)).join('\n') + '\n');
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    // A synthetic Codex sign-in for this computer's Codex account (fixtures/fake-harness/account-cli.js).
    const sys = path.join(s.root, 'system'), next = path.join(s.root, 'next-login');
    fs.mkdirSync(sys, { recursive: true }); fs.writeFileSync(next, 'replay:pro');
    require('child_process').execFileSync(path.join(repoRoot, 'fixtures/fake-harness/account-cli.js'), ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: path.join(repoRoot, 'fixtures/fake-harness/replay.js'), OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, REPLAY_FILE: replayFile, REPLAY_DELAY_MS: '30', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,REPLAY_FILE,REPLAY_DELAY_MS', OVERSEER_TEST_SYSTEM_HOME: sys };
    s.launch(repo, env); const cdp = await s.connect();
    const dark = await cdp.evalWorkbench(`document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    if (!dark) await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;

    // Overseer's own first turn (the fixture), so its chat is a conversation.
    s.ctl('agent.cadence', { cadence: 'off', by: 'owner' });
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'ctl', harness: 'claude' });
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 60000, 300);

    // ---------- 1. A task Overseer started: Claude Code compacts its conversation mid-turn.
    fs.writeFileSync(modeFile, 'compact');
    const run = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'current', prompt: 'From Overseer: Refactor the parser', title: 'Refactor parser' }).run.id;
    const ended = await until(() => status(run), st => st && !['queued', 'starting', 'running'].includes(st), 60000, 250);
    fs.writeFileSync(modeFile, 'echo');
    check('the agent ran to the end of its turn', ended === 'completed', { status: ended });
    const said = s.ctl('events.list', { run_id: run, limit: 5000 }).events.filter(e => e.kind === 'context' && e.payload.compacted === true).map(e => e.payload);
    check("the daemon recorded Claude Code's own compaction, with only what it reported", require('util').isDeepStrictEqual(said, [{ harness: 'claude', compacted: true, trigger: 'auto', pre_tokens: 180412, post_tokens: 30218 }]), said);
    await s.selectRun(run);
    const chat = await s.agentView(run, { view: 'chat' });
    await chat.waitFor(`!!document.querySelector('.notice-card.notice-compacted')`, 30000).catch(() => {});
    const card = await chat.eval(`(() => { const all = document.querySelectorAll('.notice-card.notice-compacted'), c = all[0]; return c && { count: all.length, title: c.querySelector('.notice-title')?.textContent, icon: !!c.querySelector('.notice-head .codicon-fold'), buttons: c.querySelectorAll('button').length, lines: c.querySelectorAll('.notice-line, .notice-resolved').length, text: c.textContent }; })()`);
    check("the agent's chat shows one card: \"Conversation compacted (auto) · 180k → 30k tokens\", its mark, nothing to answer, no \"Notice\" word",
      card && card.count === 1 && card.title === 'Conversation compacted (auto) · 180k → 30k tokens' && card.icon && card.buttons === 0 && card.lines === 0 && !/\bNotice\b/.test(card.text), card);
    const before = 'Reading the parser first.', after = 'Picked up where I left off: the parser change is next.';
    const order = await chat.eval(`(() => { const c = document.querySelector('.notice-card.notice-compacted'); return [...document.querySelectorAll('.msg.agent .text, .notice-card.notice-compacted')].map(e => e === c ? 'card' : e.textContent.trim()); })()`);
    const at = x => order.indexOf(x);
    check('it sits where it happened: after the reply before the compaction, before the reply after it', at(before) >= 0 && at(before) < at('card') && at('card') < at(after), order);
    const meter = await chat.eval(`(() => { const m = document.querySelector('.context-meter'); return m && { hidden: m.hidden, label: m.textContent, tip: m.title }; })()`);
    check('the chat head meter says it compacted, from and to the sizes Claude Code reported', meter && !meter.hidden && meter.label === 'compacted' && /compacted the conversation from 180k to 30k tokens\./.test(meter.tip), meter);

    // ---------- 2. It stays in the agent's chat: nothing of it in Overseer's chat.
    const bubbled = await home.eval(`[...document.querySelectorAll('.home-notice .notice-card')].map(c => ({ kind: c.dataset.noticeKind, title: c.querySelector('.notice-title')?.textContent, from: c.querySelector('.notice-from')?.textContent }))`);
    check("Overseer's chat shows no compaction card, though Overseer started the task", !bubbled.some(n => n.kind === 'compacted'), bubbled);

    // ---------- 3. The compaction Codex really reported, replayed through the daemon: one card.
    const cx = s.ctl('task.create', { repo, harness: 'codex', workspace_mode: 'current', prompt: 'Compact this conversation', title: 'Recorded compaction' }).run.id;
    const cxEnded = await until(() => status(cx), st => st && !['queued', 'starting', 'running'].includes(st), 60000, 250);
    check('the Codex agent ran its recorded compaction turn to the end', cxEnded === 'completed', { status: cxEnded });
    const cxSaid = s.ctl('events.list', { run_id: cx, limit: 5000 }).events.filter(e => e.kind === 'context' && e.payload.compacted === true).map(e => e.payload);
    check("the daemon recorded Codex's one compaction, and no trigger or tokens Codex did not report", require('util').isDeepStrictEqual(cxSaid, [{ harness: 'codex-app', compacted: true }]), cxSaid);
    await s.selectRun(cx);
    const cxChat = await s.agentView(cx, { view: 'chat' });
    await cxChat.waitFor(`!!document.querySelector('.notice-card.notice-compacted')`, 30000).catch(() => {});
    const cxCard = await cxChat.eval(`(() => { const all = document.querySelectorAll('.notice-card.notice-compacted'), c = all[0]; return c && { count: all.length, title: c.querySelector('.notice-title')?.textContent, icon: !!c.querySelector('.notice-head .codicon-fold'), buttons: c.querySelectorAll('button').length, text: c.textContent }; })()`);
    check("the Codex agent's chat shows exactly one card, \"Conversation compacted\", with no arrow or count it was not sent",
      cxCard && cxCard.count === 1 && cxCard.title === 'Conversation compacted' && cxCard.icon && cxCard.buttons === 0 && !/→|tokens/.test(cxCard.text), cxCard);
    if (cxCard) await crop(cxChat, '.notice-card.notice-compacted', 'compacted-card-dark');
    await s.screenshot('window-dark');

    // ---------- The same card in Overseer Light.
    await s.colorTheme(cdp, 'Overseer Light', `!document.querySelector('.monaco-workbench').classList.contains('vs-dark')`);
    await cxChat.waitFor(bright, 20000, 'the chat drawn in Overseer Light');
    await cdp.renderedInput();
    const light = await cxChat.eval(`(() => { const c = document.querySelector('.notice-card.notice-compacted'); return c && { title: c.querySelector('.notice-title')?.textContent, bg: getComputedStyle(c).backgroundColor, color: getComputedStyle(c.querySelector('.notice-title')).color }; })()`);
    check('in Overseer Light the card has the same words, drawn in the light theme', light && light.title === cxCard?.title, light);
    if (light) await crop(cxChat, '.notice-card.notice-compacted', 'compacted-card-light');
    await s.screenshot('window-light');
    const activations = await s.quiet.activations();
    check("hidden test windows never took the owner's focus", !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    try { for (const r of s.ctl('run.active', {}, { wait: false })) s.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {}
    s.writeLog(); s.writeScenarioResult(result);
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
