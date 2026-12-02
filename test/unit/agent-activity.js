const assert = require('assert');
const { Timeline, project } = require('../../extension/media/agent-activity');
const timeline = new Timeline();
const event = (seq, kind, payload, run_id = 'r-a') => ({ seq, kind, payload, run_id, ts: seq });
const projected = project(event(0, 'tool_result', { id: 'large', output: 'x'.repeat(50000), input: { content: 'private file body'.repeat(5000) } }));
assert(projected.payload.output_truncated);
assert.strictEqual(projected.payload.output.length, 8192);
assert(!JSON.stringify(projected).includes('private file body'), 'audit does not duplicate tool input bodies');
timeline.add(event(1, 'output', { text: 'I think I edited files', role: 'assistant' }));
assert.deepStrictEqual(timeline.rows(), [], 'assistant prose is not evidence of an action');
timeline.add(event(2, 'tool', { id: 't-1', name: 'Read', input: { file_path: 'a.txt' } }));
timeline.add(event(3, 'tool_result', { id: 't-1', status: 'completed' }));
timeline.add(event(3, 'tool_result', { id: 't-1', status: 'completed' }));
assert.deepStrictEqual(timeline.rows().map(r => [r.title, r.detail, r.state]), [['Read', 'a.txt', 'completed']]);
timeline.add(event(4, 'tool', { id: 't-1', name: 'Bash', input: { command: 'npm test' } }, 'r-child'), 'child');
timeline.add(event(5, 'tool_result', { id: 't-1', is_error: true, output: 'not ok: missing fixture' }, 'r-child'), 'child');
assert.strictEqual(timeline.rows().length, 2, 'tool identities are scoped to their actual agent');
assert.strictEqual(timeline.rows()[1].state, 'failed');
assert.strictEqual(timeline.rows()[1].actor, 'child');
assert.strictEqual(timeline.rows()[1].result, 'not ok: missing fixture', 'actual result evidence remains inspectable');
timeline.add(event(6, 'file_activity', { path: 'b.txt', action: 'write' }));
assert.strictEqual(timeline.rows()[2].detail, 'b.txt');
timeline.reset();
assert.deepStrictEqual(timeline.rows(), [], 'changing agents clears previous audit');
timeline.add(event(10, 'turn_started', { turn: { n: 1, prompt: 'Inspect the repository' } }));
timeline.add(event(11, 'tool', { id: 'read', name: 'Read', input: { file_path: 'README.md' } }));
timeline.add(event(12, 'turn_done', { ok: true, summary: 'Inspection finished' }));
timeline.add(event(13, 'turn_started', { turn: { n: 2, prompt: 'Check the tests' } }));
assert.deepStrictEqual(timeline.rows().filter(r => r.kind === 'turn').map(r => [r.title, r.state]),
  [['Turn 1', 'completed'], ['Turn 2', 'running']], 'completed and current turns remain distinct from chat');
timeline.add(event(14, 'status', { status: 'completed' }));
assert.strictEqual(timeline.rows().filter(r => r.kind === 'turn')[1].state, 'completed',
  'a generic execution settles through authoritative status even without native turn_done');
timeline.reset();
for (let i = 1; i <= 1100; i++) timeline.add(event(i, 'turn_started', { turn: { n: i } }));
assert.strictEqual(timeline.rows().length, 1100, 'older turns are not silently lost at one thousand events');
const bounded = new Timeline({ maxEntries: 1000 });
for (let i = 1; i <= 1100; i++) bounded.add(event(i, 'status', { status: 'running' }));
assert.strictEqual(bounded.rows().length, 1000, 'live audit memory stays explicitly bounded');
console.log('agent activity: real actions, scoped replay and bounded history passed');
// The daemon prunes action events but retains run.turns; earlier turn headers must survive.
const allTurns = [
  { id: 'old', run_id: 'r-a', n: 1, prompt: 'An earlier inspection', started_ms: 10, ended_ms: 20, status: 'completed' },
  { id: 'current', run_id: 'r-a', n: 2, prompt: 'The current work', started_ms: 30, ended_ms: null, status: 'running' },
];
const retained = new Timeline({ turns: allTurns });
assert.deepStrictEqual(retained.rows().filter(r => r.kind === 'turn').map(r => [r.title, r.state]),
  [['Turn 1', 'completed'], ['Turn 2', 'running']], 'every recorded turn remains visible after its action events are pruned');
retained.add(event(30, 'turn_started', { turn: { n: 2, prompt: 'The current work' } }));
retained.add(event(31, 'turn_done', { ok: true, summary: 'Finished now' }));
assert.deepStrictEqual(retained.rows().filter(r => r.kind === 'turn').map(r => [r.title, r.state]),
  [['Turn 1', 'completed'], ['Turn 2', 'completed']], 'live completion overrides the older turn-list snapshot without a duplicate header');
retained.reset();
assert.deepStrictEqual(retained.rows(), [], 'switching agents also clears persistent turn headers');
const longLive = new Timeline({ maxEntries: 2 });
longLive.add(event(1, 'turn_started', { turn: { n: 1, prompt: 'Keep this turn' } }));
longLive.add(event(2, 'turn_done', { ok: true }));
for (let i = 3; i < 8; i++) longLive.add(event(i, 'status', { status: 'running' }));
assert.strictEqual(longLive.rows().filter(r => r.kind === 'turn').length, 1,
  'the live action window cannot evict a recorded turn header');
longLive.reset({ retainTurns: true, turns: [{ ...allTurns[0], ended_ms: null, status: 'running', started_ms: 1 }] });
assert.strictEqual(longLive.rows().find(r => r.kind === 'turn').state, 'completed',
  'an older history snapshot cannot regress a retained completed turn during replay');
const retry = new Timeline({ turns: [{ ...allTurns[0], status: 'failed', ended_ms: 20 }], through: 5 });
retry.reset({ retainTurns: true, through: 7, turns: [{ ...allTurns[0], status: 'running', ended_ms: null }] });
assert.strictEqual(retry.rows()[0].state, 'running', 'a newer authoritative snapshot can reopen the same turn without changing its start time');
retry.add({ ...event(8, 'status', { status: 'failed' }), ts: 25 });
retry.reset({ retainTurns: true, through: 7, turns: [{ ...allTurns[0], status: 'running', ended_ms: null }] });
assert.strictEqual(retry.rows()[0].state, 'failed', 'a snapshot taken before a live result cannot overwrite that result');
const replacement = new Timeline({ turns: [{ ...allTurns[0], status: 'interrupted' }, allTurns[1]], through: 51 });
replacement.add(event(10, 'turn_started', { turn: { n: 1, prompt: 'An earlier inspection' } }));
replacement.add({ ...event(55, 'status', { status: 'completed' }), ts: 40 });
assert.deepStrictEqual(replacement.rows().filter(r => r.kind === 'turn').map(r => [r.title, r.state]),
  [['Turn 1', 'interrupted'], ['Turn 2', 'completed']], 'replaying an old start cannot redirect completion away from its newer replacement');
{
  // A session opened from plain Claude Code (G5): its earlier turns are numbered below 1; Audit
  // says where they came from instead of "Turn -1".
  const imported = new Timeline({ turns: [{ run_id: 'r-s', n: -1, prompt: 'explain the parser', status: 'completed', started_ms: 1 }, { run_id: 'r-s', n: 1, prompt: 'go on', status: 'completed', started_ms: 2 }] });
  assert.deepStrictEqual(imported.rows().filter(r => r.kind === 'turn').map(r => r.title), ['Earlier turn, from the session file', 'Turn 1']);
  console.log('ok  an imported turn is not "Turn -1"');
}
{
  // R11: one failure is one row (a limit reported as meter, error and result), and a merge is one
  // row that says where it landed, not "merge back" twice.
  const t = new Timeline();
  const ev = (seq, kind, payload) => ({ seq, kind, payload, run_id: 'r-m', ts: seq });
  t.add(ev(1, 'turn_started', { turn: { n: 1, prompt: 'go' } }));
  t.add(ev(2, 'error', { class: 'rate_limit', message: 'API Error: 429 rate limited' }));
  t.add(ev(3, 'error', { class: 'quota', message: 'Claude usage limit reached. Resets 5pm.' }));
  t.add(ev(4, 'error', { class: 'other', message: 'A different failure' }));
  t.add(ev(5, 'merge_back', { state: 'ready', target: 'main', branch: 'b' }));
  t.add(ev(6, 'merge_back', { state: 'merged', target: 'main', branch: 'b', commit: 'a70fff2c0ffee' }));
  const rows = t.rows().filter(r => r.kind !== 'turn').map(r => [r.title, r.detail, r.state]);
  assert.deepStrictEqual(rows, [['error', 'API Error: 429 rate limited', 'failed'], ['error', 'A different failure', 'failed'], ['Merged', 'Merged into main (a70fff2)', 'completed']]);
  t.add(ev(7, 'turn_started', { turn: { n: 2, prompt: 'again' } }));
  t.add(ev(8, 'error', { class: 'quota', message: 'Claude usage limit reached. Resets 5pm.' }));
  assert.strictEqual(t.rows().filter(r => r.title === 'error').length, 3, 'a new turn\'s failure is its own row');
  console.log('ok  Audit: one row per failure in a turn, one row per merge (R11)');
}
