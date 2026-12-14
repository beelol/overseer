// AC-305: the owner's layout choices survive a window resize and a daemon reconnect, in both hosts.
// The owner moves the Agents/Accounts split and widens the primary Overseer chat; the window is then
// narrowed and widened again, and the daemon is killed and comes back. Afterwards the side bar split
// and the inspection/primary widths are the owner's (within a few pixels of proportion), the selected
// Agent's Chat is still in the center, and the primary chat still holds its unsent draft.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay } = require('./harness');

(async () => {
  const s = new Session('layout-persist'), result = { checks: [] }; let error;
  const check = (name, detail) => { result.checks.push({ name, ok: true, detail }); s.note('PASS ' + name, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/fixture-claude', OVERSEER_CODEX_PATH: '/nonexistent/fixture-codex', OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-opencode' });
    let cdp = await s.connect(); await s.waitOnline(60000); await s.openOverseerView();
    const primary = await s.editorView("window.__overseer?.mode()==='composer'&&!!document.querySelector('#task')");
    await primary.eval("const e=document.querySelector('#task');e.value='Keep this layout draft';e.dispatchEvent(new Event('input',{bubbles:true}))");
    const actor = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/echo', args: ['Layout persistence Audit'], workspace_mode: 'current', prompt: '', title: 'Layout persistence actor' }).run.id;
    assert.strictEqual(await until(() => s.ctl('state').runs.find(r => r.id === actor)?.status, v => v === 'completed', 15000), 'completed');
    await s.selectRun(actor);
    const agent = await s.agentView(actor);
    await agent.waitFor("document.body.dataset.view==='chat'&&document.body.dataset.rendererState==='ready'", 15000);

    const layout = () => cdp.evalWorkbench(`(()=>{const rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return{x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
      const frames=[...document.querySelectorAll('iframe.webview')],frame=origin=>rect(frames.find(e=>e.src.startsWith(origin+'/')));
      const pane=name=>rect([...document.querySelectorAll('.part.sidebar .pane')].find(p=>p.querySelector('.pane-header')?.textContent.trim().toLowerCase().startsWith(name)));
      return{viewport:{width:innerWidth,height:innerHeight},sidebar:rect(document.querySelector('.part.sidebar')),agents:pane('agents')||pane('hierarchy'),accounts:pane('accounts'),
        primary:frame(${JSON.stringify(primary.context.origin)}),inspection:frame(${JSON.stringify(agent.context.origin)})};})()`);
    const shape = l => ({ split: l.agents.height / (l.agents.height + l.accounts.height), primaryShare: l.primary.width / (l.primary.width + l.inspection.width) });
    const fresh = await until(layout, l => l.agents && l.accounts && l.primary && l.inspection, 15000);
    assert(fresh.agents && fresh.accounts && fresh.primary && fresh.inspection, 'all four regions shown');
    check('fresh layout: Agents over Accounts, Chat in the center, primary on the right', { ...shape(fresh), fresh });

    // The owner's choices: Agents/Accounts about half and half, and a wider primary chat.
    const sideSash = await cdp.evalWorkbench(`(()=>{const a=[...document.querySelectorAll('.part.sidebar .pane')].find(p=>p.querySelector('.pane-header')?.textContent.trim().toLowerCase().startsWith('accounts'));
      const r=a.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y-1};})()`);
    const half = fresh.agents.y + (fresh.agents.height + fresh.accounts.height) / 2;
    await cdp.drag(sideSash, { x: sideSash.x, y: half });
    // The app has given the new slots their widths: a drag before that would be undone by it.
    const logText = dir => fs.readdirSync(dir, { withFileTypes: true }).map(e => e.isDirectory() ? logText(path.join(dir, e.name)) : e.name === 'Overseer.log' ? fs.readFileSync(path.join(dir, e.name), 'utf8') : '').join('');
    assert(await until(async () => /slots agentView \| chat sized/.test(logText(path.join(s.profile, 'logs'))), Boolean, 30000, 100), 'the app sized the new slots');
    const editorSash = await cdp.evalWorkbench(`(()=>{const p=${JSON.stringify(fresh.primary)};const s=[...document.querySelectorAll('.part.editor .monaco-sash.vertical')]
      .map(e=>e.getBoundingClientRect()).filter(r=>r.width&&r.height>200).sort((a,b)=>Math.abs(a.left-p.x)-Math.abs(b.left-p.x))[0];return s&&{x:s.left+s.width/2,y:s.top+s.height/2};})()`);
    assert(editorSash, 'the split between the Agent and the primary chat has a handle');
    await cdp.drag(editorSash, { x: editorSash.x - 160, y: editorSash.y });
    const chosen = await until(layout, l => Math.abs(shape(l).split - 0.5) < 0.08 && l.primary.width > fresh.primary.width + 100, 10000);
    const want = shape(chosen);
    assert(Math.abs(want.split - 0.5) < 0.08 && chosen.primary.width > fresh.primary.width + 100, 'the owner moved both splits: ' + JSON.stringify({ want, chosen }));
    check('the owner sets Agents/Accounts near half and widens the primary chat', { want, chosen });
    // The app takes a dragged width once it has held still; a resize before that is not the owner's choice yet.
    assert(await until(async () => /the owner set the slot widths/.test(logText(path.join(s.profile, 'logs'))), Boolean, 30000, 100), 'the dragged width was saved');
    await s.screenshot('owner-layout-dark');

    const kept = (label, l) => {
      const got = shape(l);
      assert(Math.abs(got.split - want.split) < 0.05, `${label}: Agents/Accounts split kept (${got.split.toFixed(3)} vs ${want.split.toFixed(3)})`);
      assert(Math.abs(got.primaryShare - want.primaryShare) < 0.05, `${label}: primary share kept (${got.primaryShare.toFixed(3)} vs ${want.primaryShare.toFixed(3)})`);
      return got;
    };
    const roles = async label => {
      assert.strictEqual(await primary.eval("document.querySelector('#task').value"), 'Keep this layout draft', label + ': primary draft kept');
      assert.strictEqual(await agent.eval('document.body.dataset.runId'), actor, label + ': the Agent is still in the center');
      assert.strictEqual(await agent.eval('document.body.dataset.view'), 'chat', label + ': still Chat');
    };

    // Resize: the real window when the hidden window's main process is reachable; else the viewport.
    const width0 = chosen.viewport.width, height0 = chosen.viewport.height;
    const resize = async (width, height) => {
      if (s.quiet?.main) {
        const applied = await s.quiet.main(`(()=>{const w=require('electron').BrowserWindow.getAllWindows().find(w=>!w.isDestroyed()&&w.webContents.getURL().includes('workbench'));const b=w.getContentBounds();w.setContentBounds({x:b.x,y:b.y,width:${width},height:${height}});return w.getContentBounds();})()`);
        return { native: true, applied };
      }
      await cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
      return { native: false };
    };
    const narrow = Math.max(900, Math.round(width0 * 0.75));
    const how = await resize(narrow, height0);
    const narrowed = await until(layout, l => Math.abs(l.viewport.width - narrow) <= 2 && l.primary && l.inspection, 10000);
    assert(Math.abs(narrowed.viewport.width - narrow) <= 2, 'the window narrowed');
    check(`narrowed to ${narrow} px (${how.native ? 'native window' : 'viewport'}): every region still shown`, narrowed);
    await resize(width0, height0);
    if (!how.native) await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
    const widened = await until(layout, l => Math.abs(l.viewport.width - width0) <= 2 && l.primary && l.inspection, 10000);
    check('widened again: the owner\'s splits are kept', kept('after resize', widened));
    await roles('after resize'); check('after resize: Chat in the center and the primary draft kept', true);

    // Reconnect: the daemon dies and comes back; the layout is not reset.
    const before = s.ctl('hello');
    process.kill(before.pid, 'SIGKILL');
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/disconnected/.test(e.textContent))`, 5000).catch(() => {});
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer (?:dev-standalone-shell12 )?[0-9]+ active/.test(e.textContent))`, 30000, 'daemon back');
    const after = s.ctl('hello');
    assert.notStrictEqual(after.pid, before.pid, 'a new daemon answers');
    await delay(1500); // let a reconnect's layout pass (if any) run before measuring
    const reconnected = await until(layout, l => l.agents && l.accounts && l.primary && l.inspection, 10000);
    check('after the daemon reconnects: the owner\'s splits are kept', { ...kept('after reconnect', reconnected), oldPid: before.pid, newPid: after.pid });
    await roles('after reconnect'); check('after reconnect: Chat in the center and the primary draft kept', true);
    await s.screenshot('after-reconnect-dark');
    for (const theme of ['Overseer Light', 'Overseer']) {
      s.settings({ ...JSON.parse(fs.readFileSync(path.join(s.profile, 'User/settings.json'), 'utf8')), 'workbench.colorTheme': theme });
      await agent.waitFor(`document.body.getAttribute('data-vscode-theme-name')===${JSON.stringify(theme)}`, 15000);
      await s.screenshot('after-reconnect-' + theme.toLowerCase().replace(/ /g, '-'));
    }
    check('theme changes keep the owner\'s splits', kept('after themes', await layout()));

    // New Agent opens its own empty view beside Overseer chat, at the owner's widths.
    const slots = () => cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor iframe.webview')].concat([...document.querySelectorAll('iframe.webview')]).filter((e,i,all)=>all.indexOf(e)===i&&e.checkVisibility({visibilityProperty:true})).map(e=>e.getBoundingClientRect()).filter(r=>r.x>=${Math.round(chosen.sidebar.right)}-2&&r.width>100).map(r=>({x:Math.round(r.x),width:Math.round(r.width)})).sort((a,b)=>a.x-b.x)`);
    await cdp.command('Overseer: New Agent');
    const share = list => list.length === 2 ? list[1].width / (list[0].width + list[1].width) : 0;
    await until(slots, list => Math.abs(share(list) - want.primaryShare) < 0.05, 5000);
    await delay(2000); // past the app's next look at the widths
    const opened = await slots();
    check('New Agent opens beside Overseer chat at the owner\'s widths', opened);
    assert(Math.abs(share(opened) - want.primaryShare) < 0.05, 'New Agent kept the owner\'s widths: ' + JSON.stringify({ opened, want: want.primaryShare }));
    await s.screenshot('new-agent');
  } catch (e) { error = e; result.error = e.stack || e.message; s.note('ERROR ' + result.error); try { await s.screenshot('error'); } catch {} }
  finally {
    try { await s.quit(); s.stopDaemon(); } catch (e) { error ||= e; result.cleanupError = e.message; }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(error ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exitCode = error ? 1 : 0;
  }
})();
