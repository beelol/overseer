// Packaged-UI scenario for AC-100 (fixture runs only): nothing is shown twice. Overseer offers once
// to take Explorer's place in the side bar; then, in every arrangement (chat alone, review beside
// the chat, the grid) an inventory lists where each kind of information appears:
// agents, the agent's files, its changed files and unsaved edits. Each appears in exactly one place
// (none where the arrangement does not show it); the chat has no Files pane and no changed-files
// strip. In-turn file links are exercised by scenario-conversation on each native harness.
// Managed Agents open Chat by default; Code, Diffs and Audit are explicit native tabs. The grid is
// independent of the existing Agent/Overseer editors, and its default tiles show Audit.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

// Where each kind of information shows, read from the workbench and every webview.
const WORKBENCH = `(() => {
  const shown = e => !!e && e.offsetWidth > 0 && e.offsetHeight > 0;
  const side = document.querySelector('.part.sidebar');
  const title = side?.querySelector('.composite.title .title-label')?.textContent.trim() || '';
  const agentsPane = [...document.querySelectorAll('.part.sidebar .pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
  return { sideBar: shown(side) ? title : '', agents: shown(agentsPane),
    explorer: shown(side) && /Explorer/i.test(title),
    dirtyTabs: [...document.querySelectorAll('.tabs-container .tab.dirty')].filter(shown).map(t => t.getAttribute('aria-label')) };
})()`;
const WEBVIEW = `(() => {
  const activeDocument = document.visibilityState === 'visible' && !!document.documentElement.offsetWidth;
  const shown = e => activeDocument && !!e && e.offsetWidth > 0 && e.offsetHeight > 0 && !e.closest('[hidden]');
  const any = sel => [...document.querySelectorAll(sel)].some(shown);
  return {
    visible: activeDocument,
    mode: document.body.dataset.view || document.body.dataset.gridOnly || '',
    kind: document.getElementById('diffs') ? 'review' : document.querySelector('.view-chat, .view-grid, .view-composer') ? 'overseer' : 'other',
    agentsList: any('[data-audit-view="agents"], .agents-list, #tree .row[data-run]'),
    // The Hierarchy, Overseer's own list in the side bar (extension/src/agents-list.js).
    hierarchy: document.body.dataset.view === 'hierarchy' && any('.alist-row'),
    filesPane: any('[data-audit-view="files"], .files-panel, #files-toggle'),
    changesStrip: any('.changes-bar, #changes'),
    reviewFiles: !!document.getElementById('diffs') && any('#tree .file'),
    reviewChanged: !!document.getElementById('diffs') && any('#tree .file.changed'),
    unsaved: [...document.querySelectorAll('.diff-file .unsaved')].filter(e => shown(e) && e.textContent.trim()).length,
  };
})()`;

(async () => {
  const s = new Session('inventory');
  const result = { checks: [], inventory: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'inventory-repo'), { dirty: false });
    // Not decided yet: Overseer asks once (the harness otherwise answers "Keep Explorer").
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.sideBar.openOnStartup': null });
    s.install(latestVsix());
    s.launch(repo);
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const settingsFile = path.join(s.profile, 'User/settings.json');

    // Current AC264/305 uses the shared default, with no obsolete first-launch prompt.
    const chosenNow=()=>{try{return JSON.parse(fs.readFileSync(settingsFile,'utf8'))['overseer.sideBar.openOnStartup']}catch{return undefined}};
    const wbAfter=await until(()=>cdp.evalWorkbench(WORKBENCH),wb=>/Overseer/i.test(wb.sideBar),15000,200);
    const legacyOffer=await cdp.evalWorkbench(`[...document.querySelectorAll('.notification-list-item')].some(t=>/instead of Explorer|Set up the Overseer layout/.test(t.textContent))`);
    check('fresh default shows the Overseer side bar without the obsolete offer',/Overseer/i.test(wbAfter.sideBar)&&!legacyOffer,{sideBar:wbAfter.sideBar,legacyOffer});
    await cdp.command('Overseer: Open Overseer View');
    const chosen=await until(chosenNow,value=>value===true,10000,100);
    check('an explicit Open Overseer action remembers its startup side bar choice',chosen===true,{chosen});
    await cdp.command('Developer: Reload Window'); await delay(6000);
    cdp = await s.connect(); s.cdp = cdp;
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'after reload');
    // The offer must not come back: it gets the same 4 s as before; the side bar is waited for.
    await delay(4000);
    const reopened = await until(() => cdp.evalWorkbench(WORKBENCH), wb => /Overseer/i.test(wb.sideBar), 20000, 200);
    const askedAgain = await cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast')].some(t => /instead of Explorer/.test(t.textContent))`);
    // The standalone app has no activity bar and no Explorer (STANDALONE-AC-03): nothing offers it.
    const explorerOffered = await cdp.evalWorkbench(`[...document.querySelectorAll('.activitybar [aria-label^="Explorer"]')].some(e => e.getBoundingClientRect().width > 0)`);
    check('after a reload the side bar opens on Overseer and the offer is not repeated (no Explorer anywhere in the standalone app)', /Overseer/i.test(reopened.sideBar) && !askedAgain && !explorerOffered, { reopened, askedAgain, explorerOffered });

    // Open Overseer View always brings back Overseer's own side bar, even after the owner switches
    // to Explorer. This is the direct command/status-bar path, not dashboard mode.
    await cdp.command('View: Show Explorer'); await delay(800);
    const explorerBeforeOpen = await cdp.evalWorkbench(WORKBENCH);
    await cdp.command('Overseer: Open Overseer View');
    const sidebarFromOpen = await until(() => cdp.evalWorkbench(WORKBENCH), wb => /Overseer/i.test(wb.sideBar), 15000, 200);
    // Standalone (STANDALONE-AC-03): View: Show Explorer leaves the agents list in place.
    check('View: Show Explorer leaves the Overseer side bar, and Open Overseer View keeps it', /Overseer/i.test(explorerBeforeOpen.sideBar) && !/Explorer/i.test(explorerBeforeOpen.sideBar) && /Overseer/i.test(sidebarFromOpen.sideBar), { explorerBeforeOpen, sidebarFromOpen });

    const changed = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "sed -i '' 's/^L2: original$/L2: agent edit/' a.txt; echo done"], prompt: '', title: 'Changes agent' });
    const quiet = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo nothing to change'], prompt: '', title: 'Quiet agent' });
    for (const t of [changed, quiet]) await until(() => s.ctl('state').runs.find(r => r.id === t.run.id).status, st => !['queued', 'starting', 'running'].includes(st), 60000, 250);

    // Each arrangement is counted once what it must show is there (`ready`, 15 s), after the same
    // 1.2 s settle as before, so a view still arriving is not counted as missing.
    const inventory = async (label, ready = () => true) => {
      await delay(1200);
      const end = Date.now() + 15000;
      let places;
      for (;;) { places = await count(); if (ready(places) || Date.now() > end) break; await delay(200); }
      result.inventory[label] = places;
      await s.screenshot('arrangement-' + label);
      return places;
    };
    const count = async () => {
      const wb = await cdp.evalWorkbench(WORKBENCH);
      const views = [];
      // Overseer's views and the review, and the Hierarchy (Overseer's own list in the side bar).
      const pages = `!!(document.getElementById('diffs') || document.querySelector('.view-chat, .view-grid, .view-composer') || document.body?.dataset.view === 'hierarchy')`;
      for (const frame of await cdp.webviews(pages).catch(() => [])) views.push(await frame.eval(WEBVIEW).catch(() => null));
      const live = views.filter(v => v && v.visible);
      const places = {
        agents: [wb.agents && live.some(v => v.hierarchy) && 'side bar', ...live.filter(v => v.agentsList).map(v => v.kind + ' agent list')].filter(Boolean),
        files: [wb.explorer && 'Explorer', ...live.filter(v => v.filesPane).map(() => 'chat Files pane'), ...live.filter(v => v.reviewFiles).map(() => 'review navigator')].filter(Boolean),
        changedFiles: [...live.filter(v => v.reviewChanged).map(() => 'review navigator'), ...live.filter(v => v.changesStrip).map(() => 'chat changed-files strip'), ...live.filter(v => v.filesPane).map(() => 'chat Files pane')],
        unsaved: [...live.filter(v => v.unsaved).map(() => 'review'), ...(wb.dirtyTabs.length ? ['editor tab'] : [])],
      };
      return places;
    };
    const once = (places, kind, expected) => places[kind].length === expected;

    await s.selectRun(quiet.run.id, { settle: 500 });
    await s.agentView(quiet.run.id, { view: 'chat' });
    const chatOnly = await inventory('chat-alone', p => p.agents.length >= 1);
    check('chat alone: agents once (side bar); no files or changed files listed anywhere (no Files pane, no strip)', once(chatOnly, 'agents', 1) && once(chatOnly, 'files', 0) && once(chatOnly, 'changedFiles', 0), chatOnly);

    await s.selectRun(changed.run.id, { settle: 500 });
    const review = await s.agentView(changed.run.id, { view: 'diffs' });
    await review.waitFor(`document.querySelectorAll('#tree .file.changed').length > 0`, 30000);
    await s.openOverseerView();
    const split = await inventory('review-and-chat', p => p.agents.length >= 1 && p.files.includes('review navigator') && p.changedFiles.includes('review navigator'));
    check('review beside the chat: agents once, files once (review navigator), changed files once (not repeated under the conversation)', once(split, 'agents', 1) && once(split, 'files', 1) && once(split, 'changedFiles', 1) && split.files[0] === 'review navigator', split);
    // Actual native-harness file-link/hunk navigation is retained in scenario-conversation.
    // Here the editable file and unsaved marker belong only to the current Agent Diffs.
    await review.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt'); if (!e || e.dataset.loadState !== 'rendered') return false; const l = [...e.querySelectorAll('.editor.modified .view-lines .view-line')].find(l => /agent.edit/.test(l.textContent)); if (!l) return false; l.scrollIntoView({block:'center'}); l.id = 'edit-target'; return true; })()`, 20000);
    const p = await s.webviewPoint(review, '#edit-target');
    await cdp.click(p.x - 20, p.y); await delay(150); await cdp.click(p.x - 20, p.y);
    await cdp.key('End'); await cdp.type(' UNSAVED');
    await review.waitFor(`[...document.querySelectorAll('.diff-file .unsaved')].some(e => e.textContent.trim())`, 10000).catch(() => {});
    const unsaved = await inventory('unsaved-edit', p => p.unsaved.includes('review'));
    check('an unsaved edit is marked once among Overseer\'s views (the review)', unsaved.unsaved.filter(p => p === 'review').length === 1, unsaved);
    const file = path.join(changed.workspace.path, 'a.txt');
    const beforeSave = fs.readFileSync(file, 'utf8');
    const save = await s.webviewPoint(review, '.diff-file .save-file'); await cdp.click(save.x, save.y);
    const saved = await until(() => fs.readFileSync(file, 'utf8'), text => text.includes('UNSAVED'), 10000, 150);
    await review.waitFor(`![...document.querySelectorAll('.diff-file .unsaved')].some(e => e.textContent.trim())`,10000);
    const saveState = { savedBeforeClick: beforeSave.includes('UNSAVED'), worktreeSaved: saved.includes('UNSAVED'), mainCheckoutTouched: fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').includes('UNSAVED'), markerCleared: await review.eval(`![...document.querySelectorAll('.diff-file .unsaved')].some(e => e.textContent.trim())`) };
    check('saving writes only the selected worktree and clears its unsaved marker', !saveState.savedBeforeClick && saveState.worktreeSaved && !saveState.mainCheckoutTouched && saveState.markerCleared, saveState);

    // Grid is a separate editor: hide the native file view explicitly by choosing Audit.
    await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
    await review.waitFor(`document.body.dataset.view==='audit'`,10000);

    await cdp.command('Overseer: Toggle Agent Grid');
    const board = await s.editorView(`document.body.dataset.gridOnly==='1' && !!document.querySelector('.agent-grid-board')`);
    await board.waitFor(`document.querySelectorAll('.agent-grid-tile iframe').length===2 && [...document.querySelectorAll('.agent-grid-tile iframe')].every(f=>f.contentDocument?.body.dataset.view==='audit' && f.contentDocument?.body.dataset.rendererState==='ready')`,30000);
    const grid = await inventory('grid', p => p.agents.length >= 1);
    check('grid: agents once (side bar); no file lists', once(grid, 'agents', 1) && once(grid, 'files', 0) && once(grid, 'changedFiles', 0), grid);
    // An independent grid must not erase a separately selected native file navigator.
    await s.selectRun(changed.run.id, {settle:500});
    await s.agentView(changed.run.id,{view:'diffs'});
    const gridAndFiles=await inventory('grid-and-agent-diffs',p=>p.files.includes('review navigator'));
    check('independent grid beside Agent Diffs retains one file/change navigator',once(gridAndFiles,'agents',1)&&once(gridAndFiles,'files',1)&&once(gridAndFiles,'changedFiles',1),gridAndFiles);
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
