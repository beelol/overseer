// Packaged-UI scenario for AC-48 (Overseer view / command center) in the Gate K layout, no paid
// tokens: runs in two repositories that are NOT open in the window (Claude fixture with a native
// child and grandchild, generic runs with edits, one still active). The agents column is the
// Overseer side bar (AC-67 replaced the dashboard rail); expand/collapse at three levels, switching
// runs across repositories (also with the side bar closed, through Switch Agent), keyboard
// navigation in the tree, restore after a window reload, and narrow and wide windows.
// EXCLUSIVE: opens the real command palette with ⌘⇧P and types into it (Switch Agent with the side bar closed), which needs the keyboard focus.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

(async () => {
  const s = new Session('center');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let busy;
  try {
    const opened = makeRepo(path.join(s.root, 'open-folder'), { dirty: false });
    const repoX = makeRepo(path.join(s.root, 'repo-x'), { dirty: false });
    const repoY = makeRepo(path.join(s.root, 'repo-y'), { dirty: false });
    s.settings();
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(opened, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE', CLAUDE_FIXTURE_MODE: 'nested' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const sh = (repo, title, script) => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: '', title });
    const nested = s.ctl('task.create', { repo: repoX, harness: 'claude', prompt: 'delegate', title: 'X nested agents' });
    const editX = sh(repoX, 'X edits', `sed -i '' 's/^L3: original$/L3: edited in X/' a.txt`);
    // Keep a real live agent and its first output without forcing unrelated tree refreshes every second.
    busy = sh(repoY, 'Y live', `sed -i '' 's/^L7: original$/L7: edited in Y/' b.txt; echo 'tick 0'; sleep 120`);
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    for (const t of [nested, editX]) await until(() => runState(t.run.id).status, st => st === 'completed', 60000, 300);

    // Gate K: the agents column is the Overseer side bar (it replaces the dashboard's rail, AC-67);
    // Explorer is not needed and the window's folder does not limit the list.
    // The list once it shows both repositories and the nested agents down to the grandchild.
    await s.openOverseerView();
    let rows = await until(() => s.agentRows(), rs => ['repo-x', 'repo-y', 'X nested agents', 'child task', 'grandchild task'].every(l => rs.some(r => r.label === l)), 30000, 200);
    const repos = rows.filter(r => r.level === 1).map(r => r.label);
    const explorerShown = await cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .pane-header')].some(h => h.offsetParent && /Folders|open-folder/i.test(h.textContent))`);
    check('the Overseer side bar replaces Explorer and lists repositories not open in the window', !explorerShown && repos.includes('repo-x') && repos.includes('repo-y') && !repos.includes('open-folder'), { explorerShown, repos });
    await s.screenshot('center-wide');

    // Expand/collapse at three levels: repository → task (its run) → native child → grandchild.
    const levels = rows.filter(r => ['grandchild task', 'child task', 'X nested agents', 'repo-x'].includes(r.label)).map(r => [r.label, r.level]);
    const at = (label, rs = rows) => rs.filter(r => r.label === label).pop();
    check('agents list shows repository → task → native child → grandchild', at('repo-x')?.level === 1 && at('X nested agents')?.level === 2 && at('child task')?.level === 3 && at('grandchild task')?.level === 4, levels);
    // Each click waits for the list to redraw with what it should show (15 s; the check then reads what was there).
    const twisty = async (label, ok) => { await s.clickAgentRow(label, { twisty: true, settle: 0 }); return until(() => s.agentRows(), ok, 15000, 100); };
    rows = await twisty('child task', rs => !rs.some(r => r.label === 'grandchild task') && at('child task', rs)?.expanded === 'false');
    const childCollapsed = !rows.some(r => r.label === 'grandchild task') && at('child task', rows).expanded === 'false';
    const childExpanded = (await twisty('child task', rs => rs.some(r => r.label === 'grandchild task'))).some(r => r.label === 'grandchild task');
    const taskCollapsed = !(await twisty('X nested agents', rs => !rs.some(r => r.label === 'child task'))).some(r => r.label === 'child task');
    await twisty('X nested agents', rs => rs.some(r => r.label === 'child task'));
    const repoCollapsed = !(await twisty('repo-y', rs => !rs.some(r => r.label === 'Y live'))).some(r => r.label === 'Y live');
    await twisty('repo-y', rs => rs.some(r => r.label === 'Y live'));
    check('expand/collapse at repository, task and native-child levels', childCollapsed && childExpanded && taskCollapsed && repoCollapsed, { childCollapsed, childExpanded, taskCollapsed, repoCollapsed });

    await cdp.command('Overseer: Open Overseer View');
    const primary = await s.editorView(`!!document.querySelector('#task')`);
    await primary.eval(`document.querySelector('#task').value='Keep center primary draft';document.querySelector('#task').dispatchEvent(new Event('input',{bubbles:true}))`);
    // Managed selection opens Chat; Audit is a tab in the same Agent pane.
    // Each slot's active editor, from the host probe (no tab strip in the standalone app, STANDALONE-AC-03).
    const tabs = async () => (await s.editorSlots()).map(slot => (slot.find(l => l.startsWith('*')) || '').slice(1));
    const reviewOf = id => cdp.webview(`!!document.getElementById('diffs') && document.body.dataset.runId === ${JSON.stringify(id)} && document.querySelectorAll('#tree .file').length > 0`, 20000).then(() => true, () => false);
    const auditOf = async id => { const f=await s.agentView(id,{view:'audit'});return f.waitFor(`document.body.dataset.view==='audit' && document.querySelectorAll('#audit-list li').length>0`,20000).then(()=>true,()=>false); };
    const chatOf = async (id,title) => { const f=await s.agentView(id,{view:'chat'});return f.waitFor(`document.getElementById('title')?.textContent===${JSON.stringify(title)} && !!document.querySelector('#conv .turn')`,20000).then(()=>true,()=>false); };
    // The review's tab says "Review" until its first snapshot has loaded, then names the agent:
    // read the tabs once the review and chat have loaded, waiting for that name.
    const tabsFor = title => until(tabs, t => t.some(x => new RegExp(`^Agent:.*${title}`).test(x)), 20000);
    await s.selectAgent('X edits', { settle: 2500 });
    const reviewX = await reviewOf(editX.run.id); const auditX = await auditOf(editX.run.id); const chatX = await chatOf(editX.run.id,'X edits'); const tabsX = await tabsFor('X edits');
    await s.screenshot('selected-x');
    await s.selectAgent('Y live', { settle: 2500 });
    const reviewY = await reviewOf(busy.run.id); const auditY = await auditOf(busy.run.id); const chatY = await chatOf(busy.run.id,'Y live'); const tabsY = await tabsFor('Y live');
    check('selecting across repositories opens the bound Audit, files and optional Chat', tabsX.some(t => /^Agent:.*X edits/.test(t)) && tabsY.some(t => /^Agent:.*Y live/.test(t)) && reviewX && reviewY && auditX && auditY && chatX && chatY, { tabsX, tabsY, reviewX, reviewY, auditX, auditY, chatX, chatY });
    await s.screenshot('selected-y');
    rows = await s.agentRows();
    check('live status shown in the agents list', /●/.test(at('Y live', rows)?.aria || '') || /running|working/i.test(at('Y live', rows)?.aria || ''), at('Y live', rows));

    // AC-48: the exact native grandchild opens in Audit and deliberate optional Chat, never its parent.
    const all = s.ctl('state').runs, byId = id => all.find(r => r.id === id);
    const grand = all.find(r => r.parent_run_id && byId(r.parent_run_id)?.parent_run_id === nested.run.id);
    if (grand) await s.selectAgent('grandchild task', { settle: 2500, runId: grand.id });
    const gAudit = !!grand && await s.agentView(grand.id, { view: 'audit' }).then(f => f.waitFor(`document.body.dataset.runId===${JSON.stringify(grand.id)}&&document.body.dataset.view==='audit'&&document.querySelectorAll('#audit-list li').length>0`, 20000)).then(() => true, () => false);
    const gChat = !!grand && await s.agentView(grand.id, { view: 'chat' }).then(f => f.waitFor(`document.body.dataset.runId===${JSON.stringify(grand.id)}&&document.body.dataset.view==='chat'`, 20000)).then(() => true, () => false);
    const gRows = await s.agentRows();
    check('native grandchild opens in its own Audit and deliberate optional Chat without substituting its parent', !!grand && gAudit && gChat && gRows.some(r => r.label === 'grandchild task' && r.selected) && !gRows.some(r => r.label === 'child task' && r.selected), { grandchild: grand?.id, parent: grand?.parent_run_id, gAudit, gChat });
    await s.screenshot('grandchild-chat');

    // Switch Agent moves between repositories from the keyboard alone. (The standalone app's agents list
    // cannot be closed, STANDALONE-AC-03: Close Primary Side Bar leaves it, which is checked here.)
    await cdp.command('View: Close Primary Side Bar'); await delay(600);
    check('Close Primary Side Bar leaves the agents list in place', await cdp.evalWorkbench(`!!document.querySelector('.part.sidebar')?.checkVisibility()`));
    await cdp.focusWorkbench();
    await cdp.key('p', { meta: true, shift: true });
    await cdp.waitFor(`document.activeElement?.matches('.quick-input-widget input')`, 5000, 'keyboard command palette');
    await cdp.type('Overseer: Switch Agent');
    await cdp.waitFor(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row.focused')].some(row => (row.getAttribute('aria-label') || row.textContent).includes('Overseer: Switch Agent'))`, 5000, 'selected Switch Agent command');
    await cdp.key('Enter');
    await cdp.waitQuickTitle('Switch to agent');
    await cdp.type('X edits');
    await cdp.waitFor(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row.focused')].some(row => (row.getAttribute('aria-label') || row.textContent).includes('X edits'))`, 5000, 'selected X edits agent');
    await cdp.key('Enter');
    const closedX = await reviewOf(editX.run.id) && await auditOf(editX.run.id) && await chatOf(editX.run.id,'X edits');
    await s.screenshot('sidebar-closed');
    check('from the keyboard, Switch Agent opens the bound Audit and optional Chat across repositories', closedX);
    await s.selectAgent('Y live', { settle: 2500 });

    // Keyboard: arrows move through labelled treeitems; Left collapses, then goes to the parent; Right expands.
    // Each key waits for the focus (or the expansion) to move before the next: a loaded machine
    // redraws the list later, and a key sent before it has would act on the old row.
    const current = async () => (await s.agentRows()).find(r => r.focused) || {};
    const focusTree = async () => { await s.hostProbe.command('overseer.agents.focus'); return cdp.evalWorkbench(`(()=>{const pane=[...document.querySelectorAll('.pane')].find(p=>/^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim()||'')),list=pane?.querySelector('.monaco-list[tabindex]');return document.activeElement===list;})()`); };
    const after = async (key, ok) => {
      if (!await focusTree()) throw new Error(`Agents tree lost focus before ${key}`);
      await cdp.key(key);
      const row = await until(current, ok, 15000, 100);
      if (!ok(row)) throw new Error(`${key} did not reach its expected Agents row: ${JSON.stringify(row)}`);
      return row;
    };
    await s.clickAgentRow('X nested agents', { settle: 500 });
    check('keyboard navigation starts with the native Agents tree focused', await focusTree());
    const task = row => row.label === 'X nested agents';
    const start = await until(current, task, 15000, 100);
    if (!task(start)) throw new Error(`Nested agent did not receive focus: ${JSON.stringify(start)}`);
    const down = await after('ArrowDown', row => row.label === 'child task');
    await after('ArrowUp', task);
    const collapsedTask = (await after('ArrowLeft', row => task(row) && row.expanded === 'false')).expanded;
    const reopened = (await after('ArrowRight', row => task(row) && row.expanded === 'true')).expanded;
    await after('ArrowLeft', row => task(row) && row.expanded === 'false');
    const parent = await after('ArrowLeft', row => row.label === 'repo-x' && row.level === 1);
    if (parent.expanded !== 'true') throw new Error(`The nested task's repository should still be expanded: ${JSON.stringify(parent)}`);
    await after('ArrowRight', row => row.label === 'X edits' && row.level === 2); // expanded: moves to first child
    check('keyboard navigation: arrows move between labelled treeitems, Left collapses then goes to the parent, Right expands',
      start.label === 'X nested agents' && down.label === 'child task' && collapsedTask === 'false' && reopened === 'true' && parent.level === 1 && parent.label === 'repo-x' && !!start.aria, { start, down, collapsedTask, parent, reopened });
    await s.selectAgent('Y live', { settle: 2500 });

    // Restore after a window reload.
    await cdp.command('Developer: Reload Window');
    await delay(6000);
    cdp = await s.connect(); s.cdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'after reload');
    const restoredAudit = await auditOf(busy.run.id);
    const restoredChat = await chatOf(busy.run.id,'Y live');
    const restoredReview = await reviewOf(busy.run.id);
    await s.openOverseerView();
    const selectedRows = (await until(() => s.agentRows(), rs => rs.some(r => r.selected), 20000, 200)).filter(r => r.selected).map(r => r.label);
    check('reload restores the same Agent Audit, files and optional Chat', restoredAudit && restoredChat && restoredReview && selectedRows.every(t => t === 'Y live'), { restoredAudit, restoredChat, restoredReview, selectedRows });
    const view = await s.agentView(busy.run.id,{view:'chat'});
    const currentPrimary=await s.editorView(`!!document.querySelector('#task')`);
    check('primary composer draft stays independent through selection and reload',await currentPrimary.eval(`document.querySelector('#task').value==='Keep center primary draft'`));

    // Narrow and wide windows.
    for (const [label, width, height] of [['narrow', 1024, 760], ['wide', 1900, 1100]]) {
      await cdp.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
      // Once the window has laid itself out at the new size.
      const dims = await until(() => cdp.evalWorkbench(`({ w: innerWidth, groups: [...document.querySelectorAll('.editor-group-container')].map(g => Math.round(g.getBoundingClientRect().width)) })`), d => d.w === width && d.groups.length >= 2 && d.groups.every(w => w > 150), 15000, 200);
      const fits = view && await view.eval(`document.documentElement.scrollWidth <= innerWidth + 1`);
      s.note('window ' + label, dims);
      await s.screenshot('window-' + label);
      check(`${label} window: review and chat columns remain usable and the chat does not overflow`, dims.w === width && dims.groups.length >= 2 && dims.groups.every(w => w > 150) && fits, { dims, fits });
    }
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);

    // AC-48: Open Overseer View restores its named default regions after the window was disturbed:
    // the Agents side bar on the left, the Agent inspection in the wide center, the primary on the right.
    const L = require('./overseer-window-helpers');
    await cdp.command('View: Close All Editors'); await cdp.command('View: Join All Editor Groups'); await cdp.command('View: Close Primary Side Bar');
    const disturbed = await L.layout(cdp);
    await cdp.command('Overseer: Open Overseer View');
    const regions = l => l.sidebar && l.sidebarTitle === 'Overseer' && l.groups.length === 2 &&
      l.groups[0].tabs.some(t => t === 'Agent inspection' || /^Agent:/.test(t)) && l.groups[1].tabs.includes('Overseer') && l.groups[0].width > l.groups[1].width;
    const restoredRegions = await until(() => L.layout(cdp), regions, 20000, 200).catch(() => null) || await L.layout(cdp);
    await s.screenshot('open-overseer-view-regions');
    check('Open Overseer View restores the named default regions: Agents left, Agent inspection center, primary right', regions(restoredRegions), { disturbed, restoredRegions });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { if (busy) s.ctl('run.interrupt', { run_id: busy.run.id }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
