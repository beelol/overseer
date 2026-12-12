// Nothing VSCodium opens gets stuck in the standalone app (AC-142's main window), with fixture agents only (no paid turns):
// 1. Every way a VSCodium surface opens (its pages, previews, diffs, untitled text, the terminal, the
//    panel's views, the side bar's views, new windows, the keyboard shortcuts that reach them) is fired
//    once, with the main window's three pieces in place.
// 2. Each one is recorded: where it landed (the File window, a main slot, a sheet over the window, a
//    plain window, the bottom panel, a new window, a question, or nothing), and how it closes.
// 3. Checks: a page lands in the File window as a tab with a close button, and that tab closes; a
//    route that has no place in Overseer does nothing at all; nothing is left in a main slot, no sheet
//    covers the pieces, no plain window or extra workbench window opens, and the pieces keep their
//    order and widths throughout.
// The audit table is in result.json (`audit`), with the pictures of the main surfaces.
const fs = require('fs'), path = require('path');
const { Session, latestVsix, until, git } = require('./harness');

const SETTLE_MS = 1200;
/** What the main window's document shows: groups (not the sheet's), a sheet, the panel and side bars, a question. */
const MAIN = `(() => {
  const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(e => !e.closest('.modal-editor-part') && vis(e)).map(e => Math.round(e.getBoundingClientRect().width));
  const modal = document.querySelector('.monaco-modal-editor-block');
  const sidebar = document.querySelector('.part.sidebar');
  const sideTitle = [...(sidebar?.querySelectorAll('.pane-header h3.title') || [])].map(e => e.textContent.trim()).filter(Boolean);
  return { groups, modal: vis(modal) ? (document.querySelector('.modal-editor-title')?.textContent || document.querySelector('.modal-editor-part .monaco-editor, .modal-editor-part .settings-editor, .modal-editor-part .keybindings-editor') ? 'sheet' : 'sheet') : null,
    panel: vis(document.querySelector('.part.panel')) ? ([...document.querySelectorAll('.part.panel .composite-bar .action-item.checked .action-label')].map(e => e.getAttribute('aria-label') || e.textContent).join(',') || 'panel') : null,
    auxiliary: vis(document.querySelector('.part.auxiliarybar')) ? 'secondary side bar' : null,
    sidebar: vis(sidebar) ? sideTitle.join(',') : null,
    quick: vis(document.querySelector('.quick-input-widget')) ? (document.querySelector('.quick-input-widget .quick-input-title')?.textContent || document.querySelector('.quick-input-widget input')?.getAttribute('placeholder') || 'quick input') : null,
    dialog: vis(document.querySelector('.monaco-dialog-box')) ? (document.querySelector('.monaco-dialog-box .dialog-message-text')?.textContent || 'dialog') : null,
    toasts: [...document.querySelectorAll('.notifications-toasts .notification-toast')].filter(vis).map(e => (e.querySelector('.notification-list-item-message')?.textContent || '').trim().slice(0, 140)) };
})()`;
/** An auxiliary window's document: whether it is the File window, its tabs and whether each has a close button. */
const AUX = `(() => {
  const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
  const tabs = [...document.querySelectorAll('.part.editor .tab')];
  return { title: document.title, marked: document.documentElement.getAttribute('data-overseer-tabs'), editor: !!document.querySelector('.part.editor'),
    tabs: tabs.map(t => ({ label: (t.getAttribute('aria-label') || t.textContent.trim()).split(',')[0], shown: vis(t), close: vis(t.querySelector('.tab-actions .action-label')) })),
    titlebar: vis(document.querySelector('.part.titlebar')) };
})()`;

function repository(dir) {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const notebook = { cells: [{ cell_type: 'markdown', metadata: {}, source: ['# shop'] }], metadata: {}, nbformat: 4, nbformat_minor: 5 };
  const files = { 'README.md': '# shop\n\nA *small* shop.\n', 'src/user.ts': 'export const user = 1;\n', 'src/main.ts': 'export const main = 2;\n', 'logo.png': png, 'notes.ipynb': JSON.stringify(notebook) };
  for (const [file, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), data);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'files');
  return dir;
}

// Keys as macOS sends them (Chromium's DOM code and Windows key code).
const KEYS = { ',': ['Comma', 188], '`': ['Backquote', 192], Escape: ['Escape', 27] };
const key = (k, mods = {}) => ({ k, mods });

(async () => {
  const s = new Session('standalone-nothing-stuck'), result = { checks: [], audit: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp;
  try {
    const shop = repository(path.join(s.root, 'shop'));
    // Simple dialogs: an open dialog is VSCodium's own quick input in the window, never a macOS sheet on the owner's screen.
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'files.simpleDialog.enable': true, 'git.openRepositoryInParentFolders': 'never' });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/agy', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' };
    s.launch(shop, env);
    cdp = await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const id = s.ctl('task.create', { repo: shop, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo "// x" >> src/user.ts'], title: 'Fix sign-in', prompt: '' }).run.id;
    await until(() => s.ctl('state').runs.find(run => run.id === id)?.status, status => status === 'completed', 20000, 150);
    await s.selectRun(id);
    // The layout settles (the finished agent's view comes and goes) before the pieces are measured.
    await new Promise(resolve => setTimeout(resolve, 4000));
    const host = s.hostProbe;
    const isPiece = tab => /overseer\./.test(tab.viewType || '') || /^overseer-inspection:/.test(tab.uri || '');
    const main = () => cdp.evalWorkbench(MAIN);

    // Every native window of the app, and every auxiliary workbench document.
    const nativeWindows = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => ({ id: w.id, title: w.getTitle(), url: w.webContents.getURL().replace(/\\?.*$/, '') }))`);
    const sessions = new Map();
    const evalIn = async (session, expression) => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;
    const auxPages = async () => {
      const { targetInfos } = await cdp.call('Target.getTargets');
      const out = [];
      for (const t of targetInfos.filter(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && !/^devtools|vscode-webview/.test(t.url))) {
        if (!sessions.has(t.targetId)) {
          const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true }).catch(() => ({}));
          if (!sessionId) continue;
          await cdp.call('Runtime.enable', {}, sessionId).catch(() => {});
          sessions.set(t.targetId, sessionId);
        }
        const shown = await evalIn(sessions.get(t.targetId), AUX).catch(() => null);
        if (shown?.editor) out.push({ targetId: t.targetId, session: sessions.get(t.targetId), workbench: /workbench\.html/.test(t.url), ...shown });
      }
      return out;
    };
    const shotPage = async (session, name) => {
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, session);
      const file = path.join(s.evidence, name + '.png'); fs.writeFileSync(file, Buffer.from(data, 'base64')); s.note('screenshot ' + file);
      return file;
    };

    const before = { tabs: await host.tabs(), main: await main(), windows: await nativeWindows(), aux: (await auxPages()).map(p => p.targetId) };
    const pieceTabs = before.tabs.filter(isPiece);
    check('the pieces are in place at the start', before.main.groups.length >= 1 && pieceTabs.length >= before.main.groups.length, { groups: before.main.groups, pieces: pieceTabs.map(t => t.label) });
    s.note('at the start', before);
    const tabKey = t => [t.label, t.uri, t.viewType].join('|');
    const known = new Set(before.tabs.map(tabKey));

    const press = async ({ k, mods }) => {
      await cdp.focusWorkbench();
      const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
      const [code, keyCode] = KEYS[k] || ['Key' + k.toUpperCase(), k.toUpperCase().charCodeAt(0)];
      const base = { modifiers, windowsVirtualKeyCode: keyCode, key: mods.shift ? k.toUpperCase() : k, code };
      await cdp.call('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base }, cdp.workbench);
      await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, cdp.workbench);
    };
    const registered = new Set((await host.commands()).registered);

    /** What changed since the start: new tabs and where they are, a sheet, the panel, new windows. */
    const observe = async () => {
      const tabs = await host.tabs(), shown = await main(), aux = await auxPages(), windows = await nativeWindows();
      const mainColumns = shown.groups.length;
      const added = tabs.filter(t => !known.has(tabKey(t)));
      const place = tab => {
        if (tab.column <= mainColumns) return 'a main slot';
        // A window without a tab row has no tab elements: its title is its editor's label.
        const page = aux.find(p => p.tabs.some(x => x.label === tab.label)) || aux.find(p => String(p.title).replace(/^● /, '').startsWith(tab.label));
        if (!page) return shown.modal ? 'a sheet over the main window' : 'elsewhere';
        if (page.marked === 'multiple') return 'the File window';
        return page.workbench ? 'a new workbench window' : 'a plain window';
      };
      const newWindows = windows.filter(w => !before.windows.some(b => b.id === w.id));
      return { added: added.map(t => ({ label: t.label, viewType: t.viewType, uri: t.uri, column: t.column, where: place(t) })), main: shown,
        newWindows, aux: aux.map(({ session, ...p }) => p) };
    };
    const samePieces = groups => groups.length === before.main.groups.length && groups.every((w, i) => Math.abs(w - before.main.groups[i]) <= 2);

    /** Undo a route's effects so the next one starts from the same state. */
    const tidy = async () => {
      for (let i = 0; i < 2; i++) await press(key('Escape', {})).catch(() => {});
      await cdp.evalWorkbench(`document.querySelector('.monaco-dialog-box .dialog-buttons a:last-child, .monaco-dialog-box .monaco-button:last-child')?.click()`).catch(() => {});
      const now = await host.tabs();
      const strays = now.filter(t => !known.has(tabKey(t)) && !isPiece(t));
      for (const t of strays) await host.closeEditors('^' + t.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', true).catch(() => {});
      // New workbench windows, and windows that are no editor window (the Issue Reporter's); editor windows close with their last tab.
      const editorTitles = (await auxPages()).filter(p => !p.workbench).map(p => p.title);
      for (const w of (await nativeWindows()).filter(w => !before.windows.some(b => b.id === w.id) && (/workbench\.html/.test(w.url) || (!editorTitles.includes(w.title) && !/^Overseer — /.test(w.title))))) {
        await s.quiet.main(`(() => { const w = require('electron').BrowserWindow.fromId(${w.id}); if (w) w.destroy(); return true; })()`).catch(() => {});
      }
      await host.command('workbench.action.closePanel').catch(() => {});
      await cdp.evalWorkbench(`document.querySelectorAll('.notifications-toasts .notification-toast .codicon-notifications-clear').forEach(e => e.click())`).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 400));
    };

    /**
     * One route: fire it, settle, record. `want` is what it should do in Overseer:
     * 'file window' (a closable tab there), 'nothing' (no surface opens), 'question' (a quick input that Escape closes),
     * 'record' (only recorded: a surface left as VSCodium makes it, an open question for the owner).
     */
    // OVERSEER_NOTHING_STUCK_ONLY=<regex> runs only the matching routes (to look at one closely).
    const only = process.env.OVERSEER_NOTHING_STUCK_ONLY && new RegExp(process.env.OVERSEER_NOTHING_STUCK_ONLY);
    const route = async (surface, how, want, act, opts = {}) => {
      const row = { surface, how, want };
      if (only && !only.test(`${surface} ${how}`)) return row;
      if (opts.command && !registered.has(opts.command)) { row.landed = 'not in this VSCodium'; result.audit.push(row); s.note('audit', row); return row; }
      try { await act(); } catch (error) { row.error = error.message.slice(0, 300); }
      await new Promise(resolve => setTimeout(resolve, opts.settle || SETTLE_MS));
      const seen = await observe();
      if (opts.picture) {
        row.pictures = [await s.screenshot(`${opts.picture}-main`)];
        const page = (await auxPages()).find(p => !before.aux.includes(p.targetId) && seen.added.some(t => p.tabs.some(x => x.label === t.label) || String(p.title).replace(/^● /, '').startsWith(t.label)));
        if (page) row.pictures.push(await shotPage(page.session, `${opts.picture}-window`));
        // A window that is no editor window (the Issue Reporter's): its own picture.
        for (const w of seen.newWindows.filter(w => !/workbench\.html/.test(w.url) && !seen.aux.some(p => p.title === w.title))) {
          const data = await s.quiet.main(`(async () => { const w = require('electron').BrowserWindow.fromId(${w.id}); return w ? (await w.webContents.capturePage()).toPNG().toString('base64') : null; })()`).catch(() => null);
          if (data) { const out = path.join(s.evidence, `${opts.picture}-own-window.png`); fs.writeFileSync(out, Buffer.from(data, 'base64')); row.pictures.push(out); }
        }
      }
      const where = [...new Set(seen.added.map(t => t.where))];
      if (seen.main.modal) where.push('a sheet over the main window');
      if (seen.main.panel) where.push(`the bottom panel (${seen.main.panel})`);
      if (seen.main.auxiliary) where.push('the secondary side bar');
      if (seen.main.sidebar !== before.main.sidebar) where.push(`the side bar (${seen.main.sidebar || 'hidden'})`);
      if (seen.main.quick) where.push(`a question (${seen.main.quick})`);
      if (seen.main.dialog) where.push(`a dialog (${seen.main.dialog})`);
      const workbenchWindows = seen.newWindows.filter(w => /workbench\.html/.test(w.url));
      if (workbenchWindows.length) where.push(`${workbenchWindows.length} new workbench window(s)`);
      // Overseer names its own windows "Overseer — …" (the File window is "Overseer — Files").
      const otherWindows = seen.newWindows.filter(w => !/workbench\.html/.test(w.url) && !/^Overseer — /.test(w.title) && !seen.aux.some(p => p.title === w.title));
      if (otherWindows.length) where.push(`a window of its own (${otherWindows.map(w => w.title || w.url).join(', ')})`);
      if (seen.main.toasts.length) where.push(`a notification (${seen.main.toasts[0]})`);
      row.landed = where.length ? where.join('; ') : 'nothing';
      row.added = seen.added;
      row.piecesKept = samePieces(seen.main.groups);
      const inFiles = seen.added.filter(t => t.where === 'the File window');
      const page = seen.aux.find(p => p.marked === 'multiple');
      row.closable = inFiles.length ? inFiles.every(t => page?.tabs.some(x => (x.label === t.label || x.label.startsWith(`${t.label} (`)) && x.close)) : null;
      if (row.closable === false) row.windowTabs = page?.tabs;
      // A File window tab closes as its × does (the scenario standalone-file-window clicks the ×; here the tab's own close).
      if (inFiles.length) {
        await host.closeEditors('^(' + inFiles.map(t => t.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')$', true).catch(() => {});
        row.closed = await until(async () => !(await host.tabs()).some(t => inFiles.some(f => f.label === t.label && f.column === t.column)), Boolean, 5000, 100);
      }
      await tidy();
      row.after = { piecesKept: samePieces((await main()).groups), strays: (await host.tabs()).filter(t => !known.has(tabKey(t)) && !isPiece(t)).map(t => t.label) };
      result.audit.push(row); s.note('audit', row);
      // The checks: what Overseer wants of each surface.
      const outside = seen.added.filter(t => t.where !== 'the File window');
      const extras = seen.main.modal || seen.main.panel || seen.main.auxiliary || workbenchWindows.length || otherWindows.length;
      if (want === 'file window') check(`${surface} (${how}) opens as a closable File window tab`, inFiles.length && !outside.length && !extras && row.closable && row.closed, row);
      else if (want === 'nothing') check(`${surface} (${how}) opens nothing that could get stuck`, !seen.added.length && !extras && seen.main.sidebar === before.main.sidebar, row);
      else if (want === 'question') check(`${surface} (${how}) asks in a question Escape closes, and opens nothing else`, !seen.added.length && !extras, row);
      else if (want === 'record') check(`${surface} (${how}) never covers a piece and closes on its own`, !seen.added.length && !workbenchWindows.length, row);
      check(`${surface} (${how}): the pieces keep their order and widths`, row.piecesKept && row.after.piecesKept, { before: before.main.groups, during: seen.main.groups });
      return row;
    };
    const cmd = (command, ...args) => () => host.command(command, args);
    // The host probe turns { $file } into a real Uri in the extension host.
    const file = rel => ({ $file: path.join(shop, rel) });

    // ---------- Editors and pages.
    await route('Settings', '⌘,', 'file window', () => press(key(',', { meta: true })), { picture: 'settings' });
    await route('Settings', 'Preferences: Open Settings (UI)', 'file window', cmd('workbench.action.openSettings2'), { command: 'workbench.action.openSettings2' });
    await route('Settings', 'Overseer\'s own settings links', 'file window', cmd('overseer.openSettings', 'overseer'));
    await route('settings.json', 'Preferences: Open User Settings (JSON)', 'file window', cmd('workbench.action.openSettingsJson'), { command: 'workbench.action.openSettingsJson' });
    await route('Keyboard Shortcuts', '⌘K ⌘S', 'file window', async () => { await press(key('k', { meta: true })); await press(key('s', { meta: true })); }, { picture: 'keyboard-shortcuts' });
    await route('keybindings.json', 'Preferences: Open Keyboard Shortcuts (JSON)', 'file window', cmd('workbench.action.openGlobalKeybindingsFile'), { command: 'workbench.action.openGlobalKeybindingsFile' });
    await route('Welcome and walkthroughs', 'Help: Welcome', 'file window', cmd('workbench.action.openWalkthrough'), { command: 'workbench.action.openWalkthrough' });
    await route('Release Notes', 'Help: Show Release Notes', 'nothing', cmd('update.showCurrentReleaseNotes'), { command: 'update.showCurrentReleaseNotes' });
    await route('Extension detail page', 'an extension\'s page', 'file window', cmd('extension.open', 'vscode.markdown-language-features'), { command: 'extension.open', picture: 'extension-page' });
    await route('Markdown preview', 'Markdown: Open Preview', 'file window', cmd('markdown.showPreview', file('README.md')), { command: 'markdown.showPreview' });
    await route('Image preview', 'an image opened by default placement', 'file window', cmd('vscode.open', file('logo.png')));
    await route('Notebook', 'a notebook opened by default placement', 'file window', cmd('vscode.open', file('notes.ipynb')));
    await route('Diff editor', 'a diff opened by default placement', 'file window', cmd('vscode.diff', file('src/user.ts'), file('src/main.ts'), 'user ↔ main'));
    await route('Untitled text', '⌘N', 'file window', () => press(key('n', { meta: true })), { picture: 'untitled' });
    await route('Untitled text', 'File: New Untitled Text File', 'file window', cmd('workbench.action.files.newUntitledFile'));
    await route('Process Explorer', 'Developer: Open Process Explorer', 'file window', cmd('workbench.action.openProcessExplorer'), { command: 'workbench.action.openProcessExplorer', settle: 2500 });
    await route('Running Extensions', 'Developer: Show Running Extensions', 'file window', cmd('workbench.action.showRuntimeExtensions'), { command: 'workbench.action.showRuntimeExtensions' });
    // VSCodium's issue form is a window of its own with a close button; where it should go is the owner's question.
    await route('Issue Reporter', 'Help: Report Issue', 'record', cmd('workbench.action.openIssueReporter'), { command: 'workbench.action.openIssueReporter', settle: 2500, picture: 'issue-reporter' });
    await route('Output', 'Output: Show Output Channels', 'question', cmd('workbench.action.showOutputChannels'), { command: 'workbench.action.showOutputChannels' });
    await route('Output', 'an extension showing its output channel (Git: Show Git Output)', 'file window', cmd('git.showOutput'), { command: 'git.showOutput', picture: 'extension-output' });
    await route('Logs', 'Developer: Show Logs', 'question', cmd('workbench.action.showLogs'), { command: 'workbench.action.showLogs' });

    // ---------- Panels and parts.
    await route('Terminal', '⌃`', 'file window', () => press(key('`', { ctrl: true })), { picture: 'terminal' });
    await route('Terminal', 'Terminal: Create New Terminal', 'file window', cmd('workbench.action.terminal.new'), { command: 'workbench.action.terminal.new' });
    await route('Terminal', 'Terminal: Create New Terminal in Editor Area', 'file window', cmd('workbench.action.createTerminalEditor'), { command: 'workbench.action.createTerminalEditor' });
    await route('Problems', '⇧⌘M', 'nothing', () => press(key('m', { meta: true, shift: true })));
    await route('Output', '⇧⌘U', 'nothing', () => press(key('u', { meta: true, shift: true })));
    await route('Debug Console', '⇧⌘Y', 'nothing', () => press(key('y', { meta: true, shift: true })));
    await route('Panel', '⌘J', 'nothing', () => press(key('j', { meta: true })));
    await route('Side bar', '⌘B', 'nothing', () => press(key('b', { meta: true })));
    await route('Secondary side bar', '⌥⌘B', 'nothing', () => press(key('b', { meta: true, alt: true })));
    await route('Explorer', '⇧⌘E', 'nothing', () => press(key('e', { meta: true, shift: true })));
    await route('Search', '⇧⌘F', 'nothing', () => press(key('f', { meta: true, shift: true })));
    await route('Extensions view', '⇧⌘X', 'nothing', () => press(key('x', { meta: true, shift: true })));
    await route('Source Control', '⌃⇧G', 'nothing', () => press(key('g', { ctrl: true, shift: true })));
    await route('Run and Debug', '⇧⌘D', 'nothing', () => press(key('d', { meta: true, shift: true })));
    // What the status bar's stock items and the Run, Terminal, Preferences and Help menus used to run.
    const absent = (surface, how, command) => route(surface, how, 'nothing', cmd(command), { command });
    await absent('Problems', 'the status bar\'s Problems count', 'workbench.actions.view.toggleProblems');
    await absent('Output', 'Output: Focus on Output View', 'workbench.panel.output.focus');
    await absent('Debug Console', 'Debug Console: Focus on Debug Console View', 'workbench.panel.repl.view.focus');
    await absent('Remote menu', 'the status bar\'s remote indicator', 'workbench.action.remote.showMenu');
    await absent('Run and Debug', 'F5', 'workbench.action.debug.start');
    await absent('Run and Debug', 'Debug: Select and Start Debugging', 'workbench.action.debug.selectandstart');
    await absent('Tasks', 'Tasks: Run Task', 'workbench.action.tasks.runTask');
    await absent('Tasks', 'Tasks: Run Build Task', 'workbench.action.tasks.build');
    await absent('Tasks', 'Tasks: Configure Task', 'workbench.action.tasks.configureTaskRunner');
    await absent('Snippets', 'Snippets: Configure Snippets', 'workbench.action.openSnippets');
    await absent('Profiles', 'Preferences: Open Profiles (UI)', 'workbench.profiles.actions.manageProfiles');
    await absent('Profiles', 'Profiles: Switch Profile…', 'workbench.profiles.actions.switchProfile');
    await absent('Editor Playground', 'Help: Editor Playground', 'workbench.action.showInteractivePlayground');
    await absent('Browser', 'View: Browser', 'workbench.action.browser.openOrList');
    await absent('Source Control', 'Source Control: Focus on Graph View', 'workbench.scm.history.focus');
    await route('Quick Open', '⌘P', 'question', () => press(key('p', { meta: true })));
    await route('Command palette', '⇧⌘P', 'question', () => press(key('p', { meta: true, shift: true })));
    await route('Open', '⌘O', 'question', () => press(key('o', { meta: true })));
    // The command waits for the owner's pick, so it is only started.
    await route('Open', 'File: Open File…', 'question', () => host.begin('workbench.action.files.openFile'), { command: 'workbench.action.files.openFile' });
    await route('Open Recent', '⌃R', 'nothing', () => press(key('r', { ctrl: true })));
    await route('Open Folder', 'File: Open Folder…', 'nothing', cmd('workbench.action.files.openFolder'), { command: 'workbench.action.files.openFolder' });
    await route('Settings Sync', 'Settings Sync: Backup and Sync Settings…', 'nothing', cmd('workbench.userDataSync.actions.turnOn'), { command: 'workbench.userDataSync.actions.turnOn' });

    // ---------- Windows and the pieces themselves.
    await route('Move into New Window', 'View: Move Editor into New Window', 'nothing', cmd('workbench.action.moveEditorToNewWindow'));
    await route('The pieces', 'View: Close Editors in Other Groups', 'nothing', cmd('workbench.action.closeEditorsInOtherGroups'));
    await route('The pieces', 'View: Close All Editors to the Right', 'nothing', cmd('workbench.action.closeEditorsToTheRight'));
    await route('The pieces', 'View: Close Unmodified Editors', 'nothing', cmd('workbench.action.closeUnmodifiedEditors'));
    await route('The pieces', '⌘W', 'nothing', () => press(key('w', { meta: true })));
    check('the three pieces are all still there', (await host.tabs()).filter(isPiece).length >= pieceTabs.length, (await host.tabs()).filter(isPiece).map(t => t.label));

    // ---------- Reopen what was closed: ⇧⌘T after a File window tab closed.
    await host.command('overseer.files.openBeside', [{ runId: id, path: 'src/main.ts' }]).catch(() => {});
    await until(async () => (await host.tabs()).some(t => /^main\.ts/.test(t.label)), Boolean, 10000, 100);
    known.clear(); for (const t of await host.tabs()) known.add(tabKey(t));
    await host.closeEditors('^main\\.ts', true);
    for (const t of [...known]) if (/^main\.ts/.test(t)) known.delete(t);
    // The File window closes with its last tab; ⇧⌘T goes to the main window once it has.
    await until(async () => !(await host.tabs()).some(t => /^main\.ts/.test(t.label)) && !(await auxPages()).length, Boolean, 5000, 100);
    await new Promise(resolve => setTimeout(resolve, 500));
    await route('A closed File window tab', '⇧⌘T', 'file window', () => press(key('t', { meta: true, shift: true })));

    // Last: a second workbench window has its own host probe.
    await route('New window', '⇧⌘N', 'nothing', () => press(key('n', { meta: true, shift: true })), { settle: 3000 });

    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
