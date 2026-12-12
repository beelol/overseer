// Mods management uses daemon truth; previews cannot silently enable text.
const assert = require('assert');
const Module = require('module');
const { EventEmitter } = require('events');
const tests = []; const test = (name, fn) => tests.push([name, fn]);
const version = { id: 'clear-prose', version: '1', fingerprint: 'fp', source: 'bundled:clear-prose', manifest: { name: 'Clear prose', summary: '<script>bad</script>', homepage: 'javascript:bad' }, files: [] };
const list = () => ({ revision: 7, installed: [version], available_bundled: [version], bindings: [], support: { children: 'unknown', native_configuration: 'unverified' } });
const words = () => require('../../extension/src/mods-text');
const disposable = () => ({ dispose() {} });
let choice = true;
const executed = [];
const vscode = { workspace: { isTrusted: true, onDidGrantWorkspaceTrust: disposable }, ViewColumn: { Active: 1 }, commands: { executeCommand: async (...args) => executed.push(args) },
  Uri: { joinPath: (_, ...p) => ({ toString: () => p.join('/') }), parse: s => s }, env: { openExternal: async () => true },
  window: { showWarningMessage: async (_, __, yes) => choice ? yes : undefined, showOpenDialog: async () => undefined } };
function host() {
  const load = Module._load; Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
  let ModsPanel; try { ({ ModsPanel } = require('../../extension/src/mods')); } finally { Module._load = load; }
  const client = new EventEmitter(); client.connected = true; client.calls = [];
  client.request = async (method, params) => { client.calls.push({ method, params }); if (method === 'mods.list') return list(); if (method === 'mods.compare.list') return { experiments: [] }; if (method === 'mods.preview') return { id: 'preview1', operation: params.operation, version, contents: { 'style.md': '<img onerror=bad>' }, previous: [] }; return { revision: 8 }; };
  const h = new ModsPanel({ context: { subscriptions: [], extensionUri: {} }, client, model: { all: { runs: [], workspaces: [] } }, log() {} });
  h.data = list(); return { h, client };
}
test('desired differs from last accepted turn without claiming application', () => {
  const a = words().applied({ pending: true, desired: { versions: [version], decisions: [] }, last_turn: { outcome: 'transport_accepted', delivery: 'message_text', added_bytes: 120, applied_fingerprints: ['old'] } });
  assert.match(a.state, /Pending/); assert.match(a.last, /accepted/i); assert.match(a.desired, /Clear prose/); assert.match(a.coverage, /Not a native child/);
  const failed = words().applied({ pending: true, desired: { versions: [version], decisions: [] }, last_turn: { outcome: 'failed_before_effect', delivery: 'message_text', applied_fingerprints: ['fp'] } });
  assert.doesNotMatch(failed.last, /delivered|accepted/i);
});
test('native result delivery uses plain owner-facing language', () => {
  const a = words().applied({ desired: { versions: [], decisions: [] }, last_turn: { outcome: 'transport_accepted', delivery: 'native_result_transform' } });
  assert.strictEqual(a.last, 'Tool-result transformation accepted');
  assert.ok(!a.last.includes('native_result_transform'));
});
test('native system-prompt delivery uses plain owner-facing language', () => {
  const a = words().applied({ desired: { versions: [], decisions: [] }, last_turn: { outcome: 'transport_accepted', delivery: 'native_system_prompt', added_bytes: 81 } });
  assert.strictEqual(a.last, 'Native system prompt accepted · 81 added bytes');
  assert.ok(!a.last.includes('native_system_prompt'));
});
test('Trail context delivery and bypass remain explicit with exact evidence', () => {
  const context = { status: 'applied', indexed_revision: 'abc123', query: 'Find routeTask',
    sources: [{ kind: 'symbol', title: 'routeTask · function', pointer: 'src/router.js:L1-L4' }],
    returned_bytes: 412, added_bytes: 231, estimated_tokens: 58, freshness: 'fresh_exact_snapshot' };
  const on = words().applied({ desired: { versions: [], decisions: [] }, last_turn: {
    outcome: 'transport_accepted', delivery: 'per_turn_context', added_bytes: 231, context_delivery: context } });
  assert.strictEqual(on.last, 'Fresh Trail context accepted · 231 added bytes');
  assert.deepStrictEqual(on.context, context);
  const off = words().applied({ desired: { versions: [], decisions: [] }, last_turn: {
    outcome: 'transport_accepted', delivery: 'context_bypassed', context_delivery: { status: 'bypassed', bypass: 'timeout', added_bytes: 0 } } });
  assert.strictEqual(off.last, 'Trail context bypassed safely · timeout');
});
test('native child coverage names its immutable parent turn and applied fingerprint', () => {
  const a = words().applied({ pending: false, desired: { versions: [], decisions: [] }, last_turn: null,
    inheritance: { state: 'parent_turn_accepted', parent_turn_id: 'u-parent', plan_fingerprint: 'plan-parent', applied_fingerprints: ['caveman-fp'] } });
  assert.match(a.coverage, /u-parent/); assert.match(a.coverage, /caveman-fp/); assert.strictEqual(a.inheritedPlanFingerprint, 'plan-parent');
});
test('Applied exposes the exact stored turn-plan fingerprint', () => {
  const a = words().applied({ desired: { versions: [], decisions: [], execution_order: ['context_before_turn', 'results_before_next_input'] }, last_turn: {
    outcome: 'transport_accepted', delivery: 'message_text', plan_fingerprint: 'plan-exact' } });
  assert.strictEqual(a.planFingerprint, 'plan-exact');
  assert.deepStrictEqual(a.executionOrder, ['context_before_turn', 'results_before_next_input']);
});
test('unsupported decisions and next-thread changes stay explicit', () => {
  const a = words().applied({ pending: true, desired: { versions: [], decisions: [{ mod_id: 'clear-prose', status: 'unqualified', reason: 'Dynamic local model unsupported', delivery: 'unsupported', activation: 'next_thread', children: 'unknown' }] }, last_turn: null });
  assert.match(a.state, /thread/); assert.match(a.decisions[0], /unsupported/); assert.match(a.last, /No recorded/);
});
test('tool-result measurements stay scoped and keep provider usage unknown', () => {
  const a = words().applied({ desired: { versions: [], decisions: [] }, result_measurement: { raw_results: 2, transformed_results: 1, bypassed_results: 1, raw_bytes_for_transformed_results: 1000, replacement_bytes: 200, estimated_reduction_bytes: 800, estimated_reduction_percent: 80, reported_usage: { samples: 0, input_tokens: null, output_tokens: null, cached_input_tokens: null, reasoning_output_tokens: null, cost_usd: null }, reported_turn_tokens: null, reported_cache_usage: null, reported_cost: null, retrieval_overhead_bytes: 90 } });
  assert.strictEqual(a.measurement.estimated_reduction_percent, 80);
  assert.strictEqual(a.measurement.retrieval_overhead_bytes, 90);
});
test('library copy distinguishes installed from enabled and makes no savings claim', () => {
  const a = words().library(list()); assert.strictEqual(a[0].state, 'Installed; no enabled bindings'); assert.match(a[0].pin, /1.*fp/);
  assert.match(words().qualification(list()), /Trail Code can add bounded source-attributed context/); assert.match(words().qualification(list()), /OpenCode can also apply/); assert.match(words().qualification(list()), /separate from model usage and cost/);
  assert.match(words().qualification({ unavailable: [{ id: 'less-tool-noise', reason: 'Apple silicon is required' }] }), /unavailable.*Apple silicon is required/i);
});
test('host projects available bundles with the same reviewed support as installed versions', () => {
  const {h,client}=host(),sent=[];
  const skill={id:'tstack',fingerprint:'reviewed',manifest:{name:'tstack',summary:'native delivery qualification pending',skills:{entries:[{name:'council'}]}}};
  h.data={...list(),installed:[],available_bundled:[skill],support:{reviewed_skill_fingerprints:['reviewed'],native_skills:{'codex-app':'reviewed_tstack_process_roots'}}};
  h.panel={webview:{postMessage:message=>sent.push(message)}};h.push();
  assert.strictEqual(sent[0].library.length,0);assert.strictEqual(sent[0].catalog.length,1);
  assert.match(sent[0].catalog[0].skillSupport,/Codex/);assert(!sent[0].catalog[0].summary.includes('pending'));
  assert.strictEqual(skill.manifest.summary,'native delivery qualification pending');assert.strictEqual(client.calls.length,0,'publishing catalog does not mutate or start a run');
});
test('HTML and links reject active content', () => {
  assert.strictEqual(words().escape('<script>"&\''), '&lt;script&gt;&quot;&amp;&#39;');
  for (const v of ['javascript:alert(1)', 'file:///tmp/a', 'data:text/html,x', '//evil', 'https://u:p@host/']) assert.strictEqual(words().safeUrl(v), null);
  assert.strictEqual(words().safeUrl('https://example.com/docs'), 'https://example.com/docs');
});
test('preview installs only after confirmation and never binds', async () => {
  const { h, client } = host(); await h.handle({ action: 'preview', source: 'bundled:clear-prose', operation: 'install' }); assert.strictEqual(client.calls[0].method, 'mods.preview');
  choice = false; await h.handle({ action: 'install', previewId: 'preview1' }); assert.ok(!client.calls.some(c => c.method === 'mods.install'));
  choice = true; await h.handle({ action: 'install', previewId: 'preview1' }); assert.deepStrictEqual(client.calls.find(c => c.method === 'mods.install').params, { preview_id: 'preview1', fingerprint: 'fp', confirm: true }); assert.ok(!client.calls.some(c => c.method === 'mods.bind'));
});
test('update commits the confirmed preview through the declared install method', async () => {
  const { h, client } = host();
  await h.handle({ action: 'preview', source: 'bundled:clear-prose', operation: 'update' });
  assert.strictEqual(h.preview.operation, 'update');
  choice = false;
  await h.handle({ action: 'install', previewId: 'preview1' });
  assert.deepStrictEqual(client.calls.map(c => c.method), ['mods.preview']);
  choice = true;
  await h.handle({ action: 'install', previewId: 'preview1' });
  assert.deepStrictEqual(client.calls.filter(c => !['mods.list', 'mods.compare.list', 'mods.compare_skills.list', 'repo.added', 'mods.why', 'events.list'].includes(c.method)), [
    { method: 'mods.preview', params: { source: 'bundled:clear-prose', operation: 'update' } },
    { method: 'mods.install', params: { preview_id: 'preview1', fingerprint: 'fp', confirm: true, move_bindings: true } },
  ]);
  assert.strictEqual(h.preview, undefined);
});
test('stale UI revision is refused rather than silently rebased', async () => {
  const { h, client } = host(); await assert.rejects(h.handle({ action: 'bind', revision: 6, fingerprint: 'fp', scope: { kind: 'overseer' }, enabled: true }), /changed|refresh/i); assert.strictEqual(client.calls.length, 0);
  await h.handle({ action: 'bind', revision: 7, fingerprint: 'fp', scope: { kind: 'overseer' }, enabled: true }); const c = client.calls.find(c => c.method === 'mods.bind'); assert.strictEqual(c.params.expected_revision, 7); assert.strictEqual(c.params.binding.scope.kind, 'overseer');
});
test('untrusted workspace refuses forged mutation messages before RPC', async () => {
  const { h, client } = host(); vscode.workspace.isTrusted = false;
  try { for (const action of ['preview', 'install', 'bind', 'unbind', 'remove']) await assert.rejects(h.handle({ action }), /trusted workspace/i); assert.strictEqual(client.calls.length, 0); await h.handle({ action: 'refresh' }); assert.ok(client.calls.some(c => c.method === 'mods.list')); }
  finally { vscode.workspace.isTrusted = true; }
});
test('disconnect invalidates preview and reconnect reads authoritative state', async () => {
  const { h, client } = host(); await h.handle({ action: 'preview', source: 'bundled:clear-prose', operation: 'install' }); client.emit('disconnected');
  await assert.rejects(h.handle({ action: 'install', previewId: 'preview1' }), /preview|connect/i);
  client.connected = true; await h.refresh(); assert.strictEqual(h.data.revision, 7); h.dispose();
});
test('cancelled confirmation releases the webview loading state', async () => {
  const { h } = host(); const sent = []; h.panel = { webview: { postMessage: m => sent.push(m) } }; await h.handle({ action: 'preview', source: 'bundled:clear-prose', operation: 'install' }); sent.length = 0;
  choice = false; await h.handle({ action: 'install', previewId: 'preview1' }); assert.ok(sent.length, 'cancel must redraw so controls become usable again'); choice = true;
});
test('an older refresh cannot erase a newer mutation refusal', async () => {
  const { h, client } = host(); const sent = []; h.panel = { webview: { postMessage: m => sent.push(m) } };
  let finishList; client.request = async method => {
    if (method === 'mods.list') return await new Promise(resolve => { finishList = resolve; });
    if (method === 'events.list') return { events: [] };
    return {};
  };
  const older = h.refresh(); await new Promise(resolve => setImmediate(resolve));
  h.fail(new Error('Styles conflict: caveman, clear-prose')); finishList(list()); await older;
  assert.match(h.error || '', /Styles conflict/);
  assert.match(sent.at(-1).error || '', /Styles conflict/);
});
test('removal confirmation carries displayed revision and preserves scope until accepted', async () => {
  const { h, client } = host(); choice = false; await h.handle({ action: 'remove', revision: 7, fingerprint: 'fp' }); assert.ok(!client.calls.some(c => c.method === 'mods.remove'));
  choice = true; await h.handle({ action: 'remove', revision: 7, fingerprint: 'fp' }); assert.deepStrictEqual(client.calls.find(c => c.method === 'mods.remove').params, { mod_id: 'clear-prose', fingerprint: 'fp', confirm: true, expected_revision: 7 });
});
test('binding edits preserve owner filters and locks; unbind removes override', async () => {
  const { h, client } = host(); h.data.bindings = [{ id: 'b1', fingerprint: 'fp', scope: { kind: 'watchers' }, enabled: true, required: true, locked: true, filters: { harnesses: ['claude'], accounts: ['a1'], models: ['m1'] } }];
  await h.handle({ action: 'bind', revision: 7, bindingId: 'b1', fingerprint: 'fp', enabled: false }); const b = client.calls.find(c => c.method === 'mods.bind').params.binding; assert.strictEqual(b.locked, true); assert.strictEqual(b.required, true); assert.deepStrictEqual(b.filters.models, ['m1']); assert.strictEqual(b.scope.kind, 'watchers');
  h.data.bindings = [{ id: 'b1' }]; await h.handle({ action: 'unbind', revision: 7, bindingId: 'b1' }); assert.deepStrictEqual(client.calls.find(c => c.method === 'mods.unbind').params, { binding_id: 'b1', expected_revision: 7 });
});
test('unsafe external links never reach VS Code opener', async () => { const { h } = host(); await assert.rejects(h.handle({ action: 'link', url: 'javascript:alert(1)' }), /HTTP/); });
test('a run without a snapshot never claims matching delivery', () => { const a = words().applied({ pending: false, desired: { versions: [], decisions: [] }, last_turn: null }); assert.doesNotMatch(a.state, /match/); assert.match(a.last, /No recorded/); });
test('prepared and uncertain snapshots never read as accepted delivery', () => {
  for (const outcome of ['prepared', 'uncertain_after_effect']) { const a = words().applied({ pending: true, desired: { versions: [], decisions: [] }, last_turn: { outcome, delivery: 'message_text' } }); assert.doesNotMatch(a.last, /accepted by transport|text delivered/i); }
});
test('untitled runs retain their selector with a readable display name', () => {
  const { h } = host(); const sent = [];
  h.panel = { webview: { postMessage: m => sent.push(m) } };
  h.model.all.runs = [{ id: 'r-123456abcdef', title: '' }]; h.push();
  assert.deepStrictEqual(sent[0].runs, [{ id: 'r-123456abcdef', title: 'Untitled agent' }]);
});
test('Compare Mods pins the selected route and exact installed roles before one advance', async () => {
  const { h, client } = host();
  const trail = { ...version, id: 'trail-code', fingerprint: 'trail-fp' }, rtk = { ...version, id: 'less-tool-noise', fingerprint: 'rtk-fp' };
  h.data.installed = [trail, rtk]; h.model.all.profiles = [{ id: 'personal', name: 'Personal', harness: 'opencode' }];
  client.request = async (method, params) => { client.calls.push({ method, params });
    if (method === 'mods.compare.create') return { id: 'cmp-1' };
    if (method === 'mods.compare.list') return { experiments: [] };
    if (method === 'mods.list') return h.data;
    if (method === 'events.list') return { events: [] };
    return {};
  };
  await h.handle({ action: 'compareCreate', repo: '/repo', profile_id: 'personal', model: 'gpt-5.6-luna', effort: 'low', permission_mode: 'workspace-write', context_limit: 64000, prompt: 'Frozen task' });
  const created = client.calls.find(c => c.method === 'mods.compare.create');
  assert.deepStrictEqual(created.params, { repo: '/repo', commit: 'HEAD', prompt: 'Frozen task', harness: 'opencode', profile_id: 'personal', model: 'gpt-5.6-luna', effort: 'low', permission_mode: 'workspace-write', context_limit: 64000, trail_fingerprint: 'trail-fp', rtk_fingerprint: 'rtk-fp', style_fingerprint: undefined });
  assert.deepStrictEqual(client.calls.find(c => c.method === 'mods.compare.advance').params, { experiment_id: 'cmp-1' });
  executed.length = 0; await h.handle({ action: 'openRun', runId: 'r-arm' });
  assert.deepStrictEqual(executed, [['overseer.selectRun', 'r-arm']]);
});
test('Compare Mods forwards one explicit native skill pin without inheriting scope bindings', async () => {
  const { h, client } = host();
  const skills = { ...version, id: 'tstack', fingerprint: 'skills-fp', manifest: { name: 'tstack', skills: { entries: [{ name: 'council' }] } } };
  h.data.installed = [{ ...version, id: 'trail-code', fingerprint: 'trail-fp' }, { ...version, id: 'less-tool-noise', fingerprint: 'rtk-fp' }, skills];
  h.model.all.profiles = [{ id: 'personal', harness: 'opencode' }];
  client.request = async (method, params) => { client.calls.push({method, params}); if (method === 'mods.compare.create') return {id: 'cmp-skills'}; if (method === 'mods.list') return h.data; if (method === 'mods.compare.list') return {experiments: []}; return {}; };
  await h.handle({action:'compareCreate',repo:'/repo',profile_id:'personal',skill_fingerprint:'skills-fp',prompt:'Frozen'});
  assert.strictEqual(client.calls.find(c => c.method === 'mods.compare.create').params.skill_fingerprint, 'skills-fp');
});
(async () => { let failed = 0; for (const [name, fn] of tests) { try { await fn(); console.log('PASS', name); } catch (e) { failed++; console.error('FAIL', name, e.message); } } console.log(`${tests.length - failed}/${tests.length} Mods checks passed`); process.exitCode = failed ? 1 : 0; })();
