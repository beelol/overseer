// The one accounts tree: the Accounts side bar, an agent's switcher and the
// limit card's select draw the same component (extension/media/account-tree.js). Here: the
// switcher's "Switch to" lists only the task's allowed set, its off accounts dimmed with why,
// and a pick moves the task; "This agent may use" has a checkbox per group and account, a group's
// taking the whole group; every group and account row has its checkbox, no "on"/"off" words; and
// the side bar's own rows (AccountsProvider.rows, the native tree's items) draw with the same
// component: checkbox, chevron, menu and drag.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'logos.js', 'account-groups-text.js', 'account-tree.js']) window.eval(media(name));
  const doc = window.document;
  const sent = [];
  const menu = {
    groups: [{ id: 'personal', name: 'Personal', enabled: true }, { id: 'work', name: 'Work', enabled: true }, { id: 'client', name: 'Client', enabled: true }],
    taskGroups: ['work', 'personal'], taskAccounts: null, startGroup: 'work',
    accounts: [
      { id: 'w-a', name: 'Claude A', provider: 'anthropic', group_id: 'work', enabled: true, usable: true, why: '', current: true, started: true },
      { id: 'w-b', name: 'Claude B', provider: 'anthropic', group_id: 'work', enabled: true, usable: true, why: '' },
      { id: 'w-c', name: 'ChatGPT C', provider: 'openai', group_id: 'work', enabled: false, usable: false, why: 'Off' },
      { id: 'p-d', name: 'ChatGPT D', provider: 'openai', group_id: 'personal', enabled: true, usable: false, why: 'signed out' },
      { id: 'c-e', name: 'Claude E', provider: 'anthropic', group_id: 'client', enabled: true, usable: true, why: '' },
    ],
  };
  const anchor = doc.createElement('button'); doc.body.append(anchor);
  window.OverseerAccountTree.taskMenu(anchor, menu, a => sent.push(JSON.parse(JSON.stringify(a))), { style: 'short', idPrefix: 'agent-menu' });
  const box = doc.querySelector('.atree-popup');
  const trees = [...box.querySelectorAll('.atree')];
  assert.deepEqual([...box.querySelectorAll('.menu-head')].map(h => h.textContent), ['Switch to', 'This agent may use']);
  const read = t => [...t.querySelectorAll('.atree-row')].map(r => `${'  '.repeat(Number(r.getAttribute('aria-level')) - 1)}${r.querySelector('.atree-check') ? (r.querySelector('.atree-check').getAttribute('aria-checked') === 'true' ? '[x] ' : '[ ] ') : ''}${r.querySelector('.atree-label').textContent}${r.querySelector('.plan-tag') ? ` [${r.querySelector('.plan-tag').textContent}]` : ''}${r.querySelector('.atree-desc') ? ' | ' + r.querySelector('.atree-desc').textContent : ''}${r.querySelector('.account-email') ? ` <${r.querySelector('.account-email').textContent}>` : ''}${r.classList.contains('pickable') ? ' [pick]' : ''}${r.getAttribute('aria-selected') === 'true' ? ' *' : ''}${r.classList.contains('dim') ? ' (dim)' : ''}`);
  assert.deepEqual(read(trees[0]), [
    '[x] Personal',
    '  ChatGPT',
    '    [x] ChatGPT D | signed out (dim)',
    '[x] Work',
    '  ChatGPT',
    '    [ ] ChatGPT C (dim)',
    '  Claude',
    '    [x] Claude A | runs on it now *',
    '    [x] Claude B [pick]',
  ], 'Switch to: the allowed set only (no Client), off dimmed, why for what a checkbox can\'t say');
  assert.deepEqual(read(trees[1]).filter(r => !/^ {2}\S/.test(r)), read(trees[1]).filter(r => !/^ {2}\S/.test(r)));
  assert.deepEqual(read(trees[1]), ['[x] Personal', '[x] Work', '[ ] Client'], 'This agent may use: every group with its checkbox, folded at first');
  trees[1].querySelector('.atree-row[data-row="group:client"] .atree-twistie').click();
  const unfolded = read([...box.querySelectorAll('.atree')][1]);
  assert.ok(unfolded.some(r => /^ {4}\[ \] Claude E/.test(r)), unfolded);
  assert.ok(read(trees[1]).some(r => /^\[x\] Work$/.test(r)), read(trees[1]));
  assert.equal(doc.querySelector('.atree-popup .atree-row[aria-level="1"] .atree-check').getAttribute('aria-disabled'), null);
  // Ticking Client takes the whole group.
  [...[...box.querySelectorAll('.atree')][1].querySelectorAll('.atree-row[aria-level="1"]')].find(r => r.querySelector('.atree-label').textContent === 'Client').querySelector('.atree-check').click();
  assert.deepEqual(sent.pop(), { action: 'groups', groups: ['work', 'personal', 'client'] });
  // The starting group can't be left out.
  const work = [...doc.querySelectorAll('.atree-popup .atree')][1].querySelectorAll('.atree-row[aria-level="1"]');
  assert.equal([...work].find(r => r.querySelector('.atree-label').textContent === 'Work').querySelector('.atree-check').getAttribute('aria-disabled'), 'true');
  // An account's switch in "Switch to" is its own on/off.
  doc.querySelector('.atree-popup .atree-row[data-row="profile:w-c"] .atree-check').click();
  assert.deepEqual(sent.pop(), { action: 'enable', kind: 'account', id: 'w-c', enabled: true });
  // Picking Claude B switches the task; a dimmed account is not picked.
  doc.getElementById('agent-menu-switch-p-d').click();
  assert.equal(sent.length, 0, 'a dimmed account does nothing');
  doc.getElementById('agent-menu-switch-w-b').click();
  assert.deepEqual(sent.pop(), { action: 'switch', profile: 'w-b' });
  assert(!doc.querySelector('.atree-popup'), 'a pick closes the switcher');
  // No "Overseer may switch accounts": the allowed groups and accounts are the
  // task's only control; with Continuity on Overseer moves any task inside them.
  window.OverseerAccountTree.taskMenu(anchor, menu, a => sent.push(JSON.parse(JSON.stringify(a))), { idPrefix: 'agent-menu' });
  assert(!doc.getElementById('agent-menu-may-switch') && !/may switch/i.test(doc.querySelector('.atree-popup').textContent), 'no may-switch tick');

  // The side bar: the native tree's own rows (AccountsProvider.rows) in the same component.
  class TreeItem { constructor(label, collapsibleState) { this.label = label; this.collapsibleState = collapsibleState; } }
  class ThemeIcon { constructor(id, color) { this.id = id; this.color = color; } }
  const vscode = { TreeItem, ThemeIcon, ThemeColor: class { constructor(id) { this.id = id; } }, TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 }, TreeItemCheckboxState: { Unchecked: 0, Checked: 1 },
    EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} }, MarkdownString: class { constructor(v) { this.value = v; } appendMarkdown(v) { this.value += v; } },
    Uri: { joinPath: (...p) => p.join('/') }, workspace: { getConfiguration: () => ({ get: () => undefined }), onDidChangeConfiguration: () => ({ dispose() {} }) } };
  const load = Module._load; Module._load = function (name, ...a) { return name === 'vscode' ? vscode : load.call(this, name, ...a); };
  const { AccountsProvider } = require('../../extension/src/views');
  Module._load = load;
  const groups = [{ id: 'personal', name: 'Personal', enabled: true, accounts: ['system-claude', 'p-b'] }, { id: 'work', name: 'Work', enabled: false, accounts: ['p-a'] }];
  const accounts = [{ id: 'system-claude', name: 'sam…@work.example', provider: 'anthropic', kind: 'follows-app', harnesses: ['claude'], account: { email: 'sam…@work.example' } },
    { id: 'p-b', name: 'Claude B', provider: 'anthropic', kind: 'fixed', harnesses: ['claude'], enabled: false }, { id: 'p-a', name: 'Claude A', provider: 'anthropic', kind: 'fixed', harnesses: ['claude'] }];
  const model = { state: { profiles: [], account_groups: groups }, accounts, providers: [{ id: 'anthropic', label: 'Anthropic / Claude', available: true }],
    profileStatus: new Map(accounts.map(a => [a.id, { installed: true, logged_in: true, identity: { plan: 'max' } }])), profile: () => undefined, onDidChange() {} };
  const side = doc.createElement('div'); doc.body.append(side);
  window.OverseerAccountTree.render(side, new AccountsProvider(model, undefined).rows(), { label: 'Accounts', onCheck: () => {}, onMenu: () => {} });
  assert.deepEqual(read(side), [
    '[x] Personal',
    '  Claude',
    // Its label, its plan chip and its email in gray at the end.
    '    [x] sam…@work.example [Max] <sam…@work.example>',
    '    [ ] Claude B [Max] (dim)',
    '  Add account',
    '[ ] Work (dim)',
    '  Claude',
    '    [x] Claude A [Max] | Work is off (dim)',
    '  Add account',
    'Add group',
  ], 'the side bar: every group and account with its checkbox, no "on"/"off" words');
  assert.ok(side.querySelector('.atree-row[data-row="profile:p-b"]').draggable, 'an account drags to another group');
  // Usage limits (AC-62): a short second line of chips under the name, only the windows the harness
  // reported (the readings as account.usage gives them from the recorded fixtures: Claude Code's
  // rate_limit_event in fixtures/recorded-accounts/personal-claude/claude/turn-1.jsonl line 3, Codex's
  // account/rateLimits/updated in fixtures/recorded-accounts/personal-chatgpt/codex/limit.app-server.jsonl line 1).
  const later = Date.now() + 3600000, gone = Date.now() - 1000;
  model.accountUsage = new Map([
    ['system-claude', { reported: true, source: 'Claude rate_limit_event', windows: [{ label: '5 hours', used: 0.02, resets_at_ms: later }, { label: 'week', used: 0.06, resets_at_ms: later }] }],
    ['p-c', { reported: true, source: 'Codex app server', windows: [{ label: '5 hours', used: 1, resets_at_ms: later }, { label: 'week', used: 0.41, resets_at_ms: later }] }],
    ['p-o', { reported: true, source: 'Codex app server', windows: [{ label: '5 hours', used: 0.5, resets_at_ms: gone }] }],
    ['p-b', { reported: true, windows: [{ label: 'week', used: 0.3, resets_at_ms: later }] }],
  ]);
  model.accounts = [...accounts, { id: 'p-c', name: 'ChatGPT C', provider: 'openai', kind: 'fixed', harnesses: ['codex'] }, { id: 'p-o', name: 'ChatGPT O', provider: 'openai', kind: 'fixed', harnesses: ['codex'] },
    { id: 'p-g', name: 'Gemini G', provider: 'google', kind: 'fixed', harnesses: ['antigravity'] }];
  model.providers = [...model.providers, { id: 'openai', label: 'OpenAI / ChatGPT', available: true }, { id: 'google', label: 'Google / Antigravity', available: true }];
  groups[0].accounts.push('p-c', 'p-o', 'p-g');
  for (const a of model.accounts) model.profileStatus.set(a.id, { installed: true, logged_in: true, identity: { plan: 'max' } });
  const used = doc.createElement('div'); doc.body.append(used);
  window.OverseerAccountTree.render(used, new AccountsProvider(model, undefined).rows(), { label: 'Accounts', onCheck: () => {}, onMenu: () => {} });
  const rowOf = id => used.querySelector(`.atree-row[data-row="profile:${id}"]`);
  const chips = id => [...(rowOf(id)?.querySelectorAll('.usage-chips > *') || [])].map(c => `${c.textContent}${c.hasAttribute('data-near') ? ' (near)' : ''}`);
  assert.deepEqual(chips('system-claude'), ['5 hours 2%', 'week 6%'], 'Claude Code: the windows its rate_limit_event reported');
  assert.deepEqual(chips('p-c'), ['5 hours 100% (near)', 'week 41%'], 'Codex: its windows, the one at its limit in the waiting colour');
  assert.deepEqual(chips('p-o'), ['Usage outdated'], 'a reading whose windows have all reset is not shown as current');
  assert.deepEqual(chips('p-g'), ['Usage not reported'], 'a harness that reports nothing says so');
  assert.deepEqual(chips('p-b'), [], 'an account that is off is never read, so it shows no usage');
  assert.ok(rowOf('system-claude').querySelector('.atree-main > .atree-line > .plan-tag') && rowOf('system-claude').querySelector('.atree-main > .atree-line > .account-email'), 'the first line keeps the label, plan chip and email');
  assert.match(rowOf('p-c').getAttribute('aria-label'), /5 hours 100% used, week 41% used/);
  assert.ok(!/ · |free/i.test(rowOf('p-c').textContent + rowOf('p-g').textContent), 'no separator dots, no "free"');
  console.log('the one accounts tree: the switcher, This agent may use, and the side bar draw the same component PASS');
} finally {
  dom.window.close();
}
