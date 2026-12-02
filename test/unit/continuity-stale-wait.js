// Needs you drops an account-limit wait as soon as its agent stops waiting, even while the daemon's
// inventory still lists the wait (it forgets it on its next pass, with no event).
const assert = require('assert');
const text = require('../../extension/media/continuity-text.js');

const data = { settings: { retryForHours: 36 }, waiting: [{ run_id: 'r1', kind: 'quota', note: null }] };
const status = { r1: 'waiting_for_connection' };
const statusOf = id => status[id];

assert.strictEqual(text.needsYou(data, statusOf).title, '1 agent waiting for account allowance');
status.r1 = 'running';
assert.strictEqual(text.needsYou(data, statusOf), undefined, 'the agent runs again: no Needs you item');
assert.strictEqual(text.needsYou(data).title, '1 agent waiting for account allowance', 'without statuses the inventory is shown as is');
assert.strictEqual(text.needsYou(data, () => undefined).title, '1 agent waiting for account allowance', 'an unknown agent keeps its wait');

// Recovery expired: the failed agent still owns its wait and stays in Needs you.
status.r1 = 'failed';
assert.strictEqual(text.needsYou({ ...data, waiting: [{ run_id: 'r1', kind: 'quota', note: 'expired' }] }, statusOf).title, 'Agent cannot continue');

// Two waits, one ended: the count follows.
const two = { settings: {}, waiting: [{ run_id: 'a', kind: 'quota' }, { run_id: 'b', kind: 'quota' }] };
const s2 = { a: 'running', b: 'waiting_for_connection' };
const n = text.needsYou(two, id => s2[id]);
assert.strictEqual(n.count, 1); assert.strictEqual(n.run_id, 'b');
console.log('Needs you clears an ended account-limit wait: PASS');
