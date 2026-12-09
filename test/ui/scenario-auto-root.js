// EXCLUSIVE: its second window of the same standalone app has no host probe of its own, so its commands go through the real command palette.
// Packaged Auto root entry point: a user chooses Auto in the composer and the daemon selects
// the first model/effort before a fixture turn. The isolated profile and synthetic app-server
// spend no model tokens. The delegated child drives a real local headless browser and returns its
// retained artifact before the parent asks for the next unit (AUTO-AC-25).
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot, newAgentEnabled } = require('./harness');

(async () => {
  const s = new Session('auto-root');
  // VS Code: a second isolated profile on the same fixture daemon. Standalone (one private daemon
  // per profile): a second window of the same profile.
  const b = s.secondWindow('auto-root-second');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const cli = path.join(repoRoot, 'fixtures/fake-harness/account-cli.js');
  const app = path.join(repoRoot, 'fixtures/fake-harness/codex-app-fixture.js');
  const sys = path.join(s.root, 'desktop-home');
  const next = path.join(s.root, 'next-login');
  const trace = path.join(s.root, 'app-server-trace.txt');
  const quota = path.join(s.root, 'quota-mode.txt');
  const firstTurnGate = path.join(s.root, 'first-turn-release');
  const browser = process.env.OVERSEER_TEST_BROWSER ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'auto-fixture:pro');
  fs.writeFileSync(quota, 'unknown');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  try {
    const repo = makeRepo(path.join(s.root, 'auto-repo'), { dirty: false });
    if (!fs.existsSync(browser)) throw new Error(`real browser unavailable: ${browser}`);
    fs.writeFileSync(path.join(repo, 'browser-fixture.html'), `<!doctype html><meta charset="utf-8">
<title>Auto browser fixture</title><main id="result"></main><script>
const input = new URLSearchParams(location.search).get('input') || '';
document.querySelector('#result').textContent = input === 'accepted' ? 'Success: accepted' : 'Invalid input';
</script>\n`);
    cp.execFileSync('git', ['add', 'browser-fixture.html'], { cwd: repo });
    cp.execFileSync('git', ['commit', '-q', '-m', 'browser fixture'], { cwd: repo });
    const launchEnv = { OVERSEER_TEST_TRUST: '1', OVERSEER_CODEX_PATH: app, OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_MODE: 'managed-models', FIXTURE_TRACE_FILE: trace, FIXTURE_QUOTA_MODE_FILE: quota,
      FIXTURE_EMIT_USAGE: '1', FIXTURE_HOLD_PARENT_GATE: firstTurnGate,
      FIXTURE_REAL_BROWSER_DELEGATION: '1', FIXTURE_BROWSER_PATH: browser,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_MODE,FIXTURE_TRACE_FILE,FIXTURE_QUOTA_MODE_FILE,FIXTURE_EMIT_USAGE,FIXTURE_HOLD_PARENT_GATE,FIXTURE_REAL_BROWSER_DELEGATION,FIXTURE_BROWSER_PATH,OVERSEER_TEST_SYSTEM_HOME' };
    const vsix = latestVsix();
    // Auto routing is behind its unfinished-feature setting (AC-204).
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'files.simpleDialog.enable': true, 'overseer.experimental.autoRouting': true });
    s.install(vsix);
    s.launch(repo, launchEnv);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    check('Auto gate is off before an explicit UI choice', s.ctl('auto.mode.get').enabled === false);
    await cdp.command('Overseer: Open Overseer View');
    let dash = await s.editorView();
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`, 20000);
    // Availability alone must not turn Auto on: use the rendered persistent control.
    await dash.eval(`document.querySelector('[data-chip="auto"]').click()`);
    const autoToggle = await dash.waitFor(`(() => { const b = [...document.querySelectorAll('#auto-routing-settings button')].find(b => b.textContent === 'Turn Auto routing on'); return b && !b.disabled ? { found: true, disabled: false } : null; })()`, 20000);
    check('the rendered Auto control is available in this trusted fixture workspace', autoToggle.found && !autoToggle.disabled, autoToggle);
    await dash.eval(`[...document.querySelectorAll('#auto-routing-settings button')].find(b => b.textContent === 'Turn Auto routing on').click()`);
    await dash.waitFor(`document.querySelector('[data-chip="auto"]')?.textContent.includes('Auto routing on')`, 10000);
    check('Auto is enabled only after the explicit rendered on action', s.ctl('auto.mode.get').enabled === true);
    // Close the real settings popover before clicking the covered destination chip.
    const closeAuto = await s.webviewPoint(dash, '#auto-routing-settings button[aria-label="Close Auto routing settings"]');
    await cdp.click(closeAuto.x, closeAuto.y);
    await dash.waitFor(`!document.querySelector('#auto-routing-settings').matches(':popover-open')`,10000);

    b.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.home.sendTo': 'agent', 'files.simpleDialog.enable': true, 'overseer.experimental.autoRouting': true });
    b.install(vsix);
    b.launch(repo, launchEnv);
    const bCdp = await b.connect();
    await bCdp.command('Overseer: Open Overseer View');
    let bDash = await b.editorView();
    await bDash.waitFor(`document.body.dataset.mode === 'composer'`, 20000);
    const bPrimary=bDash;
    await bPrimary.eval(`const field=document.getElementById('task');field.value='Keep second-window draft';field.dispatchEvent(new Event('input',{bubbles:true}));`);
    await cdp.key('Escape');
    const agentPoint = await s.webviewPoint(dash, '[data-chip="target"]');
    await cdp.click(agentPoint.x, agentPoint.y); await delay(300);
    if (!(await dash.eval(`!!document.querySelector('.menu')`))) await cdp.key('Enter');
    await dash.waitFor(`!!document.querySelector('.menu')`, 5000);
    await dash.eval(`[...document.querySelectorAll('.menu .menu-item')].find(e => e.checkVisibility() && e.querySelector('.menu-label')?.textContent === 'Automatic selection').click()`);
    await dash.eval(`[...document.querySelectorAll('.menu .menu-item')].find(e => e.checkVisibility() && e.textContent.startsWith('Auto routing · any eligible agent')).click()`);
    const point = await s.webviewPoint(dash, '#task');
    await cdp.click(point.x, point.y); await cdp.type('seed context');
    await dash.waitFor(`!document.getElementById('start').disabled`, 5000);
    await cdp.key('Enter');
    let root;
    for (let i = 0; i < 80 && !root; i++) {
      await delay(250);
      root = s.ctl('state').runs.find(r => !r.parent_run_id && r.title === 'seed context');
    }
    if (!root) throw new Error('Auto root was not created: ' + await dash.eval(`document.querySelector('.composer-note')?.textContent`));
    for (let i = 0; i < 80; i++) {
      root = s.ctl('state').runs.find(r => r.id === root.id);
      if (root?.status === 'running' && fs.existsSync(trace) && fs.readFileSync(trace, 'utf8').includes('turn_model:')) break;
      await delay(250);
    }
    if (root.status !== 'running') throw new Error(`Auto root did not remain in flight for reconnect: ${root.status}`);
    // The agent the owner started from the composer opens in the Agent view, with its chat.
    const chatOf = id => s.agentView(id, { view: 'chat', ms: 20000 });
    let rootChat = await chatOf(root.id);
    const shownBeforeCrash = await rootChat.waitFor(`document.getElementById('title')?.textContent === 'seed context' && !!document.querySelector('.auto-decision')`, 20000).then(() => true, () => false);
    const decisionCardBeforeCrash = shownBeforeCrash ? await rootChat.eval(`document.querySelector('.auto-decision')?.textContent || ''`) : '';
    await bCdp.command('Overseer: Switch Agent');
    await bCdp.pick('Switch to agent', 'seed context');
    const bReview = await bCdp.webview(`document.body.dataset.runId === ${JSON.stringify(root.id)} && !!document.getElementById('view-mode')`,20000);
    check('second-window managed selection opens Chat without replacing its primary',await bReview.eval(`document.body.dataset.view==='chat'`) && await bPrimary.eval(`window.__overseer.mode()==='composer' && document.getElementById('task').value==='Keep second-window draft'`));
    const optionalChat=await b.webviewPoint(bReview,'#view-mode [data-view="chat"]');await bCdp.click(optionalChat.x,optionalChat.y);
    await bReview.waitFor(`document.body.dataset.view==='chat' && !!document.querySelector('#agent-chat-view .auto-decision')`,20000);
    bDash = bReview;
    const secondDecisionBeforeCrash = await bDash.eval(`document.querySelector('.auto-decision')?.textContent || ''`);
    const hello = s.ctl('hello');
    process.kill(hello.pid, 'SIGKILL');
    const sawDisconnect = await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /disconnected/.test(e.textContent))`, 5000).catch(() => false);
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 30000, 'Auto daemon reconnected');
    await bReview.waitFor(`!document.body.textContent.includes('Not connected to overseerd.')`, 30000);
    const hello2 = s.ctl('hello');
    const rootsAfterReconnect = s.ctl('state').runs.filter(r => !r.parent_run_id && r.title === 'seed context');
    const decisionsAfterReconnect = s.ctl('events.list', { after: 0, limit: 2000 }).events.filter(e => e.kind === 'auto_decision');
    rootChat = await chatOf(root.id);
    const decisionCardAfterCrash = await rootChat.waitFor(`document.querySelector('.auto-decision')?.textContent`, 20000).then(() => rootChat.eval(`document.querySelector('.auto-decision')?.textContent || ''`), () => '');
    const secondDecisionAfterCrash = await bDash.waitFor(`document.querySelector('.auto-decision')?.textContent`, 20000).then(() => bDash.eval(`document.querySelector('.auto-decision')?.textContent || ''`), () => '');
    check('both open VS Code windows reconnect to one in-flight Auto root and its same decision',
      sawDisconnect && hello2.pid !== hello.pid && rootsAfterReconnect.length === 1 && rootsAfterReconnect[0].id === root.id &&
      rootsAfterReconnect[0].process_generation === 1 && decisionsAfterReconnect.length === 1 &&
      decisionCardAfterCrash === decisionCardBeforeCrash && secondDecisionBeforeCrash === decisionCardBeforeCrash && secondDecisionAfterCrash === decisionCardBeforeCrash,
      { sawDisconnect, oldPid: hello.pid, newPid: hello2.pid, roots: rootsAfterReconnect.map(r => ({ id: r.id, status: r.status, generation: r.process_generation })), decisions: decisionsAfterReconnect.length,
        samePrimaryCard: decisionCardAfterCrash === decisionCardBeforeCrash, sameSecondCard: secondDecisionAfterCrash === decisionCardBeforeCrash,
        ...(secondDecisionAfterCrash === decisionCardBeforeCrash ? {} : { decisionCardBeforeCrash, secondDecisionBeforeCrash, secondDecisionAfterCrash, secondView: await bDash.eval(`({ view: document.body.dataset.view, run: document.body.dataset.runId, cards: document.querySelectorAll('.auto-decision').length })`).catch(e => e.message) }) });
    await s.screenshot('auto-root-reconnected');
    await b.screenshot('auto-root-reconnected-second-window');
    fs.writeFileSync(firstTurnGate, 'release');
    for (let i = 0; i < 80 && ['queued', 'starting', 'running'].includes(root.status); i++) {
      await delay(250); root = s.ctl('state').runs.find(r => r.id === root.id);
    }
    const events = s.ctl('events.list', { after: 0, limit: 2000 }).events;
    const decision = events.find(e => e.kind === 'auto_decision');
    const selected = decision?.payload?.decision?.selected;
    const output = s.ctl('events.list', { run_id: root.id, limit: 2000 }).events
      .filter(e => e.kind === 'output').map(e => e.payload?.text || '').join('\n');
    const secondReceivedCompletion = await bDash.waitFor(`document.body.textContent.includes('parent ready')`, 20000).then(() => true, () => false);
    check('the second window receives the post-restart completion for that same run', secondReceivedCompletion,
      { run: root.id });
    check('managed Auto completion keeps the second primary draft independent',await bPrimary.eval(`window.__overseer.mode()==='composer' && document.getElementById('task').value==='Keep second-window draft'`));
    await b.quit();
    check('the UI enabled Auto and the daemon chose one model and effort before the fixture turn',
      s.ctl('auto.mode.get').enabled && root.status === 'completed' && root.model && root.effort && selected && /parent ready/.test(output),
      { run: root.id, status: root.status, model: root.model, effort: root.effort, selected, output });
    rootChat = await chatOf(root.id);
    const shown = await rootChat.waitFor(`document.getElementById('title')?.textContent === 'seed context'`, 20000).then(() => true, () => false);
    check('the selected Auto run opens in the same chat surface as a manual run', shown && await dash.eval(`window.__overseer.mode() === 'composer'`));
    const decisionCard = await rootChat.eval(`document.querySelector('.auto-decision')?.textContent || ''`);
    check('the chat explains the selected model, effort, allowance, and expected-use uncertainty',
      /gpt-6-sol/.test(decisionCard) && /medium/.test(decisionCard) && /Allowance: unknown/.test(decisionCard) && /Expected use: uncalibrated/.test(decisionCard),
      decisionCard);
    await s.screenshot('auto-root-chat');
    if (s.standalone) {
      // The isolated standalone app restarted its own daemon after the kill above, and by design that
      // daemon has every harness disabled (it can never reach the owner's accounts). The next Auto
      // agent needs the scenario's fixture harness: reopen the app on the fixture daemon first.
      await s.quit(); await s.stopDaemonAndWait();
      s.launch(repo, launchEnv); cdp = await s.connect(); await s.waitOnline();
      await cdp.command('Overseer: Open Overseer View');
      dash = await s.editorView(`!document.getElementById('view-mode')`); // the primary, not the restored Agent
      s.note('standalone: reopened on the fixture daemon after the app-restarted daemon');
    }
    // Leaving a webview textarea focused can swallow the command-palette shortcut.
    const statusPoint = await cdp.evalWorkbench(`(() => { const r = document.querySelector('.part.statusbar').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await cdp.click(statusPoint.x, statusPoint.y);
    // Just after the standalone relaunch above, New Agent (enabled only in a trusted workspace) can
    // still be disabled while the restored window settles its trust: a shortcut then is lost.
    if (s.standalone) await newAgentEnabled(s);
    await cdp.focusWorkbench(); await cdp.key('n', { meta: true, alt: true });
    await dash.waitFor(`document.body.dataset.mode === 'composer' && !document.querySelector('[data-chip="repo"]').textContent.includes('Loading')`, 20000);
    const autoDefault = await dash.eval(`document.querySelector('[data-chip="target"]').getAttribute('aria-label')`);
    await dash.eval(`(() => { const field = document.getElementById('task'); field.value = 'fixture: delegate browser then diagnose'; field.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await dash.waitFor(`!document.getElementById('start').disabled`, 5000);
    await dash.eval(`document.getElementById('start').click()`);
    let parent;
    for (let i = 0; i < 100 && !parent; i++) {
      await delay(250);
      parent = s.ctl('state').runs.find(r => !r.parent_run_id && r.title === 'fixture: delegate browser then diagnose');
    }
    if (!parent) throw new Error('Auto parent with delegated browser work was not created');
    let children = [];
    for (let i = 0; i < 120; i++) {
      await delay(250);
      const runs = s.ctl('state').runs;
      parent = runs.find(r => r.id === parent.id);
      children = runs.filter(r => r.parent_run_id === parent.id);
      if (parent.status === 'completed' && children.length === 2 && children.every(r => r.status === 'completed')) break;
    }
    const parentOutput = s.ctl('events.list', { run_id: parent.id, limit: 2000 }).events
      .filter(e => e.kind === 'output').map(e => e.payload?.text || '').join('\n');
    const childModels = children.map(r => `${r.model}/${r.effort}`);
    const browserChild = children.find(r => r.title === 'browser check');
    const browserWorkspace = browserChild && s.ctl('state').workspaces.find(w => w.id === browserChild.workspace_id);
    const browserEvidencePath = browserWorkspace && path.join(browserWorkspace.path, 'browser-evidence.json');
    const browserEvidence = browserEvidencePath && fs.existsSync(browserEvidencePath)
      ? JSON.parse(fs.readFileSync(browserEvidencePath, 'utf8')) : null;
    check('Auto parent receives a real browser child result and assigns a stronger diagnosis unit while healthy',
      /Auto routing/.test(autoDefault) && parent.status === 'completed' && children.length === 2 && children.every(r => r.status === 'completed') &&
      childModels.includes('gpt-6-sol/medium') && childModels.includes('gpt-6-astra/high') &&
      /PASS browser browser-success.html browser-invalid.html/.test(parentOutput) && /continued with browser result/.test(parentOutput) &&
      browserEvidence?.messages?.includes('Success: accepted') && browserEvidence?.messages?.includes('Invalid input') &&
      browserEvidence?.evidence?.every(name => fs.existsSync(path.join(browserWorkspace.path, name))),
      { parent: parent.id, status: parent.status, children: children.map(r => ({ id: r.id, model: r.model, effort: r.effort, status: r.status })),
        browserEvidence, output: parentOutput });
    let parentChat = await chatOf(parent.id);
    await parentChat.waitFor(`document.querySelectorAll('.auto-decision').length >= 3`, 10000);
    const childDecisionCards = await parentChat.eval(`[...document.querySelectorAll('.auto-decision')].map(e => e.textContent)`);
    check('the parent chat records both child route choices and their uncertainty',
      childDecisionCards.some(t => /gpt-6-sol/.test(t) && /medium/.test(t) && /Expected use: uncalibrated/.test(t)) &&
      childDecisionCards.some(t => /gpt-6-astra/.test(t) && /high/.test(t) && /Expected use: uncalibrated/.test(t)), childDecisionCards);
    const excludedDetail = await parentChat.eval(`[...document.querySelectorAll('.auto-decision')].find(e => /gpt-6-astra/.test(e.textContent))?.querySelector('details')?.textContent || ''`);
    check('the diagnosis explanation identifies why another route was excluded',
      /gpt-6-sol/.test(excludedDetail) && /capability/i.test(excludedDetail), excludedDetail);
    const childUsage = await parentChat.eval(`[...document.querySelectorAll('.child-head')].map(e => ({ run: e.parentElement.dataset.run, text: e.textContent, title: e.title }))`);
    check('the parent chat shows each child’s reported token activity without calling it subscription allowance',
      children.every(c => childUsage.some(u => u.run === c.id && /49 reported tokens/.test(u.text) && /activity, not subscription allowance/.test(u.title))),
      childUsage);
    await s.screenshot('auto-delegation');
    const openUsage = async () => {
      // Run the registered native command from the extension host (a webview may not post it: its
      // command allowlist), then wait for the real picker.
      await cdp.run('overseer.autoUsage');
      // Retain one actual visible populated menu snapshot. A separate title
      // check followed by another read can race a background-window blur.
      const menu = await until(() => cdp.quickInputState(), value => value?.title === 'Auto usage' && value.rows.length > 0, 20000, 25);
      if (menu?.title !== 'Auto usage' || !menu.rows.length) throw new Error('Auto usage picker did not publish its rows');
      return menu;
    };
    const usageMenu = await openUsage();
    check('packaged VS Code exposes local Auto work and explicit export/clear without calling tokens allowance',
      usageMenu.rows.some(row => /gpt-6-sol/.test(row)) &&
      usageMenu.rows.some(row => /Export local usage/.test(row)) &&
      usageMenu.rows.some(row => /Clear local usage/.test(row)) &&
      usageMenu.rows.some(row => /subscription draw unverified/i.test(row)), usageMenu);
    await s.screenshot('auto-local-usage');
    // A quick pick can close when the isolated workbench loses focus during
    // capture. Reopen only the read-only picker before choosing a report row.
    if ((await cdp.quickInputState())?.title !== 'Auto usage') await openUsage();
    await cdp.pick('Auto usage', 'gpt-6-astra');
    const usageReport = await cdp.waitFor(`document.body.textContent.includes('auto-work-usage-1.md')`, 10000, 'local Auto usage report tab');
    check('opening a local usage row shows its content-free report', usageReport);
    await s.screenshot('auto-local-usage-report');
    await cdp.key('w', { meta: true });
    await openUsage();
    await cdp.pick('Auto usage', 'Export local usage');
    await cdp.waitFor(`document.querySelector('input[aria-label="Folder path - Export local Auto usage"]')?.getClientRects().length`, 10000, 'local export folder dialog');
    const exportPath = path.join(s.root, 'auto-usage.json');
    await cdp.key('a', { meta: true }); await cdp.type(exportPath); await cdp.key('Enter');
    // Creation can expose a partially written JSON prefix. The real UI receipt
    // follows the completed export RPC (including owner-only file permissions).
    if (!await s.windowLine('/Exported \\d+ local usage record/', 10000)) throw new Error('Timed out waiting for completed local Auto usage export');
    const exported = JSON.parse(fs.readFileSync(exportPath, 'utf8'));
    const exportText = JSON.stringify(exported);
    check('the packaged Auto Usage action exports redacted local JSON with owner-only permissions',
      exported.schema_version === 3 && exported.work_units?.length >= 3 &&
      !exportText.includes('seed context') && !exportText.includes('fixture: delegate browser then diagnose') &&
      (fs.statSync(exportPath).mode & 0o777) === 0o600,
      { work_units: exported.work_units?.length, mode: (fs.statSync(exportPath).mode & 0o777).toString(8) });
    await openUsage();
    await cdp.pick('Auto usage', 'Clear local usage');
    const clearButton = async label => cdp.waitFor(`(() => {
      const box = document.querySelector('.monaco-dialog-box');
      const button = box && [...box.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(label)});
      if (!button) return null;
      const r = button.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, message: box.innerText };
    })()`, 10000, `Auto usage ${label} confirmation`);
    const cancelClear = await clearButton('Cancel');
    check('clearing local Auto learning asks for confirmation', /Clear local Auto usage/.test(cancelClear.message), cancelClear.message);
    await s.screenshot('auto-local-usage-clear-confirmation');
    await cdp.click(cancelClear.x, cancelClear.y);
    const usageBeforeClear = s.ctl('auto.usage.work.list', { limit: 30 }).work_units;
    check('cancelling Clear preserves the local work records', usageBeforeClear.length >= 3, { count: usageBeforeClear.length });
    await openUsage();
    await cdp.pick('Auto usage', 'Clear local usage');
    const confirmClear = await clearButton('Clear local Auto usage');
    await cdp.click(confirmClear.x, confirmClear.y);
    const usageAfterClear = s.ctl('auto.usage.work.list', { limit: 30 }).work_units;
    const runsAfterClear = s.ctl('state').runs;
    check('confirmed Clear removes learning but keeps active ownership and completed task history',
      usageAfterClear.length === 0 && [root.id, parent.id, ...children.map(c => c.id)].every(id => runsAfterClear.some(r => r.id === id && r.status === 'completed')),
      { work_units: usageAfterClear.length, runs: runsAfterClear.length });
    cdp = await s.reload();
    dash = await s.editorView();
    const usageAfterReload = s.ctl('auto.usage.work.list', { limit: 30 }).work_units;
    check('cleared local learning stays empty after window reload without reconstructing completed work',
      usageAfterReload.length === 0, { work_units: usageAfterReload.length });
    parentChat = await chatOf(parent.id);
    await parentChat.waitFor(`document.querySelectorAll('.auto-decision').length >= ${childDecisionCards.length}`, 20000);
    const reloadedCards = await parentChat.eval(`[...document.querySelectorAll('.auto-decision')].map(e => e.textContent)`);
    check('window reload restores the same child decision history', reloadedCards.length === childDecisionCards.length &&
      reloadedCards.every((text, i) => text === childDecisionCards[i]), reloadedCards);
    const reloadedChildUsage = await parentChat.eval(`[...document.querySelectorAll('.child-head')].map(e => ({ run: e.parentElement.dataset.run, text: e.textContent, title: e.title }))`);
    check('window reload restores each child’s reported token activity',
      children.every(c => reloadedChildUsage.some(u => u.run === c.id && /49 reported tokens/.test(u.text) && /activity, not subscription allowance/.test(u.title))),
      reloadedChildUsage);
    const after = s.ctl('state').runs.filter(r => !r.parent_run_id && r.title === 'seed context');
    dash = await s.editorView(`document.body.dataset.mode === 'composer' && document.querySelector('[data-chip="target"]')?.getAttribute('aria-label')?.includes('Auto routing')`, 20000);
    const remembered = await dash.eval(`document.querySelector('[data-chip="target"]').getAttribute('aria-label')`);
    check('window reload keeps the original Auto run and remembers Auto as the next choice', after.length === 1 && after[0].id === root.id && /Auto routing/.test(remembered),
      { runs: after.map(r => r.id), remembered });
    await s.screenshot('auto-remembered');
    fs.writeFileSync(quota, 'exhausted');
    const exhaustedPoint = await s.webviewPoint(dash, '#task');
    await cdp.click(exhaustedPoint.x, exhaustedPoint.y); await cdp.type('quota exhausted fixture');
    await dash.waitFor(`!document.getElementById('start').disabled`, 5000);
    await cdp.key('Enter');
    await dash.waitFor(`[...document.querySelectorAll('.composer-note')].some(e => e.textContent.includes('allowance is exhausted'))`, 20000);
    const paused = await dash.eval(`[...document.querySelectorAll('.composer-note')].map(e => e.textContent).find(t => t.includes('allowance is exhausted')) || ''`);
    const launchedOnExhaustion = s.ctl('state').runs.filter(r => !r.parent_run_id && r.title === 'quota exhausted fixture');
    check('the packaged Auto composer explains known exhaustion and launches no root',
      /allowance is exhausted/.test(paused) && launchedOnExhaustion.length === 0,
      { message: paused, launched: launchedOnExhaustion.map(r => r.id) });
    await s.screenshot('auto-exhausted');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    await b.quit();
    b.writeLog();
    s.writeLog();
    s.writeScenarioResult(result, [b]);
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
