// The live SWARM-25 qualification advances one paid Luna-low turn at a time.
// A restart must resume from retained evidence instead of repeating completed work.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { nextStep, attributionCheck, stopAcknowledged, daemonOwned,
  targetObjective } = require('../local/swarm-live-plan.js');

assert.equal(stopAcknowledged('stopping'), true);
assert.equal(stopAcknowledged('stopped'), true);
assert.equal(stopAcknowledged('running'), false);
assert.equal(daemonOwned(42, 42, null), true);
assert.equal(daemonOwned(42, 43, null), false);
assert.equal(daemonOwned(42, 42, 1), false);
const recoveryObjective = targetObjective(true);
assert.match(recoveryObjective, /Each worker brief must include the exact instruction/);
assert.match(recoveryObjective, /Do not use swarm_work_here/);
assert.match(recoveryObjective, /sleep 120/);

const runner = fs.readFileSync(path.join(__dirname, '../local/swarm-live-qualification.js'), 'utf8');
const targetRunner = runner.slice(runner.indexOf('async function targetSample('),
  runner.indexOf('\n(async () => {'));
assert.equal((targetRunner.match(/ctl\('auto\.models\.refresh'/g) || []).length, 0,
  'the target runner must rely on the product read-back for model discovery');
assert.equal((targetRunner.match(/ctl\('auto\.tools\.inspect'/g) || []).length, 0,
  'the target runner must rely on the product read-back for tool discovery');
assert.equal((targetRunner.match(/ctl\('auto\.quota\.refresh'/g) || []).length, 0,
  'the target runner must rely on the product read-back for quota discovery');

const window = (used, reset = 900000) => ({ bucket_id: 'weekly', window: 'weekly',
  plan_type: 'pro', duration_mins: 10080, used_percent: used, reset_ms: reset,
  observed_ms: 0 });
const run = { id: 'sample', created_ms: 100, ended_ms: 200 };
assert.deepEqual(attributionCheck({
  before: { observed_ms: 90, windows: [window(10)] },
  after: { observed_ms: 60200, windows: [window(11)] }, run, runs: [run], settle_ms: 60000,
}), { passed: true, movement_milli: [1000] });
assert.deepEqual(attributionCheck({
  before: { observed_ms: 90, windows: [window(10)] },
  after: { observed_ms: 60200, windows: [window(11, 999999)] }, run, runs: [run], settle_ms: 60000,
}), { passed: false, reason: 'window_scope_changed' });
assert.deepEqual(attributionCheck({
  before: { observed_ms: 90, windows: [window(10)] },
  after: { observed_ms: 60200, windows: [window(11)] }, run,
  runs: [run, { id: 'other', created_ms: 500, ended_ms: 800 }], settle_ms: 60000,
}), { passed: false, reason: 'overlapping_work' });

assert.deepEqual(nextStep({ agent: [], director: [], target: [] }),
  { stage: 'agent', ordinal: 1, attempt: 1, paid_attempts: 1 });
assert.deepEqual(nextStep({
  agent: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  director: [{ ordinal: 1, passed: true }], target: [],
}), { stage: 'director', ordinal: 2, attempt: 1, paid_attempts: 1 });
assert.deepEqual(nextStep({
  agent: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  director: [{ ordinal: 1, attempt: 1, passed: false }], target: [],
}), { stage: 'director', ordinal: 1, attempt: 2, paid_attempts: 1 });
assert.deepEqual(nextStep({
  agent: Array.from({ length: 6 }, (_, i) => ({ ordinal: i + 1, passed: i !== 5 })),
  director: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  target: [],
}), { stage: 'target', scenario: 'two-worker', ordinal: 1, attempt: 1, paid_attempts: 1 });
assert.deepEqual(nextStep({
  agent: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  director: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  target: [{ scenario: 'two-worker', ordinal: 1, passed: true }],
}), { stage: 'target', scenario: 'recovery-cancel', ordinal: 2, attempt: 1, paid_attempts: 1 });
assert.deepEqual(nextStep({
  agent: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  director: Array.from({ length: 5 }, (_, i) => ({ ordinal: i + 1, passed: true })),
  target: [
    { scenario: 'two-worker', ordinal: 1, passed: true },
    { scenario: 'recovery-cancel', ordinal: 2, passed: true },
  ],
}), { stage: 'done', ordinal: null, paid_attempts: 0 });

assert.throws(() => nextStep({ agent: [{ ordinal: 1, passed: true }, { ordinal: 1, passed: true }], director: [], target: [] }),
  /duplicate agent ordinal 1/);

console.log('SWARM-25 live qualification resumes with at most one paid attempt');
