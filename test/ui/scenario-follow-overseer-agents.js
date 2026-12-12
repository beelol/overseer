// Packaged-UI scenario (fixture runs only, no paid turn): "Follow Overseer's agents", the eye in
// Overseer chat.
//   1. Off (the default): Overseer starting or messaging an agent changes no view, selection or
//      focus, with the Agent view empty and with an agent shown.
//   2. The eye is one toggle in the message box, with its neighbours' size; it and the Agent view's own Follow never
//      change each other.
//   3. On: the Agent view shows the agent Overseer started, then the one it messaged; the keyboard
//      stays in Overseer chat; the owner's own click wins until Overseer next acts.
//   4. The state is stored once and survives a restart.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot, until } = require('./harness');

(async () => {
  const s = new Session('follow-overseer-agents');
  const result = { checks: [], closeUps: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const settingsFile = path.join(s.profile, 'User/settings.json');
  const SETTING = 'overseer.chat.followOverseerAgents';
  try {
    const repo = makeRepo(path.join(s.root, 'shop-api'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    const env = {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/agy',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_WORKER_MS', FIXTURE_WORKER_MS: '3000',
    };
    s.launch(repo, env);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    const state = () => s.ctl('state');
    const runOf = id => state().runs.find(r => r.id === id);
    const turns = id => s.ctl('run.turns', { run_id: id }).length;
    // Checkout totals takes messages (the fixture harness); Stock sync is a program that keeps working.
    const totals = s.ctl('task.create', { repo, harness: 'claude', prompt: 'add up the checkout totals', title: 'Checkout totals' }).run.id;
    const stock = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sleep', args: ['900'], prompt: '', title: 'Stock sync' }).run.id;
    await until(() => runOf(totals)?.status, status => status === 'completed', 30000, 200);
    fs.writeFileSync(modeFile, 'worker');

    const tabs = () => s.hostProbe.tabs();
    const agentTabs = async () => (await tabs()).filter(t => /overseer\.review$/.test(t.viewType || '')).map(t => t.label);
    const pieces = async () => (await tabs()).map(t => `${t.column}:${t.label}`).sort();
    const selectedRow = async () => (await s.agentRows()).filter(r => r.selected).map(r => r.label);
    const only = async (title, ms = 20000) => {
      const want = ['Agent: ' + title];
      const got = await until(agentTabs, labels => JSON.stringify(labels) === JSON.stringify(want), ms, 150);
      return JSON.stringify(got) === JSON.stringify(want);
    };
    const stored = () => JSON.parse(fs.readFileSync(settingsFile, 'utf8'));

    await cdp.command('Overseer: Talk to Overseer');
    let chat = await s.editorView(`!!document.getElementById('home') && !!document.getElementById('task')`);
    await s.openOverseerView();

    const typing = `document.activeElement?.id === 'task' && document.hasFocus()`;
    const draft = () => chat.eval(`document.getElementById('task').value`);
    const clickIn = async selector => { const p = await s.webviewPoint(chat, selector); await cdp.click(p.x, p.y); };
    const eye = '#follow-overseer-agents';
    const eyeOn = () => chat.eval(`document.querySelector(${JSON.stringify(eye)}).getAttribute('aria-pressed') === 'true'`);
    const clearDraft = () => chat.eval(`(() => { const t = document.getElementById('task'); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);

    /** The owner asks Overseer in its chat, says yes to what it proposes, and goes back to the input. */
    const askAndAgree = async text => {
      if (!(await chat.eval(typing))) await clickIn('#task');
      await chat.waitFor(typing);
      await clearDraft();
      await cdp.type(text);
      await chat.waitFor(`document.getElementById('task')?.value === ${JSON.stringify(text)}`);
      await cdp.key('Enter');
      const yes = '#home-conv .proposal:not(.answered) [data-proposal="yes"]';
      await chat.waitFor(`!!document.querySelector(${JSON.stringify(yes)})`, 40000);
      await chat.eval(`document.querySelector(${JSON.stringify(yes)}).scrollIntoView({ block: 'center' })`);
      await delay(300);
      await clickIn(yes);
      await clickIn('#task');
      await chat.waitFor(typing);
    };
    /** Overseer starts an agent at the owner's word; resolves to that agent once it is working. */
    const overseerStarts = async words => {
      const known = new Set(state().runs.map(r => r.id));
      await askAndAgree(`Someone should ${words}`);
      const started = await until(() => state().runs.find(r => !r.parent_run_id && !known.has(r.id) && r.harness === 'claude' && r.id !== state().overseer?.run_id), Boolean, 40000, 200);
      if (!started) throw new Error(`Overseer did not start an agent to ${words}`);
      await until(() => runOf(started.id)?.status, status => !['queued', 'starting'].includes(status), 20000, 200);
      return runOf(started.id);
    };
    /** Overseer sends Checkout totals a turn at the owner's word. */
    const overseerMessages = async words => {
      const before = turns(totals);
      await askAndAgree(`Tell Checkout totals to ${words}`);
      if (!(await until(() => turns(totals), n => n > before, 40000, 200) > before)) throw new Error('Overseer did not message Checkout totals');
    };
    /** What the owner sees and where the keyboard is, after typing a few more words into Overseer chat. */
    const seen = async () => {
      await delay(3000);
      await cdp.type('and then');
      return { pieces: await pieces(), agent: await agentTabs(), selected: await selectedRow(), typing: await chat.eval(typing), draft: await draft(), focused: await s.focusedEditor() };
    };
    const keyboardKept = view => view.typing === true && view.draft === 'and then' && view.focused === 'Overseer';

    // ---------- 1. Off: nothing on screen changes, with the Agent view empty and with an agent shown.
    const neighbours = await chat.eval(`(() => { const box = el => el.getBoundingClientRect(); const b = document.querySelector(${JSON.stringify(eye)}), more = document.querySelector('.composer-row [data-action="composer-more"]');
      const e = box(b), m = box(more), field = box(b.closest('.composer'));
      return { pressed: b.getAttribute('aria-pressed'), name: b.getAttribute('aria-label'), tip: b.title, visible: b.checkVisibility(), inBox: !!b.closest('.composer-row') && !b.closest('.composer-choices'), next: b.nextElementSibling === more,
        size: [e.width, e.height], neighbour: [m.width, m.height], middle: Math.abs((e.top + e.bottom) / 2 - (m.top + m.bottom) / 2), inside: e.left >= field.left && e.right <= field.right && e.top >= field.top && e.bottom <= field.bottom,
        count: document.querySelectorAll('[aria-label="Follow Overseer\\'s agents"]').length }; })()`);
    check('the eye is one toggle inside the message box, just left of "…", named "Follow Overseer\'s agents", its neighbours\' size, off by default',
      neighbours.pressed === 'false' && neighbours.name === 'Follow Overseer\'s agents' && neighbours.tip === 'Follow Overseer\'s agents' && neighbours.visible && neighbours.count === 1 && neighbours.inBox && neighbours.next
        && neighbours.size.join() === neighbours.neighbour.join() && neighbours.middle < 1 && neighbours.inside && stored()[SETTING] === undefined, neighbours);

    const emptyBefore = { pieces: await pieces(), agent: await agentTabs(), selected: await selectedRow() };
    const first = await overseerStarts('write the release notes');
    let view = await seen();
    check('off, Agent view empty: an agent Overseer starts changes no view, selects nothing and leaves the keyboard in Overseer chat',
      emptyBefore.agent.length === 0 && view.agent.length === 0 && view.pieces.join() === emptyBefore.pieces.join() && view.selected.length === 0 && keyboardKept(view), { started: first.title, emptyBefore, view });
    await overseerMessages('add tests');
    view = await seen();
    check('off, Agent view empty: a turn Overseer sends to an agent changes no view either',
      view.agent.length === 0 && view.pieces.join() === emptyBefore.pieces.join() && view.selected.length === 0 && keyboardKept(view), view);

    await s.clickAgentRow('Stock sync', { settle: 0 });
    await s.agentView(stock);
    const shownBefore = { ok: await only('Stock sync'), pieces: await pieces() };
    const second = await overseerStarts('draft the changelog');
    view = await seen();
    await s.screenshot('off-after-overseer-start');
    check('off, an agent shown: an agent Overseer starts leaves that agent, the selection and the keyboard as they were',
      shownBefore.ok && view.agent.join() === 'Agent: Stock sync' && view.pieces.join() === shownBefore.pieces.join() && view.selected.join() === 'Stock sync' && keyboardKept(view), { started: second.title, view });
    await overseerMessages('add edge cases');
    view = await seen();
    check('off, an agent shown: a turn Overseer sends to another agent leaves it too',
      view.agent.join() === 'Agent: Stock sync' && view.pieces.join() === shownBefore.pieces.join() && view.selected.join() === 'Stock sync' && keyboardKept(view), view);

    // ---------- 2. The eye and the Agent view's own Follow are separate.
    const agentView = await s.agentView(stock);
    const fileFollow = () => agentView.eval(`document.body.dataset.view`);
    const fileFollowBefore = await fileFollow();
    await clickIn(eye);
    await until(() => stored()[SETTING], value => value === true, 10000, 100);
    const turnedOn = { pressed: await eyeOn(), stored: stored()[SETTING], followNewRuns: stored()['overseer.followNewRuns'], agentViewShows: await fileFollow(), agent: await agentTabs() };
    check('a click turns the eye on: pressed, stored once, and the Agent view with its own Follow is untouched',
      turnedOn.pressed && turnedOn.stored === true && turnedOn.followNewRuns === false && turnedOn.agentViewShows === fileFollowBefore && turnedOn.agent.join() === 'Agent: Stock sync', turnedOn);

    await agentView.eval(`document.querySelector('#view-mode [data-view="follow"]').click()`);
    await agentView.waitFor(`document.body.dataset.view === 'follow'`, 10000);
    await delay(500);
    const reverse = { pressed: await eyeOn(), stored: stored()[SETTING], followNewRuns: stored()['overseer.followNewRuns'] };
    check('turning on the Agent view\'s Follow changes neither the eye nor its stored state', reverse.pressed && reverse.stored === true && reverse.followNewRuns === false, reverse);
    await agentView.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    await agentView.waitFor(`document.body.dataset.view === 'chat'`, 10000);

    // ---------- 3. On: the Agent view shows the agent Overseer acted on; the keyboard stays.
    const third = await overseerStarts('write the upgrade guide');
    await s.agentView(third.id);
    const followedStart = await only(third.title);
    view = await seen();
    await s.screenshot('on-after-overseer-start');
    check('on: the Agent view shows the agent Overseer started, Overseer chat stays and keeps the keyboard',
      followedStart && view.agent.join() === 'Agent: ' + third.title && view.pieces.some(p => /:Overseer$/.test(p)) && keyboardKept(view), { started: third.title, view });

    await overseerMessages('cover refunds');
    await s.agentView(totals);
    const followedMessage = await only('Checkout totals');
    view = await seen();
    check('on: the Agent view then shows the agent Overseer sent a turn to, the keyboard still in Overseer chat',
      followedMessage && view.agent.join() === 'Agent: Checkout totals' && keyboardKept(view), view);

    await s.clickAgentRow('Stock sync', { settle: 0 });
    await s.agentView(stock);
    const picked = await only('Stock sync');
    await delay(4000);
    const kept = await agentTabs();
    check('on: the owner\'s own click on another agent wins and stays', picked && kept.join() === 'Agent: Stock sync', { kept });
    await overseerMessages('cover discounts');
    await s.agentView(totals);
    check('on: the next turn Overseer sends shows that agent again', await only('Checkout totals'), await agentTabs());

    // ---------- Close-ups of the eye, on and off, dark and light.
    await clearDraft();
    const closeUp = async label => {
      await delay(400);
      const at = await s.webviewPoint(chat, eye);
      result.closeUps[label] = { file: path.basename(await s.screenshot(label)), at };
    };
    const theme = async name => {
      fs.writeFileSync(settingsFile, JSON.stringify({ ...stored(), 'workbench.colorTheme': name }, null, 2));
      await chat.waitFor(`document.body.classList.contains(${JSON.stringify(name === 'Overseer Light' ? 'vscode-light' : 'vscode-dark')})`, 20000);
      await delay(800);
    };
    await closeUp('eye-on-dark');
    await clickIn(eye); await clickIn('#task');
    await until(() => stored()[SETTING], value => value === false, 10000, 100);
    check('a second click turns the eye off again, stored', !(await eyeOn()) && stored()[SETTING] === false);
    await closeUp('eye-off-dark');
    await theme('Overseer Light');
    await closeUp('eye-off-light');
    await clickIn(eye); await clickIn('#task');
    await until(() => stored()[SETTING], value => value === true, 10000, 100);
    await closeUp('eye-on-light');
    await theme('Overseer Dark');

    // ---------- 4. The stored state survives a restart.
    for (const id of [stock, first.id, second.id, third.id]) { try { s.ctl('run.interrupt', { run_id: id }); } catch { /* already ended */ } }
    check('no renderer exceptions', cdp.errors.length === 0, cdp.errors);
    await s.quit(); await s.stopDaemonAndWait();
    s.launch(repo, env); cdp = await s.connect(); await s.waitOnline(60000);
    await cdp.command('Overseer: Talk to Overseer');
    chat = await s.editorView(`!!document.getElementById('home') && !!document.getElementById('task') && !document.getElementById('view-mode')`);
    const afterRestart = await chat.waitFor(`document.querySelector(${JSON.stringify(eye)})?.getAttribute('aria-pressed') === 'true'`, 30000).then(() => true, () => false);
    check('after the app was quit and opened again, the eye is still on', afterRestart && stored()[SETTING] === true, { stored: stored()[SETTING] });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
