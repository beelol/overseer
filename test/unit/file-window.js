// The File window (extension/src/file-window.js) and the guard that keeps the main window to its
// three pieces (extension/src/standalone-slots.js), without an app:
// 1. One opener: no other extension file calls VSCodium's editor-opening API.
// 2. Each tab names its agent: custom-label patterns per worktree; the owner's own patterns stay.
// 3. The guard: a file in a main-window slot opens in the File window and its slot tab closes; unsaved
//    untitled text and a VSCodium page move, as they are, into the File window as tabs (never a plain
//    window of their own); pieces and the Diffs editor's own buffer stay; a tab that cannot move is
//    not tried again on every tab change.
// 4. ⇧⌘T outside the File window opens the file last closed there again.
// Run: node test/unit/file-window.js
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');

// ---------- 1. One opener.
{
  const src = path.join(__dirname, '../../extension/src');
  // vscode.openWith opens Overseer's own pieces (its custom editors), never a plain editor.
  const OPENERS = /showTextDocument\(|['"]vscode\.(open|diff)['"]/;
  // The empty inspection region is a piece of the main window, not a file the owner opens.
  const allowed = new Set(['file-window.js', 'inspection-empty.js']);
  const files = fs.readdirSync(src, { recursive: true }).filter(name => name.endsWith('.js'));
  const offenders = files.filter(name => !allowed.has(name) && OPENERS.test(fs.readFileSync(path.join(src, name), 'utf8')));
  assert.deepStrictEqual(offenders, [], 'only the File window opens a VSCodium editor');
}

// ---------- A small stand-in for the vscode API.
class TabInputText { constructor(uri) { this.uri = uri; } }
class TabInputTextDiff { constructor(original, modified) { this.original = original; this.modified = modified; } }
class TabInputWebview { constructor(viewType) { this.viewType = viewType; } }
const uri = (p, scheme = 'file') => ({ scheme, fsPath: p, path: p, toString: () => `${scheme}://${p}` });
const calls = [];
const groups = [];
const vscode = {
  TabInputText, TabInputTextDiff, TabInputWebview,
  Uri: { file: p => uri(p) },
  Range: class { constructor(a, b) { this.start = { line: a, character: b }; } },
  Selection: class { constructor(a) { this.anchor = a; } },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  ConfigurationTarget: { Global: 1 },
  window: {
    tabGroups: { get all() { return groups; }, onDidChangeTabs: () => ({ dispose() {} }), onDidChangeTabGroups: () => ({ dispose() {} }),
      close: async tab => { calls.push(['close', tab.label]); tab.group.tabs.splice(tab.group.tabs.indexOf(tab), 1); return true; } },
    showTextDocument: async (target, options) => {
      const group = groups.find(g => g.viewColumn === options.viewColumn);
      const shown = target.uri || target;
      calls.push(['show', shown.path, options.viewColumn]);
      group.tabs.push(tab(path.basename(shown.path), new TabInputText(shown), group));
      return { document: { lineCount: 3 }, revealRange() {} };
    },
  },
  commands: { executeCommand: async (id, ...args) => { calls.push([id, ...args.filter(a => typeof a !== 'object')]); } },
  workspace: { getConfiguration: () => ({ inspect: () => ({}), update: async () => {} }) },
};
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { FileWindow, agentLabels, mergeLabels, moveKind } = require('../../extension/src/file-window');
const { StandaloneSlots } = require('../../extension/src/standalone-slots');
Module._load = load;

function tab(label, input, group) { return { label, input, group, isDirty: false }; }
function group(viewColumn, tabs = []) { const made = { viewColumn, tabs: [] }; for (const t of tabs) { t.group = made; made.tabs.push(t); } groups.push(made); return made; }

// ---------- 2. Labels.
{
  const patterns = agentLabels([{ root: '/wt/fix', agent: 'Fix sign-in' }, { root: '/wt/search', agent: 'Add order search' }], ['/wt/fix/Makefile', '/wt/fix/src/a.ts', '/elsewhere/README']);
  assert.strictEqual(patterns['/wt/fix/**/*.*'], '${filename}.${extname} · Fix sign-in');
  assert.strictEqual(patterns['/wt/search/**'], '${filename} · Add order search');
  assert.strictEqual(patterns['/wt/fix/Makefile'], 'Makefile · Fix sign-in', 'a name with no extension is spelled out (its template would show ${extname})');
  assert.ok(!('/wt/fix/src/a.ts' in patterns) && !('/elsewhere/README' in patterns), 'no exact pattern a template already covers, nor for a file of no agent');
  const merged = mergeLabels({ '**/index.ts': '${dirname}/index', '/wt/old/**': 'old' }, ['/wt/old/**'], { '/wt/fix/**': 'new' });
  assert.deepStrictEqual(merged, { '**/index.ts': '${dirname}/index', '/wt/fix/**': 'new' }, 'the owner\'s own patterns stay; Overseer\'s old ones go');
  assert.strictEqual(moveKind(tab('a', new TabInputText(uri('/w/a.ts')))), 'file');
  assert.strictEqual(moveKind(tab('b', new TabInputTextDiff(uri('/g/b'), uri('/w/b')))), 'file');
  assert.strictEqual(moveKind(tab('Untitled-1', new TabInputText(uri('Untitled-1', 'untitled')))), 'page');
  assert.strictEqual(moveKind(tab('keybindings.json', new TabInputText(uri('/u/keybindings.json', 'vscode-userdata')))), 'page');
  assert.strictEqual(moveKind(tab('Welcome', undefined)), 'page');
}

// ---------- 3. The guard.
(async () => {
  const piece = (label, viewType) => tab(label, new TabInputWebview(viewType));
  const agentView = group(1, [piece('Agent view', 'mainThreadWebview-overseer.review')]);
  const chat = group(2, [piece('Overseer', 'mainThreadWebview-overseer.center')]);
  const held = tab('held.ts', new TabInputText(uri('/w/held.ts')));
  const stray = tab('a.ts', new TabInputText(uri('/w/a.ts')));
  const untitled = tab('Untitled-1', new TabInputText(uri('Untitled-1', 'untitled')));
  agentView.tabs.push(held, stray); held.group = stray.group = agentView;
  chat.tabs.push(untitled); untitled.group = chat;

  let focused, focusedIndex = 0;
  const realExecute = vscode.commands.executeCommand;
  vscode.commands.executeCommand = async (id, ...args) => { if (id === 'workbench.action.openEditorAtIndex') focusedIndex = args[0]; return realExecute(id, ...args); };
  const state = new Map();
  const context = { subscriptions: [], workspaceState: { get: (k, d) => state.has(k) ? state.get(k) : d, update: async (k, v) => state.set(k, v) }, globalState: { get: (k, d) => d, update: async () => {} } };
  const windows = {
    enqueue: step => step(),
    request: async () => { throw new Error('no coordinator'); },
    focusGroup: async g => { calls.push(['focus', g.viewColumn]); focused = g; },
    // A new window's group (the File window's); VSCodium's move of the active editor to the group at a place.
    real: async (id, args) => {
      calls.push([id, args && JSON.stringify(args)]);
      if (id === 'workbench.action.newEmptyEditorWindow') group(groups.length + 1);
      if (id === 'moveActiveEditor') {
        const moved = focused.tabs.splice(focusedIndex, 1)[0], to = groups.find(g => g.viewColumn === args.value);
        moved.group = to; to.tabs.push(moved);
        // VSCodium closes a group its last editor left.
        if (!focused.tabs.length) groups.splice(groups.indexOf(focused), 1);
      }
    },
  };
  const files = new FileWindow({ context, windows, model: { state: { runs: [] } }, log: () => {} });
  const mainGroups = () => groups.filter(g => !files.holds(g));
  const slots = new StandaloneSlots({ context, model: { state: { runs: [] } }, arrangement: { mainGroups }, log: () => {}, files, queue: step => step(), relayout: async () => calls.push(['relayout']),
    review: { manager: { editing: { documents: new Map([['file:///w/held.ts', {}]]) } } } });

  assert.strictEqual(slots.ready, false);
  const left = await slots.clear('startup');
  assert.deepStrictEqual(left, [], 'nothing stray is left in a main-window group');
  assert.deepStrictEqual(mainGroups().map(g => g.tabs.map(t => t.label)), [['Agent view', 'held.ts'], ['Overseer']], 'the pieces stay in their slots, in order; the Diffs editor\'s own buffer stays with them');
  assert.deepStrictEqual(files.group.tabs.map(t => t.label), ['a.ts', 'Untitled-1'], 'the file and the untitled text are tabs of the File window');
  assert.ok(files.group.tabs.includes(untitled) && untitled.group === files.group, 'unsaved untitled text moved, as it was, into the File window as a tab');
  assert.strictEqual(groups.length, 3, 'no plain window of its own: the main window\'s two groups and the File window');
  assert.ok(calls.some(c => c[0] === 'moveActiveEditor' && JSON.parse(c[1]).by === 'group' && JSON.parse(c[1]).value === files.group.viewColumn), 'moved by VSCodium\'s own move to the File window\'s group');
  assert.ok(calls.some(c => c[0] === 'close' && c[1] === 'a.ts'), 'the file\'s slot tab closed once the File window showed it');
  assert.ok(calls.findIndex(c => c[0] === 'show') < calls.findIndex(c => c[0] === 'close'), 'shown in the File window before its slot tab closed (an unsaved buffer is never the last editor)');
  assert.ok(calls.some(c => c[0] === 'workbench.action.openEditorAtIndex'), 'the move brings its tab forward first');
  assert.ok(calls.some(c => c[0] === 'relayout'), 'the slots get their widths back (a page with a minimum width pushed the dividers)');

  // A page an extension opened in a group of its own: once it moves, its group closes.
  const page = tab('Running Extensions', undefined);
  const own = { viewColumn: 3, tabs: [page] }; page.group = own; groups.splice(2, 0, own);
  files.group.viewColumn = 4;
  calls.length = 0;
  slots.watch(); await new Promise(resolve => setTimeout(resolve, 0));
  assert.ok(files.group.tabs.includes(page) && !groups.includes(own), 'the page is a File window tab; its group is gone');
  assert.ok(calls.some(c => c[0] === 'relayout'), 'the slots get their widths back');
  assert.strictEqual(slots.ready, true, 'from startup on, every tab change is watched');

  // A tab that cannot move (no window would take it) is not tried again on every tab change.
  const stuck = tab('Settings', undefined);
  agentView.tabs.push(stuck); stuck.group = agentView;
  files.adopt = async () => false;
  calls.length = 0;
  slots.watch(); await new Promise(resolve => setTimeout(resolve, 0));
  slots.watch(); await new Promise(resolve => setTimeout(resolve, 0));
  assert.strictEqual(calls.filter(c => c[0] === 'relayout').length, 0);
  assert.deepStrictEqual(slots.movable(), [], 'a tab found unable to move is left alone until Reset');
  assert.deepStrictEqual((await slots.clear('reset')).map(t => t.label), ['Settings'], 'Reset tries again and reports what stays');

  // ⇧⌘T outside the File window: the file last closed there, never a page or another group's file.
  const gone = tab('gone.ts', new TabInputText(uri('/w/gone.ts')), files.group);
  files.rememberClosed([gone, tab('elsewhere.ts', new TabInputText(uri('/w/elsewhere.ts')), agentView), tab('Untitled-2', new TabInputText(uri('Untitled-2', 'untitled')), files.group)]);
  calls.length = 0;
  await files.reopenClosed();
  await files.reopenClosed();
  assert.deepStrictEqual(calls.filter(c => c[0] === 'show').map(c => c[1]), ['/w/gone.ts'], 'the closed file opens again once, in the File window');

  console.log('one opener; tabs named by agent; the guard moves files and everything else into the File window as tabs; a closed file opens again: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
