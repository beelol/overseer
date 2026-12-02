// The standalone main window's fixed slots, left to right: Agent view | Agent grid | Overseer chat. A piece with no slot gets an empty group made beside its neighbours, never
// another piece's; the Agent grid popped out is focused in its own window and nothing in main moves.
// Fake editor API only.
const assert = require('assert'), Module = require('module');
const tab = (viewType, label = viewType) => ({ label, input: { viewType: `mainThreadWebview-${viewType}` } });
let groups = [], active, events = [];
const renumber = () => groups.forEach((group, i) => { group.viewColumn = i + 1; });
const vscode = {
  ViewColumn: { One: 1, Two: 2, Beside: -2 },
  window: { tabGroups: { get all() { return groups; }, get activeTabGroup() { return active; }, onDidChangeTabs: () => ({ dispose() {} }), onDidChangeTabGroups: () => ({ dispose() {} }) } },
  commands: { async executeCommand(command, ...args) { events.push(command === 'vscode.setEditorLayout' ? `layout ${args[0].groups.map(g => g.size.toFixed(2)).join('/')}` : command); } },
};
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows } = require('../../extension/src/standalone-windows'); Module._load = load;

const make = (...contents) => { groups = contents.map(tabs => ({ tabs })); renumber(); active = groups[0]; };
const order = w => w.slots().map(slot => slot.piece || 'empty').join(' | ');
const windows = ({ roles = [], detached = [] } = {}) => {
  const w = Object.create(StandaloneWindows.prototype);
  Object.assign(w, {
    roles: new Set(roles), log: message => events.push(message),
    center: { isPrimaryTab: t => /overseer\.center$/.test(t?.input?.viewType || '') },
    arrangement: { detachedGroup: group => detached.includes(group) },
    // Focus and Code OSS's "New Editor Group to the Left/Right": an empty group beside the focused one.
    focusGroup: async group => { active = group; events.push(`focus ${group.viewColumn}`); },
    real: async command => {
      events.push(command);
      const at = groups.indexOf(active), made = { tabs: [] };
      groups.splice(command.endsWith('Right') ? at + 1 : at, 0, made); renumber(); active = made;
    },
    request: async (method, args) => { events.push(`${method} ${args?.role || ''}`.trim()); return true; },
    context: { subscriptions: [] },
  });
  return w;
};
const view = () => [tab('overseer.review', 'Agent: A')], grid = () => [tab('overseer.grid')], chat = () => [tab('overseer.center')];

(async () => {
  // The default: Agent view and Overseer chat. The grid's slot is made between them, left of the chat.
  make(view(), chat());
  let w = windows();
  events = [];
  assert.strictEqual(await w.slotColumn('grid'), 2);
  assert.ok(events.includes('workbench.action.newGroupRight') && events.includes('focus 1'), JSON.stringify(events));
  groups[1].tabs = grid();
  assert.strictEqual(order(w), 'agentView | grid | chat');
  // With every piece in place nothing is made again, and each piece finds its own slot.
  events = [];
  assert.deepStrictEqual([await w.slotColumn('agentView'), await w.slotColumn('grid'), await w.slotColumn('chat')], [1, 2, 3]);
  assert.deepStrictEqual(events, []);
  // Sizes: the shared default split with two pieces, and all three in order.
  assert.deepStrictEqual(w.slotGeometry().groups.map(g => +g.size.toFixed(3)), [0.471, 0.286, 0.243]);
  make(view(), chat());
  assert.deepStrictEqual(windows().slotGeometry().groups.map(g => +g.size.toFixed(2)), [0.66, 0.34]);

  // The owner's report: the Agent view popped out, main holds only the chat. The grid goes LEFT of
  // the chat (it went on the right, in the chat's place).
  make(chat());
  w = windows({ roles: ['agentview'] });
  events = [];
  assert.strictEqual(await w.slotColumn('grid'), 1);
  assert.ok(events.includes('workbench.action.newGroupLeft'), JSON.stringify(events));
  groups[0].tabs = grid();
  assert.strictEqual(order(w), 'grid | chat');
  // Send back the Agent view: its slot is made left of the grid, never the grid's own.
  assert.strictEqual(await w.slotColumn('agentView'), 1);
  groups[0].tabs = view();
  assert.strictEqual(order(w), 'agentView | grid | chat');

  // Overseer chat popped out: main is Agent view | grid. Send back makes its slot on the right.
  make(view(), grid());
  w = windows({ roles: ['overseer'] });
  assert.strictEqual(await w.slotColumn('chat'), 3);
  groups[2].tabs = chat(); w.roles.delete('overseer'); // Returned: no longer popped out.
  assert.strictEqual(order(w), 'agentView | grid | chat');
  // A popped-out Agent Chat's group never counts as a main slot, whatever its column says.
  make(view(), grid(), chat(), [tab('overseer.agentChat')]);
  assert.strictEqual(order(windows({ roles: ['agentchat'] })), 'agentView | grid | chat');

  // The grid shown as a hidden tab of the Agent view's group (a layout saved before the fix) gets its own slot.
  make([...view(), ...grid()], chat());
  w = windows();
  assert.strictEqual(await w.slotColumn('grid'), 2);
  // A grid in the wrong place (right of the chat) is not its slot: a new one is made left of the chat.
  make(view(), chat(), grid());
  w = windows();
  assert.strictEqual(await w.slotColumn('grid'), 2);
  assert.strictEqual(w.slots()[3].piece, 'grid', 'the old misplaced group is the one the grid leaves');
  // The startup split's empty first group is the Agent view's slot (nothing is made).
  make([], chat());
  w = windows(); events = [];
  assert.strictEqual(await w.slotColumn('agentView'), 1);
  assert.deepStrictEqual(events, []);

  // Clicking "Agent grid" while it is popped out: its window is focused and main does not change.
  make(view(), chat());
  const out = { tabs: grid() }; groups.push(out); renumber();
  w = windows({ roles: ['grid'], detached: [out] });
  w.grid = { panel: { viewColumn: 3 }, setMode: mode => events.push(`mode ${mode}`), open: async () => { throw new Error('the popped-out grid must not be opened in main'); } };
  w.arrangement.workspaceLayout = async () => { throw new Error('main must not be rearranged'); };
  events = [];
  const before = order(w);
  await w.showGrid();
  assert.strictEqual(order(w), before);
  assert.ok(events.includes('focus grid') && !events.some(e => /newGroup|setEditorLayout|layout /.test(e)), JSON.stringify(events));

  // Send back while the popped-out grid's window is the active one: main cannot make a group yet, so the
  // grid comes back into the chat's group first, then gets its own slot left of the chat.
  make(chat());
  const away = { tabs: grid() }; groups.push(away); renumber(); active = away;
  w = windows({ roles: ['grid'], detached: [away] });
  assert.deepStrictEqual(w.stagingFor('grid'), { column: 1, side: 'Left' });
  groups.pop(); groups[0].tabs = [...chat(), ...grid()]; active = groups[0];
  w.roleGroup = () => groups.find(g => g.tabs.some(t => /grid$/.test(t.input.viewType)));
  w.panel = () => ({ reveal: column => { const from = w.roleGroup(); from.tabs = from.tabs.filter(t => !/grid$/.test(t.input.viewType)); groups[column - 1].tabs.push(...grid()); } });
  w.center.primaryEditor = undefined;
  w.roles.delete('grid'); w.arrangement.detachedGroup = () => false; // Back in main before it is unstaged.
  await w.unstage('grid', { column: 1, side: 'Left' });
  assert.strictEqual(order(w), 'grid | chat');
  // The Agent view still a preview tab (its group could not take focus to be pinned): the grid sent
  // back is staged in the chat's group instead, never on top of it (a preview tab is replaced).
  { const v = view(); v[0].isPreview = true; make(v, chat()); }
  const away2 = { tabs: grid() }; groups.push(away2); renumber(); active = away2;
  w = windows({ roles: ['grid'], detached: [away2] });
  assert.deepStrictEqual(w.stagingFor('grid'), { column: 2, side: 'Left' });
  groups[0].tabs[0].isPreview = false;
  assert.deepStrictEqual(w.stagingFor('grid'), { column: 1, side: 'Right' }, 'a pinned Agent view takes it in passing, as before');
  // With main active, nothing is staged.
  assert.strictEqual(windows().stagingFor('grid'), undefined);

  console.log('standalone slots keep Agent view | Agent grid | Overseer chat: all passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
