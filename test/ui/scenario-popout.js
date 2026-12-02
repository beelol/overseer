// Current AC251/149: native Agent window controls, live edits, selection, return and close; fixtures only.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until } = require('./harness');
(async () => {
  const s = new Session('agent-window-actions'), result = { checks: [] };
  if (process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    // The standalone app has no editor-title pop-out: its Pop out / Send back
    // buttons live inside the Agent work, chat and grid, checked by scenario-standalone-popout.
    result.skipped = 'standalone app: see scenario-standalone-popout'; s.note('SKIP standalone app: see scenario-standalone-popout');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped in the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': null }); s.install(latestVsix());
    s.enableHostProbe(); // Native tab identity spans the main and auxiliary editor parts.
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'extension');
    const next = path.join(s.root, 'next'), finish = path.join(s.root, 'finish');
    const task = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "before\n" > changed.txt; while [ ! -f "$1" ]; do sleep 0.1; done; sleep 2; printf "after-popout\n" >> changed.txt; while [ ! -f "$2" ]; do sleep 0.1; done', 'fixture', next, finish], title: 'Window actions', prompt: '' });
    const other = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo other > other.txt'], title: 'Other window agent', prompt: '' });
    await until(() => s.ctl('state').runs.find(r => r.id === other.run.id)?.status, value => value === 'completed', 20000, 100);
    const started = await until(() => fs.existsSync(path.join(task.workspace.path, 'changed.txt')), Boolean, 20000, 100);
    if (!started) throw Error('Window-action fixture did not start');
    await s.selectRun(task.run.id);
    const frame = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(task.run.id)} && !!document.getElementById('view-mode')`, 20000);
    const actions = () => cdp.evalWorkbench(`[...document.querySelectorAll('.editor-group-container .title .action-label')].filter(e => e.getClientRects().length).map(e => e.getAttribute('aria-label') || e.getAttribute('title') || '')`);
    const popOut = labels => labels.filter(t => t.includes('Pop Out Agent into Its Own Window'));
    for (const view of ['audit', 'follow', 'diffs']) {
      if (await frame.eval(`document.body.dataset.view !== ${JSON.stringify(view)}`)) {
        const p = await s.webviewPoint(frame, `#view-mode [data-view="${view}"]`); await cdp.click(p.x, p.y);
      }
      await frame.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`, 10000);
      const labels = await until(actions, labels => popOut(labels).length === 1, 10000, 100);
      check(`${view} exposes exactly one Agent pop-out action in its native title`, popOut(labels || []).length === 1 && !(labels || []).some(t => t.includes('Return Agent to the Main Window')), labels);
    }
    if (!s.quiet) throw Error('This native auxiliary-window check requires the isolated macOS launcher');
    const windows = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().map(w => ({ id: w.id, title: w.getTitle() }))`);
    const popPoint = await cdp.evalWorkbench(`(() => { const e=[...document.querySelectorAll('.editor-group-container .title .action-label')].find(e=>(e.getAttribute('aria-label')||'').includes('Pop Out Agent into Its Own Window')); if(!e)return null; const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    if (!popPoint) throw Error('Pop-out action disappeared');
    await cdp.click(popPoint.x, popPoint.y);
    const floated = await until(windows, value => value.length === 2, 15000, 100);
    const mainTabsAfterPop = await cdp.evalWorkbench(`[...document.querySelectorAll('.tab')].map(t=>t.getAttribute('aria-label')||'')`);
    check('native title button opens an auxiliary Agent and leaves one primary in main', Array.isArray(floated) && floated.length === 2 && !mainTabsAfterPop.some(t=>/^Agent:/.test(t)) && mainTabsAfterPop.filter(t=>/^Overseer(?:,|$)/.test(t)).length === 1, { windows: floated, mainTabs: mainTabsAfterPop });
    if (!floated || floated.length !== 2) throw Error('Agent did not move into an auxiliary window');
    // The auxiliary workbench page that holds the popped-out Agent (the app can have other pages).
    const tabsOf = async session => (await cdp.call('Runtime.evaluate', { expression: `[...document.querySelectorAll('.tab')].map(t=>t.getAttribute('aria-label')||'')`, returnByValue: true }, session)).result?.value || [];
    const findAux = async () => {
      const { targetInfos } = await cdp.call('Target.getTargets');
      for (const t of targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
        const session = (await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
        await cdp.call('Runtime.enable', {}, session);
        if ((await tabsOf(session)).some(x => /^Agent: Window actions/.test(x))) return session;
      }
      return null;
    };
    const auxSession = await until(findAux, Boolean, 15000, 250);
    if (!auxSession) throw Error('Auxiliary workbench target missing');
    const auxEval = async expression => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true }, auxSession)).result?.value;
    const floatedFrame = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(task.run.id)} && document.body.dataset.view === 'diffs'`, 15000);
    await floatedFrame.waitFor(`document.getElementById('diffs').innerText.includes('before')`, 10000);
    const captureAux = async name => { const shot = await cdp.call('Page.captureScreenshot', { format: 'png' }, auxSession); fs.writeFileSync(path.join(s.evidence, name + '.png'), Buffer.from(shot.data, 'base64')); };
    await captureAux('aux-before'); fs.writeFileSync(next, 'next');
    await floatedFrame.waitFor(`document.getElementById('diffs').innerText.includes('after-popout')`, 10000);
    await captureAux('aux-after');
    check('the popped-out Agent keeps showing actual background agent writes', true, { before: 'aux-before.png', after: 'aux-after.png' });
    await s.selectRun(other.run.id);
    const otherFrame = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(other.run.id)} && !!document.getElementById('view-mode')`, 15000);
    const primary = await s.editorView(`!!window.__overseer && window.__overseer.mode() === 'composer'`);
    const otherTabs = await until(() => auxEval(`[...document.querySelectorAll('.tab')].map(t=>t.getAttribute('aria-label')||'')`), tabs => tabs.some(t=>/^Agent: Other window agent/.test(t)), 10000, 100);
    const mainWithoutAgent = await cdp.evalWorkbench(`![...document.querySelectorAll('.tab')].some(t=>/^Agent:/.test(t.getAttribute('aria-label')||''))`);
    check('selecting another agent updates the auxiliary Agent view, in Chat, without taking primary chat', Array.isArray(otherTabs) && await otherFrame.eval(`document.body.dataset.view === 'chat'`) && await primary.eval(`window.__overseer.mode() === 'composer'`) && mainWithoutAgent && (await windows()).length === 2, { auxiliaryTabs: otherTabs, mainWithoutAgent });
    await s.selectRun(task.run.id);
    const selectedAgain = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(task.run.id)} && document.body.dataset.view === 'chat'`, 15000);
    check('explicit re-selection correctly opens Chat in the auxiliary pane', await selectedAgain.eval(`document.body.dataset.view === 'chat'`));
    const returnPoint = await until(() => auxEval(`(() => {const labels=[...document.querySelectorAll('.editor-group-container .title .action-label')].filter(e=>e.getClientRects().length);const e=labels.find(e=>(e.getAttribute('aria-label')||'').includes('Return Agent to the Main Window'));if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,popOut:labels.some(e=>(e.getAttribute('aria-label')||'').includes('Pop Out Agent into Its Own Window'))};})()`), Boolean, 15000, 100);
    check('auxiliary title shows Return and hides Pop Out', !!returnPoint && !returnPoint.popOut, returnPoint);
    if (!returnPoint) throw Error('Return action missing in auxiliary title');
    const mainSession = cdp.workbench;
    try { cdp.workbench = auxSession; await cdp.click(returnPoint.x, returnPoint.y); }
    finally { cdp.workbench = mainSession; }
    const reunited = await until(windows, value => value.length === 1, 15000, 100);
    const tabs = await until(() => cdp.evalWorkbench(`[...document.querySelectorAll('.tab')].map(t=>t.getAttribute('aria-label')||'')`), tabs => tabs.some(t=>/^Agent: Window actions/.test(t)) && tabs.some(t=>/^Overseer(?:,|$)/.test(t)), 15000, 100);
    if (!Array.isArray(tabs)) throw Error('Returned Agent did not finish opening');
    check('Return closes the auxiliary window and keeps Agent beside primary Overseer', Array.isArray(reunited) && reunited.length === 1 && tabs.some(t=>/^Agent: Window actions/.test(t)) && tabs.some(t=>/^Overseer(?:,|$)/.test(t)), { windows: reunited, tabs });
    fs.writeFileSync(finish, 'finish');
    const primaryPoint = await cdp.evalWorkbench(`(() => { const t = [...document.querySelectorAll('.tab')].find(t => /^Overseer(?:,|$)/.test(t.getAttribute('aria-label') || '')); if (!t) return null; const r=t.getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()`);
    if (!primaryPoint) throw Error('Primary Overseer tab missing');
    await cdp.click(primaryPoint.x, primaryPoint.y);
    const primaryLabels = await until(actions, labels => popOut(labels).length === 0, 10000, 100);
    check('Agent window controls do not appear when primary Overseer is active', Array.isArray(primaryLabels) && popOut(primaryLabels).length === 0, primaryLabels);
    await s.selectRun(task.run.id);
    const again = await until(() => cdp.evalWorkbench(`(() => {const e=[...document.querySelectorAll('.editor-group-container .title .action-label')].find(e=>(e.getAttribute('aria-label')||'').includes('Pop Out Agent into Its Own Window'));if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`), Boolean, 10000, 100);
    if (!again) throw Error('Pop-out control missing after return');
    s.note('before the second pop-out', { tabs: await cdp.evalWorkbench(`[...document.querySelectorAll('.tab')].map(t=>t.getAttribute('aria-label')||'')`), frames: (await cdp.webviews(`document.body.dataset.runId === ${JSON.stringify(task.run.id)}`)).length });
    await cdp.click(again.x, again.y);
    const second = await until(windows, value => value.length === 2, 15000, 100);
    const auxiliaryId = second?.find(window => window.id !== reunited[0].id)?.id;
    if (!Number.isSafeInteger(auxiliaryId)) throw Error('Second auxiliary window missing');
    await s.quiet.main(`require('electron').BrowserWindow.fromId(${auxiliaryId}).close()`);
    const closed = await until(windows, value => value.length === 1, 15000, 100);
    const returned = await cdp.waitFor(`[...document.querySelectorAll('.tab')].some(t=>/^Agent: Window actions/.test(t.getAttribute('aria-label')||''))`, 15000, 'Agent after auxiliary close');
    check('closing the native auxiliary window returns Agent to main', Array.isArray(closed) && closed.length === 1 && returned, closed);
    const activations = await s.quiet.activations();
    check('isolated main and auxiliary test windows never take owner focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);

  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit(); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
