// The standalone main window's slots can be resized by their dividers. The owner's widths are remembered per workspace as fractions, kept to each piece's minimum,
// given back in the same proportions at any window width and after the slots change, and Reset
// forgets them. Sizes are always computed for main's current width, never kept from another one, and
// a group Code OSS kept at its old size is sized again. Fake editor API only.
const assert = require('assert'), Module = require('module');
const tab = viewType => ({ label: viewType, input: { viewType: `mainThreadWebview-${viewType}` } });
let groups = [], active, sizes = [], sets = [], sticky = false, ignored = 0;
const vscode = {
  ViewColumn: { One: 1, Two: 2, Beside: -2 },
  window: { tabGroups: { get all() { return groups; }, get activeTabGroup() { return active; }, onDidChangeTabs: () => ({ dispose() {} }), onDidChangeTabGroups: () => ({ dispose() {} }) } },
  commands: { async executeCommand(command, arg) {
    if (command === 'vscode.getEditorLayout') return { orientation: 0, groups: sizes.map(size => ({ size })) };
    if (command === 'vscode.setEditorLayout') {
      sets.push(arg.groups.map(g => Math.round(g.size)));
      if (ignored > 0) { ignored--; return; }
      const want = arg.groups.map(g => g.size);
      // Code OSS keeps a group last laid out at its minimum width at its old size, once.
      if (sticky) { sticky = false; const keep = sizes[sizes.length - 1], rest = want.slice(0, -1), share = (want.reduce((a, b) => a + b, 0) - keep) / rest.reduce((a, b) => a + b, 0); sizes = [...rest.map(s => s * share), keep]; }
      else sizes = want;
    }
  } },
};
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows, fitWidths, MIN_WIDTH } = require('../../extension/src/standalone-windows'); Module._load = load;

const store = new Map();
const state = { get: key => store.get(key), update: async (key, value) => { if (value === undefined) store.delete(key); else store.set(key, value); } };
const windows = () => {
  const w = Object.create(StandaloneWindows.prototype);
  Object.assign(w, { roles: new Set(), log: () => {}, center: { isPrimaryTab: t => /overseer\.center$/.test(t?.input?.viewType || '') }, arrangement: {}, context: { subscriptions: [], workspaceState: state }, operation: Promise.resolve() });
  return w;
};
const slots = (...types) => { groups = types.map((type, i) => ({ viewColumn: i + 1, tabs: [tab(type)] })); active = groups[0]; };
const round = list => list.map(Math.round);
const shares = () => { const all = sizes.reduce((a, b) => a + b, 0); return sizes.map(s => +(s / all).toFixed(3)); };
// Two readings alike: the app acts only on widths that have held still.
const tick = async w => { await w.checkWidths(); await w.checkWidths(); await w.settled(); };

(async () => {
  // Fractions with no width; pixel widths kept to each piece's minimum.
  assert.deepStrictEqual(fitWidths(['agentView', 'chat'], {}, 1).map(x => +x.toFixed(2)), [0.66, 0.34]);
  assert.deepStrictEqual(round(fitWidths(['agentView', 'grid', 'chat'], {}, 1400)), [660, 400, 340]);
  assert.deepStrictEqual(round(fitWidths(['agentView', 'chat'], { agentView: 0.97, chat: 0.03 }, 1200)), [1200 - MIN_WIDTH.chat, MIN_WIDTH.chat]);
  assert.deepStrictEqual(round(fitWidths(['agentView', 'grid', 'chat'], { agentView: 0.02, grid: 1, chat: 1 }, 1000)), [MIN_WIDTH.agentView, 320, 320]);

  // Send back can leave the just-created slots at their temporary sizes through both layout writes.
  slots('overseer.review', 'overseer.grid', 'overseer.center');
  const returned = windows();
  sizes = [243, 437, 220]; ignored = 2;
  await returned.fixedLayout();
  assert.deepStrictEqual(sizes, [243, 437, 220]);
  await tick(returned);
  assert.deepStrictEqual(round(sizes), [352, 274, 274], 'the next stable sample restores the fitted split');
  assert.strictEqual(store.size, 0, 'a provisional split is not a user preference');

  // The layout can also land late. Do not save the fitted minimums as the owner's proportions.
  sizes = [243, 437, 220]; ignored = 2; sets = [];
  await returned.fixedLayout();
  sizes = [352, 274, 274];
  await tick(returned);
  assert.strictEqual(sets.length, 2);
  assert.strictEqual(store.size, 0);

  // A different stable split is the owner's choice, even after a refused layout.
  sizes = [700, 450, 250]; ignored = 2;
  await returned.fixedLayout();
  sizes = [500, 540, 360];
  await tick(returned);
  assert.deepStrictEqual(round(sizes), [500, 540, 360]);
  assert.ok(store.has('overseer.standalone.windows.widths'));
  await returned.forgetWidths();

  // A part that refuses every write must not be resized forever.
  sizes = [243, 437, 220]; ignored = Infinity; sets = [];
  await returned.fixedLayout();
  await tick(returned); await tick(returned); await tick(returned);
  assert.strictEqual(sets.length, 4, 'only one deferred layout pass');
  ignored = 0;

  // The first look after launch: whatever Code OSS restored (one big, one small) gets the defaults.
  slots('overseer.review', 'overseer.center'); sizes = [1300, 220]; sets = [];
  const w = windows();
  await tick(w);
  assert.deepStrictEqual(shares(), [0.66, 0.34], JSON.stringify(sizes));
  // A group Code OSS kept at its old size is sized once more.
  sizes = [1300, 220]; sticky = true; w.sized = undefined; sets = [];
  await tick(w);
  assert.strictEqual(sets.length, 2, JSON.stringify(sets));
  assert.deepStrictEqual(shares(), [0.66, 0.34], JSON.stringify(sizes));

  // The owner drags the divider: taken once it held still, as a fraction, and nothing is re-applied.
  sizes = [912, 608]; sets = [];
  await w.checkWidths(); await w.settled();
  assert.strictEqual(store.get('overseer.standalone.windows.widths'), undefined, 'not taken mid-drag');
  await w.checkWidths(); await w.settled();
  const saved = store.get('overseer.standalone.windows.widths');
  assert.ok(saved && Math.abs(saved.agentView / (saved.agentView + saved.chat) - 0.6) < 0.002, JSON.stringify(saved));
  assert.deepStrictEqual(sets, []);
  assert.strictEqual(saved.grid, 0.4, 'the grid keeps its weight');

  // A wider window: the same proportions, in pixels of the new width.
  sizes = [1300, 600]; sets = [];
  await tick(w);
  assert.deepStrictEqual(shares(), [0.6, 0.4], JSON.stringify(sizes));
  assert.deepStrictEqual(round(sets[0]), [1140, 760]);

  // Dragging the chat below its minimum: it is kept to the minimum, and so is the remembered width.
  sizes = [1680, 220];
  await tick(w); await tick(w);
  assert.deepStrictEqual(round(sizes), [1900 - MIN_WIDTH.chat, MIN_WIDTH.chat]);
  const kept = store.get('overseer.standalone.windows.widths');
  assert.ok(Math.abs(kept.chat / (kept.agentView + kept.chat) - MIN_WIDTH.chat / 1900) < 0.002, JSON.stringify(kept));

  // The Agent view at its minimum the other way.
  sizes = [300, 1600];
  await tick(w); await tick(w);
  assert.deepStrictEqual(round(sizes), [MIN_WIDTH.agentView, 1900 - MIN_WIDTH.agentView]);
  sizes = [1140, 760];
  await tick(w); await tick(w);

  // The grid comes back between them: the owner's Agent view and chat keep their proportion to each other.
  slots('overseer.review', 'overseer.grid', 'overseer.center'); sizes = [950, 475, 475];
  await tick(w);
  const [view, grid, chat] = sizes;
  assert.ok(Math.abs(view / chat - 1.5) < 0.01 && grid > 0, JSON.stringify(sizes));
  // And back to two slots: exactly the owner's 60/40 again.
  slots('overseer.review', 'overseer.center'); sizes = [950, 950];
  await tick(w);
  assert.deepStrictEqual(shares(), [0.6, 0.4], JSON.stringify(sizes));

  // The Agent view closes and a new one opens at an even split: not a width the owner chose.
  slots('overseer.center'); sizes = [1900];
  await w.checkWidths();
  slots('overseer.review', 'overseer.center'); sizes = [950, 950];
  await tick(w);
  assert.deepStrictEqual(shares(), [0.6, 0.4], JSON.stringify(sizes));

  // While an operation runs or the app restores, nothing is read or remembered.
  const before = JSON.stringify(store.get('overseer.standalone.windows.widths'));
  sizes = [700, 1200]; w.busy = 1;
  await w.checkWidths(); await w.checkWidths();
  w.busy = 0; w.restoring = true;
  await w.checkWidths(); await w.checkWidths();
  w.restoring = false;
  assert.strictEqual(JSON.stringify(store.get('overseer.standalone.windows.widths')), before);

  // A popped-out window active: main's sizes are not read through it.
  const out = { viewColumn: 9, tabs: [tab('overseer.grid')] }; groups.push(out); w.roles.add('grid'); active = out;
  sets = []; await w.checkWidths(); await w.checkWidths();
  assert.deepStrictEqual(sets, []);
  groups.pop(); w.roles.delete('grid'); active = groups[0];

  // Reset Overseer Layout: the defaults again.
  await w.forgetWidths();
  sizes = [1140, 760];
  await tick(w);
  assert.strictEqual(store.get('overseer.standalone.windows.widths'), undefined);
  assert.deepStrictEqual(shares(), [0.66, 0.34], JSON.stringify(sizes));
  console.log('standalone slot widths: ok');
})().catch(error => { console.error(error); process.exit(1); });
