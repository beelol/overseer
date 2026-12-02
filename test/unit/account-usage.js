const assert = require('assert');
const { AccountUsage, fromSnapshot } = require('../../extension/src/account-usage');
(async () => {
  let now = 1000000, checks = 0, failed = false;
  const calls = [], model = { accountUsage: new Map() };
  let old = { reported: true, observed_ms: 5, source: 'log', windows: [{ label: 'week', used: .2 }] };
  const client = { request: async (method, params) => {
    calls.push([method, params]);
    if (method === 'account.usage') return old;
    if (method === 'auto.quota.refresh') {
      checks++; if (failed) throw Error('offline');
      return { snapshot: { observed_ms: now, ordinary_usage_allowed: true,
        windows: [{ bucket_id: 'codex', window: 'primary', used_percent: 25, duration_mins: 300, reset_ms: now + 999999, plan_type: 'plus' }] } };
    }
    throw Error(method);
  } };
  const usage = new AccountUsage(client, model, () => now);
  await usage.refresh({ id: 'c', harness: 'codex' });
  assert.equal(checks, 1);
  assert.equal(model.accountUsage.get('c').windows[0].used, .25);
  assert.equal(model.accountUsage.get('c').windows[0].label, '5 hours');
  assert.equal(model.accountUsage.get('c').observed_ms, now);
  await usage.refresh({ id: 'c', harness: 'codex' });
  assert.equal(checks, 1, 'background refresh is throttled');
  now += 300001; failed = true;
  await usage.refresh({ id: 'c', harness: 'codex' });
  assert.equal(checks, 2);
  assert.equal(model.accountUsage.get('c').observed_ms, 1000000, 'failure preserves timestamp');
  await usage.refresh({ id: 'c', harness: 'codex' });
  assert.equal(checks, 2, 'failures do not cause retry loops');
  now += 300001;
  await usage.refresh({ id: 'c', harness: 'codex' }, { active: true });
  assert.equal(checks, 2, 'active profiles use native usage instead');
  await usage.refresh({ id: 'h', harness: 'claude' });
  await usage.refresh({ id: 'o', harness: 'opencode' });
  assert.equal(checks, 2, 'Claude and OpenCode never start a quota probe');
  assert.equal(model.accountUsage.get('h').observed_ms, 5);
  old = { ...old, observed_ms: now, windows: [{ label: 'week', used: .46 }] };
  await usage.refresh({ id: 'h', harness: 'claude' });
  assert.equal(model.accountUsage.get('h').windows[0].used, .46, 'native Claude updates replace older readings');
  assert.equal(fromSnapshot({ observed_ms: now, windows: [] }), undefined);
  assert.equal(fromSnapshot({ observed_ms: now, windows: [{ used_percent: 101 }] }), undefined);
  let release, queries = 0;
  const pendingClient = { request: async method => {
    if (method === 'account.usage') return { reported: false };
    queries++;
    return new Promise(resolve => { release = resolve; });
  } };
  const pending = new AccountUsage(pendingClient, { accountUsage: new Map() }, () => now);
  const first = pending.refresh({ id: 'c', harness: 'codex' });
  const second = pending.refresh({ id: 'c', harness: 'codex' });
  assert.strictEqual(first, second, 'overlapping refreshes share one query');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queries, 1);
  release({ snapshot: { observed_ms: now, windows: [] } });
  await first;
  assert.deepEqual([...new Set(calls.map(c => c[0]))].sort(), ['account.usage', 'auto.quota.refresh']);
  console.log('account usage refresh: passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
