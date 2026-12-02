// AC-235: you can always see which account an agent uses. The side bar's agent row, its tooltip and
// its accessible name carry the daemon's account label (provider and plan, the shortened email,
// the account's name); a harness's existing sign-in on this computer is named by its own account,
// its own label (its account's email by default, renamed like any account), with
// "This computer's sign-in" as its tooltip (never a hard-coded "Mac's default login"); and no surface
// says only "Your login" (a check over the words of the extension, the TUI and the phone app).
// Run: node test/unit/account-shown.js
const fs = require('fs');
const path = require('path');
const Module = require('module');
const assert = require('assert');
const root = path.resolve(__dirname, '../..');

class TreeItem { constructor(label, state) { this.label = label; this.collapsibleState = state; } }
class MarkdownString { constructor(value) { this.value = value; } appendMarkdown(t) { this.value += t; } }
class EventEmitter { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }
const vscode = { TreeItem, MarkdownString, EventEmitter, ThemeIcon: class {}, ThemeColor: class {}, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  Uri: { from: x => x, joinPath: (b, ...m) => ({ path: [b.path, ...m].join('/') }) }, workspace: { getConfiguration: () => ({ get: (k, d) => d }) } };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : load.call(this, request, ...rest); };
const views = require(path.join(root, 'extension/src/views.js'));
Module._load = load;

const mac = { id: 'system-claude', name: 'sam…@work.example', harness: 'claude', is_system: true,
  account: { provider: 'Claude', plan: 'Max', email: 'sam…@work.example', default: true, name: 'sam…@work.example', label: 'Claude Max · sam…@work.example', short: 'Claude Max · sam…@work.example', tip: "This computer's sign-in" } };
const work = { id: 'p-1', name: 'Work ChatGPT', harness: 'codex', is_system: false,
  account: { provider: 'ChatGPT', plan: 'Team', email: 'wor…@acme.example', default: false, name: 'Work ChatGPT', label: 'ChatGPT Team · wor…@acme.example · Work ChatGPT', short: 'ChatGPT Team · wor…@acme.example' } };

// The names and labels.
assert.strictEqual(views.accountName(mac), 'sam…@work.example', "this computer's sign-in by its label, its email by default");
assert.strictEqual(views.accountName({ ...mac, name: 'Personal', account: { ...mac.account, name: 'Personal' } }), 'Personal', 'renamed: its label, not its email');
assert.strictEqual(views.accountTip(mac), "This computer's sign-in");
assert.strictEqual(views.accountTip(work), '');
assert.strictEqual(views.accountName({ is_system: true, name: 'ChatGPT' }), 'ChatGPT', 'not read yet: its first label, the provider\'s name, never "Your login"');
assert.strictEqual(views.accountLabel(mac), mac.account.label);
assert.strictEqual(views.accountShort(work), work.account.short);

// The side bar's rows for an agent on each account.
const now = Date.now();
const state = {
  tasks: [{ id: 't1', title: 'Fix login', repo_root: '/r/app', workspace_id: 'w1' }, { id: 't2', title: 'Write docs', repo_root: '/r/app', workspace_id: 'w2' }],
  runs: [{ id: 'r1', task_id: 't1', harness: 'claude', profile_id: 'system-claude', status: 'running', created_ms: now, workspace_id: 'w1', title: 'Fix login' },
    { id: 'r2', task_id: 't2', harness: 'codex', profile_id: 'p-1', status: 'completed', created_ms: now - 60000, ended_ms: now - 30000, workspace_id: 'w2', title: 'Write docs' }],
  workspaces: [{ id: 'w1', kind: 'worktree', branch: 'overseer/fix-login' }, { id: 'w2', kind: 'worktree', branch: 'overseer/docs' }],
  profiles: [mac, work], turns: {},
};
const model = new views.Model({ request: async () => state });
model.state = model.all = state;
// Added accounts remain manageable even before the corresponding CLI is installed.
model.accounts = [
  { id: work.id, name: work.name, provider: 'openai', kind: 'fixed', harnesses: ['codex'] },
  { id: mac.id, name: views.accountName(mac), provider: 'anthropic', kind: 'follows-app', harnesses: ['claude'] },
];
model.providers = [
  { id: 'openai', label: 'OpenAI', available: false, why: 'Install Codex' },
  { id: 'anthropic', label: 'Anthropic', available: false, why: 'Install Claude Code' },
  { id: 'local', label: 'Local', available: true },
  { id: 'no-account', label: 'Unavailable empty provider', available: false },
];
model.profileStatus.set(work.id, { installed: false, logged_in: false });
const accountTree = new views.AccountsProvider(model);
// A whole-tree refresh drops every row's handle until VS Code fetches the rows again, so a
// Remove Account… picked in that moment would reach its command with no account. Agent events
// change the model constantly; the Accounts view redraws only when a row would change.
let redraws = 0; accountTree.emitter.fire = () => { redraws++; };
assert.strictEqual(accountTree.refresh(), true, 'the first refresh draws the tree');
assert.strictEqual(accountTree.refresh(), false, 'an unchanged model does not redraw it');
model.profileStatus.set(work.id, { installed: true, logged_in: false });
assert.strictEqual(accountTree.refresh(), true, 'a changed row redraws it');
model.profileStatus.set(work.id, { installed: false, logged_in: false });
assert.strictEqual(accountTree.refresh(), true);
assert.strictEqual(redraws, 3);
// With only Personal (or groups not loaded yet) the providers are the tree's top level, as before
// groups (no group word while only Personal exists); the short tree lists the
// providers that have accounts, then one Add account row and Add group (AC-310).
const top = () => accountTree.getChildren();
const providers = top().filter(node => node.provider);
assert.deepStrictEqual(top().map(node => node.item.id), ['provider:openai', 'provider:anthropic', 'account-add:personal', 'group-add']);
const unavailable = providers.find(node => node.provider.id === 'openai');
assert.strictEqual(unavailable.item.description, 'unavailable');
const unavailableAccounts = accountTree.getChildren(unavailable);
assert.strictEqual(unavailableAccounts[0].item.label, work.name);
assert.strictEqual(unavailableAccounts[0].item.description, 'not installed');
assert.strictEqual(unavailableAccounts[0].item.contextValue, 'profile-isolated-signedout-on');
assert.strictEqual(accountTree.getChildren(providers.find(node => node.provider.id === 'anthropic'))[0].profile.id, mac.id);
model.accounts = model.accounts.filter(account => account.id !== work.id);
assert(!top().some(node => node.provider?.id === 'openai'), 'an unavailable provider disappears after its last account is removed');
assert(top().some(node => node.addAccount), 'adding stays one click away: the Add account row');
delete model.accounts; delete model.providers; model.profileStatus.delete(work.id);
const bar = new views.AgentsProvider(model, undefined, undefined, {});
const rows = [];
const walk = (node, depth) => { for (const n of bar.getChildren(node)) { rows.push(n); if (depth < 4) walk(n, depth + 1); } };
walk(undefined, 0);
const agentRow = id => rows.find(n => n.run && n.run.id === id && n.task);
for (const [id, p] of [['r1', mac], ['r2', work]]) {
  const row = agentRow(id);
  assert.ok(row, `the side bar lists ${id}`);
  assert.ok(row.item.description.includes(`${p.account.plan} · ${p.account.email}`), `row description names the account: ${row.item.description}`);
  assert.ok(row.item.tooltip.value.includes(p.account.label), `tooltip names the account: ${row.item.tooltip.value}`);
  assert.ok(row.item.accessibilityInformation.label.includes(p.account.label), 'the accessible name says the account');
}

// No surface says only "Your login": the words of the extension, the TUI and the phone app.
const hits = [];
const scan = dir => {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) { if (!['node_modules', 'vendor', '__tests__', 'branch-diff'].includes(e.name)) scan(rel); continue; }
    if (!/\.(js|ts|tsx|rs|json)$/.test(e.name)) continue;
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const [i, line] of text.split('\n').entries()) if (/\bYour login\b/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
  }
};
for (const dir of ['extension/src', 'extension/media', 'tui/src', 'phone/src', 'phone/app', 'phone/model/src']) scan(dir);
for (const h of hits) console.log('FAIL', h);
assert.strictEqual(hits.length, 0, `${hits.length} place(s) still say "Your login"`);
console.log('every agent names its account; nothing says only "Your login"');
