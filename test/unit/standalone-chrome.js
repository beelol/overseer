// What VSCodium's own commands do in the standalone app (extension/src/standalone-chrome.js), without an app:
// 1. A page (Settings, Keyboard Shortcuts, Welcome, Running Extensions, the Process Explorer…) opens through the File window.
// 2. The terminal is a tab of the File window: ⌃` brings the open one forward, New Terminal makes one.
// 3. The bottom panel and the secondary side bar keys close them, never open them.
// 4. Folders and VSCodium's own windows open nothing; the status bar says why.
// 5. Closing several editors at once acts only in the File window, never on a piece.
// 6. Go Back, Go Forward and Reopen Closed Editor act only in the File window: a piece never changes.
// 7. The status bar's Problems count and each panel view's own focus command close the panel.
// 8. Debugging, tasks, snippets, profiles, the playground, Code OSS's browser and the remote menu open nothing.
// 9. File › Open… is Overseer's own file picker.
// Run: node test/unit/standalone-chrome.js
'use strict';
const assert = require('assert'), Module = require('module');

const registered = new Map(), executed = [], messages = [];
let activeGroup = { tabs: [] }, terminals = [];
const vscode = {
  commands: {
    registerCommand: (id, fn) => { registered.set(id, fn); return { dispose: () => { if (registered.get(id) === fn) registered.delete(id); } }; },
    executeCommand: async (id, ...args) => { executed.push([id, registered.has(id) ? 'taken' : 'real', ...args]); },
  },
  window: {
    tabGroups: { get activeTabGroup() { return activeGroup; } },
    setStatusBarMessage: text => { messages.push(text); return { dispose() {} }; },
    get terminals() { return terminals; }, get activeTerminal() { return undefined; },
  },
};
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const chromeLists = require('../../extension/src/standalone-chrome');
const { StandaloneChrome, PAGES, PANELS, FOLDERS, CLOSE_IN_FILES, LAYOUT, HISTORY, OPEN_FILE, PANEL_VIEWS, SIDE_VIEWS, ABSENT } = chromeLists;
Module._load = load;

(async () => {
  const context = { subscriptions: [] };
  const chrome = new StandaloneChrome(context);
  const pages = [];
  const fileGroup = { tabs: [] };
  let reopened = 0;
  chrome.files = { openPage: async (id, args = []) => pages.push([id, ...args]), openResource: async uri => pages.push(['resource', uri]), holds: group => group === fileGroup, reopenClosed: () => { reopened++; } };
  const press = (id, ...args) => registered.get(id)(...args);

  // 1. Pages.
  for (const id of ['workbench.action.openSettings', 'workbench.action.openGlobalKeybindings', 'workbench.action.openWalkthrough', 'workbench.action.showRuntimeExtensions']) {
    assert.ok(PAGES.includes(id), `${id} is a page`);
  }
  await press('workbench.action.openSettings', 'overseer');
  assert.deepStrictEqual(pages.at(-1), ['workbench.action.openSettings', 'overseer'], 'Settings opens through the File window, its search kept');
  await press('workbench.action.openProcessExplorer');
  assert.deepStrictEqual(pages.at(-1), ['resource', 'process-explorer:default'], 'the Process Explorer opens by its address as a File window tab, not in its own always-on-top window');

  // 2. The terminal.
  await press('workbench.action.terminal.toggleTerminal');
  assert.deepStrictEqual(pages.at(-1), ['workbench.action.createTerminalEditor'], '⌃` with no terminal makes one in the File window');
  const shown = [];
  terminals = [{ show: preserve => shown.push(preserve) }];
  const before = pages.length;
  await press('workbench.action.terminal.toggleTerminal');
  assert.ok(shown.length === 1 && pages.length === before, '⌃` brings the open terminal forward where it is');
  await press('workbench.action.terminal.new');
  assert.strictEqual(pages.length, before + 1, 'New Terminal always makes another one');

  // 3. The panel and the secondary side bar.
  assert.ok(!PANELS.some(id => /terminal/.test(id)), 'no terminal key is a panel key any more');
  executed.length = 0;
  await press('workbench.action.togglePanel');
  assert.deepStrictEqual(executed.map(c => c[0]).sort(), ['workbench.action.closeAuxiliaryBar', 'workbench.action.closePanel'], '⌘J closes the panel and the secondary side bar');
  assert.ok(executed.every(c => c[1] === 'real'), 'the real close commands, with the takeover lifted');
  assert.ok(registered.has('workbench.action.closeAuxiliaryBar'), 'the takeover is back after the call');

  // 4. Folders and windows.
  executed.length = 0;
  for (const id of ['workbench.action.newWindow', 'workbench.action.files.openFolder', 'workbench.action.openRecent']) { assert.ok(FOLDERS.includes(id)); await press(id); }
  assert.strictEqual(executed.length, 0, 'no folder or window opens');
  assert.ok(messages.length === 3 && /no folders or extra windows/.test(messages[0]), 'the status bar says why, in plain words');

  // 5. Closing several at once.
  for (const id of CLOSE_IN_FILES) assert.ok(!LAYOUT.includes(id), `${id} is not also a layout command`);
  executed.length = 0;
  activeGroup = { tabs: [] };
  await press('workbench.action.closeEditorsInOtherGroups');
  await press('workbench.action.closeOtherEditors');
  assert.strictEqual(executed.length, 0, 'in the main window nothing closes (a piece would)');
  activeGroup = fileGroup;
  await press('workbench.action.closeOtherEditors');
  assert.deepStrictEqual(executed.map(c => c.slice(0, 2)), [['workbench.action.closeOtherEditors', 'real']], 'in the File window, its other tabs close');

  // 6. Editor history.
  for (const id of ['workbench.action.navigateBack', 'workbench.action.navigateForward', 'workbench.action.navigateLast', 'workbench.action.reopenClosedEditor', 'workbench.action.openPreviousRecentlyUsedEditor']) {
    assert.ok(HISTORY.includes(id), `${id} is editor history`);
  }
  executed.length = 0;
  activeGroup = { tabs: [] };
  for (const id of HISTORY) await press(id);
  assert.strictEqual(executed.length, 0, 'in the main window Go Back brings back no empty slot and no closed view');
  assert.strictEqual(reopened, 1, 'in the main window ⇧⌘T asks the File window for the file last closed there');
  activeGroup = fileGroup;
  await press('workbench.action.reopenClosedEditor');
  assert.ok(reopened === 1 && executed.length === 1, 'in the File window ⇧⌘T is VSCodium\'s own');
  executed.length = 0;
  await press('workbench.action.navigateBack');
  assert.deepStrictEqual(executed.map(c => c.slice(0, 2)), [['workbench.action.navigateBack', 'real']], 'in the File window, Go Back goes back through its files');
  const manifest = require('../../extension/package.json');
  assert.strictEqual(manifest.contributes.configurationDefaults['workbench.editor.mouseBackForwardToNavigate'], false, 'the mouse\'s back and forward buttons do not navigate editors either');

  // 7. The panel's other ways in.
  for (const id of ['workbench.actions.view.toggleProblems', 'workbench.panel.output.focus', 'workbench.panel.repl.view.focus']) {
    assert.ok(PANEL_VIEWS.includes(id), `${id} is a way into the panel`);
    executed.length = 0;
    await press(id);
    assert.deepStrictEqual(executed.map(c => c[0]).sort(), ['workbench.action.closeAuxiliaryBar', 'workbench.action.closePanel'], `${id} closes the panel, never opens it`);
  }
  executed.length = 0;
  await press('workbench.scm.history.focus');
  assert.ok(SIDE_VIEWS.includes('workbench.scm.history.focus'));
  assert.deepStrictEqual(executed.map(c => c[0]), ['workbench.view.extension.overseer'], 'a Source Control view shows the agents list instead');

  // 8. What is not part of Overseer.
  const absent = ['workbench.action.debug.start', 'workbench.action.debug.run', 'workbench.action.tasks.runTask', 'workbench.action.tasks.build', 'workbench.action.openSnippets',
    'workbench.profiles.actions.manageProfiles', 'workbench.action.showInteractivePlayground', 'workbench.action.browser.openOrList', 'workbench.action.remote.showMenu'];
  executed.length = 0; messages.length = 0;
  const pagesBefore = pages.length;
  for (const id of absent) { assert.ok(ABSENT.includes(id), `${id} is not part of Overseer`); assert.strictEqual(await press(id), undefined); }
  assert.ok(executed.length === 0 && messages.length === 0 && pages.length === pagesBefore, 'nothing runs, opens or is said');

  // 9. Open.
  assert.ok(!FOLDERS.includes('workbench.action.files.openFileFolder'), 'Open is no longer refused with the folders');
  for (const id of OPEN_FILE) {
    executed.length = 0;
    await press(id);
    assert.deepStrictEqual(executed.map(c => c[0]), ['overseer.files.open'], `${id} opens Overseer's own file picker`);
  }

  // Every command is taken once: a second registration of one id would throw in the extension host.
  const taken = Object.values(chromeLists).filter(Array.isArray).flat();
  assert.strictEqual(new Set(taken).size, taken.length, 'no command is in two lists');

  chrome.dispose();
  console.log('VSCodium pages, the terminal, panels, folders, closing several editors, editor history and what is not part of Overseer in the standalone app: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
