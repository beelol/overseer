// Drive the desktop command and focus/event handlers with the VS Code host and daemon RPC stubbed.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

async function run() {
  let focusChanged, notificationChoice, menuChoice, pending;
  const prompts = [], approvals = [], commands = new Map();
  const window = {
    state: { focused: false },
    onDidChangeWindowState(fn) { focusChanged = fn; return { dispose() {} }; },
    createStatusBarItem: () => ({ show() {}, hide() {} }),
    createTreeView: () => ({ onDidChangeVisibility() {} }),
    setStatusBarMessage() {},
    showInformationMessage: async (text, action) => { prompts.push({ text, action }); return notificationChoice; },
    showQuickPick: async rows => rows.find(row => row.label === menuChoice),
    showErrorMessage(text) { throw new Error(text); },
  };
  const vscode = {
    window, StatusBarAlignment: { Left: 1 }, EventEmitter: class { fire() {} },
    commands: { registerCommand(name, fn) { commands.set(name, fn); }, executeCommand() {} },
  };
  let PhoneAccess;
  const load = Module._load;
  Module._load = function(name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
  try { ({ PhoneAccess } = require('../../extension/src/phone-access')); } finally { Module._load = load; }

  const client = new EventEmitter();
  client.connected = client.live = true;
  client.request = async (method, params) => {
    if (method === 'gateway.status') return { enabled: true, devices: [], address_requests: pending ? [pending] : [] };
    assert.equal(method, 'gateway.approve_address');
    assert.deepEqual(params, { request: pending.request });
    approvals.push(params.request);
    pending = undefined;
  };
  let trusted = true;
  const access = new PhoneAccess({ subscriptions: [] }, client, {
    say() {}, guard: fn => fn, requireTrust() { if (!trusted) throw Error('untrusted'); },
  });
  pending = { address: '100.64.0.2', request: 'first' };
  client.emit('event', { kind: 'gateway_address_request' });
  assert.ok(access.timer, 'address events refresh the menu');
  await access.refresh();
  assert.equal(prompts.length, 0);
  window.state.focused = true;
  focusChanged(window.state);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(prompts, [{ text: 'Allow phone access from 100.64.0.2? Check that this matches your phone’s Tailscale IP.', action: 'Allow this address' }]);
  assert.deepEqual(approvals, [], 'dismissing a prompt grants nothing');
  menuChoice = 'Allow 100.64.0.2';
  trusted = false;
  await assert.rejects(commands.get('overseer.phoneAccess')(), /untrusted/);
  assert.deepEqual(approvals, []);
  trusted = true;
  await commands.get('overseer.phoneAccess')();
  assert.equal(prompts.length, 1, 'refreshing the menu does not repeat the prompt');
  assert.deepEqual(approvals, ['first']);
  notificationChoice = 'Allow this address';
  pending = { address: '100.64.0.3', request: 'second' };
  await access.refresh();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(approvals, ['first', 'second'], 'the notification approves the selected request');
  const standalone = new EventEmitter();
  standalone.live = standalone.connected = true;
  const calls = [];
  let status = { enabled: false, mode: 'tailnet', state: 'waiting_for_tailscale' };
  standalone.request = async (method, params) => {
    calls.push([method, params]);
    if (method === 'gateway.disable') status = { enabled: false, mode: 'off' };
    if (method === 'gateway.enable') status = { enabled: false, mode: 'tailnet', state: 'waiting_for_tailscale' };
    return status;
  };
  const desktop = new PhoneAccess({ subscriptions: [] }, standalone, {
    standalone: true, say() {}, guard: fn => fn, requireTrust() {},
  });
  standalone.emit('connected');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(([method]) => method), ['gateway.standalone', 'gateway.status']);
  assert.match(desktop.item.text, /Waiting for Tailscale/);
  await desktop.pair();
  assert.equal(calls.some(([method]) => method === 'gateway.enable' || method === 'gateway.pair_start'), false);
  await desktop.turnOff();
  assert.match(desktop.item.text, /off/);
  standalone.emit('connected');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(desktop.item.text, /off/, 'a reconnect preserves explicit off');
  await desktop.turnOn();
  assert.deepEqual(calls.at(-1), ['gateway.enable', { mode: 'tailnet' }]);
  desktop.status = { enabled: false };
  await assert.rejects(desktop.turnOn(), /Update the standalone/);
  console.log('Phone address approval passed for focus, dismissal, trust, menu selection and notification selection.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
