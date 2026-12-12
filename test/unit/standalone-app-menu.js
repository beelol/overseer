// The standalone app's menu and status bar keep only what belongs to Overseer (standalone/native/coordinator.mjs), without an app:
// 1. Run and Terminal are gone, and so is every item that opens a VSCodium surface or does nothing.
// 2. Standard editing, window and File window items stay, with no doubled or dangling separator.
// 3. A menu is pruned once; an item VSCodium adds later is hidden until it is listed.
// 4. The status bar rule hides VSCodium's own items in the main window and leaves the File window's.
// 5. The app's built-in defaults turn off Git's Publish and Sync item.
// 6. Every menu VSCodium installs is pruned and gets Overseer's own items before it is shown, in one step.
// The menu below is VSCodium 1.143's on macOS, labels as its main process sets them (no mnemonics).
// Run: node test/unit/standalone-app-menu.js
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const source = fs.readFileSync(process.env.OVERSEER_NATIVE_COORDINATOR_IMPLEMENTATION || path.join(__dirname, '../../standalone/native/coordinator.mjs'), 'utf8');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const sandbox = vm.createContext({ process: { platform: 'darwin' } });
vm.runInContext(slice('const MENU_KEEP', 'app.whenReady().then(') + ';globalThis.pruneAppMenu = pruneAppMenu;', sandbox);
vm.runInContext(slice('const STATUS_BAR_CSS', '// Editor tab rows') + ';globalThis.STATUS_BAR_CSS = STATUS_BAR_CSS;', sandbox);

const SEP = '-';
const item = entry => {
  if (entry === SEP) return { type: 'separator', label: '', visible: true };
  if (typeof entry === 'string') return { type: 'normal', label: entry, visible: true };
  const [label, extra] = entry;
  if (Array.isArray(extra)) return { type: 'submenu', label, visible: true, submenu: { items: extra.map(item) } };
  return { type: extra.submenu ? 'submenu' : 'normal', label, visible: true, role: extra.role, ...(extra.submenu ? { submenu: { items: extra.submenu.map(item) } } : {}) };
};
const vscodium = name => ({ items: [
  [name, [`About ${name}`, 'Check for Updates...', SEP,
    ['Preferences', ['Profiles', 'Settings', 'Extensions', 'Keyboard Shortcuts', 'Configure Snippets', 'Tasks', ['Themes', ['Color Theme', 'File Icon Theme', 'Product Icon Theme']], SEP, 'Backup and Sync Settings...', SEP, 'Online Services Settings']],
    SEP, ['Services', { role: 'services', submenu: [] }], SEP, [`Hide ${name}`, { role: 'hide' }], ['Hide Others', { role: 'hideOthers' }], ['Show All', { role: 'unhide' }], SEP, `Quit ${name}`]],
  ['File', ['New Text File', 'New File...', 'New Window', ['New Window with Profile', ['Default']], SEP, 'Open...', 'Open Folder...', 'Open Workspace from File...', ['Open Recent', ['Reopen Closed Editor', SEP, 'More...', SEP, 'Clear Recently Opened...']], SEP,
    'Add Folder to Workspace...', 'Save Workspace As...', 'Duplicate Workspace', SEP, 'Save', 'Save As...', 'Save All', SEP, ['Share', ['Export Profile (Default)...']], SEP, 'Auto Save', SEP, 'Revert File', 'Close Editor', 'Close Folder', 'Close Window']],
  ['Edit', ['Undo', 'Redo', SEP, ['Cut', { role: 'cut' }], ['Copy', { role: 'copy' }], ['Copy As', ['Copy as Markdown']], ['Paste', { role: 'paste' }], SEP, 'Find', 'Replace', SEP, 'Find in Files', 'Replace in Files', SEP,
    'Toggle Line Comment', 'Toggle Block Comment', 'Emmet: Expand Abbreviation']],
  ['Selection', ['Select All', 'Expand Selection', 'Shrink Selection', SEP, 'Copy Line Up', 'Copy Line Down', 'Move Line Up', 'Move Line Down', 'Duplicate Selection', SEP,
    'Add Cursor Above', 'Add Cursor Below', 'Add Cursors to Line Ends', 'Add Next Occurrence', 'Add Previous Occurrence', 'Select All Occurrences', SEP, 'Switch to Cmd+Click for Multi-Cursor', 'Column Selection Mode']],
  ['View', ['Command Palette...', 'Open View...', SEP,
    ['Appearance', ['Full Screen', 'Zen Mode', 'Centered Layout', SEP, 'Menu Bar', 'Primary Side Bar', 'Secondary Side Bar', 'Status Bar', 'Panel', SEP, 'Move Primary Side Bar Right', ['Panel Position', ['Bottom']], SEP,
      'Minimap', 'Breadcrumbs', 'Sticky Scroll', ['Render Whitespace', ['None']], 'Render Control Characters', SEP, 'Zoom In', 'Zoom Out', 'Reset Zoom']],
    ['Editor Layout', ['Split Up', 'Split Down', 'Single', 'Two Columns']], SEP, 'Explorer', 'Search', 'Source Control', 'Run', 'Extensions', 'Testing', SEP, 'Browser', SEP, 'Problems', 'Output', 'Debug Console', 'Terminal', SEP, 'Word Wrap']],
  ['Go', ['Back', 'Forward', 'Last Edit Location', SEP, ['Switch Editor', ['Next Editor', 'Previous Editor']], ['Switch Group', ['Group 1', 'Group 2']], SEP, 'Go to File...', 'Go to Symbol in Workspace...', SEP,
    'Go to Symbol in Editor...', 'Go to Definition', 'Go to Declaration', 'Go to Type Definition', 'Go to Implementations', 'Go to References', SEP, 'Go to Line/Column...', 'Go to Bracket', SEP, 'Next Problem', 'Previous Problem', SEP, 'Next Change', 'Previous Change']],
  ['Run', ['Start Debugging', 'Run Without Debugging', 'Stop Debugging', 'Restart Debugging', SEP, 'Open Configurations', 'Add Configuration...', SEP, 'Step Over', 'Step Into', 'Step Out', 'Continue', SEP,
    'Toggle Breakpoint', ['New Breakpoint', ['Conditional Breakpoint...']], SEP, 'Enable All Breakpoints', 'Disable All Breakpoints', 'Remove All Breakpoints', SEP, 'Install Additional Debuggers...']],
  ['Terminal', ['New Terminal', 'Split Terminal', 'New Terminal Window', SEP, 'Run Task...', 'Run Build Task...', 'Run Active File', 'Run Selected Text', SEP, 'Show Running Tasks...', 'Restart Running Task...', 'Terminate Task...', SEP,
    'Configure Tasks...', 'Configure Default Build Task...']],
  ['Window', { role: 'window', submenu: [['Minimize', { role: 'minimize' }], ['Zoom', { role: 'zoom' }], SEP, 'Switch Window...', SEP, ['Bring All to Front', { role: 'front' }]] }],
  ['Help', { role: 'help', submenu: ['Welcome', 'Show All Commands', 'Documentation', 'Editor Playground', 'Open Walkthrough...', 'Show Release Notes', 'Get Started with Accessibility Features', SEP,
    'Keyboard Shortcuts Reference', 'Video Tutorials', 'Tips and Tricks', SEP, 'Join Us on YouTube', 'Search Feature Requests', 'Report Issue', SEP, 'View License', 'Privacy Statement', SEP, 'Toggle Developer Tools', 'Open Process Explorer'] }],
].map(item) });

/** What the owner sees: visible labels, a separator as '-', a submenu as [label, [...]]. */
const shown = items => items.filter(i => i.visible).map(i => i.type === 'separator' ? SEP : i.submenu && !['services'].includes(i.role) ? [i.label, shown(i.submenu.items)] : i.label);
const labels = items => items.flatMap(i => !i.visible ? [] : [i.label, ...(i.submenu ? labels(i.submenu.items) : [])]).filter(Boolean);

const menu = vscodium('Overseer');
assert.strictEqual(sandbox.pruneAppMenu(menu), true);
const after = shown(menu.items);

// 1 and 2. The whole menu, as it is after pruning (Overseer's own Jump To and window items are added after this).
assert.deepStrictEqual(after, [
  ['Overseer', ['About Overseer', SEP, ['Preferences', ['Settings', 'Extensions', 'Keyboard Shortcuts', ['Themes', ['Color Theme']]]], SEP, 'Services', SEP, 'Hide Overseer', 'Hide Others', 'Show All', SEP, 'Quit Overseer']],
  ['File', ['New Text File', SEP, 'Open...', SEP, 'Save', 'Save As...', 'Save All', SEP, 'Auto Save', SEP, 'Revert File', 'Close Editor', 'Close Window']],
  ['Edit', ['Undo', 'Redo', SEP, 'Cut', 'Copy', 'Paste', SEP, 'Find', 'Replace', SEP, 'Toggle Line Comment', 'Toggle Block Comment']],
  ['Selection', ['Select All', 'Expand Selection', 'Shrink Selection', SEP, 'Copy Line Up', 'Copy Line Down', 'Move Line Up', 'Move Line Down', 'Duplicate Selection', SEP,
    'Add Cursor Above', 'Add Cursor Below', 'Add Cursors to Line Ends', 'Add Next Occurrence', 'Add Previous Occurrence', 'Select All Occurrences', SEP, 'Switch to Cmd+Click for Multi-Cursor', 'Column Selection Mode']],
  ['View', ['Command Palette...', SEP, ['Appearance', ['Full Screen', SEP, 'Zoom In', 'Zoom Out', 'Reset Zoom']], SEP, 'Extensions', SEP, 'Terminal', SEP, 'Word Wrap']],
  ['Go', ['Back', 'Forward', 'Last Edit Location', SEP, 'Go to Symbol in Editor...', 'Go to Definition', 'Go to Declaration', 'Go to Type Definition', 'Go to Implementations', 'Go to References', SEP,
    'Go to Line/Column...', 'Go to Bracket', SEP, 'Next Problem', 'Previous Problem', SEP, 'Next Change', 'Previous Change']],
  ['Window', ['Minimize', 'Zoom', SEP, 'Bring All to Front']],
  ['Help', ['Show All Commands', 'Documentation', SEP, 'Search Feature Requests', SEP, 'Toggle Developer Tools', 'Open Process Explorer']],
]);
const left = labels(menu.items);
for (const gone of ['Run', 'Start Debugging', 'Run Task...', 'Configure Snippets', 'Profiles', 'Editor Playground', 'Browser', 'Problems', 'Output', 'Debug Console', 'Zen Mode', 'New Window', 'Open Folder...', 'Switch Window...', 'Welcome', 'Report Issue']) {
  assert.ok(!left.includes(gone), `${gone} is not in the menu`);
}
// "Terminal" is left only as View's item, which opens a terminal in the File window.
assert.deepStrictEqual(menu.items.filter(i => i.visible).map(i => i.label), ['Overseer', 'File', 'Edit', 'Selection', 'View', 'Go', 'Window', 'Help']);

// 3. Once per menu; a development app's name; something VSCodium adds later.
assert.strictEqual(sandbox.pruneAppMenu(menu), false, 'the same menu is not pruned twice');
const own = { type: 'normal', label: 'Pop Out Agent View', visible: true };
menu.items.find(i => i.label === 'Window').submenu.items.push(own);
sandbox.pruneAppMenu(menu);
assert.strictEqual(own.visible, true, 'an item Overseer added afterwards stays');
const dev = vscodium('Overseer Dev');
dev.items.find(i => i.label === 'Help').submenu.items.push(item('Ask the Editor'));
dev.items.splice(7, 0, item(['Chat', ['New Chat']]));
sandbox.pruneAppMenu(dev);
assert.ok(labels(dev.items).includes('Quit Overseer Dev') && labels(dev.items).includes('About Overseer Dev'));
assert.ok(!labels(dev.items).includes('Ask the Editor') && !labels(dev.items).includes('Chat'), 'an unlisted item or menu is hidden');

// 4. The status bar.
const css = sandbox.STATUS_BAR_CSS.trim();
const rule = /^(.+?)\s*\{\s*display:\s*none\s*!important;\s*\}$/s.exec(css);
assert.ok(rule, css);
const bar = ids => `<div class="monaco-workbench"><div class="part statusbar">${ids.map(id => `<div class="statusbar-item left" id="${id}"></div>`).join('')}</div></div>`;
const ids = ['status.host', 'status.scm.0', 'status.scm.1', 'status.problems', 'beelol.overseer', 'beelol.overseer.overseer.workspace', 'beelol.overseer.overseer.phoneAccess',
  'status.message', 'status.progress', 'status.notifications', 'status.editor.mode', 'status.editor.selection', 'vscode.git.git.blame'];
const hidden = html => { const { document } = new JSDOM(html).window; return [...document.querySelectorAll(rule[1])].map(e => e.id); };
assert.deepStrictEqual(hidden(`<html><body>${bar(ids)}</body></html>`), ['status.host', 'status.scm.0', 'status.scm.1', 'status.problems', 'status.editor.mode', 'status.editor.selection', 'vscode.git.git.blame'],
  'the main window shows Overseer\'s items, its messages and progress, and the bell');
assert.deepStrictEqual(hidden(`<html data-overseer-tabs="multiple"><body>${bar(ids)}</body></html>`), [], 'the File window keeps its editor\'s items');

// 5. Git's Publish and Sync item.
const defaults = require('../../standalone/bootstrap-extension/package.json').contributes.configurationDefaults;
assert.strictEqual(defaults['git.enableStatusBarSync'], false);

// 6. The hook on the menu VSCodium installs (the coordinator's own code, with a stand-in for Electron's Menu).
{
  const installed = [];
  let current = null;
  const Menu = {
    setApplicationMenu(next) { installed.push(next); current = next; },
    getApplicationMenu: () => current,
    buildFromTemplate: template => ({ items: template.map(entry => ({ visible: true, type: entry.type || 'normal', ...entry })) }),
  };
  const installOriginal = Menu.setApplicationMenu;
  const MenuItemCompat = function (options) { Object.assign(this, { visible: true, type: options.submenu ? 'submenu' : 'normal' }, options); };
  const withEdits = menuLike => {
    for (const entry of menuLike.items) {
      if (!entry.submenu) continue;
      entry.submenu.append = added => entry.submenu.items.push(added);
      entry.submenu.insert = (at, added) => entry.submenu.items.splice(at, 0, added);
      withEdits(entry.submenu);
    }
    return menuLike;
  };
  const hook = vm.createContext({ process: { platform: 'darwin', execPath: '' }, console, Menu, MenuItemCompat, trace: () => {}, setInterval: () => ({ unref() {} }), profile: '', urlScheme: '' });
  const body = slice('const MENU_KEEP', 'app.whenReady().then(') + slice('  const windowItems = menu =>', '});\n// Electron MenuItem is kept out');
  // A menu VSCodium installed before the hook is made Overseer's once, as the coordinator starts.
  const early = withEdits(vscodium('Overseer'));
  current = early;
  vm.runInContext(body, hook);
  assert.notStrictEqual(Menu.setApplicationMenu, installOriginal, 'the coordinator hooks the menu VSCodium installs');
  assert.deepStrictEqual(installed, [early], 'the earlier menu is installed again with the changes');
  assert.ok(!early.items.find(i => i.label === 'Run').visible && early.items[0].submenu.items.some(i => i.id === 'overseer-jump'));
  installed.length = 0;

  const first = withEdits(vscodium('Overseer'));
  Menu.setApplicationMenu(first);
  assert.deepStrictEqual(installed, [first], 'one native install per menu');
  const app = first.items[0].submenu.items.filter(i => i.visible).map(i => i.type === 'separator' ? SEP : i.label);
  assert.deepStrictEqual(app.slice(0, 5), ['About Overseer', SEP, 'Jump To', SEP, 'Preferences'], 'Jump To follows About');
  const windowMenu = first.items.find(i => i.label === 'Window').submenu.items.filter(i => i.visible).map(i => i.type === 'separator' ? SEP : i.label);
  assert.deepStrictEqual(windowMenu.slice(0, 6), ['Minimize', 'Zoom', SEP, 'Bring All to Front', SEP, 'Detach Overseer View to New Window']);
  assert.strictEqual(windowMenu.at(-1), 'Reset Windows to Main Screen');
  assert.ok(!first.items.find(i => i.label === 'Run').visible && !first.items.find(i => i.label === 'Terminal').visible, 'Run and Terminal are hidden as the menu is installed');

  // The same menu again, and the empty menu and null VSCodium sets with no window.
  Menu.setApplicationMenu(first);
  assert.strictEqual(first.items.find(i => i.label === 'Window').submenu.items.filter(i => i.id === 'overseer-window-reset').length, 1, 'nothing is added twice');
  Menu.setApplicationMenu({ items: [] });
  Menu.setApplicationMenu(null);
  assert.strictEqual(installed.length, 4, 'every install goes through, changed or not');
}

console.log('the standalone app menu and status bar keep only what belongs to Overseer: PASS');
