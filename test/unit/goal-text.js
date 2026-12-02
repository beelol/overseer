// AC-224/225: every client uses bounded, owner-facing goal state words.
const assert = require('assert');
const Goal = require('../../extension/media/goal-text.js');

for (const [state, label] of Object.entries({
  working: 'Working', done: 'Done', stuck: 'Stuck', waiting_on_you: 'Waiting on you',
  cleared: 'Cleared', paused: 'Paused', partial: 'Partly done',
})) assert.equal(Goal.state({ state }), label);

assert.equal(Goal.summary({ state: 'working', condition: 'Tests pass', reason: 'Two failures remain.' }), 'Working · Tests pass · Two failures remain.');
assert.equal(Goal.summary(null), '');
assert.equal(Goal.icon({ state: 'waiting_on_you' }), 'bell-dot');
const realNow = Date.now;
Date.now = () => 1_000_000;
assert.equal(Goal.when(990_000), 'just now');
assert.equal(Goal.when(880_000), '2 minutes ago');
Date.now = realNow;
console.log('goal states stay plain and complete');
