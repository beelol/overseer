// Packaged-UI scenario for AC-240 (you hear about it outside VS Code), fixture runs only; no banner
// is shown: the daemon's notify command is a logger (as a dev daemon's notifications.log). The test
// window opens behind the owner's apps, so it is not focused: a fixture permission, finish and
// failure each write one entry naming the agent, with that agent's click URL. Opening that URL in
// VS Code (Open URL, the same handler a click reaches) opens that native Agent independently. Inside VS Code the
// permission toast names the agent and shows even while the Overseer view is open on another agent.
// That notification is kept: answered in the agent's chat and the agent finished, its text in
// Notifications still describes the request (not a wait), and its Show brings that agent forward.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('notify-agents');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  const log = path.join(s.root, 'notifications.log');
  const notify = path.join(s.root, 'notify.sh');
  fs.writeFileSync(notify, `#!/bin/sh\nprintf '%s|%s|%s\\n' "$1" "$2" "$3" >> '${log}'\n`, { mode: 0o755 });
  const lines = () => { try { return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
  try {
    const repo = makeRepo(path.join(s.root, 'site'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    fs.writeFileSync(modeFile, 'echo');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system'), OVERSEER_NOTIFY_COMMAND: notify });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const waitFor = async (id, re, ms = 60000) => { for (let t = 0; t < ms; t += 300) { if (re.test(run(id)?.status || '')) return run(id).status; await delay(300); } return run(id)?.status; };
    // Quiet test windows never take OS focus. Model both focus states at VS Code's
    // renderer boundary, then emit its Electron focus event. This verifies extension
    // forwarding and notification behavior, not a physical OS app-switch journey.
    const setFocus = async on => {
      await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: on }, cdp.workbench);
      // Controlled renderer focus seam: emitting Electron blur alone leaves Chromium's
      // emulated document focused. Exercise VS Code's focus listener with matching state.
      await cdp.evalWorkbench(`document.hasFocus = () => ${on}; window.dispatchEvent(new Event(${JSON.stringify(on ? 'focus' : 'blur')})); document.hasFocus()`);
      await s.quiet?.main(`require('electron').BrowserWindow.getAllWindows().forEach(w => w.emit(${JSON.stringify(on ? 'focus' : 'blur')})), true`);
      return until(() => s.ctl('notices.get'), st => st.vscode_focused === on, 20000, 300);
    };
    const focusedState = await setFocus(true);
    check('a focused window tells the daemon so', focusedState.vscode_focused === true, focusedState);
    fs.writeFileSync(modeFile, 'echo');
    const quiet = s.ctl('task.create', { repo, harness: 'claude', prompt: 'summarise', title: 'Finished while you watch' });
    await waitFor(quiet.run.id, /completed/);
    await delay(1500);
    check('a focused window writes no notification', lines().length === 0, lines());
    const focus = await setFocus(false);
    check('the simulated unfocused window tells the daemon it is not focused', focus.vscode_focused === false, focus);

    // A permission, a finish and a failure while VS Code is not focused.
    fs.writeFileSync(modeFile, 'permission');
    const asks = s.ctl('task.create', { repo, harness: 'claude', prompt: 'write perm.txt', title: 'Write the changelog' });
    await waitFor(asks.run.id, /waiting_for_user/);
    fs.writeFileSync(modeFile, 'echo');
    const done = s.ctl('task.create', { repo, harness: 'claude', prompt: 'summarise', title: 'Summarise the notes' });
    await waitFor(done.run.id, /completed/);
    const broken = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo boom; exit 2'], prompt: '', title: 'Broken build' });
    await waitFor(broken.run.id, /failed/);
    await until(() => lines().length >= 3, Boolean, 30000, 200);
    // A fourth (a repeat) would be a failure: it gets the same 0.8 s as before to show.
    await delay(800);
    const got = lines();
    const one = (title, re, id) => got.filter(l => l.startsWith(title + '|')).length === 1 && got.some(l => l.startsWith(title + '|') && re.test(l) && l.endsWith(`open-agent?run=${id}`));
    check('with the window unfocused, a fixture permission, finish and failure each write one notification naming the agent, with its click URL',
      got.length === 3 && one('Write the changelog', /Needs your permission to use Write · site/, asks.run.id) && one('Summarise the notes', /Finished, ready to review · site/, done.run.id) && one('Broken build', /Stopped with an error · site/, broken.run.id), got);
    fs.writeFileSync(path.join(s.evidence, 'notifications.log'), got.join('\n') + '\n');
    await setFocus(true); // keys and the command palette again

    // The click: VS Code opens the notification's URL (Open URL reaches the same handler).
    // Open Overseer View is queued behind the selections the new agents made and ends by focusing
    // its composer. Through the command palette (the standalone app has no host probe) the command
    // returns before it has run; its late focus then closed Open URL's input box and the typed link
    // went to the composer as a message. Wait for that last focus request before going on.
    const primary = await s.editorView("document.body.dataset.embedded!=='true'&&!!window.__overseer", 3000).catch(() => null);
    await primary?.eval(`(() => { window.__openCenterFocus = false; window.addEventListener('message', e => { if (e.data && e.data.type === 'focus' && ['composer', 'chat'].includes(e.data.target) && !e.data.restoreOnly) window.__openCenterFocus = true; }); return true; })()`);
    await cdp.command('Overseer: Open Overseer View');
    const view = await s.editorView("document.body.dataset.embedded!=='true'&&window.__overseer.mode()==='composer'");
    if (primary) await primary.waitFor('window.__openCenterFocus === true', 20000).catch(() => s.note('Open Overseer View sent no focus request'));
    const primaryDraft='Keep independent notification orchestration draft';
    await view.eval(`(()=>{const t=document.querySelector('#task');t.value=${JSON.stringify(primaryDraft)};t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    // No tab strip in the standalone app (STANDALONE-AC-03): open editors come from the host probe.
    if (!await until(async () => (await s.hostProbe.tabs()).some(t => t.active && /^Overseer$/.test(t.label)), Boolean, 30000, 200)) throw Error('Timed out waiting for independent primary visible before notification URL');
    // Overseer's own links open with no prompt: the app trusts Overseer's
    // links (product.json trustedExtensionProtocolHandlers), so no "Allow … to open this URI?" and no
    // other dialog may appear between the click and the Agent. Every dialog shown is recorded.
    await cdp.evalWorkbench(`(() => { window.__ovDialogs = []; const seen = () => { for (const d of document.querySelectorAll('.monaco-dialog-box')) if (!window.__ovDialogs.includes(d.innerText)) window.__ovDialogs.push(d.innerText); }; seen(); new MutationObserver(seen).observe(document.body, { childList: true, subtree: true }); return true; })()`);
    await cdp.command('Developer: Open URL');
    await cdp.input('', `${s.uriScheme()}://beelol.overseer/open-agent?run=${broken.run.id}`);
    // Observe URI navigation only; no selection/open/view helper may produce the target.
    const openDeadline=Date.now()+30000,openRemaining=()=>Math.max(1,openDeadline-Date.now());
    const actorTab=async()=>(await s.hostProbe.tabs()).some(t=>t.active&&/^Agent: Broken build$/.test(t.label));
    let actor,opened=false;
    try{
      actor=await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(broken.run.id)}&&document.body.dataset.rendererState==='ready'&&!!document.querySelector('#view-mode')`,openRemaining());
      if(!await until(actorTab,Boolean,openRemaining(),200))throw Error('Timed out waiting for URI activates exact Broken build native Agent');
      const origin=actor.context.origin;
      opened=Date.now()<=openDeadline&&await cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].some(f=>f.src.startsWith(${JSON.stringify(origin||'no-agent-origin')})&&f.checkVisibility()&&f.getBoundingClientRect().width>0&&f.getBoundingClientRect().height>0)`);
    }catch(error){s.note('URI Agent observation failed',error.message);}
    const primaryIndependent=await view.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value===${JSON.stringify(primaryDraft)}`);
    await s.screenshot('click-opens-the-agent');
    check('opening the notification\'s URL focuses that exact native Agent and keeps primary chat independent', opened&&primaryIndependent, { opened, primaryIndependent, actor:actor&&await actor.eval('document.body.dataset.runId') });
    const dialogs = await cdp.evalWorkbench('window.__ovDialogs');
    check('the notification\'s URL opens the Agent with no prompt (no "Allow … to open this URI?", no workspace trust)', opened && Array.isArray(dialogs) && dialogs.length === 0, dialogs);
    // The owner: the Agent view's tabs read Chat, Code, Diffs, Audit, and it opens on Chat.
    const tabs = actor && await actor.eval(`({ order: [...document.querySelectorAll('#view-mode .seg')].map(e => e.textContent.trim()).join(','), view: document.body.dataset.view, pressed: document.querySelector('#view-mode .seg[aria-pressed="true"]')?.textContent.trim() })`);
    check('the Agent opened from the notification shows Chat first and selected (Chat, Code, Diffs, Audit)', tabs?.order === 'Chat,Code,Diffs,Audit' && tabs.view === 'chat' && tabs.pressed === 'Chat', tabs);
    if (actor) await actor.waitFor(`!!document.querySelector('#agent-chat-view #conv')`, 15000).catch(() => {});
    await s.screenshot('notification-opens-chat-first-overseer-dark');
    await s.colorTheme(cdp, 'Overseer Light', `document.querySelector('.monaco-workbench').classList.contains('vs')`).catch(error => s.note('light theme: ' + error.message));
    await delay(800); await s.screenshot('notification-opens-chat-first-overseer-light');
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`).catch(error => s.note('dark theme: ' + error.message));

    // Inside VS Code: the permission toast names the agent, even with the view open on another agent.
    await cdp.command('Notifications: Clear All Notifications'); await delay(300);
    fs.writeFileSync(modeFile, 'permission');
    const other = s.ctl('task.create', { repo, harness: 'claude', prompt: 'write perm.txt', title: 'Add the release notes' });
    await waitFor(other.run.id, /waiting_for_user/);
    const toast = await cdp.waitFor(`[...document.querySelectorAll('.notification-toast, .notifications-toasts .monaco-list-row')].map(t => t.innerText).find(t => /release notes/.test(t)) || null`, 30000).catch(() => null);
    await s.screenshot('toast-names-the-agent');
    check('the in-VS Code permission toast names the agent and shows while the Overseer view is open on another agent',
      /“Add the release notes” requested permission to use Write/.test(toast || '')&&!!actor&&await actorTab()&&await actor.eval(`document.body.dataset.runId===${JSON.stringify(broken.run.id)}`)&&await view.eval(`window.__overseer.mode()==='composer'&&document.querySelector('#task').value===${JSON.stringify(primaryDraft)}`), { toast, showing: actor&&await actor.eval('document.body.dataset.runId') });

    // The kept notification: answer the permission in the app and let the agent finish while its
    // notification stays in Notifications. The kept text still describes the request (it does not
    // say the agent is waiting), and its Show still goes to that agent.
    const rowText = `[...document.querySelectorAll('.notifications-center .monaco-list-row')].map(r => r.innerText).find(t => /release notes/.test(t)) || null`;
    await s.selectAgent('Add the release notes', { runId: other.run.id });
    const asker = await s.agentView(other.run.id, { view: 'chat' });
    await asker.waitFor(`!!document.querySelector('#perm [data-permission="allow"]')`, 15000);
    await asker.eval(`document.querySelector('#perm [data-permission="allow"]').click()`);
    const answered = await waitFor(other.run.id, /completed|failed|interrupted/);
    const answeredEvent = s.ctl('events.list', { run_id: other.run.id, limit: 5000 }).events.find(e => e.kind === 'permission_answered');
    check('answering the permission from the agent\'s chat lets it finish', answered === 'completed' && answeredEvent?.payload?.allow === true, { answered, answeredEvent: answeredEvent?.payload });
    // Leave that agent: Show must navigate back to it from another agent.
    await s.selectAgent('Broken build', { runId: broken.run.id });
    await cdp.command('Notifications: Show Notifications');
    const kept = await cdp.waitFor(rowText, 15000, 'kept notification in Notifications').catch(() => null);
    await s.screenshot('kept-notification-after-answer');
    check('after the permission is answered and the agent has finished, its kept notification still describes the request without saying it is waiting',
      /“Add the release notes” requested permission to use Write\./.test(kept || '') && !/waiting|is asking|needs your/i.test(kept || ''), { kept, status: run(other.run.id)?.status });
    const show = await cdp.evalWorkbench(`(() => { const r = [...document.querySelectorAll('.notifications-center .monaco-list-row')].find(r => /release notes/.test(r.innerText)); const b = r && [...r.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === 'Show'); if (!b) return null; const x = b.getBoundingClientRect(); return { x: x.left + x.width / 2, y: x.top + x.height / 2 }; })()`);
    const before = (await s.hostProbe.tabs()).filter(t => t.active).map(t => t.label);
    if (show) await cdp.click(show.x, show.y);
    const shownTab = await until(async () => (await s.hostProbe.tabs()).some(t => t.active && t.label === 'Agent: Add the release notes'), Boolean, 30000, 200);
    const shownView = await cdp.webview(`document.body.dataset.embedded!=='true'&&document.body.dataset.runId===${JSON.stringify(other.run.id)}&&document.body.dataset.rendererState==='ready'`, 15000).then(() => true, () => false);
    await s.screenshot('show-opens-the-agent');
    check('the kept notification\'s Show, clicked after the agent finished, brings that agent forward', !!show && !before.includes('Agent: Add the release notes') && shownTab && shownView, { show, before, shownTab, shownView, tabs: (await s.hostProbe.tabs()).filter(t => t.active).map(t => t.label) });
    for (const id of [asks.run.id]) s.ctl('run.interrupt', { run_id: id });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    // Whatever happened, no fixture agent is left waiting (daemon.stop_all interrupts them, then the daemon exits).
    if (!process.env.KEEP_OPEN) { await s.quit(); try { s.ctl('daemon.stop_all'); } catch {} s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
