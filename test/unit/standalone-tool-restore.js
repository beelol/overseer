// A tool window open when the app quit (Phone Access, Mods, Extension compatibility, a sign-in) never comes back
// as an empty window (a blank 1024×768 "Overseer" window with only
// Lock Group and Close Group after a restart). The standalone windows register a serializer for each
// tool page; a restored page is closed at once, then any window left empty is closed as a leftover,
// after the launch's window operations. No app, daemon or model is launched.
// Run: node test/unit/standalone-tool-restore.js
const assert = require('assert'), Module = require('module');
const serializers = new Map(), events = [];
const vscode = { window: { tabGroups: { all: [], activeTabGroup: undefined, onDidChangeTabs: () => ({ dispose() {} }) },
  registerWebviewPanelSerializer: (type, serializer) => { serializers.set(type, serializer); return { dispose() {} }; } } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows } = require('../../extension/src/standalone-windows'); Module._load = load;
(async () => {
  const controller = Object.create(StandaloneWindows.prototype);
  let releaseQueue; const queue = new Promise(resolve => { releaseQueue = resolve; });
  Object.assign(controller, { operation: queue, log: line => events.push('log ' + line), request: async method => { events.push(method); return 1; } });
  const panel = { title: 'Phone Access', dispose: () => events.push('dispose') };
  const dropped = controller.dropRestoredTool(panel);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepStrictEqual(events.filter(e => !e.startsWith('log')), ['dispose'], 'the restored page is closed at once; leftovers wait for the launch\'s window operations');
  releaseQueue(); await dropped;
  assert.deepStrictEqual(events.filter(e => !e.startsWith('log')), ['dispose', 'closeStray'], 'then a window left empty is closed');
  // The constructor registers the serializers for every tool page (and none for the three pieces).
  const source = require('fs').readFileSync(require.resolve('../../extension/src/standalone-windows'), 'utf8');
  const types = JSON.parse(source.match(/const TOOL_VIEW_TYPES = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  assert.deepStrictEqual(types.sort(), ['overseer.compatibility', 'overseer.mods', 'overseer.pairing', 'overseer.signIn', 'overseer.voicePack']);
  for (const tool of [['phone-access.js', 'overseer.pairing'], ['mods.js', 'overseer.mods'], ['voice-pack.js', 'overseer.voicePack'], ['sign-in-window.js', 'overseer.signIn']]) {
    const text = require('fs').readFileSync(require.resolve('../../extension/src/' + tool[0]), 'utf8');
    assert.ok(text.includes(`createWebviewPanel('${tool[1]}'`), `${tool[1]} is the tool's page`);
    assert.ok(!text.includes(`registerWebviewPanelSerializer('${tool[1]}'`), `${tool[1]} has no second serializer`);
  }
  console.log('standalone tool windows are not restored empty after a relaunch: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
