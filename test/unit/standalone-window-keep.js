// A piece sent back to its slot is kept as a pinned tab even when the reveal has not made it the
// active editor yet. Keep Editor pins only the active editor: run while another tab was still active,
// it left the Agent view in preview, and the grid sent back next (staged in the Agent view's group)
// replaced it, so the slot showed "Agent inspection" (standalone-popout-restart under load). Bounded,
// so a group that cannot take focus never holds the next Pop out or Send back behind it.
// No app, daemon or model is launched. Run: node test/unit/standalone-window-keep.js
const assert = require('assert'), Module = require('module');
const group = { viewColumn: 1, tabs: [] }, other = { viewColumn: 2, tabs: [] };
const tabGroups = { all: [group, other], activeTabGroup: other };
const events = [];
const vscode = { window: { tabGroups }, commands: { async executeCommand(name, arg) {
  events.push(arg === undefined ? name : `${name} ${arg}`);
  if (name === 'workbench.action.focusFirstEditorGroup') tabGroups.activeTabGroup = group;
  if (name === 'workbench.action.focusNextGroup') tabGroups.activeTabGroup = tabGroups.all[(tabGroups.all.indexOf(tabGroups.activeTabGroup) + 1) % 2];
  if (name === 'workbench.action.openEditorAtIndex') tabGroups.activeTabGroup.activeTab = tabGroups.activeTabGroup.tabs[arg];
  if (name === 'workbench.action.keepEditor') { const g = tabGroups.activeTabGroup; if (g.activeTab) g.activeTab.isPreview = false; }
} } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const controller = Object.create(StandaloneWindows.prototype);
  const agent = { label: 'Agent: Alpha', input: { viewType: 'overseer.review' }, isPreview: true, group };
  const pinned = { label: 'notes.md', input: {}, isPreview: false, group };
  group.tabs = [pinned, agent]; group.activeTab = pinned; // the reveal is still on its way
  // Revealing the page (as the workbench does) makes its group and tab active.
  const panel = { title: 'Agent: Alpha', viewColumn: 1, reveal: () => { tabGroups.activeTabGroup = group; group.activeTab = agent; } };
  Object.assign(controller, { model: { run: () => ({ title: 'Alpha' }) }, log: () => {}, panel: () => panel, roleGroup: () => group });
  assert.strictEqual(await controller.keep('agentview'), true);
  assert.strictEqual(agent.isPreview, false, 'the Agent view itself is pinned, not the editor that happened to be active');
  assert.strictEqual(pinned.isPreview, false);
  assert.ok(events.includes('workbench.action.keepEditor'), events.join(', '));
  // In its active group but behind another editor: it is made the active editor, then kept.
  agent.isPreview = true; tabGroups.activeTabGroup = group; group.activeTab = pinned; events.length = 0;
  assert.strictEqual(await controller.keep('agentview'), true);
  assert.ok(events.indexOf('workbench.action.openEditorAtIndex 1') >= 0 && events.indexOf('workbench.action.openEditorAtIndex 1') < events.lastIndexOf('workbench.action.keepEditor'), events.join(', '));
  // A group that cannot take focus (a hidden window, another window active) never holds the window
  // queue: keep gives up within about a second, without walking the editor groups.
  agent.isPreview = true; tabGroups.activeTabGroup = other; panel.reveal = () => {}; events.length = 0;
  const started = Date.now();
  assert.strictEqual(await controller.keep('agentview'), false);
  assert.ok(Date.now() - started < 1500, `bounded: ${Date.now() - started} ms`);
  assert.ok(!events.some(e => /focusNextGroup|focusFirstEditorGroup/.test(e)), events.join(', '));
  agent.isPreview = false;
  // Already pinned: nothing is focused or opened.
  events.length = 0;
  assert.strictEqual(await controller.keep('agentview'), true);
  assert.deepStrictEqual(events, []);
  console.log('standalone window keep: the returned piece is pinned');
})().catch(error => { console.error(error); process.exitCode = 1; });
// With no tab row (workbench.editor.showTabs none), a preview tab is invisible to the owner, yet the
// next view opened in its group replaces and closes it. The app's built-in look turns preview tabs
// off, so a piece moved between windows is never one, focused or not.
{
  const defaults = require('../../standalone/bootstrap-extension/package.json').contributes.configurationDefaults;
  assert.strictEqual(defaults['workbench.editor.showTabs'], 'none');
  assert.strictEqual(defaults['workbench.editor.enablePreview'], false, 'Overseer\'s views never open as preview tabs');
}
// Focusing a main-window group while a popped-out window is active: "focus the first editor group"
// and "focus next group" stay inside the ACTIVE window, so they never reach main; Switch to Main
// Window crosses. The piece sent back can then leave its neighbour's group.
(async () => {
  const m1 = { viewColumn: 1, tabs: [] }, m2 = { viewColumn: 2, tabs: [] }, aux = { viewColumn: 3, tabs: [] }, all = [m1, m2, aux];
  const listeners = new Set(), seen = [];
  const tg = { all, activeTabGroup: aux, onDidChangeTabGroups: fn => { listeners.add(fn); return { dispose: () => listeners.delete(fn) }; } };
  const fake = { window: { tabGroups: tg }, commands: { async executeCommand(name) {
    seen.push(name);
    // Both stay inside the active window, as the workbench's do; Switch to Main Window crosses.
    const own = tg.activeTabGroup === aux ? [aux] : [m1, m2];
    if (name === 'workbench.action.focusFirstEditorGroup') tg.activeTabGroup = own[0];
    if (name === 'workbench.action.focusNextGroup') tg.activeTabGroup = own[(own.indexOf(tg.activeTabGroup) + 1) % own.length];
    if (name === 'workbench.action.switchToMainWindow') tg.activeTabGroup = m2; // main's last active group
    setTimeout(() => listeners.forEach(fn => fn()), 5);
  } } };
  const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? fake : load.call(this, name, ...args); };
  delete require.cache[require.resolve('../../extension/src/standalone-windows')];
  const { StandaloneWindows: Fresh } = require('../../extension/src/standalone-windows'); Module._load = load;
  const c = Object.create(Fresh.prototype);
  await c.focusGroup(m1);
  assert.strictEqual(tg.activeTabGroup, m1, 'the main window\'s first group takes focus from a popped-out window');
  assert.ok(seen.includes('workbench.action.switchToMainWindow'), seen.join(', '));
  // Within the main window, it steps there without leaving it.
  seen.length = 0; await c.focusGroup(m2);
  assert.strictEqual(tg.activeTabGroup, m2); assert.ok(!seen.includes('workbench.action.switchToMainWindow'), seen.join(', '));
  console.log('standalone focus reaches the main window from a popped-out window');
})().catch(error => { console.error(error); process.exitCode = 1; });
