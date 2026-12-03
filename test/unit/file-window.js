// The File window (extension/src/file-window.js) and the guard that keeps the main window to its
// three pieces (extension/src/standalone-slots.js), without an app:
// 1. One opener: no other extension file calls VSCodium's editor-opening API.
// 2. Each tab names its agent: custom-label patterns per worktree; the owner's own patterns stay.
// 3. The guard: a file in a main-window slot opens in the File window and its slot tab closes; unsaved
//    untitled text and a VSCodium page move to a plain window of their own; pieces and the Diffs
//    editor's own buffer stay; a tab that cannot move is not tried again on every tab change.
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
  assert.strictEqual(moveKind(tab('Untitled-1', new TabInputText(uri('Untitled-1', 'untitled')))), 'plain');
  assert.strictEqual(moveKind(tab('Welcome', undefined)), 'plain');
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

  const state = new Map();
  const context = { subscriptions: [], workspaceState: { get: (k, d) => state.has(k) ? state.get(k) : d, update: async (k, v) => state.set(k, v) }, globalState: { get: (k, d) => d, update: async () => {} } };
  const windows = {
    enqueue: step => step(),
    request: async () => { throw new Error('no coordinator'); },
    focusGroup: async g => calls.push(['focus', g.viewColumn]),
    // A new window's group: the File window's, or the one a moved editor lands in.
    real: async id => {
      calls.push([id]);
      if (id === 'workbench.action.newEmptyEditorWindow') group(groups.length + 1);
      if (id === 'workbench.action.moveEditorToNewWindow') { const moved = chat.tabs.pop(); group(groups.length + 1, [moved]); }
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
  assert.deepStrictEqual(files.group.tabs.map(t => t.label), ['a.ts'], 'the file is in the File window');
  assert.ok(files.plainGroups.size === 1 && [...files.plainGroups][0].tabs[0] === untitled, 'unsaved untitled text moved, as it was, to a plain window of its own');
  assert.ok(calls.some(c => c[0] === 'close' && c[1] === 'a.ts'), 'the file\'s slot tab closed once the File window showed it');
  assert.ok(calls.findIndex(c => c[0] === 'show') < calls.findIndex(c => c[0] === 'close'), 'shown in the File window before its slot tab closed (an unsaved buffer is never the last editor)');
  assert.ok(calls.some(c => c[0] === 'workbench.action.openEditorAtIndex') && calls.some(c => c[0] === 'relayout'), 'the plain move brings its tab forward first; the slots get their widths back');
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

  console.log('one opener; tabs named by agent; the guard moves files to the File window and the rest to windows of their own: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
