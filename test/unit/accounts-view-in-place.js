// The Accounts side bar updates in place (extension/media/accounts-view.js, account-tree.js): a new
// set of rows keeps each row's element by id, so hover, focus and an open row's buttons survive a
// usage reading, a sign-in and every other account's status. A sign-in shows on its own row at
// once ("Signing in…"), and the row shows the account as soon as its own status says so.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main id="accounts"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  const posted = [];
  window.acquireVsCodeApi = () => ({ postMessage: m => posted.push(JSON.parse(JSON.stringify(m))), getState: () => ({}), setState: () => {} });
  for (const name of ['ui.js', 'logos.js', 'account-groups-text.js', 'account-tree.js', 'accounts-view.js']) window.eval(media(name));
  const doc = window.document;
  assert.deepEqual(posted.pop(), { type: 'ready' });

  class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
  class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
  const vscode = { TreeItem, ThemeIcon, ThemeColor: class { constructor(id) { this.id = id; } }, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
    EventEmitter: class { constructor() { this.fired = 0; this.event = () => ({ dispose() {} }); } fire() { this.fired++; } }, MarkdownString: class { constructor(v) { this.value = v; } appendMarkdown(v) { this.value += v; } },
    Uri: { joinPath: (...p) => p.join('/') }, workspace: { getConfiguration: () => ({ get: () => undefined }), onDidChangeConfiguration: () => ({ dispose() {} }) } };
  const load = Module._load; Module._load = function (name, ...a) { return name === 'vscode' ? vscode : load.call(this, name, ...a); };
  const { AccountsProvider } = require('../../extension/src/views');
  Module._load = load;

  const groups = [{ id: 'personal', name: 'Personal', enabled: true, accounts: ['p-a', 'p-b'] }, { id: 'work', name: 'Work', enabled: true, accounts: ['w-c'] }];
  const accounts = [
    { id: 'p-a', name: 'Claude A', provider: 'anthropic', kind: 'fixed', harnesses: ['claude'], account: { plan: 'Max', email: 'sam@home.example' } },
    { id: 'p-b', name: 'Claude B', provider: 'anthropic', kind: 'fixed', harnesses: ['claude'] },
    { id: 'w-c', name: 'ChatGPT C', provider: 'openai', kind: 'fixed', harnesses: ['codex'], account: { plan: 'Team', email: 'samuel@work.example' } }];
  const later = Date.now() + 3600000;
  const model = { state: { profiles: [], account_groups: groups }, accounts,
    providers: [{ id: 'anthropic', label: 'Anthropic / Claude', available: true }, { id: 'openai', label: 'OpenAI / ChatGPT', available: true }],
    profileStatus: new Map([['p-a', { installed: true, logged_in: true }], ['p-b', { installed: true, logged_in: false }], ['w-c', { installed: true, logged_in: true }]]),
    accountUsage: new Map([['p-a', { reported: true, source: 'Claude rate_limit_event', windows: [{ label: '5 hours', used: 0.02, resets_at_ms: later }] }]]),
    signingIn: new Set(), profile: () => undefined, onDidChange() {} };
  const provider = new AccountsProvider(model, undefined);
  const push = () => window.dispatchEvent(new window.MessageEvent('message', { data: { type: 'rows', rows: provider.rows() } }));
  const row = id => doc.querySelector(`#accounts .atree-row[data-row="profile:${id}"]`);
  const chips = id => [...row(id).querySelectorAll('.usage-chips > *')].map(c => c.textContent);
  const email = id => row(id).querySelector('.account-email')?.textContent;

  push();
  const tree = doc.querySelector('#accounts .atree');
  const before = { a: row('p-a'), b: row('p-b'), c: row('w-c'), group: doc.querySelector('.atree-row[data-row="group:work"]') };
  assert.deepEqual(chips('p-a'), ['5 hours 2%']);
  assert.equal(email('p-b'), 'Not signed in');
  before.c.focus();
  before.b.dataset.hovered = '1';

  // A usage reading: only that row's numbers change; every row is the element it was.
  model.accountUsage.set('p-a', { reported: true, source: 'Claude rate_limit_event', windows: [{ label: '5 hours', used: 0.37, resets_at_ms: later + 60000 }] });
  push();
  assert.deepEqual(chips('p-a'), ['5 hours 37%']);
  assert.equal(doc.querySelector('#accounts .atree'), tree, 'the tree is not rebuilt');
  assert.equal(row('p-a'), before.a, 'the row whose usage changed keeps its element');
  assert.equal(row('p-b'), before.b);
  assert.equal(row('w-c'), before.c);
  assert.equal(doc.querySelector('.atree-row[data-row="group:work"]'), before.group);
  assert.equal(doc.activeElement, before.c, 'focus stays where it was');
  assert.equal(row('p-b').dataset.hovered, '1', 'what was on the row stays on it');
  const untouched = before.c.firstChild;
  model.accountUsage.set('p-a', { reported: true, source: 'Claude rate_limit_event', windows: [{ label: '5 hours', used: 0.5, resets_at_ms: later }] });
  push();
  assert.equal(before.c.firstChild, untouched, 'a row that did not change is not redrawn at all');

  // Sign In on a row: it says so at once.
  const signIn = row('p-b').querySelector('.atree-action[data-action="overseer.signIn"]');
  assert.ok(signIn, 'a signed-out account offers Sign In on its row');
  signIn.click();
  assert.deepEqual(posted.pop(), { type: 'run', command: 'overseer.signIn', id: 'profile:p-b' });
  model.signingIn.add('p-b');
  assert.equal(provider.refresh(), true, 'the sign-in changes what the row says');
  push();
  assert.equal(row('p-b'), before.b);
  assert.equal(row('p-b').querySelector('.atree-desc').textContent, 'Signing in…');
  assert.equal(email('p-b'), undefined, 'not "Not signed in" beside it');

  // Its own status arrives (the others' are still being read): the row shows the account.
  model.profileStatus.set('p-b', { installed: true, logged_in: true, identity: { plan: 'pro', account_fingerprint: '1a2b3c4d5e6f' } });
  assert.equal(provider.refresh(), true);
  push();
  assert.equal(row('p-b'), before.b, 'a status update keeps the row\'s element');
  assert.equal(row('p-b').querySelector('.atree-desc'), null, 'no "Signing in…" once it is signed in');
  assert.equal(row('p-b').querySelector('.plan-tag').textContent, 'Pro');
  assert.equal(email('p-b'), '1a2b3c4d');
  assert.ok(!row('p-b').querySelector('.atree-action[data-action="overseer.signIn"]'), 'Sign In leaves the row');
  assert.equal(row('p-a'), before.a);
  assert.equal(doc.activeElement, before.c);
  model.signingIn.delete('p-b');
  assert.equal(provider.refresh(), false, 'nothing a row shows changed: no redraw is asked for');

  // A removed account leaves; the others stay the elements they were, in order.
  model.accounts = accounts.filter(a => a.id !== 'p-a'); groups[0].accounts = ['p-b'];
  push();
  assert.equal(row('p-a'), null);
  assert.equal(row('p-b'), before.b);
  assert.deepEqual([...doc.querySelectorAll('#accounts .atree-account .atree-label')].map(x => x.textContent), ['Claude B', 'ChatGPT C']);
  console.log('Accounts view: rows update in place by id; usage, sign-in and status keep hover and focus PASS');
} finally {
  dom.window.close();
}
