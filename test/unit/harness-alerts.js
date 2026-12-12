// A tool Overseer installs itself, as the owner reads it (harness-alerts.js): its Accounts row
// says "Installing…" or that it could not be installed, with Try again on the row; a tool that
// could not be installed cannot be picked and says why; a start the daemon refused for it is
// worded plainly. Nothing is a toast, a progress notification or a dialog, and the daemon's own
// error text never reaches a screen. A stub stands in for VS Code; no window or daemon is used.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const source = name => fs.readFileSync(path.join(__dirname, '../../extension/src', name), 'utf8');
const originalLoad = Module._load;
class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
const toasts = [];
const toast = kind => (...args) => { toasts.push([kind, ...args]); return Promise.resolve(undefined); };
const vscode = {
  TreeItem, ThemeIcon, ThemeColor: class { constructor(id) { this.id = id; } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} },
  MarkdownString: class { constructor(v) { this.value = v; } appendMarkdown(v) { this.value += v; } },
  Uri: { joinPath: (...p) => p.join('/'), from: x => x },
  ProgressLocation: { Notification: 15 },
  window: { showErrorMessage: toast('error'), showWarningMessage: toast('warning'), showInformationMessage: toast('information'), withProgress: toast('progress') },
  workspace: { isTrusted: true, getConfiguration: () => ({ get: () => undefined }), onDidChangeConfiguration: () => ({ dispose() {} }) },
};
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const ToolInstall = require('../../extension/src/harness-alerts.js');
const { AccountsProvider } = require('../../extension/src/views');
const { TaskLauncher } = require('../../extension/src/task-launcher');
Module._load = originalLoad;

const RAW = 'https://downloads.example.invalid/agy/1.5.21/cli.tar.gz answered 404';
const REASONS = ['not_found', 'network', 'checksum_mismatch', 'wrong_version', 'downloads_off', 'other'];

function words() {
  assert.equal(ToolInstall.sentence('Antigravity', 'not_found'), 'Antigravity could not be installed: its download is no longer there.');
  assert.equal(ToolInstall.sentence('Codex', 'network'), 'Codex could not be installed: its download could not be reached.');
  assert.equal(ToolInstall.sentence('OpenCode', 'checksum_mismatch'), 'OpenCode could not be installed: its download was not the file Overseer expects.');
  assert.equal(ToolInstall.sentence('Claude Code', 'wrong_version'), 'Claude Code could not be installed: its download was another version.');
  assert.equal(ToolInstall.sentence('Claude Code', 'other'), 'Claude Code could not be installed.', 'an unnamed reason adds no words');
  assert.equal(ToolInstall.sentence('Claude Code', undefined), 'Claude Code could not be installed.');
  for (const reason of REASONS) {
    const text = ToolInstall.sentence('Codex', reason);
    assert(!/harness|daemon|native|sha512|integrity|https?:|\b404\b|_/.test(text), `plain words for ${reason}: ${text}`);
  }
}

function rowStates() {
  assert.equal(ToolInstall.row(undefined, 'Codex'), null, 'a status not read yet says nothing');
  assert.equal(ToolInstall.row({ installed: true, logged_in: true }, 'Codex'), null, 'an installed tool says nothing');
  assert.equal(ToolInstall.row({ installed: false, logged_in: false }, 'Codex'), null, 'a tool Overseer does not install keeps "not installed"');
  const installing = ToolInstall.row({ installed: false, installing: true, install: { tool: 'codex', state: 'installing', reason: null } }, 'Codex');
  assert.deepEqual(installing, { text: 'Installing…', tip: 'Overseer is installing Codex.' });
  const failed = ToolInstall.row({ installed: false, installing: false, install: { tool: 'antigravity', state: 'failed', reason: 'not_found' }, detail: RAW }, 'Antigravity');
  assert.deepEqual(failed, { text: 'Could not be installed', tip: 'Antigravity could not be installed: its download is no longer there. Try again installs it.', retry: true });
}

/** The Accounts rows of one Antigravity account whose status is `status`. */
function accountRows(status, group = { id: 'personal', name: 'Personal', enabled: true, accounts: ['system-antigravity'], deletable: false }) {
  const accounts = [{ id: 'system-antigravity', name: 'Antigravity', provider: 'antigravity', kind: 'follows-app', harnesses: ['antigravity'] }];
  const providers = [{ id: 'antigravity', label: 'Google / Antigravity', available: true }];
  const profile = { id: 'system-antigravity', name: 'Antigravity', harness: 'antigravity', is_system: true };
  const model = { state: { profiles: [profile], account_groups: [group] }, accounts, providers, profileStatus: new Map([['system-antigravity', status]]), profile: () => profile, onDidChange() {} };
  const tree = new AccountsProvider(model, undefined);
  const found = [];
  const walk = rows => rows.forEach(r => { if (r.kind === 'account') found.push({ row: r, node: tree.nodeOf(r.id) }); walk(r.children || []); });
  walk(tree.rows());
  assert.equal(found.length, 1, 'one account row');
  return found[0];
}

function accountsRow() {
  const retryOf = row => (row.actions || []).filter(a => a.id === 'overseer.retryToolInstall');

  const installing = accountRows({ installed: false, installing: true, install: { tool: 'antigravity', state: 'installing', reason: null }, logged_in: false, detail: 'installing' });
  assert.equal(installing.row.description, 'Installing…', 'while installing the row says Installing…');
  assert.deepEqual(retryOf(installing.row), [], 'nothing to try again while it installs');

  const failed = accountRows({ installed: false, installing: false, install: { tool: 'antigravity', state: 'failed', reason: 'not_found' }, logged_in: false, detail: RAW });
  assert.equal(failed.row.description, 'Could not be installed', 'a failed install is said in plain words, never "installing"');
  assert.deepEqual(retryOf(failed.row), [{ id: 'overseer.retryToolInstall', icon: 'refresh', label: 'Try again' }], 'Try again is an action on the row');
  assert.equal(failed.node.profile.harness, 'antigravity', 'the action knows which tool to install');
  assert(/Antigravity could not be installed: its download is no longer there\. Try again installs it\./.test(failed.row.title), failed.row.title);
  const shown = JSON.stringify(failed.row);
  assert(!shown.includes('answered 404') && !shown.includes('downloads.example.invalid'), `the daemon's own error text is not on the row: ${shown}`);

  const installed = accountRows({ installed: true, logged_in: true, identity: { plan: 'pro' } });
  assert.equal(installed.row.description, '');
  assert.deepEqual(retryOf(installed.row), []);

  const off = accountRows({ installed: false, installing: false, install: { tool: 'antigravity', state: 'failed', reason: 'network' }, logged_in: false },
    { id: 'personal', name: 'Personal', enabled: false, accounts: ['system-antigravity'], deletable: false });
  assert.deepEqual(retryOf(off.row), [], 'an account that is off offers no Try again');
}

function pickerEntries() {
  const pin = (state, extra = {}) => ({ tool: 'antigravity', name: 'Antigravity', version: '1.5.21', reports: '1.5.21', state, program: null, error: null, source: { url: 'https://downloads.example.invalid/agy.tar.gz' }, ...extra });
  assert.equal(ToolInstall.blocked({ harness: 'antigravity', installed: true, pin: pin('installed') }), null);
  assert.equal(ToolInstall.blocked({ harness: 'antigravity', installed: false, pin: pin('installing') }), null, 'an agent started while its tool installs waits for it');
  assert.equal(ToolInstall.blocked({ harness: 'generic', installed: true, pin: null }), null);
  const failed = { harness: 'antigravity', installed: false, pin: pin('failed', { reason: 'checksum_mismatch', error: RAW }) };
  assert.deepEqual(ToolInstall.blocked(failed), { hint: 'could not be installed',
    why: 'Antigravity could not be installed: its download was not the file Overseer expects. Try again from its row in Accounts.' });
  const shown = ToolInstall.shown(failed);
  assert.deepEqual(shown.pin, { tool: 'antigravity', name: 'Antigravity', version: '1.5.21', state: 'failed', reason: 'checksum_mismatch' }, 'a webview gets the typed state only');
  assert(!JSON.stringify(shown).includes('answered 404') && !JSON.stringify(shown).includes('example.invalid'), 'no error text and no download address reach a webview');
  assert.deepEqual(ToolInstall.shown({ harness: 'generic', installed: true }), { pin: null, unavailable: null });
}

async function launcher() {
  const pin = { tool: 'antigravity', name: 'Antigravity', version: '1.5.21', state: 'failed', reason: 'not_found', error: RAW, program: null, source: {} };
  const asked = [];
  const refused = Object.assign(new Error('Antigravity could not be installed. Try again from its row in Accounts.'),
    { code: 'tool_not_installed', data: { tool: 'antigravity', name: 'Antigravity', version: '1.5.21', state: 'failed', reason: 'not_found' } });
  const client = { request: async (method, params) => {
    asked.push([method, params]);
    if (method === 'harness.list') return [{ harness: 'claude', installed: true, version: '2.1.332 (Claude Code)', capabilities: {}, pin: { tool: 'claude', name: 'Claude Code', version: '2.1.332', state: 'installed' } },
      { harness: 'antigravity', installed: false, version: null, capabilities: {}, pin }];
    if (method === 'task.create') throw refused;
    if (method === 'permission.task_mode') return { mode: 'auto' };
    if (method === 'auto.mode.get') return { enabled: false };
    if (method === 'settings.get') return { settings: {} };
    return {};
  } };
  const model = { accounts: [], profileStatus: new Map(), state: { account_groups: [] }, refresh: async () => {} };
  const tasks = new TaskLauncher({ globalState: { get: () => undefined, update: async () => {} }, workspaceState: { get: () => undefined, update: async () => {} } }, client, model, () => {});
  tasks.repos = async () => []; tasks.refreshAccounts = async () => {}; tasks.defaults = () => ({});
  const data = await tasks.data();
  const tool = data.harnesses.find(h => h.harness === 'antigravity');
  assert.deepEqual(tool.unavailable, { hint: 'could not be installed', why: 'Antigravity could not be installed: its download is no longer there. Try again from its row in Accounts.' });
  assert(!JSON.stringify(data.harnesses).includes('answered 404'), 'the composer never gets the error text');
  assert.equal(data.harnesses.find(h => h.harness === 'claude').unavailable, null);

  assert.equal(ToolInstall.refusal(refused), 'Antigravity could not be installed: its download is no longer there. Try again from its row in Accounts.');
  assert.equal(ToolInstall.refusal(Object.assign(new Error('x'), { code: 'failed' })), null, 'another error is not reworded');
  assert.equal(ToolInstall.refusal(undefined), null);
}

async function tryAgain() {
  const asked = [];
  await ToolInstall.retry({ request: async (method, params) => { asked.push([method, params]); return { state: 'installing' }; } }, 'antigravity');
  assert.deepEqual(asked, [['harness.install', { harness: 'antigravity' }]], 'Try again asks the daemon once');
}

function noToast() {
  const module = source('harness-alerts.js');
  assert(!/require\(['"]vscode['"]\)|showErrorMessage|showWarningMessage|showInformationMessage|withProgress|showQuickPick/.test(module), 'the install words never open a VS Code notification');
  const host = source('extension.js');
  assert(!/HarnessAlerts/.test(host), 'the window no longer starts install alerts');
  const command = /registerCommand\('overseer\.retryToolInstall',[\s\S]*?\}\)\);/.exec(host);
  assert(command, 'Try again is a command of the window');
  assert(!/showErrorMessage|showWarningMessage|showInformationMessage|withProgress|guard\(/.test(command[0]), `Try again never raises a toast: ${command[0]}`);
  assert(source('accounts-view.js').includes("'overseer.retryToolInstall'"), 'the Accounts view may run Try again');
  assert.deepEqual(toasts, [], 'nothing in this test opened a notification');
}

(async () => {
  words();
  rowStates();
  accountsRow();
  pickerEntries();
  await launcher();
  await tryAgain();
  noToast();
  console.log('Tool installs: the row says Installing… or Could not be installed with Try again, a failed tool cannot be picked, and nothing is a toast PASS');
})().catch(error => { console.error(error); process.exit(1); });
