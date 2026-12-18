// Replayed events and repeated clicks must preserve one Notice and one answer.
'use strict';
const assert = require('assert/strict');
const { NoticeCenter } = require('../../extension/src/notice-center');

function center() {
  const c = new NoticeCenter();
  const run = { id: 'agent', task_id: 'task', title: 'Build docs' };
  c.model = { run: () => run, task: () => ({ prompt: 'From Overseer: build docs' }), state: { runs: [run] } };
  return c;
}
const event = (seq, kind, payload) => ({ seq, kind, payload, run_id: 'agent', ts_ms: seq });

(async () => {
  const c = center();
  const turn = event(1, 'turn_started', { turn: { n: 1 } });
  const limit = event(2, 'error', { class: 'quota', message: 'limit' });
  c.onEvent(turn); c.onEvent(limit);
  const ids = c.list.all().map(n => n.id);
  c.onEvent(turn); c.onEvent(limit);
  c.setSession({ messages: [] });
  assert.deepEqual(c.list.all().map(n => n.id), ids, 'reconnect replay keeps one limit per real turn');
  assert.equal(c.turns.get('agent'), 1);

  c.onEvent(event(3, 'permission', { request_id: 'first', tool: 'Bash' }));
  let finish;
  let sent = 0;
  c.answerer = async () => { sent++; await new Promise(resolve => { finish = resolve; }); };
  const first = c.answer('permission:agent:first', 'allow');
  const duplicate = c.answer('permission:agent:first', 'allow');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent, 1, 'concurrent clicks share delivery');
  await assert.rejects(c.answer('permission:agent:first', 'deny'), /already being delivered/);
  finish(); await Promise.all([first, duplicate]);
  await c.answer('permission:agent:first', 'allow');
  assert.equal(sent, 1, 'successful submission waits for daemon resolution without resending');
  c.setSession({ messages: [] });
  await c.answer('permission:agent:first', 'allow');
  assert.equal(sent, 1, 'repeated session snapshots do not rearm delivery');

  c.onEvent(event(4, 'permission', { request_id: 'second', tool: 'Bash' }));
  c.answerer = async () => { sent++; throw new Error('offline'); };
  await assert.rejects(c.answer('permission:agent:second', 'allow'), /offline/);
  c.answerer = async () => { sent++; };
  await c.answer('permission:agent:second', 'allow');
  assert.equal(sent, 3, 'a distinct request and a failed submission remain retryable');
  assert.equal(c.bubbled().filter(item => item.notice.kind === 'permission').length, 2, 'distinct decisions retain their cards');
  const native = (revision, tool) => ({ key: 'typed', lifecycle: 'pending', revision,
    bool_compatible: true, capability: { name: tool }, choices: [{ key: 'yes', label: 'Allow', effect: 'allow_once' }] });
  c.onEvent(event(5, 'pending_request', native(1, 'Bash')));
  await c.answer('request:agent:typed', 'choice:yes');
  const beforeRefresh = sent;
  c.onEvent(event(6, 'pending_request_changed', native(2, 'Bash')));
  await c.answer('request:agent:typed', 'choice:yes');
  assert.equal(sent, beforeRefresh, 'delivery metadata and repeated snapshots do not resubmit a native answer');
  c.onEvent(event(7, 'pending_request_changed', native(3, 'Write')));
  await c.answer('request:agent:typed', 'choice:yes');
  assert.equal(sent, beforeRefresh + 1, 'a materially changed offer stays actionable');
  c.onEvent(event(6, 'pending_request_changed', { key: 'typed', lifecycle: 'claimed' }));
  assert.equal(c.list.get('request:agent:typed').resolved, false, 'an old claim cannot settle a newer offer');
  c.onEvent(event(8, 'pending_request_changed', { key: 'typed', lifecycle: 'answered_awaiting_native' }));
  await assert.rejects(c.answer('request:agent:typed', 'choice:yes'), /Already answered/);
  c.onEvent(event(6, 'pending_request_changed', native(2, 'Bash')));
  assert.ok(c.list.get('request:agent:typed').resolved, 'an old snapshot cannot reopen accepted delivery');
  c.onEvent(event(9, 'permission', { request_id: 'retry', tool: 'Bash' }));
  let attempts = 0;
  c.answerer = async () => { attempts++; return { handled: true, delivery: 'not_written' }; };
  await c.answer('permission:agent:retry', 'allow');
  await c.answer('permission:agent:retry', 'allow');
  assert.equal(attempts, 2, 'an authoritative not-written receipt permits retry');
  c.answerer = async () => { attempts++; throw Object.assign(new Error('uncertain'), { delivery: 'uncertain' }); };
  await assert.rejects(c.answer('permission:agent:retry', 'allow'), /uncertain/);
  await assert.rejects(c.answer('permission:agent:retry', 'allow'), /uncertain/);
  assert.equal(attempts, 3, 'uncertain delivery waits for authority instead of sending twice');
  clearTimeout(c.timer);
  console.log('Notice delivery regression checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
