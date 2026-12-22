// AC-107: picking Overseer's account writes the daemon's shared store only. A copy in this host's
// Settings would fire a change event that chooses the same account again, after another client's
// later choice. Only a daemon without the shared store keeps the choice in Settings.
const assert = require('assert');
const Module = require('module');
const load = Module._load;
const values = { 'chat.harness': 'claude', 'chat.account': 'system-claude', 'chat.model': 'haiku' };
const updates = [];
const vscode = { ConfigurationTarget: { Global: 1 }, workspace: { getConfiguration() { return { get: (key, fallback) => values[key] ?? fallback, update: async (key, value) => { updates.push(key); values[key] = value; } }; } } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = load;

(async () => {
  const accounts = [{ id: 'system-claude', harness: 'claude', signedIn: true }, { id: 'p-third', harnesses: ['codex'], signedIn: true }];
  const center = Object.create(CommandCenter.prototype);
  center.handlers = { launcher: { accounts: () => accounts }, log() {} };
  const chosen = [];
  const prefs = { supported: true, manual: { account: 'system-claude', harness: 'claude', model: '' }, async choose(manual) { chosen.push(manual); this.manual = manual; } };
  center.model = { clientPreferences: prefs };

  const old = await center.chooseOverseerAccount(accounts[1], 'codex');
  assert.equal(old.id, 'system-claude', 'the previous account is returned');
  assert.deepEqual(chosen, [{ account: 'p-third', harness: 'codex', model: '' }], 'the exact choice goes to the shared store');
  assert.deepEqual(updates, [], 'no Settings write, so no change event chooses it again later');
  assert.equal(values['chat.account'], 'system-claude');

  const sent = [], notices = [];
  center.panel = { webview: { postMessage: m => notices.push(m) } };
  center.pushOverseer = center.push = center.model.refresh = async () => {};
  center.client = { request: async (method, args) => sent.push({ method, args }) };
  center.model.state = {};
  const pick = model => center.receive({ type: 'overseerModel', account: 'system-claude', model });
  await pick('haiku');
  assert.deepEqual(prefs.manual, { account: 'p-third', harness: 'codex', model: '' }, 'a stale menu cannot change a different account');
  assert.equal(notices.pop()?.type, 'overseerNotice');

  prefs.manual = undefined;
  assert.equal(center.overseerEffort()?.key, 'claude/haiku', 'effort can be chosen before sending the first message');
  await center.receive({ type: 'overseerEffort', effort: 'low' });
  assert.deepEqual(prefs.manual, { account: 'system-claude', harness: 'claude', model: 'haiku', efforts: { 'claude/haiku': 'low' } });
  await pick('');
  await center.chooseOverseerAccount(accounts[0], 'claude');
  assert.equal(prefs.manual.model, '', 'reselecting the same account preserves an explicit Default model');

  const choose = prefs.choose.bind(prefs);
  let saved;
  prefs.choose = async manual => { await new Promise(resolve => { saved = resolve; }); await choose(manual); };
  const selected = pick('haiku');
  const send = center.receive({ type: 'overseerSend', text: 'Make the contacts table' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 0, 'a quick send waits for the model selection');
  saved();
  await Promise.all([selected, send]);
  assert.equal(sent[0].args.model, 'haiku');
  assert.equal(prefs.manual.efforts['claude/haiku'], 'low');
  assert.deepEqual(updates, [], 'selecting a model leaves unrelated host settings alone');
  prefs.choose = choose;

  // A queue transfer requires a deliberate click. Cancel leaves the account and queue unchanged.
  const { ClientPreferences } = require('../../extension/src/client-preferences');
  const state = { client_preferences: { manual: prefs.manual } };
  const transfers = [], warnings = [];
  let accept = false;
  vscode.window = { showWarningMessage: async (message, options, confirm) => {
    warnings.push({ message, ...options });
    return accept ? confirm : undefined;
  } };
  accounts[1].name = 'Project review';
  const client = { request: async (method, params) => {
    assert.equal(method, 'client.preferences.set');
    transfers.push(params);
    if (params.confirm_pending_transfer === 'approved-snapshot') return { manual: params.manual };
    throw Object.assign(new Error('Waiting for approval'), {
      code: 'confirm_pending_transfer', data: { confirmation: 'approved-snapshot', count: 2 },
    });
  } };
  center.model.clientPreferences = new ClientPreferences(client, { state, all: {}, emitter: { fire() {} } });
  await assert.rejects(center.chooseOverseerAccount(accounts[1], 'codex'), /unchanged/i);
  assert.equal(transfers.length, 1);
  assert.equal(warnings[0].modal, true);
  assert.match(warnings[0].message, /2 queued messages/);
  assert.match(warnings[0].message, /Project review/);
  assert.match(warnings[0].detail, /attachments/i);
  assert.equal(state.client_preferences.manual.account, 'system-claude');
  accept = true;
  await center.chooseOverseerAccount(accounts[1], 'codex');
  assert.equal(transfers.length, 3);
  assert.equal(transfers[2].confirm_pending_transfer, 'approved-snapshot');
  assert.equal(state.client_preferences.manual.account, 'p-third');
  console.log('PASS only the confirmed queue moves to a different account');
  center.model.clientPreferences = prefs;

  // A daemon without the shared store: Settings is where the choice lives.
  prefs.supported = false; prefs.manual = undefined;
  await center.chooseOverseerAccount(accounts[1], 'codex');
  assert.deepEqual(updates, ['chat.account', 'chat.harness', 'chat.model'], 'without the shared store the choice is kept in Settings');
  assert.equal(values['chat.account'], 'p-third');
  console.log('Overseer account choice writes only the shared store when the daemon has one PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
