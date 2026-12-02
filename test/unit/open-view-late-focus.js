// R13: Open Overseer View's composer focus comes last, behind queued view changes. It is not
// taken once the owner has moved on (a click or typing in another view, or a quick input open in
// the standalone app), and Overseer's views say when the owner points or types (not shortcuts).
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? {} : load.call(this, name, ...args); };
let OverseerWindow, CommandCenter;
try { ({ OverseerWindow } = require('../../extension/src/overseer-window')); ({ CommandCenter } = require('../../extension/src/command-center')); } finally { Module._load = load; }
const { JSDOM } = require(require.resolve('jsdom', { paths: [path.join(__dirname, '../../phone')] }));
(async () => {
  const calls = [];
  const center = { mode: 'composer', setMode(mode) { calls.push(['mode', mode]); }, setDashboard() {}, async focus(target) { calls.push(['focus', target]); } };
  const arrangement = { center, directPrimary: () => false, setPreference() {}, workspaceLayout: async () => ({ inspection: 1, conversation: 2 }), review: { manager: { panelFor: () => ({}) } }, showEmptyInspection() {} };
  const win = Object.assign(Object.create(OverseerWindow.prototype), { center, arrangement, log: () => {}, handlers: { focusedAgent: () => 'r1', selectNow: async () => {} } });
  await win.showDefault({ unless: async () => false });
  assert.deepEqual(calls.filter(c => c[0] === 'focus'), [['focus', 'composer']], 'nothing moved: the composer takes the keyboard');
  calls.length = 0;
  await win.showDefault({ unless: async () => true });
  assert.deepEqual(calls.filter(c => c[0] === 'focus'), [], 'the owner moved on (or a quick input is open): their focus is kept');
  calls.length = 0;
  await win.showDefault({ unless: async () => { throw Error('coordinator gone'); } });
  assert.deepEqual(calls.filter(c => c[0] === 'focus'), [['focus', 'composer']], 'a failed check does not lose the focus');
  // The selection it arranges does not take the keyboard first (the head's focus would close an
  // open quick input before the check above could keep it).
  const selected = []; arrangement.review.manager.panelFor = () => undefined; win.handlers.selectNow = async (id, options) => { selected.push([id, options.focusHead]); };
  await win.showDefault({ unless: async () => true });
  assert.deepEqual(selected, [['r1', false]], 'Open Overseer View arranges the agent without focusing its head');
  arrangement.review.manager.panelFor = () => ({});
  // The dashboard's ownerInput reaches the extension with when it happened.
  const seen = []; const cc = Object.create(CommandCenter.prototype); cc.handlers = { ownerInput: at => seen.push(at) };
  await cc.receive({ type: 'ownerInput', at: 42 });
  assert.deepEqual(seen, [42]);
  // ui.ownerInput: trusted pointer and typing count; a shortcut (⌘/Ctrl) does not.
  const dom = new JSDOM('<body><textarea></textarea></body>', { runScripts: 'outside-only' });
  dom.window.eval(fs.readFileSync(path.join(__dirname, '../../extension/media/ui.js'), 'utf8'));
  const posted = []; dom.window.OverseerUI.ownerInput(m => posted.push(m));
  const doc = dom.window.document;
  doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'a' }));
  assert.equal(posted.length, 0, 'a synthetic event is not the owner');
  console.log('Open Overseer View keeps the owner\'s focus once they moved on (R13) PASS');
})().catch(error => { console.error(error); process.exit(1); });
