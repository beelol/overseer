// AC274 actual VS Code host and on-screen target boundaries. No daemon/provider/UI process.
const assert = require('node:assert/strict');
const Module = require('node:module');
const opened = [];
const vscode = { workspace: { isTrusted: true }, Uri: { parse: value => value }, env: { openExternal: async value => { opened.push(value); return true; } } };
const load = Module._load;
Module._load = function(name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
let handleRunMessage;
try { ({ handleRunMessage } = require('../../extension/src/run-actions')); } finally { Module._load = load; }
const { nativeRequestTarget } = require('../../extension/src/on-screen');
const checks = []; const test = (name, fn) => checks.push([name, fn]);
const item = (key = 'opaque-a', revision = 4, lifecycle = 'pending') => ({ key, revision, run_id: 'a', process_run_id: 'a', lifecycle,
  family: 'command', default_to_no: true, suppress_always: true, bool_compatible: false, reason_code: 'ready', target: '/synthetic/site',
  choices: [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once' }, { key: 'choice-1', label: 'Deny', effect: 'deny' }] });
const urlItem = () => ({ ...item(), family: 'url', reason_code: 'external_authority_required', target: undefined,
  external_step: { kind: 'url', label: 'Open required step', site: 'site-a.test' },
  choices: [{ key: 'choice-0', label: 'Decline', effect: 'deny' }, { key: 'choice-1', label: 'Cancel', effect: 'cancel' }] });
function host(items = [item()]) {
  const calls = []; let refresh = 0;
  const run = { id: 'a', pending_requests: items, attention: { kind: 'native_request', typed_native: true, request_id: 'opaque-a', revision: 4 } };
  return { calls, run, get refresh() { return refresh; }, env: { client: { connected: true, request: async (method, params) => { calls.push({ method, params }); return { delivery: 'written', lifecycle: 'answered_awaiting_native' }; } }, model: { run: id => id === 'a' ? run : undefined, scheduleRefresh() { refresh++; } } } };
}
const message = () => ({ type: 'nativeAnswer', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-1' } });
test('actual host emits exact opaque key/revision on the panel run, without caller actor/run authority', async () => {
  const h = host(); assert.deepEqual(await handleRunMessage(h.env, 'a', message(), () => {}), { handled: true, delivery: 'written' });
  assert.deepEqual(h.calls, [{ method: 'run.request.answer', params: { run_id: 'a', request_key: 'opaque-a', revision: 4, answer: { kind: 'choice', choice_key: 'choice-1' } } }]);
  assert.equal(h.refresh, 1);
});
test('delegated native item uses display ownership, never its private process run', async () => {
  const h = host([{ ...item(), process_run_id: 'child-process' }]); assert.deepEqual(await handleRunMessage(h.env, 'a', message(), () => {}), { handled: true, delivery: 'written' });
  assert.equal(h.calls[0].params.run_id, 'a'); assert.equal(h.calls[0].params.request_key, 'opaque-a'); assert.ok(!JSON.stringify(h.calls).includes('child-process'));
});
test('forged typed mutation in an untrusted workspace refuses before RPC', async () => {
  const h = host(); vscode.workspace.isTrusted = false;
  try { await assert.rejects(handleRunMessage(h.env, 'a', message(), () => {}), /trusted/i); assert.equal(h.calls.length, 0); }
  finally { vscode.workspace.isTrusted = true; }
});
test('old closure cannot attach its answer to a later revision or another request', async () => {
  for (const items of [[item('opaque-a', 5)], [item('opaque-b', 4)], []]) {
    const h = host(items); await assert.rejects(handleRunMessage(h.env, 'a', message(), () => {}), /changed|pending|stale/i); assert.equal(h.calls.length, 0);
  }
});
test('claimed, uncertain and terminal descriptors never produce a fresh host send', async () => {
  for (const state of ['claimed', 'uncertain', 'native_resolved', 'cancelled', 'process_ended', 'process_unknown']) {
    const h = host([item('opaque-a', 4, state)]); await assert.rejects(handleRunMessage(h.env, 'a', message(), () => {}), /pending|changed|resolved/i); assert.equal(h.calls.length, 0);
  }
});
test('unknown opaque choice and extra authority fields are rejected before RPC', async () => {
  for (const patch of [{ answer: { kind: 'choice', choice_key: 'not-offered' } }, { actor: { origin: 'local_owner' } }, { run_id: 'b' }, { revision: 4.5 }, { answer: { kind: 'choice', choice_key: 'choice-1', native_id: 7 } }]) {
    const h = host(); await assert.rejects(handleRunMessage(h.env, 'a', { ...message(), ...patch }, () => {}), /invalid|choice|revision|authority/i); assert.equal(h.calls.length, 0);
  }
});
test('legacy boolean webview shortcut cannot answer a typed native attention', async () => {
  const h = host(); await assert.rejects(handleRunMessage(h.env, 'a', { type: 'permission', request_id: 'opaque-a', allow: true }, () => {}), /native|typed/i); assert.equal(h.calls.length, 0);
});
test('ordinary nonnative legacy permission control remains functional', async () => {
  const h = host([]); h.run.attention = { kind: 'permission', request_id: 'legacy-7' };
  assert.equal(await handleRunMessage(h.env, 'a', { type: 'permission', request_id: 'legacy-7', allow: false }, () => {}), true);
  assert.deepEqual(h.calls, [{ method: 'run.permission', params: { run_id: 'a', request_id: 'legacy-7', allow: false } }]);
});
test('keyboard target counts two native requests on the same visible agent independently', () => {
  const run = { id: 'a', pending_requests: [item(), item('opaque-b', 8)] };
  const target = nativeRequestTarget([run], ['a'], r => r.id);
  assert.equal(target.run, undefined); assert.deepEqual(target.choose.map(x => [x.run.id, x.request.key, x.request.revision]), [['a', 'opaque-a', 4], ['a', 'opaque-b', 8]]);
});
test('keyboard target includes structured/native attention and excludes terminal history', () => {
  const run = { id: 'a', pending_requests: [{ ...item(), family: 'questions', bool_compatible: false }, item('old', 1, 'cancelled')] };
  const target = nativeRequestTarget([run], ['a'], r => r.id);
  assert.equal(target.run.id, 'a'); assert.equal(target.request.key, 'opaque-a');
  assert.deepEqual(nativeRequestTarget([{ ...run, pending_requests: [item('old', 1, 'cancelled')] }], ['a'], r => r.id), { none: true });
});
test('pre-RPC host rejection sends a typed not-sent outcome with no private fields', async () => {
  const h=host(); h.env.client.connected=false; const replies=[];
  await assert.rejects(handleRunMessage(h.env,'a',message(),m=>replies.push(m)),/connection/i);
  assert.deepEqual(replies,[{type:'nativeAnswerStatus',run_id:'a',request_key:'opaque-a',revision:4,delivery:'not_sent'}]); assert.equal(h.calls.length,0);
});
test('uncertain RPC error never echoes arbitrary error/private text or reports not-sent', async () => {
  const h=host(); const replies=[];h.env.client.request=async()=>{throw new Error('SYNTHETIC_PRIVATE_ERROR');};
  await assert.rejects(handleRunMessage(h.env,'a',message(),m=>replies.push(m)),/uncertain/i);
  assert.deepEqual(replies,[{type:'nativeAnswerStatus',run_id:'a',request_key:'opaque-a',revision:4,delivery:'uncertain'}]);assert.ok(!JSON.stringify(replies).includes('SYNTHETIC_PRIVATE_ERROR'));
});
test('the native delivery receipt reaches a bubbled action, including not-written delivery', async () => {
  const h = host();
  h.env.client.request = async () => ({ delivery: 'not_written', lifecycle: 'pending' });
  const result = await handleRunMessage(h.env, 'a', message(), () => {});
  assert.deepEqual(result, { handled: true, delivery: 'not_written' });
});
test('explicit refresh queries authoritative run.requests before offering a replacement descriptor', async () => {
  const h=host();const replies=[];h.env.client.request=async(method,params)=>{h.calls.push({method,params});return {requests:[item('opaque-a',5)]};};
  assert.equal(await handleRunMessage(h.env,'a',{type:'nativeRefresh',request_key:'opaque-a',revision:4},m=>replies.push(m)),true);
  assert.deepEqual(h.calls,[{method:'run.requests',params:{run_id:'a'}}]);assert.deepEqual(replies,[{type:'nativeRequestRefresh',run_id:'a',request_key:'opaque-a',revision:4,request:item('opaque-a',5)}]);
});
test('actual tile routing envelope reaches native answer without permitting forged other-run scope', async()=>{
 const h=host();assert.deepEqual(await handleRunMessage(h.env,'a',{...message(),runId:'a',scope:'tile'},()=>{}),{handled:true,delivery:'written'});assert.equal(h.calls.length,1);
 const other=host();await assert.rejects(handleRunMessage(other.env,'a',{...message(),runId:'b',scope:'tile'},()=>{}),/authority|invalid/i);assert.equal(other.calls.length,0);
});
test('external native URL opens only after exact current local request lookup and does not answer it', async()=>{
  opened.length=0; const h=host([urlItem()]);
  h.env.client.request=async(method,params)=>{h.calls.push({method,params});return {request_key:'opaque-a',revision:4,url:'https://site-a.test/authorize?opaque=fixture'};};
  assert.equal(await handleRunMessage(h.env,'a',{type:'nativeOpenExternal',request_key:'opaque-a',revision:4},()=>{}),true);
  assert.deepEqual(h.calls,[{method:'run.request.external',params:{run_id:'a',request_key:'opaque-a',revision:4}}]);
  assert.deepEqual(opened,['https://site-a.test/authorize?opaque=fixture']); assert.equal(h.refresh,0);
});
test('external native URL refuses stale, untrusted and non-web results before opening', async()=>{
  for (const [items,patch] of [[[urlItem()],{revision:5}],[[item()],{}]]) {
    opened.length=0; const h=host(items);
    await assert.rejects(handleRunMessage(h.env,'a',{type:'nativeOpenExternal',request_key:'opaque-a',revision:4,...patch},()=>{}),/changed|pending|external/i);
    assert.equal(h.calls.length,0); assert.equal(opened.length,0);
  }
  opened.length=0; const h=host([urlItem()]); h.env.client.request=async(method,params)=>{h.calls.push({method,params});return {request_key:'opaque-a',revision:4,url:'javascript:fixture'};};
  await assert.rejects(handleRunMessage(h.env,'a',{type:'nativeOpenExternal',request_key:'opaque-a',revision:4},()=>{}),/invalid/i);
  assert.equal(opened.length,0);
  vscode.workspace.isTrusted=false;
  try { const other=host([urlItem()]); await assert.rejects(handleRunMessage(other.env,'a',{type:'nativeOpenExternal',request_key:'opaque-a',revision:4},()=>{}),/trusted/i); assert.equal(other.calls.length,0); }
  finally { vscode.workspace.isTrusted=true; }
});
(async () => { let failed = 0; for (const [name, fn] of checks) { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.error('FAIL', name, e.stack); } } console.log(`${checks.length-failed}/${checks.length} native host/keyboard boundary checks passed`); process.exitCode = failed ? 1 : 0; })();
