// The one accounts tree: the Accounts side bar, an agent's account picker and the limit card's
// select draw the same component (extension/media/account-tree.js). Here: the picker is ONE list,
// every group and account, its checkboxes this agent's own (the accounts it may use), never the
// global switches; a row's click flips its box and switches nothing; an account that can't be used
// says why and its box is disabled, and so is the last ticked one; the open picker redraws in place
// and shows why the daemon refused a tick; and the side bar's own rows (AccountsProvider.rows) draw
// with the same component: checkbox, chevron, menu and drag.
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
  const Tree = window.OverseerAccountTree;
  const Words = window.AccountGroupsText;
  const sent = [];
  const send = a => sent.push(JSON.parse(JSON.stringify(a)));
  const menu = {
    allowed: null,
    groups: [{ id: 'personal', name: 'Personal', enabled: true }, { id: 'work', name: 'Work', enabled: true }, { id: 'client', name: 'Client', enabled: false }],
    accounts: [
      { id: 'p-a', name: 'Claude A', provider: 'anthropic', group_id: 'personal', enabled: true, usable: true, why: '', current: true },
      { id: 'p-d', name: 'ChatGPT D', provider: 'openai', group_id: 'personal', enabled: true, usable: false, why: 'Not signed in' },
      { id: 'w-b', name: 'Claude B', provider: 'anthropic', group_id: 'work', enabled: true, usable: true, why: '', account: { plan: 'Max', email: 'sam@work.example' } },
      { id: 'w-f', name: 'Claude F', provider: 'anthropic', group_id: 'work', enabled: true, usable: true, why: '' },
      { id: 'w-c', name: 'ChatGPT C', provider: 'openai', group_id: 'work', enabled: false, usable: false, why: 'Off' },
      { id: 'c-e', name: 'Claude E', provider: 'anthropic', group_id: 'client', enabled: true, usable: false, why: 'Client is off' },
    ],
  };
  const anchor = doc.createElement('button'); doc.body.append(anchor);
  const open = (m = menu) => Tree.taskMenu(anchor, m, send, { style: 'short', idPrefix: 'agent-menu', owner: 'test', run: 'r1' });
  open();
  const box = () => doc.querySelector('.atree-popup');
  const read = t => [...t.querySelectorAll('.atree-row')].map(r => `${'  '.repeat(Number(r.getAttribute('aria-level')) - 1)}${r.querySelector('.atree-check') ? (r.querySelector('.atree-check').getAttribute('aria-checked') === 'true' ? '[x] ' : '[ ] ') : ''}${r.querySelector('.atree-label').textContent}${r.querySelector('.plan-tag') ? ` [${r.querySelector('.plan-tag').textContent}]` : ''}${r.querySelector('.atree-desc') ? ' | ' + r.querySelector('.atree-desc').textContent : ''}${r.querySelector('.account-email') ? ` <${r.querySelector('.account-email').textContent}>` : ''}${r.classList.contains('pickable') ? ' [pick]' : ''}${r.getAttribute('aria-selected') === 'true' ? ' *' : ''}${r.classList.contains('dim') ? ' (dim)' : ''}`);
  const row = id => doc.getElementById('agent-menu-allow-' + id);
  const boxOf = id => row(id).querySelector('.atree-check');
  const locked = id => boxOf(id).getAttribute('aria-disabled') === 'true';

  // One list under a plain heading: every account the agent may use is ticked by default.
  assert.deepEqual([...box().querySelectorAll('.menu-head')].map(h => h.textContent), ['Accounts this agent may use']);
  assert.equal(box().querySelectorAll('.atree').length, 1, 'one tree');
  assert.ok(!/switch to/i.test(box().textContent), box().textContent);
  assert.deepEqual(read(box()), [
    '[x] Personal',
    '  ChatGPT',
    '    [ ] ChatGPT D | Not signed in (dim)',
    '  Claude',
    '    [x] Claude A | This agent\'s account',
    '[x] Work',
    '  ChatGPT',
    '    [ ] ChatGPT C | Turned off (dim)',
    '  Claude',
    '    [x] Claude B [Max] <sam@work.example>',
    '    [x] Claude F',
    '[ ] Client (dim)',
    '  Claude',
    '    [ ] Claude E | Client is off (dim)',
  ], 'every group and account; what can\'t be used says why');

  // An account that can't be used anyway: its box is disabled and a click does nothing.
  for (const id of ['p-d', 'w-c', 'c-e']) assert.ok(locked(id) && row(id).getAttribute('aria-disabled') === 'true', id);
  for (const id of ['p-a', 'w-b', 'w-f']) assert.ok(!locked(id), id);
  row('p-d').click();
  assert.equal(sent.length, 0, 'a disabled account does nothing');

  // A click on a row flips its box, for this agent only: no global switch, no "switch to".
  const kept = row('w-b');
  row('w-b').click();
  assert.deepEqual(sent.pop(), { action: 'allow', kind: 'account', id: 'w-b', allowed: false });
  assert.equal(boxOf('w-b').getAttribute('aria-checked'), 'false');
  assert.equal(row('w-b'), kept, 'redrawn in place: the row keeps its element');
  assert.ok(box(), 'the picker stays open');
  assert.equal(read(box())[5], '[ ] Work', 'a group with an unticked account is unticked');

  // Unticking the agent's own account: it says it moves at its next turn. The one left can't go.
  boxOf('p-a').click();
  assert.deepEqual(sent.pop(), { action: 'allow', kind: 'account', id: 'p-a', allowed: false });
  assert.equal(row('p-a').querySelector('.atree-desc').textContent, 'This agent\'s account · moves at its next turn');
  assert.ok(locked('w-f'), 'the last account it can use');
  assert.equal(row('w-f').querySelector('.atree-desc').textContent, 'An agent needs at least one account');
  assert.equal(boxOf('w-f').getAttribute('aria-label'), 'An agent needs at least one account');
  row('w-f').click();
  assert.equal(sent.length, 0, 'the last one stays');

  // A group's box ticks all of its accounts for this agent.
  doc.querySelector('.atree-popup .atree-row[data-row="group:work"] .atree-check').click();
  assert.deepEqual(sent.pop(), { action: 'allow', kind: 'group', id: 'work', allowed: true });
  assert.equal(boxOf('w-b').getAttribute('aria-checked'), 'true');
  assert.ok(!locked('w-f'), 'no longer the last');

  // Refused: the boxes go back and the reason shows in plain words, never the daemon's text.
  Tree.taskMenuResult({ runId: 'r1', ok: false, refused: Words.allowRefusal({ code: 'agent_needs_an_account', message: 'raw daemon text' }) });
  const note = box().querySelector('.atree-note');
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, 'An agent needs at least one account');
  assert.equal(note.getAttribute('role'), 'alert');
  assert.equal(boxOf('p-a').getAttribute('aria-checked'), 'true', 'back to what the daemon has');
  assert.equal(Words.allowRefusal(new Error('database is locked')), 'Overseer could not change this agent\'s accounts', 'never the raw error');
  row('w-b').click(); sent.pop();
  assert.equal(box().querySelector('.atree-note').hidden, true, 'a new tick clears the refusal');
  Tree.taskMenuResult({ runId: 'r1', ok: true });
  assert.ok(box(), 'a tick that went through keeps it open');

  // The daemon's newer state redraws it in place: here only Claude F is left for this agent.
  Tree.taskMenuUpdate({ ...menu, allowed: ['w-f'] }, { owner: 'test', run: 'r1' });
  assert.deepEqual(['p-a', 'w-b', 'w-f'].map(id => boxOf(id).getAttribute('aria-checked')), ['false', 'false', 'true']);
  assert.ok(locked('w-f'));
  Tree.taskMenuUpdate(menu, { owner: 'someone-else', run: 'r1' });
  assert.ok(box(), 'another surface\'s update leaves it alone');
  // Its owner shows another agent: the picker goes.
  Tree.taskMenuUpdate(menu, { owner: 'test', run: 'r2' });
  assert.ok(!box());

  // The agent's own account, turned off: its row says whose it is, then that it is off.
  const ownOff = JSON.parse(JSON.stringify(menu));
  ownOff.accounts[0] = { ...ownOff.accounts[0], enabled: false, why: 'Off' };
  open(ownOff);
  assert.equal(row('p-a').querySelector('.atree-desc').textContent, "This agent's account · Turned off");
  assert.equal(row('w-c').querySelector('.atree-desc').textContent, 'Turned off', 'another account that is off says only that');
  Tree.taskMenuUpdate(undefined, { owner: 'test', run: 'r1' });
  assert.ok(!box());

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
  const model = { state: { profiles: [], account_groups: groups }, accounts, providers: [{ id: 'anthropic', label: 'Anthropic', available: true }],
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
  // An account in a group that is off is never read: it says only why, never "Not signed in".
  for (const unread of [undefined, { installed: true, logged_in: false }]) {
    if (unread) model.profileStatus.set('p-a', unread); else model.profileStatus.delete('p-a');
    const offSide = doc.createElement('div'); doc.body.append(offSide);
    window.OverseerAccountTree.render(offSide, new AccountsProvider(model, undefined).rows(), { label: 'Accounts', onCheck: () => {}, onMenu: () => {} });
    assert.ok(read(offSide).includes('    [x] Claude A | Work is off (dim)'), 'off group, unread: ' + read(offSide).join(' / '));
    offSide.remove();
  }
  model.profileStatus.set('p-a', { installed: true, logged_in: true, identity: { plan: 'max' } });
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
    { id: 'p-g', name: 'Antigravity G', provider: 'antigravity', kind: 'fixed', harnesses: ['antigravity'] }];
  model.providers = [...model.providers, { id: 'openai', label: 'OpenAI', available: true }, { id: 'antigravity', label: 'Google', available: true }];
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
  // The agent's picker draws usage the way the side bar does, through the same rule and chips.
  const withUsage = { ...menu, accounts: menu.accounts.map(a => ({ ...a, signedIn: a.usable, usage: a.id === 'w-b' ? { reported: true, windows: [{ label: '5 hours', used: 0.12, resets_at_ms: later }, { label: 'week', used: 0.4, resets_at_ms: later }] } : null })) };
  Tree.taskMenu(anchor, withUsage, send, { style: 'short', idPrefix: 'agent-menu', owner: 'test', run: 'r1' });
  const pickerChips = id => [...(box()?.querySelector(`.atree-row[data-row="profile:${id}"]`)?.querySelectorAll('.usage-chips > *') || [])].map(c => c.textContent);
  assert.deepEqual(pickerChips('w-b'), ['5 hours 12%', 'week 40%'], 'the picker shows the usage the side bar shows');
  assert.deepEqual(pickerChips('p-d'), [], 'a signed-out account shows none');
  assert.deepEqual(pickerChips('c-e'), [], 'an account whose group is off shows none');
  Tree.close();
  // A narrow side bar cuts the email before an account's status words.
  const css = fs.readFileSync(path.join(__dirname, '../../extension/media/base.css'), 'utf8');
  assert.match(css, /\.atree-row:has\(> \.account-email\) > \.account-email[^{]*\{ flex: 1 1 0; \}/, 'the status keeps its room before the email');
  // Pointing at a row draws its buttons; words they would cut go on a line under the name.
  const narrow = doc.createElement('div'); doc.body.append(narrow);
  window.OverseerAccountTree.render(narrow, [{ id: 'profile:o', kind: 'account', label: 'OpenCode', description: 'Could not be installed', icon: 'circle-slash', actions: [{ id: 'retry', label: 'Try again', icon: 'refresh' }] }], { label: 'Accounts', onAction: () => {} });
  const tight = narrow.querySelector('.atree-row'), words = tight.querySelector('.atree-desc');
  Object.defineProperty(words, 'scrollWidth', { value: 135 }); Object.defineProperty(words, 'clientWidth', { value: 40 });
  Object.defineProperty(tight.querySelector('.atree-label'), 'offsetLeft', { value: 60 });
  tight.dispatchEvent(new window.Event('pointerenter'));
  assert.ok(tight.classList.contains('atree-wrapped') && words.style.marginLeft === '60px', 'cut words go under the name, lined up with it');
  tight.dispatchEvent(new window.Event('pointerleave'));
  assert.ok(!tight.classList.contains('atree-wrapped') && !words.style.marginLeft, 'and back on one line when the pointer leaves');
  console.log('the one accounts tree: the one-list picker and the side bar draw the same component PASS');
} finally {
  dom.window.close();
}
