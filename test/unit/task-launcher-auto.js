const assert = require('assert');
const Module = require('module');
const path = require('path');

// Auto routing is behind `overseer.experimental.autoRouting` (AC-204).
const settings = { 'experimental.autoRouting': true };
const vscode = { workspace: { isTrusted: true, textDocuments: [], workspaceFolders: [],
  getConfiguration: () => ({ get: (key, fallback) => key in settings ? settings[key] : fallback }) }, window: {} };
const originalLoad = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? vscode : originalLoad.call(this, request, ...rest); };
const { TaskLauncher } = require('../../extension/src/task-launcher');
Module._load = originalLoad;

function fixture(reply, excludedProfiles = [], enabled = true) {
  const saved = new Map();
  const calls = [];
  const context = { globalState: { get: (key, fallback) => saved.has(key) ? saved.get(key) : fallback,
    update: async (key, value) => { saved.set(key, value); } } };
  const model = { accounts: [{ id: 'p-codex', harnesses: ['codex'], name: 'Codex' },
    { id: 'p-claude', harnesses: ['claude'], name: 'Claude' },
    { id: 'p-local', harnesses: ['opencode'], name: 'Local OpenCode' },
    { id: 'local-ollama', harnesses: ['opencode'], name: 'Continuity local models' }],
    profileStatus: new Map([['p-codex', { logged_in: true }], ['p-claude', { logged_in: true }],
      ['p-local', { installed: true, logged_in: false }], ['local-ollama', { installed: true, logged_in: false }]]),
    refresh: async () => { calls.push(['refresh']); } };
  const client = { request: async (method, params) => {
    if (method === 'settings.get') return { settings: { excludedProfiles } };
    calls.push([method, params]);
    if (method === 'auto.mode.get') return { enabled };
    if (method === 'auto.start') return reply;
    if (method === 'task.create') return { run: { id: 'r-manual' } };
    return { enabled: true };
  } };
  return { launcher: new TaskLauncher(context, client, model, async () => {}), calls, saved, client };
}

(async () => {
  // An unavailable permission read must never grant edits or commands.
  for (const [answer, expected] of [[null, 'manual'], [{}, 'manual'], [{ mode: 'unknown' }, 'manual'],
      [{ mode: 'manual' }, 'manual'], [{ mode: 'acceptEdits' }, 'acceptEdits'], [{ mode: 'auto' }, 'auto']]) {
    const { launcher, client } = fixture();
    launcher.model.accounts = [];
    launcher.repos = async () => [];
    const request = client.request;
    client.request = async (method, ...args) => {
      if (method === 'harness.list') return [];
      if (method !== 'permission.task_mode') return request(method, ...args);
      if (!answer) throw Error('connection interrupted');
      return answer;
    };
    assert.equal((await launcher.data()).taskMode, expected);
  }

  // An initial composer load can finish after a profile refresh has already
  // updated the picker. The late response must keep the new label and removals.
  {
    const { launcher, client } = fixture();
    const request = client.request;
    client.request = async (method, ...args) => method === 'harness.list' ? [] : request(method, ...args);
    launcher.repos = async () => [];
    const [first, second] = launcher.model.accounts;
    launcher.model.accounts = [first, second];
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    launcher.modelDiscovery.collect = async () => pending;
    const loading = launcher.data();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(launcher.modelDiscovery.pending.has(second.id));
    launcher.model.accounts = [{ ...second, name: 'Review', account: { label: 'Review', plan: 'Max' } }];
    release([{ id: 'sample' }]);
    const { accounts } = await loading;
    assert.deepStrictEqual(accounts.map(a => [a.name, a.label, a.plan]), [['Review', 'Review', 'Max']]);
    assert.deepStrictEqual(accounts[0].modelCatalog.models, [{ id: 'sample' }]);
  }

  const f = { repo: '/tmp/overseer-auto-test-repo', routing: 'auto', mode: 'worktree',
    prompt: 'Inspect the browser flow', preferredHarness: 'codex-app' };
  // Only a deliberate local menu selection changes the next task's agent.
  for (const temporary of [true, false]) {
    const { launcher, calls, saved } = fixture();
    const online = { account: 'p-codex', harness: 'codex', model: 'small' };
    const local = { account: 'local-ollama', harness: 'opencode-serve', model: '' };
    const choices = [];
    launcher.model.clientPreferences = { agentManual: online, chooseAgent: async agent => choices.push(agent) };
    await launcher.start({ ...f, routing: 'manual', ...local, beforeOffline: temporary ? online : undefined });
    const created = calls.find(([method]) => method === 'task.create')[1];
    assert.equal(created.profile_id, local.account);
    assert.equal(created.harness, local.harness);
    assert.deepStrictEqual(choices, temporary ? [] : [local]);
    const { repo, account, harness, model } = saved.get('overseer.composerDefaults');
    assert.equal(repo, f.repo);
    assert.deepStrictEqual({ account, harness, model }, temporary ? online : local);
  }

  const x = fixture({ state: 'launch_pending', run: { id: 'r-auto' },
    decision: { selected: 'codex/sol/medium' } });
  assert.equal(await x.launcher.start(f), 'r-auto');
  assert.deepEqual(x.calls.slice(0, 2).map(c => c[0]), ['auto.mode.get', 'auto.start']);
  const request = x.calls[1][1];
  assert.equal(request.preferred_harness, 'codex-app');
  assert.deepEqual(request.allowed_profiles, ['p-codex', 'p-claude', 'p-local']);
  assert.equal(request.prompt, f.prompt);
  assert.equal(request.workspace_mode, 'worktree');
  assert.match(request.work_unit_id, /^[A-Za-z0-9_-]+$/);
  assert.equal(x.saved.get('overseer.autoPendingStart'), undefined);

  const billed = fixture({ run: { id: 'subscription-only' } });
  billed.launcher.model.profileStatus.set('p-claude', { logged_in: true, manual_only: true, method: 'api-key' });
  const manual = billed.launcher.accounts().find(a => a.id === 'p-claude');
  assert.ok(manual.signedIn && manual.manualOnly);
  assert.equal(manual.plan, 'API key');
  await billed.launcher.start(f);
  assert.deepEqual(billed.calls.find(([m]) => m === 'auto.start')[1].allowed_profiles, ['p-codex', 'p-local']);
  await billed.launcher.start({ ...f, routing: 'manual', harness: 'claude', account: 'p-claude', manualBilling: true });
  assert.equal(billed.calls.find(([m]) => m === 'task.create')[1].profile_id, 'p-claude');
  assert.equal(billed.calls.find(([m]) => m === 'task.create')[1].manual_billing, true);

  const restricted = fixture({run:{id:'restricted'}}, ['p-codex']);
  await restricted.launcher.start(f);
  assert.deepEqual(restricted.calls.find(([m])=>m==='auto.start')[1].allowed_profiles,['p-claude','p-local'],'unchecked accounts are excluded from launch');

  const empty = fixture({ state: 'paused', selection_state: 'waiting',
    allowed_profiles: [], decision: { selected: null, reason: 'no_accounts_selected', exclusions: [] } },
    ['p-codex', 'p-claude', 'p-local']);
  await assert.rejects(empty.launcher.start(f), /Auto routing waiting: no accounts selected\./);
  assert.deepEqual(empty.calls.find(([m])=>m==='auto.start')[1].allowed_profiles, [],
    'an explicit empty checklist must reach the daemon as a durable waiting intent');

  const y = fixture({ state: 'paused', decision: { selected: null, reason: 'no_eligible_route',
    exclusions: [{ route_id: 'codex/sol', reason: 'quota_exhausted' }] } });
  await assert.rejects(y.launcher.start(f), /allowance is exhausted/i);
  const pending = y.saved.get('overseer.autoPendingStart');
  assert.equal(pending.workUnitId, y.calls[1][1].work_unit_id);
  await assert.rejects(y.launcher.start(f), /allowance is exhausted/i);
  assert.equal(y.calls[3][1].work_unit_id, pending.workUnitId, 'retry must reuse its admitted work-unit identity');

  // Off (the default): an Auto start is refused before any daemon request.
  settings['experimental.autoRouting'] = false;
  const off = fixture({ run: { id: 'never' } });
  await assert.rejects(off.launcher.start(f), /overseer\.experimental\.autoRouting/);
  assert.equal(off.calls.length, 0, 'Auto routing off: no auto.mode.set and no auto.start');
  settings['experimental.autoRouting'] = true;

  const disabled = fixture({ run: { id: 'never' } }, [], false);
  await assert.rejects(disabled.launcher.start(f), /Turn Auto routing on/);
  assert.deepEqual(disabled.calls.map(c => c[0]), ['auto.mode.get'], 'stale selection cannot enable Auto or start a run');

  const z = fixture();
  assert.equal(await z.launcher.start({ repo: f.repo, harness: 'codex', account: 'p-codex', prompt: 'manual' }), 'r-manual');
  assert.equal(z.calls[0][0], 'task.create', 'manual start must retain its existing daemon path');
  // The adapter must mutate one stable ID and return daemon-confirmed state.
  // A read/replace sequence can overwrite another window's account choice.
  const accounts = fixture();
  const accountCalls = [];
  const confirmed = { excludedProfiles: ['p-codex', 'p-claude'], prefetch: true };
  accounts.client.request = async (method, params) => {
    accountCalls.push([method, params]);
    if (method === 'settings.get') return { settings: { excludedProfiles: ['p-claude'] } };
    return { settings: confirmed };
  };
  const result = await accounts.launcher.setAutoAccount('p-codex', false);
  assert.deepEqual(accountCalls, [['settings.account.set', { id: 'p-codex', allowed: false }]], 'save must not replace a list read in this window');
  assert.deepEqual(result, confirmed, 'renderers need confirmed canonical state');
  let refreshes=0;
  accounts.launcher.refreshAccountSettings=async()=>{ refreshes++; assert.equal(accountCalls.at(-1)[0],'settings.account.set','fresh canonical read follows the write acknowledgement'); };
  accountCalls.length = 0;
  await accounts.launcher.setAutoAccount('p-codex', true);
  assert.equal(refreshes,1,'even an idempotent write refreshes the sole settings publisher');
  assert.deepEqual(accountCalls, [['settings.account.set', { id: 'p-codex', allowed: true }]]);
  accountCalls.length = 0;
  await assert.rejects(accounts.launcher.setAutoAccount('unknown', true), /Unknown automatic account/);
  await assert.rejects(accounts.launcher.setAutoAccount('p-codex', 'false'), /Unknown automatic account/);
  assert.equal(accountCalls.length, 0, 'invalid choices have no daemon effects');
  await assert.rejects(accounts.launcher.setAutoAccount('local-ollama', false), /local models.*Continuity/i);
  assert.equal(accountCalls.length, 0, 'the internal Ollama profile is controlled by local fallback, not account defaults');
  vscode.workspace.isTrusted = false;
  try { await assert.rejects(accounts.launcher.setAutoAccount('p-codex', true), /Trust this workspace/); }
  finally { vscode.workspace.isTrusted = true; }
  assert.equal(accountCalls.length, 0);
  accounts.client.request = async (method, params) => {
    accountCalls.push([method, params]);
    throw new Error('unknown method settings.account.set');
  };
  await assert.rejects(accounts.launcher.setAutoAccount('p-codex', false), /unknown method/);
  assert.deepEqual(accountCalls, [['settings.account.set', { id: 'p-codex', allowed: false }]], 'older daemon fails closed without read/replace fallback');
  accounts.client.request = async () => ({});
  await assert.rejects(accounts.launcher.setAutoAccount('p-codex', false), /confirmed account settings/i);
  const queued = fixture({});
  const queuedCalls = [];
  let release, entered;
  const hasEntered = new Promise(resolve => { entered = resolve; });
  queued.client.request = async (method, params) => {
    queuedCalls.push([method, params]);
    if (queuedCalls.length > 1) return { settings: { excludedProfiles: ['p-codex', 'p-claude'] } };
    entered();
    return new Promise(resolve => { release = resolve; });
  };
  const firstSave = queued.launcher.setAutoAccount('p-codex', false);
  await hasEntered;
  const pendingSave = queued.launcher.setAutoAccount('p-claude', false);
  vscode.workspace.isTrusted = false;
  try {
    release({ settings: { excludedProfiles: ['p-codex'] } });
    await firstSave;
    await assert.rejects(pendingSave, /Trust this workspace/, 'revoked trust must stop queued account changes');
    assert.equal(queuedCalls.length, 1, 'the queued change must have no daemon effect after trust is revoked');
  } finally { vscode.workspace.isTrusted = true; }
  console.log('task launcher Auto and manual starts passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
