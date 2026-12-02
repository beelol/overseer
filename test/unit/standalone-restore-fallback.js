// Actual restore: a piece that was popped out when the app quit comes back in its own window; when it
// truly cannot (its Agent is archived or gone, its display is not connected, or nothing of it was
// restored) it is in its main-window slot again, quietly, and never stops the other pieces. Messages
// name the pieces as the owner does.
const assert = require('assert'), Module = require('module');
const vscode = { window: { tabGroups: { all: [] }, showWarningMessage() { throw Error('restore must not warn'); } }, commands: { async executeCommand() {} } };
const load = Module._load; Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { StandaloneWindows, pieceTitle } = require(process.env.OVERSEER_STANDALONE_WINDOW_IMPLEMENTATION || '../../extension/src/standalone-windows'); Module._load = load;
function fixture({ roles, present = {}, runs = { a: { task_id: 't' } }, tasks = { t: {} }, loaded = true, detachFails = false }) {
  const c = Object.create(StandaloneWindows.prototype), events = [], logs = [];
  Object.assign(c, {
    roles: new Set(roles), agentViewRun: 'a', agentChat: { runId: 'a', title: () => 'Agent chat: A' }, center: {}, review: { manager: {} }, restoreWaitMs: 0,
    model: { loaded, run: id => runs[id], task: id => tasks[id] }, panel: () => undefined, roleGroup: () => undefined,
    save: async () => events.push('save'), saveAgentView: async () => events.push('saveAgentView'), log: line => logs.push(line),
    rejoin: async role => { events.push('rejoin:' + role); c.roles.delete(role); }, returnAgentChat: async () => { events.push('returnAgentChat'); c.roles.delete('agentchat'); },
    detach: async role => { events.push('detach:' + role); if (detachFails) throw Error('could not move'); c.roles.add(role); },
    request: async (method, args = {}) => { events.push(method + ':' + (args.role || '')); return method === 'bind' ? present[args.role] || { present: false, detached: false } : method === 'closeStray' ? 0 : true; },
  });
  return { c, events, logs };
}
(async () => {
  // Every piece presented in its own window: all adopted, nothing sent back or made again.
  const out = { detached: true, present: true, id: 2 };
  let f = fixture({ roles: ['agentview', 'grid', 'overseer', 'agentchat'], present: { agentview: out, grid: out, overseer: out, agentchat: out } });
  await f.c.restore();
  assert.deepStrictEqual([...f.c.roles].sort(), ['agentchat', 'agentview', 'grid', 'overseer']);
  assert(!f.events.some(e => /^(rejoin|detach|forget)/.test(e)), f.events.join());

  // Its Agent is archived: the restored Agent view and Agent chat windows go back home, the grid stays out.
  f = fixture({ roles: ['agentview', 'agentchat', 'grid'], present: { agentview: out, agentchat: out, grid: out }, tasks: { t: { archived_ms: 1 } } });
  await f.c.restore();
  assert.deepStrictEqual([...f.c.roles], ['grid'], 'an archived Agent\'s pieces are back in their slots');
  assert(f.events.includes('rejoin:agentview') && f.events.includes('returnAgentChat'));
  assert(f.logs.some(l => /the Agent view is back in its slot on launch \(its Agent is archived or gone\)/.test(l)), f.logs.join('\n'));

  // Its Agent is gone and nothing was restored: forgotten as popped out, without making a window.
  f = fixture({ roles: ['agentview'], runs: {} });
  await f.c.restore();
  assert.strictEqual(f.c.roles.size, 0); assert(f.events.includes('forget:agentview') && !f.events.includes('detach:agentview'));

  // With the daemon's state not read yet, no Agent counts as gone.
  f = fixture({ roles: ['agentview'], present: { agentview: out }, runs: {}, loaded: false });
  await f.c.restore();
  assert(f.c.roles.has('agentview') && !f.events.includes('rejoin:agentview'));

  // Its display is not connected: back in its slot, not moved to another screen.
  f = fixture({ roles: ['grid', 'agentview'], present: { grid: { ...out, displayMissing: true }, agentview: out } });
  await f.c.restore();
  assert.deepStrictEqual([...f.c.roles], ['agentview']); assert(f.events.includes('rejoin:grid'));
  assert(f.logs.some(l => /the Agent grid is back in its slot on launch \(its display is not connected\)/.test(l)));

  // Not restored and cannot be made again: back to its slot, and the next piece still comes back.
  f = fixture({ roles: ['overseer', 'agentview'], present: { agentview: out }, detachFails: true });
  await f.c.restore();
  assert.deepStrictEqual([...f.c.roles], ['agentview'], 'one failure never stops the other pieces');
  assert(f.events.includes('forget:overseer'));
  assert(f.logs.some(l => /the Overseer chat is back in its slot on launch \(could not move\)/.test(l)));
  assert(!f.logs.some(l => /\bagentview\b|\bagentchat\b/.test(l)), 'no raw role name reaches the owner: ' + f.logs.join('\n'));

  // The owner's names for each piece.
  assert.deepStrictEqual(['agentview', 'grid', 'overseer', 'agentchat'].map(r => pieceTitle(r)), ['Agent view', 'Agent grid', 'Overseer chat', 'Agent chat']);
  console.log('restore brings every piece back, or back to its slot quietly when it cannot: PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
