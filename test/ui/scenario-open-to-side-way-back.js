// Open to the Side, from an agent's row in the Hierarchy, opens that agent's chat beside the rest in
// the app's own Agent chat window (its Send back returns it to the Agent view's Chat tab), and Overseer
// chat stays in sight in its slot (the Hierarchy's click-path audit: the agent's chat opened
// over Overseer chat's slot, and with no tab strip nothing brought Overseer chat back). The Agent grid
// opened right after it waits for that window to settle and opens. The hidden
// isolated standalone app, a generic fixture program only (no paid turn). Screenshots in Overseer Dark and Light.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('open-to-side-way-back');
  const result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false, 'window.menuStyle': 'custom', 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const agent = (title, line, file) => s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh', args: ['-c', `echo "${line}"; echo ${file} >> ${file}.txt`], prompt: '', title }).run.id;
    const id = agent('Site header', 'Site header says hello', 'header');
    const other = agent('Site footer', 'Site footer says hello', 'footer');
    await until(() => s.ctl('state').runs.filter(r => [id, other].includes(r.id)).map(r => r.status), st => st.length === 2 && st.every(x => x === 'completed'), 60000, 250);
    await s.openOverseerView();
    await until(() => s.agentRows(), v => ['Site header', 'Site footer'].every(t => v.some(r => r.label === t)), 30000, 250);
    // As in the audit: another agent is selected, so the Agent view has its slot beside Overseer chat.
    await s.selectAgent('Site footer', { runId: other });
    await s.agentView(other);
    // Overseer chat's slot: the editor group whose tabs include Overseer chat, and its active tab.
    const chatSlot = async () => (await s.editorSlots()).find(slot => slot.some(label => /^\*?Overseer$/.test(label)));
    const before = await chatSlot();

    // ---------- Right-click the agent's row, Open to the Side (a menu drawn in the window).
    const ITEMS = `(() => { const out = []; const walk = root => { for (const e of root.querySelectorAll('*')) { if (e.classList && e.classList.contains('action-label') && e.closest('.monaco-menu') && e.getBoundingClientRect().width > 0) out.push(e); if (e.shadowRoot) walk(e.shadowRoot); } }; walk(document); return out; })()`;
    const openToSide = async title => {
      const pt = await cdp.waitFor(`(() => { const r = [...document.querySelectorAll('.monaco-list-row')].filter(r => r.offsetParent && r.querySelector('.label-name')?.textContent.trim() === ${JSON.stringify(title)}).pop(); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.left + 60, y: b.top + b.height / 2 }; })()`, 10000, 'row');
      await cdp.click(pt.x, pt.y, { button: 'right' });
      const item = await cdp.waitFor(`(() => { const a = ${ITEMS}.find(a => /^Open to the Side/.test(a.getAttribute('aria-label') || a.textContent.trim())); if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; })()`, 8000, 'Open to the Side');
      await cdp.move(item.x, item.y); await delay(250); await cdp.click(item.x, item.y); await delay(400);
      if (await cdp.evalWorkbench(`${ITEMS}.length > 0`)) await cdp.key('Enter');
    };
    await openToSide('Site header');
    // The agent's chat opens somewhere: its own view, showing that agent.
    const chat = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(id)} && /says hello/.test(document.body.innerText)`, 30000).then(() => true, () => false);
    await delay(1500);
    const after = await chatSlot();
    const windows = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.isVisible()).map(w => w.getTitle())`);
    const shown = await windows();
    check('Open to the Side opens the agent\'s chat', chat, { windows: shown });
    check('Overseer chat stays in sight in its slot: nothing covers it', !!after && after.some(label => label === '*Overseer') && !after.some(label => /Site header/.test(label)), { before, after, slots: await s.editorSlots() });
    const mainTitle = await cdp.evalWorkbench('document.title');
    check('the agent\'s chat is the app\'s own Agent chat window, beside the main window', shown.some(t => t !== mainTitle && /Site header|Agent chat/i.test(t)), { windows: shown, mainTitle });
    await s.screenshot('main-window-after-open-to-side');
    await s.inToolWindow(/Site header|Agent chat/i, () => s.screenshot('agent-chat-window'), 5000).catch(error => s.note('window shot', error.message));
    // The same two pictures in Overseer Light.
    const settingsFile = path.join(s.profile, 'User/settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')), 'workbench.colorTheme': 'Overseer Light' }, null, 2)); await delay(2500);
    await s.screenshot('main-window-after-open-to-side-light');
    await s.inToolWindow(/Site header|Agent chat/i, () => s.screenshot('agent-chat-window-light'), 5000).catch(error => s.note('window shot', error.message));

    // ---------- The Agent grid opened at once after Open to the Side waits for the chat's window to
    // settle, and opens (it failed with "That editor group could not receive focus" while it moved).
    await s.hostProbe.command('overseer.windows.returnAgentChat', [], 30000).catch(error => s.note('send back', error.message));
    await until(windows, w => w && !w.some(t => /Agent chat/.test(t)), 15000, 250);
    await openToSide('Site footer');
    await s.hostProbe.command('overseer.toggleGrid', [], 60000).catch(error => s.note('toggle grid', error.message));
    const grid = await until(async () => (await s.hostProbe.tabs()).some(t => t.label === 'Agent grid'), Boolean, 20000, 250);
    const afterGrid = await windows();
    check('the Agent grid, opened right after Open to the Side, opens beside the agent\'s chat window', grid && afterGrid.some(t => /Agent chat: Site footer/.test(t)), { tabs: await s.hostProbe.tabs().then(t => t.map(x => x.label)), windows: afterGrid });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch {}
  }
  const failed = result.checks.filter(c => !c.ok);
  if (result.error || failed.length) { console.log('SCENARIO FAILED', result.error || '', failed.map(c => c.name).join('; ')); process.exit(1); }
  console.log(`SCENARIO PASSED ${result.checks.length} checks`, s.root);
  process.exit(0);
})();
