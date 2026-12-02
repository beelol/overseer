// The standalone Agent view window follows the selected Agent: the new Agent opens in that window
// before the old one closes, its title names it, pinning stops the following, and closing it brings
// the Agent back beside the conversation. Fake editor API only; no app, daemon or window is started.
const assert = require('assert'), Module = require('module');
const events = [], context = {};
const panels = new Map(); // run id -> panel
const makePanel = (id, viewColumn) => {
  const panel = { title: `Agent: ${id.toUpperCase()}`, viewColumn, disposed: false, dispose() { this.disposed = true; panels.delete(id); events.push(`dispose ${id}`); } };
  panels.set(id, panel); return panel;
};
const viewGroup = { viewColumn: 2, tabs: [] };
const mainGroup = { viewColumn: 1, tabs: [{ label: 'Overseer', input: { viewType: 'mainThreadWebview-overseer.center' } }] };
const syncTabs = () => { viewGroup.tabs = [...panels.values()].filter(p => p.viewColumn === 2).map(p => ({ label: p.title, input: { viewType: 'mainThreadWebview-overseer.review' }, group: viewGroup })); };
const vscode = {
  window: { tabGroups: { get all() { syncTabs(); return [mainGroup, viewGroup]; }, activeTabGroup: mainGroup, onDidChangeTabs: () => ({ dispose() {} }) } },
  commands: { async executeCommand(command, ...args) { if (command === 'setContext') context[args[0]] = args[1]; else events.push(command); } },
};
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows } = require('../../extension/src/standalone-windows'); Module._load = load;

(async () => {
  const arrangement = { quiet: 0, runId: 'a', split: async id => events.push(`split ${id}`) };
  const state = new Map();
  const w = Object.create(StandaloneWindows.prototype);
  Object.assign(w, {
    roles: new Set(['agentview']), agentViewRun: 'a', agentViewPinned: false, arrangement, log: () => {},
    context: { workspaceState: { update: async (key, value) => state.set(key, value) } },
    model: { run: id => ['a', 'b', 'c'].includes(id) ? { id, title: id.toUpperCase() } : undefined },
    review: {
      manager: { get panels() { return new Map([...panels].map(([id, panel]) => [{ overseer: { runId: id } }, panel])); }, panelFor: id => panels.has(id) ? { panel: panels.get(id) } : undefined },
      open: async (id, { viewColumn }) => { events.push(`open ${id} in ${viewColumn}`); const p = panels.get(id) || makePanel(id, viewColumn); p.viewColumn = viewColumn; return p; },
    },
    request: async (method, args) => { events.push(`${method} ${args?.role || ''} ${args?.title || ''}`.trim()); return true; },
    enqueue: operation => operation(),
  });
  makePanel('a', 2);

  // The Agent view window's own tab is the 'agentview' role; a pinned Agent window keeps its exact-actor role.
  syncTabs();
  assert.strictEqual(w.roleForTab(viewGroup.tabs[0]), 'agentview');
  assert.ok(w.agentViewShows('a') && !w.agentViewShows('b'));

  // Selecting B: B opens in the Agent view window's column FIRST, then A's panel closes, then the title follows.
  events.length = 0;
  await w.followAgentView('b', {});
  assert.deepStrictEqual(events, ['open b in 2', 'dispose a', 'title agentview Agent view: B']);
  assert.strictEqual(w.agentViewRun, 'b');
  assert.strictEqual(state.get('overseer.standalone.windows.agentView'), 'b', 'the followed Agent is remembered for a restart');
  assert.strictEqual(arrangement.quiet, 0, 'the old Agent closing is not mistaken for the owner closing the window');

  // Selecting the Agent it already shows changes nothing.
  events.length = 0; await w.followAgentView('b', {}); assert.deepStrictEqual(events, []);

  // An Agent with its own (pinned) window is not pulled into the Agent view window.
  w.roles.add('agent:c'); events.length = 0; await w.followAgentView('c', {}); assert.deepStrictEqual(events, []); w.roles.delete('agent:c');

  // No Pin: the Agent view window always follows the selected Agent.
  assert.strictEqual(w.pinWork, undefined, 'there is no Pin button or action');
  arrangement.runId = 'c'; events.length = 0;
  await w.followAgentView('c', {});
  assert.deepStrictEqual(events, ['open c in 2', 'dispose b', 'title agentview Agent view: C']);
  assert.strictEqual(context['overseer.agentViewPoppedOut'], true);

  // The owner closes the Agent view window: the role is released and B returns beside the conversation.
  events.length = 0;
  assert.strictEqual(w.agentViewClosed('a'), false, 'another Agent closing is not the Agent view window');
  assert.strictEqual(w.agentViewClosed('c'), true);
  assert.ok(!w.roles.has('agentview'));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(events.includes('forget agentview') && events.includes('split c'), JSON.stringify(events));
  assert.strictEqual(w.agentViewClosed('c'), false, 'closing is handled once');
  assert.strictEqual(context['overseer.agentViewPoppedOut'], false, 'the pop-out button comes back');
  console.log('standalone Agent view window follows the selection and returns: all passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
