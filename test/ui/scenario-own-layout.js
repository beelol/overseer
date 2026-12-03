// Packaged-UI scenario for AC-244 (opening an agent leaves your layout alone), fixture agents only.
// The owner has two editor groups of their own files and the secondary side bar open. Selecting an
// agent with no changes, then one with changes (review and chat), then home (New Agent) keeps both
// groups with their tabs and the secondary side bar: Overseer opens beside them. Its intentional
// open remembers only Overseer's requested startup side bar. (The Overseer layout, which takes the
// whole window, is scenario-overseer-window.js.)
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('own-layout');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'own-repo'), { dirty: false });
    const wsFile = path.join(s.root, 'own.code-workspace');
    fs.writeFileSync(wsFile, JSON.stringify({ folders: [{ path: repo }], settings: {} }, null, 2));
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'workbench.editor.enablePreview': false, 'workbench.editor.enablePreviewFromQuickOpen': false,
      'overseer.sideBar.openOnStartup': null });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.install(latestVsix());
    s.launch(wsFile, { OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    // The standalone app (STANDALONE-AC-03): the owner's layout is the app's fixed slots (Agent view |
    // Agent grid | Overseer chat), with no file groups, breadcrumbs, secondary side bar or panel of the
    // owner's own to keep. AC-244 then reads: opening an agent (with or without changes) and opening
    // New Agent never change that layout; the Agent opens in the Agent view slot, Overseer stays right.
    const layout = async () => {
      const dom = await cdp.evalWorkbench(`(() => {
        const vis = sel => { const e = document.querySelector(sel); return !!e && e.offsetWidth > 0 && e.offsetHeight > 0 && getComputedStyle(e).display !== 'none' && !e.classList.contains('hidden'); };
        const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(g => g.offsetParent).map(g => g.getBoundingClientRect()).sort((x, y) => x.left - y.left);
        return { auxiliary: vis('.part.auxiliarybar'), panel: vis('.part.panel'), breadcrumbs: [...document.querySelectorAll('.part.editor .breadcrumbs-control')].filter(b => b.offsetHeight > 0 && getComputedStyle(b).display !== 'none' && !b.classList.contains('hidden')).length,
          widths: groups.map(r => Math.round(r.width)) };
      })()`);
      return { ...dom, slots: (await s.editorSlots()).map(slot => slot.map(l => l.replace(/^\*/, ''))) };
    };
    // The host can name a slot a moment before the window has drawn it, so the drawn widths count too:
    // the Agent view takes about two thirds (scenario-standalone-identity.js).
    const sized = ([agent, chat, ...more]) => more.length === 0 && Math.abs(agent / (agent + chat) - 0.66) < 0.03;
    const undecorated = l => !l.auxiliary && !l.panel && l.breadcrumbs === 0;
    const fixed = l => undecorated(l) && l.slots.length === 2 && sized(l.widths) && l.slots[1].includes('Overseer') && !l.slots[0].includes('Overseer');
    // AC-66: with no Agent there is no Agent view; Overseer chat has the whole width.
    const alone = l => undecorated(l) && l.slots.length === 1 && l.widths.length === 1 && l.slots[0].includes('Overseer');
    const start = await until(layout, alone, 30000, 200);
    check('the fixed slots at startup with no Agent: Overseer chat alone, the full width; no breadcrumbs, secondary side bar or panel', alone(start), start);
    const primaryReady = await s.editorView(`window.__overseer?.mode() === 'composer'`).then(() => true, () => false);
    check('the primary renders in its slot', primaryReady);
    await s.screenshot('startup-overseer-editors');
    const norm = text => { const o = JSON.parse(text); if (o['extensions.autoUpdate'] === false) o['extensions.autoUpdate'] = 'off'; return JSON.stringify(o); };
    const settingsBefore = norm(fs.readFileSync(settingsFile, 'utf8'));
    fs.writeFileSync(modeFile, 'echo');
    const quiet = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', prompt: 'Say hello.', title: 'Say hello' });
    const edits = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "sed -i '' 's/^L2: original$/L2: edited/' a.txt"], prompt: '', title: 'Edit a file' });
    for (let i = 0; i < 40 && !['completed', 'waiting_for_user'].includes(s.ctl('state').runs.find(r => r.id === quiet.run.id).status); i++) await delay(300);
    // The first Agent's layout (Agent view left, Overseer chat right) is the one every later Agent keeps.
    let first;
    const kept = l => { if (!first && fixed(l)) first = l; return fixed(l) && l.widths.length === first.widths.length && l.widths.every((w, i) => Math.abs(w - first.widths[i]) <= 8); };

    await cdp.command('Overseer: Open Overseer View');
    const checkAgentLayout = async (run, title, screenshot) => {
      await s.selectRun(run.id);
      const agent = await s.agentView(run.id);
      const chat = await agent.eval("document.body.dataset.view === 'chat'");
      const current = await until(layout, l => l.slots[0].includes(title) && fixed(l), 30000, 200);
      check(`${title} opens Chat in the Agent view slot, Overseer chat stays right, and the layout is unchanged`, chat && current.slots[0].includes(title) && kept(current), { current, first });
      await s.screenshot(screenshot);
    };
    await checkAgentLayout(quiet.run, 'Agent: Say hello', 'chat-without-changes');
    await checkAgentLayout(edits.run, 'Agent: Edit a file', 'chat-with-changes');
    const review = await s.agentView(edits.run.id, { view: 'diffs' });
    await review.waitFor("document.querySelectorAll('.diff-file').length > 0", 20000);
    await s.agentView(edits.run.id, { view: 'chat' });
    const withChat = await layout();
    check('Diffs and Chat stay inside the Agent view; the layout is unchanged', kept(withChat) && withChat.slots[0].includes('Agent: Edit a file'), withChat);

    await cdp.command('Overseer: New Agent');
    // Waited on, not timed: the empty Agent view taking its slot.
    const l3 = await until(layout, l => l.slots[0].includes('New agent') && fixed(l), 30000, 200);
    // AC-66: New Agent opens an empty Agent view in the Agent view's slot; the composer on the right starts it.
    check('New Agent keeps the layout: an empty Agent view in its slot, Overseer chat on the right', kept(l3) && l3.slots[0].includes('New agent'), l3);
    await s.screenshot('home-beside');

    const settingsAfter = JSON.parse(norm(fs.readFileSync(settingsFile, 'utf8')));
    const settingsBeforeWithoutStartup = JSON.parse(settingsBefore);
    delete settingsBeforeWithoutStartup['overseer.sideBar.openOnStartup'];
    const rememberedStartupSideBar = settingsAfter['overseer.sideBar.openOnStartup'] === true;
    delete settingsAfter['overseer.sideBar.openOnStartup'];
    // With the daemon's shared client preferences (command-center.js overseerAccount), the resolved
    // Overseer account is no longer written to VS Code settings; an older daemon still writes it.
    const resolvedChatAccount = settingsAfter['overseer.chat.account'] === undefined || settingsAfter['overseer.chat.account'] === 'system-claude';
    delete settingsAfter['overseer.chat.account'];
    delete settingsBeforeWithoutStartup['overseer.chat.account'];
    const canonical = value => JSON.stringify(value, Object.keys(value).sort());
    check('only the expected Overseer startup-side-bar (and, without shared preferences, chat-account) settings changed',
      rememberedStartupSideBar && resolvedChatAccount && canonical(settingsAfter) === canonical(settingsBeforeWithoutStartup),
      { rememberedStartupSideBar, resolvedChatAccount, changed: [...new Set([...Object.keys(settingsAfter), ...Object.keys(settingsBeforeWithoutStartup)])].filter(k => JSON.stringify(settingsAfter[k]) !== JSON.stringify(settingsBeforeWithoutStartup[k])).map(k => [k, settingsBeforeWithoutStartup[k], settingsAfter[k]]) });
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
