// The owner's report (second part), in the standalone app with fixture harnesses only
// (no paid turns; the Claude fixture reports a qualified version, so its requests are typed native):
// 1. One allow from the request's card in Overseer's chat completes a native tool request: the agent goes on,
//    the request is settled natively and it is never asked again.
// 2. Auto covers a native tool request that arrives after it was set: the owner is not asked.
// 3. "While you were away" is one notice, updated in place, however often the owner comes back.
// 4. Every way of opening a file lands in the Agent view, never in a fixed slot: Diffs' native
//    diff button, Overseer's "open file" action and Manual edit.
// 5. A stray editor never stays in a fixed slot: it moves to the File window as a tab, and Reset keeps the slots.
// 6. Launch never brings back an extra window, and a stray editor left at quit is not in a slot after launch.
// 7. The status bar and the app menu hold only what belongs to Overseer, and nothing in them opens the bottom panel.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
const { nativeLists } = require('../standalone/startup-support');
(async () => {
  const s = new Session('standalone-owner-slots'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode'), stdinLog = path.join(s.root, 'stdin'), script = path.join(s.root, 'native-script.json');
  fs.mkdirSync(stdinLog, { recursive: true });
  const runs = [];
  let cdp;
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'window.restoreWindows': 'all' });
    s.install(latestVsix());
    s.enableHostProbe();
    fs.writeFileSync(modeFile, 'overseer');
    const env = { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.311', FIXTURE_NATIVE_REQUESTS_FILE: script, FIXTURE_STDIN_LOG_DIR: stdinLog, OVERSEER_UI_REQUIRE_HIDDEN: '1',
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_NATIVE_REQUESTS_FILE,FIXTURE_STDIN_LOG_DIR', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') };
    s.launch(repo, env); cdp = await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const owner = await home.eval('document.body.dataset.standaloneOwner');
    const windowCount = async () => (((await nativeLists(s, [owner]))[owner]) || []).length;
    const state = () => s.ctl('state');
    const run = id => state().runs.find(r => r.id === id);
    const worktree = id => { const st = state(); const t = st.tasks.find(x => x.id === run(id).task_id); return st.workspaces.find(w => w.id === t.workspace_id).path; };
    const replies = id => { try { return fs.readFileSync(path.join(stdinLog, path.basename(worktree(id)) + '.log'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(m => m.type === 'control_response').map(m => m.response.response); } catch { return []; } };
    const requests = id => s.ctl('run.requests', { run_id: id }).requests;
    const output = (id, text) => s.ctl('events.list', { run_id: id, limit: 500 }).events.some(e => e.kind === 'output' && e.payload.text === text);
    // The fixture asks for Bash once, waits for the answer as Claude does, reports the tool's result, then says DONE.
    const native = (tag, gate) => {
      fs.writeFileSync(script, JSON.stringify({ steps: [...(gate ? [{ gate }] : []),
        { emit: { type: 'control_request', request_id: `req-${tag}`, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: `echo ${tag}` }, tool_use_id: `toolu-${tag}` } } },
        { mark: `ASKED-${tag}` }, { await_reply: `req-${tag}` },
        { emit: { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu-${tag}`, content: tag }] } } },
        { mark: `DONE-${tag}` }] }));
    };
    const start = async (tag, title, before) => {
      const gate = before && path.join(s.root, `go-${tag}`);
      native(tag, gate); fs.writeFileSync(modeFile, 'native-pending');
      // Tasks Overseer started: what they wait on reaches Overseer's chat (one bubbling rule).
      const id = s.ctl('task.create', { repo, harness: 'claude', prompt: `From Overseer: native ${tag}`, title }).run.id; runs.push(id);
      await until(() => run(id)?.status, st => /running|waiting_for_user/.test(st || ''), 20000, 150);
      // The owner's choice is made before the request arrives; then the fixture asks.
      if (before) { await before(id); fs.writeFileSync(gate, 'go'); }
      return id;
    };
    const stop = id => { try { s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} };

    // ---------- 1. One allow completes a native tool request.
    const asker = await start('one', 'Integrate fixture changes');
    await until(() => output(asker, 'ASKED-one'), Boolean, 20000, 150);
    // Its Notice card in Overseer's chat, with the request's own choices (the daemon adds no proposal).
    const allowButton = `[...document.querySelectorAll('.home-notice .notice-card')].filter(c => /Integrate fixture changes/.test(c.textContent)).flatMap(c => [...c.querySelectorAll('[data-notice-action^="choice:"]')]).find(b => /allow/i.test(b.textContent) && !b.disabled)`;
    await home.waitFor(`!!(${allowButton})`, 20000);
    const asked = await home.eval(`[...document.querySelectorAll('.home-notice .notice-card')].filter(c => /Integrate fixture changes/.test(c.textContent)).map(c => c.textContent.replace(/\\s+/g, ' ').trim())`);
    check('the question names the tool that asks (Bash), not "Native tool request"', asked.some(t => /Bash/.test(t)) && !asked.some(t => /Native tool request/.test(t)), asked);
    await s.screenshot('permission-asked');
    await home.eval(`(${allowButton}).click()`);
    const carried = await until(() => output(asker, 'DONE-one'), Boolean, 20000, 150);
    const settled = await until(() => requests(asker), r => r.length && r.every(x => x.lifecycle === 'native_resolved'), 20000, 150);
    const said = s.ctl('overseer.messages', { after: 0, limit: 500 }).messages.map(m => m.text).filter(t => /Integrate fixture changes/.test(t));
    check('one allow completes the native tool request and the agent carries on', !!carried && settled?.length === 1 && replies(asker).filter(r => r.behavior === 'allow').length === 1, { replies: replies(asker), requests: settled });
    check('the request is not asked again and nothing says native completion is pending', s.ctl('overseer.session').proposals.filter(p => p.state === 'open' && JSON.stringify(p.actions).includes(asker)).length === 0 && !said.some(t => /still pending/.test(t)), said);
    await s.screenshot('permission-allowed-once');
    stop(asker);

    // ---------- 2. Auto covers a native tool request set before it arrives.
    const auto = await start('auto', 'Auto fixture', async id => { s.ctl('run.mode', { run_id: id, mode: 'auto' }); });
    const autoDone = await until(() => output(auto, 'DONE-auto'), Boolean, 20000, 150);
    const autoReq = await until(() => requests(auto), r => r.length && r.every(x => x.lifecycle === 'native_resolved'), 20000, 150);
    const autoAsked = s.ctl('overseer.session').messages.filter(m => m.card?.kind === 'needs' && m.card.agent === auto).length;
    check('Auto answers a native tool request without asking the owner', !!autoDone && autoReq?.length === 1 && replies(auto).length === 1 && autoAsked === 0, { replies: replies(auto), autoAsked, autoReq });
    stop(auto);
    fs.writeFileSync(modeFile, 'overseer');

    // ---------- 3. One away notice while an agent keeps waiting.
    const waiting = await start('away', 'Waiting fixture');
    await until(() => run(waiting)?.status, st => st === 'waiting_for_user', 20000, 150);
    for (let i = 0; i < 4; i++) { s.ctl('overseer.visit', { surface: 'vscode' }); await new Promise(r => setTimeout(r, 300)); }
    const away = s.ctl('overseer.messages', { after: 0, limit: 500 }).messages.filter(m => m.card?.kind === 'while_away');
    const shownAway = await until(() => home.eval(`document.querySelectorAll('.home-card[data-kind="while_away"]').length`), n => n >= 1, 10000, 200);
    check('"While you were away" shows once, updated in place', away.length === 1 && shownAway === 1, { away: away.map(m => [m.text, m.card.seen]), shownAway });
    stop(waiting);

    // ---------- 4. File-open paths land in the Agent view. A generic agent that wrote two files.
    const editor = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'printf "alpha line\\n" > a.txt; mkdir -p new && printf "fresh\\n" > new/fresh.txt'], title: 'File writer', prompt: '' }).run.id; runs.push(editor);
    await until(() => run(editor)?.status, st => st === 'completed', 20000, 150);
    await s.selectRun(editor);
    const host = s.hostProbe;
    const stray = async () => (await host.tabs()).filter(t => !/overseer\./.test(t.viewType || '') && !/^overseer-inspection:/.test(t.uri || ''));
    // A stray in the main window: its groups come first in the editor columns; the File window and windows of their own after.
    const mainStray = async () => { const count = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`); return (await stray()).filter(t => t.column <= count); };
    const diffs = await s.agentView(editor, { view: 'diffs' });
    await diffs.waitFor(`document.querySelectorAll('#diffs .diff-file').length >= 2`, 20000);
    await diffs.eval(`[...document.querySelectorAll('#diffs .diff-file')].find(r => r.querySelector('.file-path')?.textContent.trim() === 'new/fresh.txt').querySelector('.open-native').click()`);
    const viaDiff = await diffs.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'new/fresh.txt' ? document.body.dataset.filePath : null`, 10000).catch(() => null);
    check('Diffs\' native diff button (a whole new file) opens in the Agent view, not a fixed slot', viaDiff === 'new/fresh.txt' && (await stray()).length === 0, { viaDiff, stray: await stray() });
    await s.screenshot('diff-button-in-surface');
    await diffs.eval(`document.getElementById('file-back').click()`);
    // Overseer's "open file" action (a Look action the owner said yes to).
    const look = s.ctl('overseer.propose', { source: 'test', actions: [{ action: 'open_file', agent: editor, path: path.join(worktree(editor), 'a.txt'), why: 'show it' }] });
    if (look.proposal && look.state === 'open') s.ctl('overseer.answer', { id: look.proposal, yes: true, surface: 'vscode', by: 'owner' });
    const viaLook = await diffs.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'a.txt' ? 'a.txt' : null`, 15000).catch(() => null);
    check('Overseer\'s "open file" opens the agent\'s file in the Agent view', viaLook === 'a.txt' && (await stray()).length === 0, { look, viaLook, stray: await stray() });
    await diffs.eval(`document.getElementById('file-back').click()`);
    // Manual edit (the file Follow shows) is the surface's own editable file view.
    await s.agentView(editor, { view: 'follow' });
    await cdp.command('Overseer: Manual Edit (the File Code Shows)').catch(error => s.note('manual edit', error.message));
    const follow = await s.agentView(editor);
    const viaManual = await follow.waitFor(`document.body.dataset.fileOpen === '1' ? document.body.dataset.fileFrom + ':' + document.body.dataset.filePath : null`, 10000).catch(() => null);
    check('Manual edit opens in the Agent view with Back to Code', /^follow:/.test(viaManual || '') && (await stray()).length === 0, { viaManual, stray: await stray() });
    await follow.eval(`document.getElementById('file-back').click()`);

    // ---------- 5. A stray editor never stays in a fixed slot; Reset keeps the slots.
    const groupsBefore = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
    await host.command('workbench.action.files.newUntitledFile');
    const strayOut = await until(async () => (await stray()).length === 1 && !(await mainStray()).length, Boolean, 10000, 150);
    await s.screenshot('stray-editor');
    await cdp.command('Overseer: Reset Overseer Layout');
    const afterReset = await until(mainStray, t => t.length === 0, 15000, 200);
    const groupsAfter = await until(() => cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`), n => n === groupsBefore, 10000, 200);
    check('a stray editor moves out of the fixed slots to the File window, and Reset gives the slots back to Overseer', !!strayOut && afterReset?.length === 0 && groupsAfter === groupsBefore, { strayOut, afterReset, groupsBefore, groupsAfter, all: await stray() });
    await s.screenshot('after-reset');
    await host.closeEditors('^Untitled', true);

    // ---------- 6. Launch: no extra window; a stray editor left at quit is gone.
    const work = await s.agentView(editor);
    await work.eval(`document.getElementById('ov-window').click()`);
    await until(windowCount, n => n === 2, 20000, 150);
    const out = await s.agentView(editor);
    await out.waitFor(`document.getElementById('ov-window')?.getAttribute('aria-label') === 'Send back'`, 10000);
    await out.eval(`document.getElementById('ov-window').click()`);
    const sentBack = await until(windowCount, n => n === 1, 20000, 150);
    await host.command('workbench.action.files.newUntitledFile');
    await until(stray, t => t.length === 1, 10000, 150);
    await s.quit(); s.launch(repo, env); cdp = await s.connect();
    await s.waitOnline();
    await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await new Promise(r => setTimeout(r, 6000));
    const windows = await windowCount();
    const strayAfterLaunch = await until(mainStray, t => t.length === 0, 15000, 200);
    // The untitled text left at quit comes back in the File window; only that window is expected.
    const mainColumns = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
    const ownWindows = new Set((await stray()).filter(t => t.column > mainColumns).map(t => t.column)).size;
    check('a piece sent back before quitting does not come back as a window on launch', sentBack === 1 && windows === 1 + ownWindows, { sentBack, windows, ownWindows });
    check('a stray editor left at quit is not in a fixed slot after launch', strayAfterLaunch?.length === 0, strayAfterLaunch);
    await s.screenshot('after-launch');

    // ---------- 7. The status bar and the app menu (the fixture repository is a Git repository, so VSCodium has its branch item to show).
    const visible = `e => e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0`;
    const statusItems = () => cdp.evalWorkbench(`[...document.querySelectorAll('.part.statusbar .statusbar-item')].filter(${visible}).map(e => e.id)`);
    const ownItem = id => /^beelol\.overseer/.test(id) || ['status.message', 'status.progress', 'status.notifications'].includes(id);
    const shownItems = await until(statusItems, ids => Array.isArray(ids) && ids.some(id => /^beelol\.overseer/.test(id)), 15000, 200);
    const stock = ['status.problems', 'status.host', 'status.scm.0', 'status.scm.1'];
    check('the status bar has no Problems count, remote indicator, branch or Publish item', Array.isArray(shownItems) && !shownItems.some(id => stock.includes(id)), shownItems);
    check('every status bar item is Overseer\'s own, a message, progress or the bell', Array.isArray(shownItems) && shownItems.some(id => /^beelol\.overseer/.test(id)) && shownItems.every(ownItem), shownItems);

    // Visible menu items as paths ("View > Appearance > Zoom In"); macOS fills Services itself.
    const menuPaths = () => s.quiet.main(`(() => {
      const walk = (items, at) => items.filter(i => i.visible && i.type !== 'separator').flatMap(i => {
        const here = at ? at + ' > ' + i.label : i.label;
        return i.submenu && i.role !== 'services' ? [here, ...walk(i.submenu.items, here)] : [here];
      });
      const menu = require('electron').Menu.getApplicationMenu();
      return menu ? walk(menu.items, '') : null;
    })()`);
    const paths = await until(menuPaths, list => Array.isArray(list) && list.includes('View') && list.some(p => / > Jump To$/.test(p)), 20000, 300);
    const tops = (paths || []).filter(p => !p.includes(' > '));
    check('the app menu has no Run or Terminal menu', tops.length >= 7 && !tops.includes('Run') && !tops.includes('Terminal') && ['File', 'Edit', 'Selection', 'View', 'Go', 'Window', 'Help'].every(t => tops.includes(t)), tops);
    const removed = [/ > Start Debugging$/, / > Run Task/, / > Configure Snippets$/, / > Profiles$/, / > Editor Playground$/, /^View > Browser$/, /^View > Problems$/, /^View > Output$/, /^View > Debug Console$/,
      / > Zen Mode$/, /^View > Explorer$/, /^View > Search$/, /^View > Source Control$/, /^View > Run$/, /^View > Testing$/, /^File > New Window$/, /^File > Open Folder/, / > Switch Window/, /^Help > Welcome$/];
    const leftovers = (paths || []).filter(p => removed.some(r => r.test(p)));
    check('no menu item opens a VSCodium view, picker or window', Array.isArray(paths) && leftovers.length === 0, { leftovers, paths });
    const kept = ['Edit > Undo', 'Edit > Cut', 'Edit > Copy', 'Edit > Paste', 'Selection > Select All', 'Window > Minimize', 'Window > Zoom', 'File > Save', 'File > Close Window', 'Window > Reset Windows to Main Screen'];
    check('editing, window and File window items and Overseer\'s own are still in the menu', kept.every(p => (paths || []).includes(p)) && (paths || []).some(p => /^[^>]+ > Quit /.test(p)), { missing: kept.filter(p => !(paths || []).includes(p)) });

    // A menu installed the way VSCodium installs one is Overseer's as it is set, with no wait; VSCodium's own menu is put back.
    const installed = await s.quiet.main(`(() => {
      const { Menu } = require('electron'), current = Menu.getApplicationMenu();
      const stock = Menu.buildFromTemplate([{ label: 'Overseer', submenu: [{ label: 'About Overseer' }] }, { label: 'View', submenu: [{ label: 'Command Palette...' }, { label: 'Problems' }] },
        { label: 'Run', submenu: [{ label: 'Start Debugging' }] }, { label: 'Terminal', submenu: [{ label: 'Run Task...' }] }, { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }] }]);
      Menu.setApplicationMenu(stock);
      const set = Menu.getApplicationMenu();
      const seen = { tops: set.items.filter(i => i.visible).map(i => i.label), view: set.items[1].submenu.items.filter(i => i.visible).map(i => i.label), jump: !!set.getMenuItemById('overseer-jump') };
      Menu.setApplicationMenu(current);
      return seen;
    })()`);
    check('a menu VSCodium installs has no Run or Terminal from the moment it is set', JSON.stringify(installed?.tops) === JSON.stringify(['Overseer', 'View', 'Window']) && JSON.stringify(installed?.view) === JSON.stringify(['Command Palette...']) && installed?.jump, installed);

    // What the removed status bar items ran, and the removed menus' commands: nothing opens.
    const open = () => cdp.evalWorkbench(`(() => { const shown = ${visible}; const part = s => [...document.querySelectorAll(s)].some(shown);
      return { panel: part('.part.panel'), question: part('.quick-input-widget'), dialog: part('.monaco-dialog-box'), toasts: document.querySelectorAll('.notifications-toasts .notification-toast').length }; })()`);
    const openBefore = await open();
    const columnsBefore = await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
    const windowsBefore = await windowCount();
    const gone = ['workbench.actions.view.toggleProblems', 'workbench.action.remote.showMenu', 'workbench.action.debug.start', 'workbench.action.tasks.runTask', 'workbench.action.openSnippets',
      'workbench.profiles.actions.manageProfiles', 'workbench.action.showInteractivePlayground', 'workbench.action.browser.openOrList', 'workbench.actions.view.problems', 'workbench.action.output.toggleOutput',
      'workbench.debug.action.toggleRepl'];
    for (const id of gone) await host.command(id).catch(error => s.note(`command ${id}`, error.message));
    await new Promise(r => setTimeout(r, 1500));
    const openAfter = await open();
    check('the bottom panel stays closed and no picker, dialog or notification opens', !openAfter.panel && !openAfter.question && !openAfter.dialog && openAfter.toasts === openBefore.toasts, { openBefore, openAfter });
    check('the removed commands open no editor and no window', (await mainStray()).length === 0 && await windowCount() === windowsBefore
      && await cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`) === columnsBefore, { stray: await stray(), windowsBefore, windows: await windowCount() });
    await s.screenshot('status-bar-and-menu');

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    for (const id of runs) { try { if (s.ctl('run.active', {}, { wait: false }).some(r => r.id === id)) s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
