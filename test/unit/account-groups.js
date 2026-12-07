// Account groups on the Mac (AC-308 to AC-326): the Accounts tree is grouped (groups at the top,
// then, in the short tree, only the providers with accounts in the group and one "Add account"
// row, or, in the full tree, every provider with its add button; Add group last), with only
// Personal no group row is drawn, an off group or account dims with why, and the shared words
// (the "Use" label, the second group's question, the move confirm) read the same everywhere.
// A stub stands in for VS Code; no window, daemon or account is used.
const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
const vscode = {
  TreeItem, ThemeIcon, ThemeColor: class { constructor(id) { this.id = id; } },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
  EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} },
  MarkdownString: class { constructor(v) { this.value = v; } appendMarkdown(v) { this.value += v; } },
  Uri: { joinPath: (...p) => p.join('/'), from: x => x },
  workspace: { getConfiguration: () => ({ get: key => config[key.replace(/^overseer\./, '')] ?? config[key] }), onDidChangeConfiguration: () => ({ dispose() {} }) },
};
const config = {};
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { AccountsProvider, Model } = require('../../extension/src/views');
const { TaskLauncher } = require('../../extension/src/task-launcher');
Module._load = originalLoad;
const Words = require('../../extension/media/account-groups-text.js');

const groups = [
  { id: 'personal', name: 'Personal', enabled: true, accounts: ['system-codex', 'p-b', 'system-claude', 'local-ollama'], deletable: false },
  { id: 'g-work', name: 'Work', enabled: false, accounts: ['p-a'], deletable: false },
  { id: 'g-empty', name: 'Client A', enabled: true, accounts: [], deletable: true },
];
const accounts = [
  { id: 'system-codex', name: 'per…@home.example', provider: 'openai', kind: 'follows-app', harnesses: ['codex'] },
  { id: 'p-b', name: 'ChatGPT B', provider: 'openai', kind: 'fixed', harnesses: ['codex'] },
  { id: 'p-a', name: 'ChatGPT A', provider: 'openai', kind: 'fixed', harnesses: ['codex'] },
  { id: 'system-claude', name: 'sam…@work.example', provider: 'anthropic', kind: 'follows-app', harnesses: ['claude'] },
  { id: 'local-ollama', name: 'Local models', provider: 'local', kind: 'fixed', harnesses: ['opencode'] },
];
const providers = [{ id: 'openai', label: 'OpenAI / ChatGPT', available: true }, { id: 'anthropic', label: 'Anthropic / Claude', available: true }, { id: 'local', label: 'OpenCode (local models)', available: true }, { id: 'devin', label: 'Devin', available: false }];
const signedIn = { installed: true, logged_in: true, identity: { plan: 'pro' } };
const model = { state: { profiles: [], account_groups: groups }, accounts, providers, profileStatus: new Map(accounts.map(a => [a.id, signedIn])), profile: () => undefined, onDidChange() {} };
const tree = new AccountsProvider(model, undefined);

// The full tree (overseer.accountsTree = "full"): every provider under every group.
config.accountsTree = 'full';
const top = tree.getChildren();
assert.deepStrictEqual(top.map(n => n.item.label), ['Personal', 'Work', 'Client A', 'Add group'], 'groups at the top, Add group last');
assert.deepStrictEqual(top.slice(0, 3).map(n => n.item.checkboxState.state), [1, 0, 1], 'each group row is its switch');
assert.deepStrictEqual(top.slice(0, 3).map(n => n.item.description), ['', '', ''], 'no "on"/"off" words: the checkbox says it');
assert.deepStrictEqual(top.slice(0, 3).map(n => n.item.contextValue), ['group-personal', 'group', 'group-empty'], 'only an empty group other than Personal can be deleted');
for (const g of top.slice(0, 3)) {
  const rows = tree.getChildren(g);
  assert.deepStrictEqual(rows.map(n => n.item.label), ['ChatGPT', 'Claude', 'OpenCode'], `every provider is under ${g.item.label}, even with no accounts there`);
  assert.ok(rows.every(n => n.provider && n.inGroup.id === g.group.id), 'each provider row adds into its own group');
}
const under = (group, provider) => tree.getChildren(tree.getChildren(tree.getChildren().find(n => n.item.label === group)).find(n => n.item.label === provider)).map(n => n.item.label);
assert.deepStrictEqual(under('Personal', 'ChatGPT'), ['per…@home.example', 'ChatGPT B']);
assert.deepStrictEqual(under('Work', 'ChatGPT'), ['ChatGPT A'], 'an account sits only under its own group');
assert.deepStrictEqual(under('Client A', 'ChatGPT'), []);
assert.deepStrictEqual(under('Personal', 'OpenCode'), ['Local models']);
const empty = tree.getChildren(top[2])[0];
assert.equal(empty.item.description, 'no accounts');
assert.equal(empty.item.contextValue, 'provider', 'an empty provider row keeps its add button');
const work = tree.getChildren(tree.getChildren(top[1])[0])[0];
assert.match(work.item.description, /Work is off$/, 'an account whose group is off says so: its own checkbox can\'t');
assert.match(work.item.tooltip.value, /Work is off: it can't be used now/, 'the tooltip says why');
assert.equal(work.item.iconPath.id, 'circle-slash', 'and it dims');
assert.equal(work.item.id, 'profile:p-a', 'row ids stay unique across groups');
assert.ok(tree.getChildren(top[0]).every(p => p.item.id.startsWith('provider:personal:')));

// The short tree (the default, AC-310): only providers with accounts in the group, one Add account row.
delete config.accountsTree;
const shortTop = tree.getChildren();
const shortRows = g => tree.getChildren(shortTop.find(n => n.item.label === g)).map(n => n.item.label);
assert.deepStrictEqual(shortRows('Personal'), ['ChatGPT', 'Claude', 'OpenCode', 'Add account']);
assert.deepStrictEqual(shortRows('Work'), ['ChatGPT', 'Add account']);
assert.deepStrictEqual(shortRows('Client A'), ['Add account'], 'a group with no accounts has just its Add account row');
const addWork = tree.getChildren(shortTop[1]).find(n => n.addAccount);
assert.deepStrictEqual([addWork.item.command.command, addWork.item.command.arguments[0].inGroup.id], ['overseer.addProfile', 'g-work'], 'Add account adds into its group');
assert.ok(tree.getChildren(shortTop[0]).filter(n => n.provider).every(n => n.item.contextValue === 'provider-unavailable'), 'the short tree adds from its one row, not each provider');

// An account turned off on its own (AC-324) says "off", and its menu offers Turn On.
const offModel = { ...model, accounts: accounts.map(a => a.id === 'p-b' ? { ...a, enabled: false } : a) };
const offTree = new AccountsProvider(offModel, undefined);
const pb = offTree.getChildren(offTree.getChildren(offTree.getChildren()[0])[0]).find(n => n.account.id === 'p-b');
assert.equal(pb.item.description, '', 'its own checkbox says it is off');
assert.match(pb.item.contextValue, /-off$/);

// Only Personal: no group row, the tree reads as before groups, with Add group at the end.
const oneModel = { ...model, state: { profiles: [], account_groups: [groups[0]] } };
const one = new AccountsProvider(oneModel, undefined).getChildren();
assert.deepStrictEqual(one.map(n => n.item.label), ['ChatGPT', 'Claude', 'OpenCode', 'Add account', 'Add group']);

// The side bar's rows for the one tree component: a checkbox on every group and every account
// (its own switch), the native tree's menu on each account, inline actions, and drag and drop.
config.accountsTree = 'full';
const rows = tree.rows();
const walk = (list, f) => list.forEach(r => { f(r); walk(r.children || [], f); });
const all = []; walk(rows, r => all.push(r));
assert.ok(all.filter(r => r.kind === 'group').every(r => r.check && typeof r.check.checked === 'boolean'), 'every group row has its checkbox');
assert.ok(all.filter(r => r.kind === 'account').every(r => r.check && typeof r.check.checked === 'boolean'), 'every account row has its own checkbox');
assert.deepStrictEqual(all.filter(r => r.kind === 'group').map(r => r.check.checked), [true, false, true]);
const pbRow = all.find(r => r.id === 'profile:p-b');
assert.ok(pbRow.menu.some(m => m.id === 'overseer.moveAccountToGroup') && pbRow.menu.some(m => m.id === 'overseer.turnAccountOff') && pbRow.drag, pbRow);
assert.ok(all.find(r => r.id === 'profile:p-a').dim, 'an account in a group that is off dims');
assert.equal(tree.nodeOf('profile:p-b').account.id, 'p-b', 'a row\'s actions run with its node');
assert.ok(all.filter(r => r.kind === 'group').every(r => r.description === ''), 'no on/off words');
delete config.accountsTree;

// The limit card's select is drawn from the same shared tree as this view:
// the same rows in the same order, in both tree styles, so the two can't drift.
const flat = rows => rows.flatMap(r => [r.label, ...flat(r.children || [])]);
const drawn = (t, nodes) => nodes.flatMap(n => [n.item.label, ...drawn(t, t.getChildren(n))]);
for (const style of ['short', 'full']) {
  config.accountsTree = style;
  assert.deepStrictEqual(drawn(tree, tree.getChildren()), flat(Words.tree({ groups, accounts, providers, style, adds: true })), `the ${style} tree's rows`);
}
delete config.accountsTree;

// New Task: an account in an off group is not choosable, and says why (AC-313).
const launcher = new TaskLauncher({}, { request() { throw Error('no probe'); } }, model, () => {});
const picked = new Map(launcher.accounts().map(a => [a.id, a]));
assert.equal(picked.get('p-a').unusable, 'Work is off');
assert.equal(picked.get('p-b').unusable, undefined);

// The shared words.
assert.equal(Words.statusLine(groups.slice(0, 2)), 'Personal · Work off');
assert.equal(Words.statusItem(groups[0], true).text, '$(organization) Personal');
assert.equal(Words.statusItem(groups[1], false).text, '· Work off');
assert.equal(Words.taskLabel({ started_on: { label: 'Work · ChatGPT A' } }), 'Work · ChatGPT A');
assert.equal(Words.taskLabel({ started_on: { label: 'Work · ChatGPT A' }, account: { label: 'Personal · ChatGPT B' } }), 'Personal · ChatGPT B', 'the label follows a switch');
assert.equal(Words.nameProblem('work', groups), 'There is already a group called work');
assert.equal(Words.nameProblem('Office', groups), undefined);
assert.match(Words.notDeletable(groups[1]), /still has 1 account; move it/);
// The group word only once there is more than Personal.
assert.equal(Words.prefixed([groups[0]], 'Personal', 'ChatGPT B'), 'ChatGPT B');
assert.equal(Words.prefixed(groups, 'Work', 'ChatGPT A'), 'Work · ChatGPT A');
// The "Use" label (AC-326): short, never several names.
const use = (checked, singles = {}) => groups.map(g => ({ ...g, enabled: g.id !== 'g-work' || checked.includes('force-on') || g.enabled, overseer_use: checked.includes(g.id), overseer_use_accounts: singles[g.id] || [] }));
const on2 = groups.map(g => ({ ...g, enabled: true }));
const label = (checked, singles = {}) => Words.useLabel(on2.map(g => ({ ...g, overseer_use: checked.includes(g.id), overseer_use_accounts: singles[g.id] || [] })), accounts);
assert.equal(label(['personal', 'g-work', 'g-empty']), 'Any account');
assert.equal(label(['g-work']), 'Work');
assert.equal(label(['g-work', 'g-empty']), '2 groups');
assert.equal(label([], { 'g-work': ['p-a'] }), 'ChatGPT A');
assert.equal(label([], { personal: ['p-b'], 'g-work': ['p-a'] }), '2 accounts');
assert.equal(label([]), 'No account');
assert.equal(Words.useLabel(use(['personal', 'g-empty']), accounts), 'Any account', 'a group that is off is not counted against "Any account"');
// The "Use" menu (AC-326 bug): an account the group's listing says is off is an unchecked, dimmed
// box with no word, even while the account list (read separately, later) still says it is usable.
{
  const work = { id: 'g-work', name: 'Work', enabled: true, overseer_use: true, accounts: ['w1', 'w2'], accounts_off: ['w2'], overseer_use_accounts: [] };
  const fresh = [{ id: 'w1', name: 'Claude W1', usable: true }, { id: 'w2', name: 'Claude W2', usable: true }];
  const rows = Words.useMenuRows([work], fresh);
  const w2 = rows.find(r => r.account === 'w2'), w1 = rows.find(r => r.account === 'w1');
  assert.deepEqual([w2.checked, w2.disabled, w2.hint, w2.why], [false, true, undefined, 'Claude W2 is turned off'], 'off in the group listing: unchecked even when the account list is behind');
  assert.equal(w1.checked, true, 'an account that is on in a checked group is checked');
  const viaAccount = Words.useMenuRows([{ ...work, accounts_off: [] }], [fresh[0], { ...fresh[1], usable: false, unusable: 'Off' }]).find(r => r.account === 'w2');
  assert.deepEqual([viaAccount.checked, viaAccount.hint], [false, undefined], 'off in the account list alone: still an unchecked box with no word');
  const other = Words.useMenuRows([{ ...work, accounts_off: [] }], [fresh[0], { ...fresh[1], usable: false, unusable: 'Not signed in' }]).find(r => r.account === 'w2');
  assert.deepEqual([other.checked, other.hint, other.disabled], [true, 'Not signed in', true], 'another reason is said beside it');
  // Each account drawn as the Accounts list draws it: label, plan chip, email; signed out says so
  // where the email goes, and an account whose program is missing says that instead.
  const tails = Words.useMenuRows([{ ...work, accounts: ['w1', 'w2', 'w3'], accounts_off: [] }], [
    { ...fresh[0], account: { plan: 'Max', email: 'ana…@example.invalid' }, signedIn: true, signedInKnown: true, installed: true },
    { ...fresh[1], account: {}, signedIn: false, signedInKnown: true, installed: true },
    { id: 'w3', name: 'OpenCode', usable: true, account: {}, signedIn: false, signedInKnown: true, installed: false }]).filter(r => r.account);
  assert.deepEqual(tails.map(r => [r.label, r.tail, r.hint]), [['Claude W1', { plan: 'Max', email: 'ana…@example.invalid' }, undefined], ['Claude W2', { plan: '', email: 'Not signed in' }, undefined], ['OpenCode', { plan: '', email: '' }, 'not installed']]);
  assert.equal(other.tail.email, '', 'a reason said beside it is not said twice');
  const unread = Words.useMenuRows([work], [{ ...fresh[0], account: {}, signedIn: false, signedInKnown: false, installed: false }]).find(r => r.account === 'w1');
  assert.deepEqual([unread.tail.email, unread.hint], ['', undefined], 'a sign-in not read yet says nothing');
  const offGroup = Words.useMenuRows([{ ...work, enabled: false }], fresh);
  assert.deepEqual(offGroup.map(r => [r.id, r.checked, r.hint]), [['composer-use-g-work', false, 'off']], 'a group that is off lists no accounts');
}
// A signed-out account reads "Not signed in" wherever accounts are listed, in the Accounts list's
// words from this one module: the limit card's rows here, the switcher's reason in run-feed.js.
{
  assert.equal(Words.NOT_SIGNED_IN, 'Not signed in');
  const card = Words.limitChoices({ next: null, groups: [{ id: 'personal', name: 'Personal', enabled: true }], accounts: [
    { id: 'p-x', name: 'Claude X', provider: 'anthropic', group_id: 'personal', enabled: true, installed: true, signed_in: false },
    { id: 'p-y', name: 'Claude Y', provider: 'anthropic', group_id: 'personal', enabled: true, installed: true, signed_in: true }] });
  const flat = rows => rows.flatMap(r => [r, ...flat(r.children || [])]);
  const out = flat(card.rows).find(r => r.id === 'profile:p-x');
  assert.equal(out.description, Words.NOT_SIGNED_IN, 'the limit card says a signed-out account is "Not signed in"');
  assert.doesNotMatch(JSON.stringify(card.rows), /signed out/, 'never "signed out"');
}
// The second group's question, in the owner's words, and the move confirm.
assert.equal(Words.newTasksQuestion().text, 'Should your tasks use all available groups?');
assert.match(Words.moveConfirm(groups[1], groups[0], 'ChatGPT A').text, /ChatGPT A is in Work, which is off\. Moving it to Personal/);
assert.equal(Words.moveConfirm(groups[0], groups[2], 'ChatGPT B'), undefined, 'no confirm out of a group that is on');
// Hide Account: this computer's sign-in can't be removed, so its menu hides it; an added account
// keeps Remove. A hidden account leaves the tree and every list, one "Show hidden accounts (N)"
// row ends the tree, and lookups still name it (an agent running on it keeps its name).
{
  const menuOf = id => { const found = []; walk(tree.rows(), r => { if (r.id === id) found.push(r); }); return found[0].menu || []; };
  const system = menuOf('profile:system-claude');
  assert.ok(system.some(m => m.id === 'overseer.hideAccount' && m.label === 'Hide Account'), JSON.stringify(system));
  assert.ok(!system.some(m => m.id === 'overseer.removeAccount' || m.id === 'overseer.signOut'), 'never removed or signed out');
  const added = menuOf('profile:p-b');
  assert.ok(added.some(m => m.id === 'overseer.removeAccount') && !added.some(m => m.id === 'overseer.hideAccount'));
  assert.ok(!tree.getChildren().some(n => n.showHidden), 'no row while nothing is hidden');
  const claude = accounts.find(a => a.id === 'system-claude');
  const hiddenModel = { ...model, accounts: accounts.filter(a => a !== claude), hiddenAccounts: [claude] };
  const hiddenTree = new AccountsProvider(hiddenModel, undefined);
  const hiddenTop = hiddenTree.getChildren();
  const last = hiddenTop[hiddenTop.length - 1];
  assert.deepStrictEqual([last.item.label, last.item.command.command, last.item.iconPath.id], ['Show hidden accounts (1)', 'overseer.showHiddenAccounts', 'eye']);
  assert.match(last.item.tooltip, /Hidden: sam…@work\.example\. Overseer doesn't use them until you show them again\./);
  const labels = []; const all = n => n.forEach(x => { labels.push(x.item.label); all(hiddenTree.getChildren(x)); });
  all(hiddenTop);
  assert.ok(!labels.includes('sam…@work.example'), 'the hidden account is not in the tree');
  const showRow = hiddenTree.rows().find(r => r.kind === 'show-hidden');
  assert.deepStrictEqual([showRow.label, showRow.command, showRow.icon], ['Show hidden accounts (1)', 'overseer.showHiddenAccounts', 'eye']);
  const state = new Model({ request: async () => ({}) });
  const snapshot = { tasks: [], runs: [], workspaces: [], profiles: [{ id: 'system-claude', name: 'Claude' }, { id: 'p-b', name: 'ChatGPT B' }], hidden_accounts: ['system-claude'] };
  state.all = snapshot; state.state = state.visible(snapshot);
  assert.deepStrictEqual(state.state.profiles.map(p => p.id), ['p-b'], 'lists and pickers leave it out');
  assert.equal(state.profile('system-claude')?.name, 'Claude', 'a lookup still names it');
  const shown = { ...snapshot, hidden_accounts: [] };
  assert.equal(state.visible(shown), shown, 'nothing hidden: the snapshot as it is');
}
console.log('Account groups: short and full trees, one group, off accounts, hidden accounts, the Use label, the question and the move confirm PASS');
