// Packaged-UI scenario for the owner's standalone report (Claude Code fixture as
// Overseer and as the agent; no paid tokens, no account, no network). It checks, in the Overseer
// view and an agent's chat:
//   - Stop in place of Send while Overseer answers (and while an agent works), interrupting the turn;
//   - a request Overseer could not answer because its sign-in ran out says the account is signed out
//     on one card with "Sign in", and offers Retry, which sends the same words once (one copy of the
//     message) and gets Overseer's answer;
//   - an agent's failed turn offers Retry, which sends the same turn again (no second turn), and
//     the turn's time is then the retry's own, not the time since the failed attempt began;
//   - flipping a Continuity setting and a daemon restart leave the conversation on screen.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('owner-chat-controls');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), overseerMode = path.join(s.root, 'claude-overseer-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'web-app'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'overseer.home.sendTo': 'overseer' });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'menubar');
    // Overseer's own turns: "busy: <s>" works that long and honours a Stop.
    fs.writeFileSync(overseerMode, 'menubar');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_OVERSEER_MODE_FILE: overseerMode, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_OVERSEER_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const session = () => s.ctl('overseer.session');
    await cdp.command('Overseer: Open Overseer View'); await delay(2500);
    const view = await s.editorView(`!!document.querySelector('#task') && !!document.querySelector('#target')`);
    await view.waitFor(`document.querySelector('#target')?.dataset.target === 'overseer'`, 20000);
    const say = async text => {
      const p = await s.webviewPoint(view, '#task'); await cdp.click(p.x, p.y); await delay(200);
      await cdp.type(text); await delay(200); await cdp.key('Enter');
    };
    const buttons = () => view.eval(`(() => { const stop = document.querySelector('#home-stop'), send = document.querySelector('.composer-row #start');
      return { stop: !!stop && stop.checkVisibility(), send: !!send && send.checkVisibility(), stopLabel: stop?.getAttribute('aria-label') }; })()`);

    // ---- 1. Stop in place of Send while Overseer answers.
    await say('busy: 90');
    const running = await until(() => session().run_status, st => st === 'running', 40000, 250);
    const working = await view.waitFor(`(() => { const stop = document.querySelector('#home-stop'); return !!stop && stop.checkVisibility() && !document.querySelector('.composer-row #start').checkVisibility(); })()`, 20000).catch(() => false);
    await s.screenshot('overseer-working-stop');
    check('while Overseer answers, Stop takes the place of Send in the conversation', running === 'running' && working, await buttons());
    // Typing gives Send back (the words wait for the turn); clearing shows Stop again.
    await view.eval(`(() => { const t = document.querySelector('#task'); t.value = 'later'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const typing = await buttons();
    await view.eval(`(() => { const t = document.querySelector('#task'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    check('with words typed the button is Send again (they wait for the turn), and Stop when the box is empty', typing.send && !typing.stop && (await buttons()).stop, typing);
    { const at = await s.webviewPoint(view, '#home-stop'); await cdp.click(at.x, at.y); }
    const stopped = await until(() => session().run_status, st => st && !['queued', 'starting', 'running'].includes(st), 30000, 250);
    const after = await view.waitFor(`(() => { const stop = document.querySelector('#home-stop'); return !stop.checkVisibility() && document.querySelector('.composer-row #start').checkVisibility(); })()`, 15000).catch(() => false);
    check('Stop interrupts Overseer\'s own turn, and Send comes back', stopped === 'interrupted' && after, { stopped });

    // ---- 2. Overseer's sign-in ran out: the card says so with "Sign in", and Retry sends the same words once.
    fs.writeFileSync(overseerMode, 'auth');
    const words = 'What is everyone doing in the web app?';
    await say(words);
    const failed = await view.waitFor(`(() => { const c = [...document.querySelectorAll('#home-conv .home-own-notice[data-kind="cannot_answer"] .notice-card')].pop(); const b = c?.querySelector('[data-notice-action^="sign_in:"]');
      const owner = [...document.querySelectorAll('#home-conv .home-msg.from-owner')].pop(); const retry = owner?.querySelector('.req-retry');
      return c && b && b.checkVisibility() && retry && retry.checkVisibility() ? { card: c.querySelector('.notice-title')?.textContent, buttons: [...c.querySelectorAll('button')].map(x => x.textContent), retry: retry.textContent } : null; })()`, 40000).catch(() => null);
    await s.screenshot('overseer-sign-in-retry');
    check('a request Overseer could not answer because its account is signed out says so on one card with Sign in, and offers Retry', !!failed && /is signed out/.test(failed.card) && failed.buttons.join() === 'Sign in' && failed.retry === 'Retry', failed);
    fs.writeFileSync(overseerMode, 'overseer');
    const asked = session().messages.filter(m => m.source === 'owner' && m.text === words).pop();
    await view.eval(`document.querySelector('.home-msg[data-id="${asked.id}"]').scrollIntoView({ block: 'center' })`);
    { const at = await s.webviewPoint(view, `.home-msg[data-id="${asked.id}"] .req-retry`); await cdp.click(at.x, at.y); }
    const answered = await view.waitFor(`[...document.querySelectorAll('#home-conv .home-msg.from-overseer')].length > 0`, 40000).catch(() => false);
    const copies = session().messages.filter(m => m.source === 'owner' && m.text === words).length;
    const retryGone = await view.eval(`(() => { const r = [...document.querySelectorAll('#home-conv .home-msg.from-owner')].pop()?.querySelector('.req-retry'); return !r || !r.checkVisibility(); })()`);
    await s.screenshot('overseer-retried');
    check('Retry sends the same words once: Overseer answers, the message is in the conversation once, and Retry is gone', answered && copies === 1 && retryGone, { answered, copies, retryGone });

    // ---- 3. A Continuity setting flipped: the conversation stays.
    const shownBefore = await view.eval(`[...document.querySelectorAll('#home-conv .home-msg')].filter(m => m.checkVisibility()).length`);
    s.ctl('settings.set', { values: { prefetch: false } });
    s.ctl('settings.set', { values: { prefetch: true } });
    await delay(2500);
    const shownToggle = await view.eval(`(() => { const list = document.querySelector('#home-conv'); return list && !list.hidden ? [...list.querySelectorAll('.home-msg')].filter(m => m.checkVisibility()).length : 0; })()`);
    check('flipping a Continuity setting leaves the conversation on screen', shownBefore > 0 && shownToggle >= shownBefore, { shownBefore, shownToggle });

    // ---- 4. An agent's chat: Stop in place of Send while it works; Retry on a failed turn.
    fs.writeFileSync(modeFile, 'menubar');
    const busy = s.ctl('task.create', { repo, harness: 'claude', prompt: 'busy: 90', title: 'busy agent', workspace_mode: 'worktree' });
    await until(() => s.ctl('state').runs.find(r => r.id === busy.run.id)?.status, st => st === 'running', 40000, 250);
    await s.selectRun(busy.run.id);
    const chat = await s.agentView(busy.run.id, { view: 'chat' });
    const agentStop = await chat.waitFor(`(() => { const b = document.querySelector('#agent-chat-view #send'); return b && b.dataset.mode === 'stop' && b.getAttribute('aria-label') === 'Stop' && !b.disabled ? b.title : null; })()`, 20000).catch(() => null);
    await s.screenshot('agent-working-stop');
    { const at = await s.webviewPoint(chat, '#agent-chat-view #send'); await cdp.click(at.x, at.y); }
    const agentStopped = await until(() => s.ctl('state').runs.find(r => r.id === busy.run.id)?.status, st => st === 'interrupted', 30000, 250);
    check('while an agent works with nothing typed, Send is Stop, and it stops the agent', !!agentStop && agentStopped === 'interrupted', { agentStop, agentStopped });

    const failing = s.ctl('task.create', { repo, harness: 'claude', prompt: 'fail', title: 'failing agent', workspace_mode: 'worktree' });
    await until(() => s.ctl('state').runs.find(r => r.id === failing.run.id)?.status, st => st === 'failed', 40000, 250);
    await s.selectRun(failing.run.id);
    const failChat = await s.agentView(failing.run.id, { view: 'chat' });
    const offered = await failChat.waitFor(`(() => { const b = document.querySelector('#agent-chat-view .turn-retry'); return b && b.checkVisibility() ? b.textContent : null; })()`, 20000).catch(() => null);
    await s.screenshot('agent-failed-retry');
    fs.writeFileSync(modeFile, 'echo');
    await delay(3000); // the retry starts seconds after the failed attempt did, so the two times differ
    { const at = await s.webviewPoint(failChat, '#agent-chat-view .turn-retry'); await cdp.click(at.x, at.y); }
    const done = await until(() => s.ctl('state').runs.find(r => r.id === failing.run.id)?.status, st => st === 'completed', 40000, 250);
    const turns = s.ctl('run.turns', { run_id: failing.run.id });
    check('a failed turn offers Retry, which sends the same turn once more (no second turn) and it completes', offered === 'Retry' && done === 'completed' && turns.length === 1 && turns[0].status === 'completed', { offered, done, turns: turns.map(t => t.status) });
    // The turn's time: from the retry to its end, as the daemon's own events time them.
    const timed = s.ctl('events.list', { run_id: failing.run.id, limit: 2000 }).events;
    const sentAgain = timed.find(e => e.kind === 'turn_retry'), ended = timed.filter(e => e.kind === 'turn_done').pop(), began = timed.find(e => e.kind === 'turn_started');
    const stamp = e => e.ts_ms || e.ts;
    const took = await failChat.waitFor(`(() => { const foot = [...document.querySelectorAll('#agent-chat-view .turn-foot')].filter(f => f.checkVisibility()).pop(); return foot && /Done/.test(foot.querySelector('.done').textContent) ? { shown: foot.querySelector('.dur').textContent, retry: OverseerUI.duration(${stamp(ended) - stamp(sentAgain)}), sinceFirst: OverseerUI.duration(${stamp(ended) - stamp(began)}) } : null; })()`, 20000).catch(() => null);
    check('the retried turn shows how long the retry took, not the time since the failed attempt began', !!took && took.shown === took.retry && took.retry !== took.sinceFirst, took);
    // ---- 5. (last: the daemon the app starts again has no fixture harness paths) A daemon restart: the conversation comes back, whole.
    const hello = s.ctl('hello');
    process.kill(hello.pid, 'SIGKILL');
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 40000, 'reconnected');
    const restored = await view.waitFor(`(() => { const list = document.querySelector('#home-conv'); const shown = list && !list.hidden ? [...list.querySelectorAll('.home-msg')].filter(m => m.checkVisibility()).length : 0; return shown >= ${shownBefore} ? shown : false; })()`, 30000).catch(() => false);
    await s.screenshot('after-daemon-restart');
    check('after a daemon restart the conversation is on screen again, whole', s.ctl('hello').pid !== hello.pid && restored >= shownBefore, { restored, shownBefore });

  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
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
