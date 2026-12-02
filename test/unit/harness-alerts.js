// Pinned agent tools (AC-346): the app's own notifications, never the picker.
// While tools install: one progress notification that closes when they are done. A tool that
// could not be installed: one error notification "<Tool> needs installing" with Retry, not
// repeated for the same failure; Retry asks the daemon again, and failing again notifies again.
const assert = require('assert');
const { EventEmitter } = require('events');
const { HarnessAlerts, list } = require('../../extension/src/harness-alerts.js');
(async () => {
  const errors = [], progress = [], requests = [];
  let answer, tools = [];
  const client = new EventEmitter();
  // The daemon's Retry: that tool installs again.
  client.request = async (method, params) => { requests.push([method, params]); if (method === 'harness.install') { tools = tools.map(t => t.tool === params.tool ? { ...t, state: 'installing' } : t); answer = undefined; } return method === 'harness.pins' ? { tools } : {}; };
  const vscode = { ProgressLocation: { Notification: 15 }, window: {
    showErrorMessage: async (text, ...buttons) => { errors.push({ text, buttons }); return answer; },
    withProgress: (options, task) => { const p = { options, open: true }; progress.push(p); return task().then(() => { p.open = false; }); } } };
  new HarnessAlerts(client, { vscode });
  const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)); };
  const T = (tool, name, state) => ({ tool, name, version: '1', state });
  tools = [T('codex', 'Codex', 'installing'), T('claude', 'Claude Code', 'installing'), T('opencode', 'OpenCode', 'missing')];
  client.emit('connected'); await settle();
  assert.equal(progress.length, 1, 'one progress notification while installing');
  assert.equal(progress[0].options.title, 'Installing Codex, Claude Code and OpenCode');
  assert.equal(progress[0].options.location, 15, 'it is a notification');
  client.emit('event', { kind: 'harness_install', payload: { tool: 'codex', installed: true } }); await settle();
  assert.equal(progress.length, 1, 'not a second progress notification');
  tools = [T('codex', 'Codex', 'installed'), T('claude', 'Claude Code', 'installed'), T('opencode', 'OpenCode', 'failed')];
  client.emit('event', { kind: 'harness_install', payload: { tool: 'opencode', failed: 'x' } }); await settle();
  assert.equal(progress[0].open, false, 'the progress notification closes when they are done');
  assert.deepEqual(errors, [{ text: 'OpenCode needs installing', buttons: ['Retry'] }], 'one error notification with Retry');
  client.emit('connected'); client.emit('event', { kind: 'harness_install', payload: { tool: 'opencode', failed: 'x' } }); await settle();
  assert.equal(errors.length, 1, 'the same failure is not notified again');
  assert(!requests.some(([m]) => m === 'harness.install'), 'nothing retries without the owner');
  client.emit('event', { kind: 'harness_install', run_id: 'r-1', payload: { phase: 'waiting' } }); await settle();
  // Retry on a new failure asks the daemon; failing again notifies again.
  tools = [T('claude', 'Claude Code', 'failed')]; answer = 'Retry';
  client.emit('event', { kind: 'harness_install', payload: { tool: 'claude', failed: 'x' } }); await settle();
  assert.equal(errors.length, 2);
  assert.deepEqual(requests.filter(([m]) => m === 'harness.install'), [['harness.install', { tool: 'claude' }]], 'Retry asks the daemon to install it');
  tools = [T('claude', 'Claude Code', 'failed')];
  client.emit('event', { kind: 'harness_install', payload: { tool: 'claude', failed: 'x' } }); await settle();
  assert.equal(errors.length, 3, 'a Retry that fails again notifies again');
  const before = errors.length;
  tools = [T('claude', 'Claude Code', 'installed')];
  client.emit('event', { kind: 'harness_install', payload: { tool: 'claude', installed: true } }); client.emit('connected'); await settle();
  assert.equal(errors.length, before, 'an installed tool never notifies');
  // A tool an override stands in for (a dev or test daemon's fixture) is never being installed.
  const quiet = new EventEmitter(), shown = [];
  quiet.request = async () => ({ tools: [T('codex', 'Codex', 'overridden'), T('claude', 'Claude Code', 'overridden'), T('opencode', 'OpenCode', 'overridden')] });
  new HarnessAlerts(quiet, { vscode: { ProgressLocation: { Notification: 15 }, window: { showErrorMessage: async t => { shown.push(t); }, withProgress: o => { shown.push(o.title); return Promise.resolve(); } } } });
  quiet.emit('connected'); await settle();
  assert.deepEqual(shown, [], 'overridden tools show no progress and no error');
  assert.equal(list(['A']), 'A');
  console.log('Harness alerts: one progress notification, one error with Retry per failure, Retry asks again PASS');
})().catch(error => { console.error(error); process.exit(1); });
