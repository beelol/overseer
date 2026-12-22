// Packaged-UI scenario (fixture runs only, no paid turn): an agent opens every time it is clicked,
// and Overseer chat stays Overseer's.
//   1. A click shows the Agent's view; after its view was closed, the next click shows it again.
//   2. Two quick clicks on different agents end on the second, even while the first is still opening.
//   3. An agent whose files cannot be read shows its title and a plain sentence: no empty slot, no toast.
//      One whose folder was deleted opens its own chat with its history, read-only: one line and
//      Remove agent in place of the reply box, no toast, no "not ready yet", and a turn to it is
//      refused. Its grid tile says the same line with Remove agent; Remove agent archives it.
//   4. Go Back, Go Forward and Reopen Closed Editor leave the pieces as they are.
//   5. An agent Overseer starts leaves the shown agent and the keyboard where they are.
//   6. Overseer chat and an Agent view open independently, ten times in a row, and after either was closed.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot, until } = require('./harness');

(async () => {
  const s = new Session('agent-opens-every-time');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'shop-api'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'overseer');
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/agy',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,FIXTURE_WORKER_MS', FIXTURE_WORKER_MS: '9000',
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');

    const state = () => s.ctl('state');
    const runOf = id => state().runs.find(r => r.id === id);
    const start = (title, program, args) => s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program, args, prompt: '', title }).run.id;
    const totals = start('Checkout totals', '/bin/sleep', ['900']);
    const stock = start('Stock sync', '/bin/sleep', ['900']);
    const emails = start('Refund emails', '/bin/sleep', ['900']);
    // An agent that finished a turn, so its chat has something to show.
    fs.writeFileSync(modeFile, 'echo');
    const rounding = s.ctl('task.create', { repo, harness: 'claude', workspace_mode: 'worktree', prompt: 'Round every price to whole cents', title: 'Price rounding' }).run.id;
    const taxes = start('Tax tables', '/usr/bin/true', []);
    const working = [totals, stock, emails];
    const ended = (st, id) => !['queued', 'starting', 'running'].includes(st.runs.find(r => r.id === id)?.status);
    await until(() => state(), st => working.every(id => st.runs.find(r => r.id === id)?.status === 'running') && ended(st, rounding) && ended(st, taxes), 30000, 200);
    fs.writeFileSync(modeFile, 'overseer');

    // What the editor area holds, by slot, from the extension host (the standalone app has no tab strip).
    const tabs = () => s.hostProbe.tabs();
    const agentTabs = async () => (await tabs()).filter(t => /overseer\.review$/.test(t.viewType || '')).map(t => t.label);
    const pieces = async () => (await tabs()).map(t => `${t.column}:${t.label}`).sort();
    const emptyAnchor = async () => (await tabs()).some(t => String(t.uri || '').startsWith('overseer-inspection:'));
    // Toasts about an agent or an error (the fixture's own "Installing…" notices are not).
    const toasts = async () => (await cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast .notification-list-item-message')].map(e => e.textContent)`)).filter(text => /^Overseer:|worktree|agent/i.test(text));
    const only = async (title, ms = 20000) => {
      const want = ['Agent: ' + title];
      const got = await until(agentTabs, labels => JSON.stringify(labels) === JSON.stringify(want), ms, 150);
      return { ok: JSON.stringify(got) === JSON.stringify(want), got };
    };
    const selectedRow = async () => (await s.agentRows()).filter(r => r.selected).map(r => r.label);
    const command = (id, args = []) => s.hostProbe.command(id, args, 30000);

    await cdp.command('Overseer: Talk to Overseer');
    const chat = await s.editorView(`!!document.getElementById('home') && !!document.getElementById('task')`);
    await s.openOverseerView();

    // ---------- 1. A click shows the agent; closed, the next click shows it again.
    await s.selectAgent('Checkout totals', { runId: totals });
    let shown = await only('Checkout totals');
    check('a click on an agent shows its Agent view, beside Overseer chat', shown.ok && (await tabs()).some(t => t.label === 'Overseer') && !(await emptyAnchor()), { shown, pieces: await pieces() });

    await command('overseer.closeAgentView');
    const closed = await until(agentTabs, labels => labels.length === 0, 15000, 150);
    await s.clickAgentRow('Checkout totals', { settle: 0 });
    await s.agentView(totals);
    shown = await only('Checkout totals');
    check('after its Agent view was closed, a click on the same agent opens it again', closed.length === 0 && shown.ok && !(await emptyAnchor()), { closed, shown });

    // ---------- 2. Two quick clicks end on the second.
    await s.clickAgentRow('Stock sync', { settle: 0 });
    await s.clickAgentRow('Refund emails', { settle: 0 });
    await s.agentView(emails);
    shown = await only('Refund emails');
    check('two quick clicks on different agents end on the second', shown.ok && (await selectedRow()).includes('Refund emails'), { shown, selected: await selectedRow() });

    // An agent whose worktree folder is not there: while it works, Overseer waits for the folder.
    const folderOf = id => state().workspaces.find(w => w.id === runOf(id).workspace_id).path;
    const stockFolder = folderOf(stock), roundingFolder = folderOf(rounding), taxesFolder = folderOf(taxes);
    if (![stockFolder, roundingFolder, taxesFolder].every(folder => folder.startsWith(s.root))) throw new Error('a worktree is outside the fixture');
    fs.rmSync(stockFolder, { recursive: true, force: true });
    fs.rmSync(roundingFolder, { recursive: true, force: true });
    // A folder that is there and is no longer the agent's worktree: its files cannot be read.
    fs.rmSync(taxesFolder, { recursive: true, force: true });
    fs.mkdirSync(taxesFolder);

    await s.clickAgentRow('Stock sync', { settle: 0 });
    const opening = await cdp.webview(`document.body.dataset.overseerAgentOpening === 'opening' && document.querySelector('h1')?.textContent === 'Stock sync'`, 10000);
    const openingText = await opening.eval(`document.querySelector('main').innerText`);
    await s.screenshot('opening');
    const whileOpening = { labels: await agentTabs(), anchor: await emptyAnchor(), text: openingText };
    check('an agent whose files are slow shows its title and that it is opening, at once', whileOpening.labels.join() === 'Agent: Stock sync' && !whileOpening.anchor && /Stock sync/.test(openingText) && /Opening/.test(openingText), whileOpening);

    const clickedAt = Date.now();
    await s.clickAgentRow('Checkout totals', { settle: 0 });
    await s.agentView(totals);
    shown = await only('Checkout totals');
    const tookMs = Date.now() - clickedAt;
    check('a click on another agent while the first is still opening shows the second without waiting for the first', shown.ok && tookMs < 8000, { shown, tookMs });

    // ---------- 3. An agent that cannot be shown says so in plain words.
    await s.clickAgentRow('Tax tables', { settle: 0 });
    const problem = await cdp.webview(`document.body.dataset.overseerAgentOpening === 'problem' && document.querySelector('h1')?.textContent === 'Tax tables'`, 20000);
    const problemText = await problem.eval(`document.querySelector('main').innerText`);
    await delay(800);
    await s.screenshot('cannot-open');
    const unread = { labels: await agentTabs(), anchor: await emptyAnchor(), text: problemText, toasts: await toasts() };
    check('an agent whose files cannot be read shows its title and a plain sentence: no empty slot, no toast, no error text',
      unread.labels.join() === 'Agent: Tax tables' && !unread.anchor && /files could not be read/.test(problemText) && !/Error|ENOENT|\bat \w+ \(|\/private\//.test(problemText) && unread.toasts.length === 0, unread);

    // An agent whose folder was deleted opens its own chat, read-only.
    await s.clickAgentRow('Price rounding', { settle: 0 });
    const gone = await cdp.webview(`document.body.dataset.folderDeleted === '1' && document.body.dataset.runId === ${JSON.stringify(rounding)} && !!document.getElementById('remove-agent')`, 20000);
    await gone.waitFor(`/Round every price/.test(document.body.innerText)`, 15000).catch(() => {});
    await delay(800);
    await s.screenshot('folder-missing');
    const said = { labels: await agentTabs(), anchor: await emptyAnchor(), selected: await selectedRow(), toasts: await toasts(),
      ...(await gone.eval(`({ line: document.getElementById('folder-deleted').firstChild.textContent, remove: document.getElementById('remove-agent').checkVisibility() && document.getElementById('remove-agent').textContent,
        history: /Round every price/.test(document.body.innerText), box: !!document.querySelector('textarea'), retry: !!document.querySelector('.turn-retry, .msg-actions, #more'), words: document.body.innerText })`)) };
    let refused = '';
    try { s.ctl('run.follow_up', { run_id: rounding, prompt: 'and the dollars' }); } catch (error) { refused = error.message; }
    check('an agent whose folder was deleted opens its own chat with its history, read-only: one line and Remove agent, no toast, no "not ready yet", no error text',
      said.labels.join() === 'Agent: Price rounding' && !said.anchor && said.selected.join() === 'Price rounding' && said.line === 'Its folder was deleted' && said.remove === 'Remove agent'
        && said.history && !said.box && !said.retry && said.words.split('Its folder was deleted').length === 2 && !/folder is missing|worktree is not ready|ENOENT|\/private\//.test(said.words) && said.toasts.length === 0, said);
    check('a turn to it is refused by the daemon', /folder was deleted/.test(refused), refused);

    await s.clickAgentRow('Refund emails', { settle: 0 });
    await s.agentView(emails);
    shown = await only('Refund emails');
    check('the next click on a working agent shows it in place of that page', shown.ok, shown);

    // ---------- 4. Editor history never changes the pieces.
    const before = await pieces();
    for (const id of ['workbench.action.navigateBack', 'workbench.action.navigateBack', 'workbench.action.navigateForward', 'workbench.action.navigateLast', 'workbench.action.reopenClosedEditor', 'workbench.action.openPreviousRecentlyUsedEditor']) await command(id);
    await delay(1200);
    const after = await pieces();
    await s.agentView(emails);
    check('Go Back, Go Forward and Reopen Closed Editor leave the Agent view and Overseer chat as they are', JSON.stringify(after) === JSON.stringify(before) && !(await emptyAnchor()), { before, after });

    // ---------- 5. An agent Overseer starts leaves the view and the keyboard alone.
    const typing = `document.activeElement?.id === 'task' && document.hasFocus()`;
    const typeToOverseer = async text => {
      if (!(await chat.eval(typing))) {
        await command('overseer.talk');
        await chat.waitFor(`document.querySelector('#target')?.dataset.target === 'overseer' && document.getElementById('task')?.checkVisibility()`);
        const p = await s.webviewPoint(chat, '#task');
        await cdp.click(p.x, p.y);
      }
      await chat.waitFor(typing);
      await cdp.type(text);
      await chat.waitFor(`document.getElementById('task')?.value === ${JSON.stringify(text)}`);
      await cdp.key('Enter');
    };
    const known = new Set(state().runs.map(r => r.id));
    fs.writeFileSync(modeFile, 'worker');
    await typeToOverseer('Someone should write the release notes');
    const yes = '#home-conv .proposal:not(.answered) [data-proposal="yes"]';
    await chat.waitFor(`!!document.querySelector(${JSON.stringify(yes)})`, 40000);
    await chat.eval(`document.querySelector(${JSON.stringify(yes)}).scrollIntoView({ block: 'center' })`);
    await delay(300);
    { const p = await s.webviewPoint(chat, yes); await cdp.click(p.x, p.y); }
    // The owner goes on typing in Overseer chat while the agent starts.
    { const p = await s.webviewPoint(chat, '#task'); await cdp.click(p.x, p.y); }
    await chat.waitFor(typing);
    await cdp.type('and then');
    const notes = await until(() => state().runs.find(r => !r.parent_run_id && !known.has(r.id) && r.harness === 'claude' && r.id !== state().overseer?.run_id), Boolean, 40000, 200);
    if (!notes) throw new Error('Overseer did not start the agent');
    await until(() => runOf(notes.id)?.status, status => !['queued', 'starting'].includes(status), 20000, 200);
    fs.writeFileSync(modeFile, 'overseer');
    await delay(4000);
    const stayed = { agent: await agentTabs(), selected: await selectedRow(), typing: await chat.eval(typing), draft: await chat.eval(`document.getElementById('task').value`), focused: await s.focusedEditor(), mode: await chat.eval(`window.__overseer.mode()`), started: runOf(notes.id)?.title };
    await s.screenshot('overseer-started-an-agent');
    check('an agent Overseer starts leaves the shown agent, the selection and the keyboard in Overseer chat as they were',
      stayed.agent.join() === 'Agent: Refund emails' && stayed.selected.join() === 'Refund emails' && stayed.typing === true && stayed.draft === 'and then' && stayed.focused === 'Overseer' && stayed.mode === 'composer', stayed);

    // Finishing inserts a To review group above the project. Opening the finished agent
    // removes it. Wait for both layouts so neither moves a row between measuring and clicking.
    const inReview = rows => rows.some(r => r.group === 'To review' && r.label === stayed.started);
    if (!await until(async () => inReview(await s.agentRows()))) throw new Error('The new agent never appeared in To review');
    await s.clickAgentRow(stayed.started, { settle: 0 });
    await s.agentView(notes.id);
    shown = await only(stayed.started);
    const reviewed = await until(async () => {
      const rows = await s.agentRows();
      return !inReview(rows) && rows.some(r => r.label === stayed.started && r.selected);
    });
    if (!reviewed) throw new Error('The new agent did not stay selected after leaving To review');
    await s.screenshot('owner-clicked-the-new-agent');
    check('the owner\'s own click on the new agent shows it', shown.ok && await chat.eval(`window.__overseer.mode()`) === 'composer', shown);

    // ---------- 6. Overseer chat and an Agent view, each opened ten times in a row.
    const rounds = [];
    for (let i = 0; i < 10; i++) {
      const [title, id] = i % 2 ? ['Refund emails', emails] : ['Checkout totals', totals];
      await s.clickAgentRow(title, { settle: 0 });
      await s.agentView(id);
      const agent = await only(title);
      const chatKept = (await tabs()).filter(t => t.label === 'Overseer').length === 1 && await chat.eval(`window.__overseer.mode()`) === 'composer';
      await command('overseer.talk');
      await s.waitFocusedEditor('Overseer');
      const agentKept = (await agentTabs()).join() === 'Agent: ' + title && !(await emptyAnchor());
      rounds.push({ title, agent: agent.ok, chatKept, agentKept });
    }
    check('ten times in a row, a click on an agent shows it and Overseer chat opens, neither changing the other', rounds.every(r => r.agent && r.chatKept && r.agentKept), rounds.filter(r => !(r.agent && r.chatKept && r.agentKept)));

    await command('overseer.closeAgentView');
    await until(agentTabs, labels => labels.length === 0, 15000, 150);
    await command('overseer.talk');
    await s.waitFocusedEditor('Overseer');
    await delay(800);
    const alone = { agent: await agentTabs(), anchor: await emptyAnchor(), overseer: (await tabs()).filter(t => t.label === 'Overseer').length };
    check('with the Agent view closed, Overseer chat opens alone: no Agent view comes back and no empty slot', alone.agent.length === 0 && !alone.anchor && alone.overseer === 1, alone);

    await s.clickAgentRow('Checkout totals', { settle: 0 });
    await s.agentView(totals);
    await s.hostProbe.closeEditors('^Overseer$', true);
    await until(tabs, list => !list.some(t => t.label === 'Overseer'), 15000, 150);
    await command('overseer.talk');
    await s.waitFocusedEditor('Overseer');
    const reopened = { agent: await agentTabs(), overseer: (await tabs()).filter(t => t.label === 'Overseer').length, anchor: await emptyAnchor() };
    check('after Overseer chat was closed, it opens again and the Agent view stays', reopened.agent.join() === 'Agent: Checkout totals' && reopened.overseer === 1 && !reopened.anchor, reopened);

    // ---------- 7. The grid's tile of the agent whose folder is gone says the same with Remove agent, and is not busy.
    await s.showGridFrom(chat);
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && document.body.dataset.mode === 'grid'`);
    const tileOf = `document.querySelector('.agent-grid-tile[data-run=${JSON.stringify(rounding)}]')`;
    await grid.waitFor(`${tileOf}?.dataset.problem === 'plain'`, 30000).catch(() => {});
    const tile = await grid.eval(`(() => { const t = ${tileOf}; return t ? { busy: t.getAttribute('aria-busy'), problem: t.dataset.problem, text: t.innerText, buttons: [...t.querySelectorAll('button')].filter(b => b.checkVisibility() && b.textContent).map(b => b.textContent) } : null; })()`);
    await s.screenshot('grid-folder-missing');
    check('its grid tile says the same line with Remove agent, and is not busy', tile?.busy === 'false' && tile.problem === 'plain' && /Its folder was deleted/.test(tile.text) && tile.buttons.includes('Remove agent')
      && !tile.buttons.includes('Open chat') && !tile.buttons.includes('Retry') && !/Agent unavailable|not ready|folder is missing/.test(tile.text) && (await toasts()).length === 0, tile);
    await grid.eval(`[...${tileOf}.querySelectorAll('button')].find(b => b.textContent === 'Remove agent').click()`);
    const removed = await until(() => state(), st => !!st.tasks.find(t => t.id === runOf(rounding).task_id)?.archived_ms, 15000, 200).then(() => true, () => false);
    await grid.waitFor(`!${tileOf}`, 10000).catch(() => {});
    const gonePicked = { archived: removed, tile: await grid.eval(`!!${tileOf}`), agent: await agentTabs() };
    check('Remove agent archives it, as the agents list does, and its tile leaves the grid', gonePicked.archived && !gonePicked.tile && !gonePicked.agent.includes('Agent: Price rounding'), gonePicked);

    check('no renderer exceptions', cdp.errors.length === 0, cdp.errors);
    for (const id of working) { try { s.ctl('run.interrupt', { run_id: id }); } catch { /* already ended */ } }
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { result.tabs = await s.hostProbe.tabs(); await s.screenshot('error'); } catch { /* the app is gone */ }
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
