// The normal Swarm start (S0): one read-back, one yes, a one-time account choice only when needed.
const assert = require('assert');
const path = require('path');
const { SwarmControls, describeReadback, directorFromLauncherDefaults, localSwarmChoices, swarmAccountChoices } = require(path.resolve(__dirname, '../../extension/src/swarm-controls.js'));

const readback = (overrides = {}) => ({
  summary: 'Auto · up to 4 workers · 60 min',
  source_change_permission: 'none',
  account_pool: { targets: ['fixture-local', 'system-claude'], needs_account_selection: false,
    accounts: [{ target: 'fixture-local', quota: 'fixture' },
      { target: 'system-claude', label: "Claude Pro · own…@personal.example · Mac's default login", quota: 'unknown' }] },
  allocation: { run_allocation_percent: 10, finishing_reserve_percent: 20 },
  ceiling: { workers: 4, agents_max_active: 5 }, deadline_ms: 3600000,
  director: { state: 'qualified', harness: 'claude', model: 'sonnet', effort: 'medium', permission_mode: 'acceptEdits' }, ...overrides });

(async () => {
  assert.equal(describeReadback(readback()), [
    'Source changes: review only',
    "Accounts: fixture-local (fixture allowance), Claude Pro · own…@personal.example · Mac's default login (usage unknown)",
    "Allocation: up to 10% of each account's remaining allowance per window, 20% of that kept for finishing",
    'Ceiling: up to 4 workers (of 5 agents)',
    'Deadline: 60 min',
    'Director: Claude Code · sonnet · medium · acceptEdits'].join('\n'));
  assert.match(describeReadback(readback({ source_change_permission: 'isolated' })),
    /^Source changes: allowed in isolated worktrees\n/);
  const launcherDefaults = { routing: 'manual', harness: 'codex-app', account: 'personal-codex',
    model: 'default', effort: 'low', permission_mode: 'acceptEdits' };
  const director = directorFromLauncherDefaults(launcherDefaults);
  assert.deepEqual(director, { harness: 'codex', profile_id: 'personal-codex', model: 'default',
    effort: 'low', permission_mode: 'acceptEdits' });
  assert.deepEqual(directorFromLauncherDefaults({ ...launcherDefaults, routing: 'auto',
    preferredHarness: 'claude' }), { harness: 'claude' }, 'Auto must not reuse a prior manual profile');
  assert.equal(directorFromLauncherDefaults({ ...launcherDefaults, routing: 'auto' }), undefined);
  const talkToOverseerHarness = 'claude';
  assert.equal(talkToOverseerHarness, 'claude');
  assert.deepEqual(directorFromLauncherDefaults(launcherDefaults), director,
    'the separate Talk-to-Overseer harness setting cannot alter the Swarm director route');

  // Approved accounts: no account question, one confirmation, the yes carries the digest.
  let calls = [];
  let refreshed = 0;
  const client = { request: async (method, params) => {
    calls.push([method, params]);
    assert.equal(method, 'swarm.start');
    if (!params.confirm_readback_sha256) return { status: 'readback', readback: readback(), readback_sha256: 'a'.repeat(64) };
    return { status: 'started', run: { id: 'sw-1', start: { summary: 'Auto · up to 4 workers · 60 min' } } };
  } };
  let asked = 0;
  let confirmed = [];
  const ui = { pickAccounts: async () => { asked++; return ['system-claude']; },
    confirm: async (back, text) => { confirmed.push(text); return true; } };
  const controls = new SwarmControls(client, () => { refreshed++; }, () => false);
  const input = { category: 'Backend security', objective: 'Audit tenant isolation', repositories: ['/repo'],
    backlog: ['Inspect the authorization contract', 'Reproduce the endpoint behavior'],
    director: { harness: 'claude', profile_id: 'system-claude', model: 'sonnet', effort: 'medium', permission_mode: 'acceptEdits' } };
  const started = await controls.start({ ...input, localWorkerLimit: 2 }, ui);
  assert.ok(calls.every(([, params]) => !params.policy), 'local worker picks cannot affect cloud starts');
  assert.equal(started.status, 'started');
  assert.equal(asked, 0, 'inherited accounts are not asked for');
  assert.equal(confirmed.length, 1, 'one confirmation, no per-worker question');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(([, params]) => params.source_change_permission === 'none'),
    'omitting permission retains the audit-only default for preview and confirmation');
  assert.deepEqual(calls[0][1].director, input.director, 'the selected director route is part of preview and confirmation');
  assert.deepEqual(calls[1][1].director, input.director, 'confirmation cannot silently change the director route');
  assert.deepEqual(calls[0][1].backlog, input.backlog, 'the supplied backlog is part of preview');
  assert.deepEqual(calls[1][1].backlog, input.backlog, 'confirmation cannot silently change the backlog');
  assert.equal(calls[1][1].confirm_readback_sha256, 'a'.repeat(64));
  assert.match(calls[1][1].request_id, /^[0-9a-f-]{36}$/);
  assert.equal(refreshed, 1);

  const profiles = ['gemini', 'claude', 'codex', 'antigravity', 'opencode', 'generic', 'unknown']
    .map(harness => ({ id: harness, harness }));
  profiles.push({ id: 'local-ollama', harness: 'opencode' });
  const choicesFor = (permission, director = {}) => swarmAccountChoices(profiles,
    { source_change_permission: permission, director }).map(p => p.id);
  assert.deepEqual(choicesFor('none'), ['claude', 'codex']);
  assert.deepEqual(choicesFor('isolated'), ['claude', 'codex', 'opencode']);
  assert.deepEqual(choicesFor('none', { kind: 'fixture_scripted' }), ['claude', 'codex', 'generic']);
  assert.deepEqual(choicesFor('isolated', { profile_id: 'local-ollama' }), ['local-ollama']);

  const local = directorFromLauncherDefaults({ account: 'local-ollama', harness: 'opencode-serve',
    model: 'ollama/fixture:4b', permission_mode: 'manual', effort: 'high' });
  assert.deepEqual(local, { harness: 'opencode', profile_id: 'local-ollama', model: 'ollama/fixture:4b' });
  const fits = { tag: 'fixture:4b', installed: true, tools: true, fit: { status: 'fits', bytes: 4294967296 } };
  const inventory = { models: [fits, { ...fits, tag: 'absent', installed: false },
    { ...fits, tag: 'no-tools', tools: false }, { ...fits, tag: 'large', fit: { status: 'too_big' } }] };
  const choices = localSwarmChoices(inventory, 4);
  assert.deepEqual(choices.map(c => c.label), [
    'fixture:4b · Auto', 'fixture:4b · 1 worker', 'fixture:4b · Up to 2 workers', 'fixture:4b · Up to 3 workers'
  ]);
  for (const choice of choices) assert.deepEqual(choice.director, local);
  const saved = localSwarmChoices({ models: [fits, { ...fits, tag: 'saved:4b' }] }, 3, 'ollama/saved:4b');
  assert.equal(saved[0].label, 'saved:4b · Auto');
  assert.equal(saved[2].localWorkerLimit, 2);
  for (const [slots, limits] of [[1, []], [2, [1]], [4, [1, 2, 3]], [10, [1, 2, 3, 4]]]) {
    assert.deepEqual(localSwarmChoices(inventory, slots).map(c => c.localWorkerLimit), [undefined, ...limits]);
  }
  assert.match(choices[0].description, /4.0 GiB/);
  const localDetails = describeReadback(readback({ source_change_permission: 'isolated',
    account_pool: { targets: [local.profile_id], accounts: [{ quota: 'local', label: 'Local models' }] },
    director: { ...local, state: 'qualified' }, ceiling: { workers: 1, agents_max_active: 4, automatic: true } }));
  assert.match(localDetails, /Local only · the Swarm shares one Ollama model/);
  assert.match(localDetails, /up to 1 worker \(of 4 agents\) · Auto/);
  assert.match(localDetails, /fixture:4b/);
  assert.doesNotMatch(localDetails, /%|usage unknown|1 workers/);
  calls = [];
  const localInput = { ...input, source_change_permission: 'isolated' };
  await controls.start({ ...localInput, ...choices[0] }, ui);
  assert.ok(calls.every(([, p]) => !p.policy), 'Auto leaves the limit to the daemon');
  assert.ok(calls.length === 2 && calls.every(([, p]) => p.allowed_targets?.length === 1 &&
    p.allowed_targets[0] === local.profile_id), 'a local director never inherits other accounts');
  assert.equal(asked, 0);
  calls = [];
  const localPreview = workers => readback({ director: { ...local, state: 'qualified' },
    source_change_permission: 'isolated', ceiling: { workers, agents_max_active: 4, automatic: false } });
  const localClient = { request: async (method, params) => {
    calls.push([method, params]);
    if (calls.length === 1) return { status: 'readback', readback: localPreview(2), readback_sha256: '1'.repeat(64) };
    if (calls.length === 2) return { status: 'readback_changed', readback: localPreview(1), readback_sha256: '2'.repeat(64) };
    return { status: 'started' };
  } };
  confirmed = [];
  const explicit = await new SwarmControls(localClient, () => {}).start({ ...localInput, ...choices[2] }, ui);
  assert.equal(explicit.status, 'started');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([, p]) => p.policy?.max_workers === 2 && p.director.model === local.model),
    'a changed preview preserves the model and the requested ceiling');
  assert.equal(confirmed.length, 2);
  assert.match(confirmed[0], /up to 2 workers \(of 4 agents\)/);
  assert.match(confirmed[1], /up to 1 worker \(of 4 agents\)/);
  assert.doesNotMatch(confirmed[0], /· Auto/);
  assert.equal(asked, 0);
  const busy = readback({ summary: 'Local Swarm needs two free agent slots. 1 free of 2',
    ceiling: { workers: 0, agents_max_active: 2, agents_free: 1 },
    director: { ...local, state: 'blocked', reason: 'local_worker_slot_unavailable' } });
  const codex = { harness: 'codex', profile_id: 'system-codex' };
  const reviewBusy = readback({ summary: 'Codex review needs two free agent slots. 1 free of 2',
    director: { ...codex, state: 'blocked', reason: 'codex_review_worker_slot_unavailable' } });
  const reviewAccount = readback({ summary: 'Approve another account for the review worker.',
    director: { ...codex, state: 'blocked', reason: 'codex_review_worker_account_unavailable' } });
  for (const [blocked, director, scope] of [
    [busy, local, 'isolated'], [reviewBusy, codex, 'none'], [reviewAccount, codex, 'none']
  ]) {
    for (const late of [false, true]) {
      let approvals = 0;
      const full = { request: async (_, p) => late && !p.confirm_readback_sha256
        ? { status: 'readback', readback: readback(), readback_sha256: 'c'.repeat(64) }
        : { status: late ? 'blocked' : 'readback', reason: blocked.director.reason, readback: blocked } };
      const denied = await new SwarmControls(full, () => {}).start(
        { ...input, director, source_change_permission: scope },
        { ...ui, confirm: async () => { approvals++; return true; } });
      assert.equal(approvals, late ? 1 : 0);
      assert.equal(denied.status, 'blocked');
      assert.equal(denied.reason, blocked.summary);
    }
  }
  const refused = { request: async (_, p) => p.confirm_readback_sha256
    ? { status: 'started', director: { status: 'blocked', reason: 'insufficient_memory' } }
    : { readback: readback(), readback_sha256: 'f'.repeat(64) } };
  const offline = await new SwarmControls(refused, () => {}).start(
    { ...input, source_change_permission: 'isolated', director: local }, ui);
  assert.equal(offline.status, 'blocked');
  assert.equal(offline.reason, 'insufficient_memory');
  // No approved accounts: the one-time selection, then the read-back of that selection.
  calls = []; confirmed = [];
  const empty = readback({ account_pool: { targets: [], accounts: [], needs_account_selection: true } });
  const selecting = { request: async (method, params) => {
    calls.push([method, params]);
    if (!params.allowed_targets) return { status: 'readback', readback: empty, readback_sha256: 'b'.repeat(64) };
    if (!params.confirm_readback_sha256) return { status: 'readback', readback: readback(), readback_sha256: 'c'.repeat(64) };
    return { status: 'started', run: { id: 'sw-2' } };
  } };
  const implementation = { ...input, source_change_permission: 'isolated' };
  assert.equal((await new SwarmControls(selecting, () => {}, () => false).start(implementation, ui)).status, 'started');
  assert.ok(calls.every(([, params]) => params.source_change_permission === 'isolated'),
    'account selection cannot discard the explicit isolated-write grant');
  assert.equal(asked, 1);
  assert.deepEqual(calls[2][1].allowed_targets, ['system-claude']);
  assert.equal(calls[2][1].confirm_readback_sha256, 'c'.repeat(64));

  // Declining commits nothing; a blocked director is reported without asking for a yes.
  calls = [];
  const declined = await controls.start(implementation, { ...ui, confirm: async () => false });
  assert.equal(declined.status, 'cancelled');
  assert.ok(calls.every(([, params]) => !params.confirm_readback_sha256));
  const blockedClient = { request: async () => ({ status: 'readback', readback_sha256: 'd'.repeat(64),
    readback: readback({ director: { state: 'blocked', reason: 'no_qualified_director' } }) }) };
  let prompted = false;
  const blocked = await new SwarmControls(blockedClient, () => {}, () => false)
    .start(input, { ...ui, confirm: async () => { prompted = true; return true; } });
  assert.deepEqual([blocked.status, blocked.reason, prompted], ['blocked', 'no_qualified_director', false]);

  // A read-back that changed before the yes is shown again with the same request id.
  calls = []; confirmed = [];
  let digest = 'e';
  const changing = { request: async (method, params) => {
    calls.push([method, params]);
    if (!params.confirm_readback_sha256) return { status: 'readback', readback: readback(), readback_sha256: digest.repeat(64) };
    if (params.confirm_readback_sha256 === 'e'.repeat(64)) { digest = 'f';
      return { status: 'readback_changed', readback: readback({ summary: 'changed' }), readback_sha256: 'f'.repeat(64) }; }
    return { status: 'started', run: { id: 'sw-3' } };
  } };
  assert.equal((await new SwarmControls(changing, () => {}, () => false).start(implementation, ui)).status, 'started');
  assert.equal(confirmed.length, 2, 'the changed read-back is confirmed again');
  assert.equal(calls[1][1].request_id, calls[2][1].request_id);
  assert.ok(calls.every(([, params]) => params.source_change_permission === 'isolated'),
    'a changed read-back retains the selected scope');
  calls = [];
  await assert.rejects(controls.start({ ...input, source_change_permission: 'current_checkout' }, ui),
    /Choose review only or isolated/);
  assert.equal(calls.length, 0, 'invalid scope makes no start request');
  console.log('Swarm start: one read-back, one yes, accounts asked once');
})().catch(error => { console.error(error); process.exit(1); });
