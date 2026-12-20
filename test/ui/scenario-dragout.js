// Packaged-UI scenario for AC-71 (take an agent out), fixture runs only. An agent row is dragged
// from the side bar into the editor area with real HTML drag events: it opens in the standalone app's
// Agent view slot (fixed slots, no tabs). The alternatives work too: Open to the Side (context menu) opens the chat beside, and
// Pin to Grid (row action) puts the agent on the grid.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

(async () => {
  const s = new Session('dragout');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'drag-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const make = title => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/echo', args: [`${title} says hello`], prompt: '', title });
    const a = make('Drag me'), b = make('Open me beside'), c = make('Pin me');
    for(let i=0;i<9;i++)make('Recent '+i);
    await until(() => !s.ctl('state').runs.some(r => ['queued', 'starting', 'running'].includes(r.status)), Boolean, 60000, 300);
    // Reviewed, so each agent is listed once (in its repository), not also under To review.
    s.ctl('review.seen', { marks: Object.fromEntries(s.ctl('state').runs.map(r => [r.id, Date.now()])) });
    await s.openOverseerView();
    // The Hierarchy is Overseer's own list (a webview view): a row's point from its page.
    const rowPoint = title => s.agentRowPoint(title);
    const editorPoint = () => cdp.evalWorkbench(`(() => { const e = document.querySelector('.part.editor') .getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 }; })()`);

    // Open to the Side from the context menu. Before the drag below: the harness's drag is intercepted
    // (CDP), and after it the page the drag started in, the Hierarchy's, ignored the mouse (2026-11-30:
    // a right-click drew no menu), where a real drag ends with dragend in that page.
    await s.agentRowMenu('Open me beside', 'Open to the Side');
    const beside = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(b.run.id)} && /says hello/.test(document.body.innerText)`, 30000).then(() => true, () => false);
    check('Open to the Side (context menu) opens the agent\'s chat beside', beside);

    // Open to the Side uses another window. Open the Agent view in the main window
    // before measuring its fixed slots and dragging a different agent into it.
    await s.selectRun(b.run.id);
    // Drag "Drag me" into the editor area, once its row has stopped moving (the list draws its rows
    // as they arrive; two equal readings 200 ms apart).
    let lastFrom = null;
    const from = await until(async () => { const p = await rowPoint('Drag me'); const same = lastFrom && p.x === lastFrom.x && p.y === lastFrom.y; lastFrom = p; return same && p; }, Boolean, 15000, 200) || lastFrom;
    // The standalone app has fixed slots and no editor tabs (STANDALONE-AC-03): the dropped agent opens
    // in the Agent view slot and the slots (count and order) stay as they were.
    const slots = () => cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .editor-group-container')].filter(e => e.getBoundingClientRect().width > 0).map(e => Math.round(e.getBoundingClientRect().x)).sort((a, b) => a - b).length`);
    const slotsBefore = await slots();
    const data = await cdp.drag(from, await editorPoint());
    // The drag ends where it started too, as a real drag's dragend does, so the Hierarchy's page takes
    // the mouse again for the row buttons below.
    if (data) await cdp.call('Input.dispatchDragEvent', { type: 'dragCancel', x: from.x, y: from.y, data }, cdp.workbench).catch(error => s.note('drag end at its start', error.message));
    const opened = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(a.run.id)} && /says hello/.test(document.body.innerText)`, 30000).then(() => true, () => false);
    const slotsAfter = await slots();
    await s.screenshot('dragged-into-editor');
    check('dragging an agent from the side bar into the editor area opens it in the Agent view, fixed slots unchanged', !!data && opened && slotsAfter === slotsBefore,
      { dragTypes: data?.items?.map(i => i.mimeType), opened, slotsBefore, slotsAfter });

    await cdp.command('Overseer: Toggle Agent Grid');
    let grid=await s.editorView(`document.body.dataset.gridOnly==='1' && !!document.querySelector('.agent-grid-board')`);
    await grid.waitFor(`document.querySelectorAll('iframe.agent-surface').length===9 && /12 agents/.test(document.querySelector('#grid-page').textContent)`,20000);
    check('an older unpinned agent is initially off the first nine-view page',!await grid.eval(`!!document.querySelector('.agent-grid-tile[data-run="${c.run.id}"]')`));

    // Pin to Grid from the row action.
    // The row's action once the hover has drawn it; the grid once it shows the pinned tile.
    const pp = await rowPoint('Pin me'); await cdp.move(pp.x, pp.y);
    const pin = await s.agentRowPoint('Pin me', { part: 'button:Pin to Grid' });
    await cdp.click(pin.x, pin.y);
    const selector=`[data-run="${c.run.id}"] .agent-grid-pin`;
    const pinned=await grid.waitFor(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-pressed')==='true' && document.querySelector('.agent-grid-tile[data-run="${c.run.id}"]').style.order==='0'`,20000).then(()=>true,()=>false);
    await s.screenshot('pinned-in-grid');
    check('Pin to Grid row action updates the independent grid and brings the older agent first',pinned);
    cdp = await s.reload(); // observe the replacement document before reusing native handles
    grid=await s.editorView(`document.body.dataset.gridOnly==='1' && !!document.querySelector('.agent-grid-board')`,60000);
    await grid.waitFor(`document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-pressed')==='true' && document.querySelectorAll('iframe.agent-surface').length===9`,30000);
    check('the pin survives native window reload without exceeding nine mounted views',true);
    // Right after the reload: the harness writes the theme again if the new window's settings
    // watcher missed the first write (a loaded Mac timed out here at 15 s).
    await s.colorTheme(cdp,'Overseer Light',`document.querySelector('.monaco-workbench').classList.contains('vs')`);
    await s.screenshot('pinned-grid-light');
    const neutral=await s.webviewPoint(grid,'.agent-grid-head');await cdp.click(neutral.x,neutral.y);
    await grid.waitFor(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button || button.disabled || !button.getClientRects().length) return false;
      button.focus();
      return document.activeElement === button && button.getAttribute('aria-pressed') === 'true';
    })()`, 5000);
    await cdp.key('Enter');
    try {
    await grid.waitFor(`!document.querySelector('.agent-grid-tile[data-run="${c.run.id}"]') && document.querySelectorAll('iframe.agent-surface').length===9`,15000);
    } catch(error) {result.unpinDiagnostics=await grid.eval(`({tiles:[...document.querySelectorAll('.agent-grid-tile')].map(t=>({id:t.dataset.run,title:t.querySelector('strong')?.textContent,pinned:t.querySelector('.agent-grid-pin')?.getAttribute('aria-pressed')})),frames:document.querySelectorAll('iframe.agent-surface').length,matches:[...document.querySelectorAll('[data-run="${c.run.id}"]')].map(e=>({tag:e.tagName,cls:e.className}))})`);s.note('Unpin diagnostics',result.unpinDiagnostics);throw error;}
    const row=await rowPoint('Pin me');await cdp.move(row.x,row.y);
    const rowOff=await s.agentRowPoint('Pin me',{part:'button:Pin to Grid',ms:15000}).then(()=>true,()=>false);
    check('keyboard grid Unpin updates the sidebar and returns the older agent to its ordinary page',rowOff);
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
