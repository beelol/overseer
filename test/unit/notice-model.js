// Notices: one shape for everything an agent
// tells the owner, read from the daemon's events, and the one policy for what bubbles into
// Overseer's own chat. Run: node test/unit/notice-model.js
const assert = require('assert/strict');
const fs = require('fs'), path = require('path');
const M = require('../../extension/media/notice-model.js');
const { NoticeCenter } = require('../../extension/src/notice-center');
let passed = 0;
const queue = [];
const ok = (name, fn) => queue.push([name, fn]);

ok('a Notice has every field, and an unknown kind is refused', () => {
  const n = M.make({ id: 'x', run_id: 'r1', kind: 'failed', created_at: 5 });
  assert.deepEqual(Object.keys(n), ['id', 'run_id', 'kind', 'title', 'body', 'actions', 'created_at', 'resolved', 'started_by', 'data']);
  assert.equal(n.title, 'Failed'); assert.equal(n.resolved, false); assert.equal(n.started_by, 'user');
  assert.throws(() => M.make({ id: 'x', kind: 'toast' }), /unknown notice kind/);
  assert.throws(() => M.make({ kind: 'failed' }), /needs an id/);
  assert.deepEqual(M.KINDS, ['permission', 'question', 'stopped', 'finished', 'failed', 'out_of_usage', 'limit', 'switched', 'routed', 'compacted', 'problem']);
  // Owner: Overseer has no trust card of its own. A harness's own question about trust is a question like any other (below).
  assert.throws(() => M.make({ id: 'x', kind: 'trust' }), /unknown notice kind/);
  assert.equal(M.trust, undefined);
});

const ev = (kind, payload, extra = {}) => ({ seq: 7, ts_ms: 1000, run_id: 'r1', kind, payload, ...extra });
ok('the daemon events become Notices of each kind', () => {
  const ctx = { title: 'Fix login', startedBy: 'overseer' };
  const perm = M.fromEvent(ev('permission', { request_id: 'q1', tool: 'Bash' }), ctx);
  assert.equal(perm.kind, 'permission'); assert.equal(perm.title, 'Fix login asks to use Bash'); assert.equal(perm.id, 'permission:r1:q1'); assert.equal(perm.started_by, 'overseer');
  assert.deepEqual(perm.actions.map(a => [a.id, a.message]), [['allow', { type: 'permission', request_id: 'q1', allow: true }], ['deny', { type: 'permission', request_id: 'q1', allow: false }]], "its answers are the agent card's own messages");
  assert.deepEqual(M.fromEvent(ev('permission', { request_id: 'q4', tool: 'Bash', always: { label: 'Bash(npm test)' } }), ctx).actions.map(a => a.id), ['allow', 'always', 'deny']);
  assert.equal(M.fromEvent(ev('permission', { request_id: 'q2', kind: 'question' }), ctx).kind, 'question');
  assert.equal(M.fromEvent(ev('permission', { request_id: 'q3', auto_allowed: 'overseer' }), ctx), undefined, "the daemon's own allowed tool waits for nobody");
  assert.equal(M.fromEvent(ev('pending_request', { key: 'k', lifecycle: 'pending', bool_compatible: true, capability: { name: 'Edit' } }), ctx).kind, 'permission');
  assert.equal(M.fromEvent(ev('pending_request', { key: 'k', lifecycle: 'pending' }), ctx).kind, 'question');
  const asks = M.fromEvent(ev('pending_request_changed', { key: 'k', revision: 3, lifecycle: 'pending', choices: [{ key: 'send', effect: 'submit' }], input: { kind: 'questions', fields: [{ key: 'f', label: 'Which build?', options: [{ key: 'a', label: 'Foreground' }, { key: 'b', label: 'Skip' }] }] } }), ctx);
  assert.equal(asks.title, 'Fix login asks: Which build?');
  assert.equal(asks.data.relayed, true, "an agent's question reaches Overseer's chat as the daemon's own relay (worded answers)");
  assert.deepEqual(asks.actions.map(a => [a.label, a.message]), [['1. Foreground', { type: 'nativeAnswer', request_key: 'k', revision: 3, answer: { kind: 'choice', choice_key: 'send', fields: { f: { options: ['a'] } } } }], ['2. Skip', { type: 'nativeAnswer', request_key: 'k', revision: 3, answer: { kind: 'choice', choice_key: 'send', fields: { f: { options: ['b'] } } } }]], "a native question's options answer it as its own card does");
  assert.deepEqual(M.fromEvent(ev('pending_request', { key: 'y', revision: 1, lifecycle: 'pending', bool_compatible: true, choices: [{ key: 'yes', label: 'Allow' }, { key: 'no', label: 'Deny' }] }), ctx).actions.map(a => a.message.answer), [{ kind: 'choice', choice_key: 'yes' }, { kind: 'choice', choice_key: 'no' }]);
  assert.deepEqual(M.fromEvent(ev('pending_request', { key: 'f', revision: 1, lifecycle: 'pending', choices: [{ key: 'send', effect: 'submit' }], input: { kind: 'form', fields: [{ key: 'a' }, { key: 'b' }] } }), ctx).actions, [], 'a form is answered in its own card');
  assert.equal(M.fromEvent(ev('pending_request', { key: 'k', lifecycle: 'answered_awaiting_native' }), ctx), undefined);
  assert.equal(M.fromEvent(ev('status', { status: 'completed' }), ctx).kind, 'finished');
  const failed = M.fromEvent(ev('status', { status: 'failed', reason: 'exit 1\nmore' }), ctx);
  assert.equal(failed.kind, 'failed'); assert.equal(failed.body, 'exit 1');
  assert.equal(M.fromEvent(ev('status', { status: 'interrupted' }), ctx).kind, 'stopped');
  assert.equal(M.fromEvent(ev('status', { status: 'running' }), ctx), undefined);
  const limit = M.fromEvent(ev('trouble', { kind: 'limit', resets_text: 'at 3 PM' }), ctx);
  assert.equal(limit.kind, 'limit'); assert.equal(limit.body, 'Resets at 3 PM');
  const said = M.fromEvent(ev('error', { class: 'quota', message: 'limit' }), { ...ctx, turn: 2 });
  assert.equal(said.kind, 'limit'); assert.equal(said.id, 'limit:r1:2', "the harness's limit error and the daemon's reading are one Notice per turn");
  assert.equal(M.fromEvent(ev('trouble', { kind: 'limit' }), { ...ctx, turn: 2 }).id, said.id);
  assert.equal(M.fromEvent(ev('error', { class: 'auth', message: 'signed out' }), ctx), undefined, 'a failure is said by the run that failed');
  const sw = M.fromEvent(ev('account_switch', { to: { group: 'Work', account: 'Pro' }, why: 'the limit was reached' }), ctx);
  assert.equal(sw.kind, 'switched'); assert.equal(sw.title, 'Switched this agent to Work · Pro'); assert.equal(sw.resolved, 'done');
  assert.deepEqual(sw.data.to, { group: 'Work', account: 'Pro', harness: '' }, 'what its card draws');
  assert.equal(M.fromEvent(ev('output', { text: 'hi' }), ctx), undefined);
  assert.equal(M.fromEvent(ev('notice', { notice: { id: 'n1', kind: 'failed', run_id: 'r1' } })).id, 'n1', "a window's own Notice event carries it whole");
  assert.equal(perm.created_at, 1000, 'its time is the event time');
});

ok('an answer settles the notice it answers', () => {
  assert.deepEqual(M.resolution(ev('permission_answered', { request_id: 'q1', allow: true })), { id: 'permission:r1:q1', resolved: 'allowed' });
  assert.deepEqual(M.resolution(ev('permission_answered', { request_id: 'q1', allow: false })), { id: 'permission:r1:q1', resolved: 'denied' });
  assert.deepEqual(M.resolution(ev('pending_request_changed', { key: 'k', lifecycle: 'native_resolved' })), { id: 'request:r1:k', resolved: 'native_resolved' });
  assert.equal(M.resolution(ev('pending_request_changed', { key: 'k', lifecycle: 'pending' })), undefined);
  const list = new M.NoticeList();
  list.add(M.fromEvent(ev('permission', { request_id: 'q1', tool: 'Bash' })));
  assert.equal(list.waiting().length, 1);
  assert.equal(list.resolve('permission:r1:q1', 'allowed').resolved, 'allowed');
  assert.equal(list.resolve('permission:r1:q1', 'denied'), undefined, 'settled once');
  assert.equal(list.waiting().length, 0);
  list.add(M.fromEvent(ev('permission', { request_id: 'q1', tool: 'Bash' }, { ts_ms: 9000 })));
  assert.equal(list.get('permission:r1:q1').resolved, 'allowed', 'a replay keeps how it ended');
  assert.equal(list.get('permission:r1:q1').created_at, 1000, 'and its first time');
});

ok('who started the task: Overseer by its prompt mark or its watcher role, else the owner', () => {
  assert.equal(M.startedBy({ task: { prompt: 'From Overseer: add tests' } }), 'overseer');
  assert.equal(M.startedBy({ run: { id: 'w' }, oversight: { w: { role: 'watcher' } } }), 'overseer');
  assert.equal(M.startedBy({ task: { prompt: 'add tests' } }), 'user');
  assert.equal(M.startedBy(), 'user');
  const session = fs.readFileSync(path.join(__dirname, '../../daemon/src/overseer/session.rs'), 'utf8');
  assert(session.includes(`pub const FROM_OVERSEER: &str = "${M.FROM_OVERSEER}";`), "the daemon's mark is the one the model reads");
});

ok("the bubbling table: one rule per kind", () => {
  const of = (kind, data) => M.make({ id: kind, run_id: 'r1', kind, started_by: 'overseer', data });
  assert.deepEqual(Object.keys(M.BUBBLES).sort(), [...M.KINDS].sort(), 'every kind has its rule');
  assert.equal(M.bubbles(of('permission')), true, 'a permission waits for the owner');
  assert.equal(M.bubbles(of('question')), true, 'a question waits for the owner');
  assert.equal(M.bubbles(of('failed')), true, 'a failure ends its work');
  assert.equal(M.bubbles(of('stopped')), true, 'a stop ends its work');
  assert.equal(M.bubbles(of('finished')), true, 'a finish ends its work');
  assert.equal(M.bubbles(of('out_of_usage')), true, 'out of usage with no account available: it is stuck');
  assert.equal(M.bubbles(of('limit')), false, 'a limit Continuity moves past by itself');
  assert(Object.values(M.BUBBLES).every(v => typeof v === 'boolean'), 'a plain table: kind to yes or no');
  const shared = JSON.parse(fs.readFileSync(path.join(__dirname, '../../protocol/notice-bubbles.json'), 'utf8')).bubbles;
  assert.deepEqual(M.BUBBLES, shared, "the one table: the daemon reads protocol/notice-bubbles.json (overseer/bubbling.rs), this copy is equal");
  assert.equal(M.bubbles(of('switched')), false, 'a Continuity switch');
  assert.equal(M.bubbles(of('compacted')), false, "the tool's own compaction waits for nobody and ends nothing");
});

ok('a compaction the tool reported is one Notice, with only what it reported', () => {
  // The daemon's `context` event for each pinned harness (fixtures/harness-compaction/cases.json).
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/harness-compaction/cases.json'), 'utf8'));
  const said = (harness, expect) => M.fromEvent(ev('context', { harness, compacted: true, ...expect }, { seq: 41 }), { title: 'Fix login', startedBy: 'overseer' });
  const claude = said('claude', cases.claude.auto.expect);
  assert.equal(claude.kind, 'compacted'); assert.equal(claude.id, 'compacted:r1:41');
  assert.equal(claude.title, 'Conversation compacted (auto) · 180k → 30k tokens', "Claude Code's trigger and its tokens before and after");
  assert.equal(claude.resolved, 'done', 'it waits for nobody'); assert.deepEqual(claude.actions, []);
  assert.deepEqual(claude.data, { harness: 'claude', trigger: 'auto', pre_tokens: 180412, post_tokens: 30218 });
  assert.equal(said('claude', cases.claude.manual.expect).title, 'Conversation compacted (manual) · 97k → 18k tokens');
  // Recorded: Codex's app server reports neither a trigger nor token counts, OpenCode its trigger only.
  assert.equal(said('codex-app', cases['codex-app-server'].manual.expect).title, 'Conversation compacted', 'Codex reports neither a trigger nor token counts');
  assert.equal(said('opencode-serve', cases['opencode-serve'].manual.expect).title, 'Conversation compacted (manual)', 'OpenCode reports its trigger only');
  assert.equal(said('opencode-serve', { trigger: 'auto' }).title, 'Conversation compacted (auto)', 'its own compaction says so');
  assert.equal(said('claude', { pre_tokens: 1250000 }).title, 'Conversation compacted · from 1.3M tokens', 'the tokens before alone');
  assert.equal(said('claude', { trigger: 'reactive', post_tokens: 5 }).title, 'Conversation compacted', 'a trigger or a count alone that nobody typed is not said');
  assert.equal(M.fromEvent(ev('context', { harness: 'claude', used: 124000, window: 200000 })), undefined, 'a context reading is the meter, not a Notice');
  assert.equal(M.bubbles(claude), false, "even for a task Overseer started, it stays in the agent's chat");
});


ok("a route pick is one Notice in the agent's chat, with route picking's own reason", () => {
  const shared = JSON.parse(fs.readFileSync(path.join(__dirname, '../../protocol/route-reasons.json'), 'utf8'));
  delete shared.about;
  assert.deepEqual(M.ROUTE_WORDS, shared, 'the one table: the daemon reads protocol/route-reasons.json (overseer/session.rs), this copy is equal');
  const accounts = { 'p-personal': { group: 'Personal', account: '' }, 'p-work': { group: 'Work', account: 'ChatGPT B' } };
  const ctx = { startedBy: 'user', account: id => accounts[id] };
  const luna = { id: 'p-personal/gpt-6-luna/low', profile_id: 'p-personal', model: 'gpt-6-luna', effort: 'low', harness: 'codex-app' };
  // Auto's dispatch of a bounded browser check, as the daemon records it (server.rs auto.dispatch trace).
  const sent = M.fromEvent(ev('auto_decision', { decision: { work_unit_id: 'browser-1', selected: luna.id, reason: 'cold_start_consumption_unknown', basis: 'lowest_rate_in_tier', exclusions: [] },
    selected_route: luna, requirements: { min_tier: 'light', task_class: 'browser_check', required_tools: [] }, selection_input: { work: { min_tier: 'light', task_class: 'browser_check' }, routes: [luna] } }), ctx);
  assert.equal(sent.kind, 'routed'); assert.equal(sent.id, 'routed:r1:7'); assert.equal(sent.resolved, 'done', 'it waits for nobody');
  assert.equal(sent.title, 'Sent the browser check to gpt-6-luna (low) on Personal');
  assert.equal(sent.body, 'a bounded check, the cheapest fit; how much it will use is not known yet');
  assert.deepEqual(sent.data.route, { model: 'gpt-6-luna', effort: 'low', harness: 'codex-app', profile_id: 'p-personal' });
  // The agent's own task (an Auto root: no unit requirements), with the reason alone when no rate decided.
  const sol = { id: 'p-work/gpt-6.1-sol/medium', profile_id: 'p-work', model: 'gpt-6.1-sol', effort: 'medium' };
  const root = M.fromEvent(ev('auto_decision', { decision: { work_unit_id: 'root', selected: sol.id, reason: 'eligible_task_suitable_default' }, selection_input: { work: { min_tier: 'general' }, routes: [sol] } }), ctx);
  assert.equal(root.title, 'Started this agent on gpt-6.1-sol (medium) on Work · ChatGPT B', 'the route is found among the recorded candidates');
  assert.equal(root.body, 'the recommended default for this kind of work, with allowance left');
  // Nothing fits: said as such, with the reason; an unknown account is not named.
  const none = M.fromEvent(ev('auto_decision', { decision: { work_unit_id: 'diag', selected: null, reason: 'no_eligible_route' }, requirements: { min_tier: 'frontier', task_class: 'difficult_diagnosis' }, selection_input: { work: { min_tier: 'frontier', task_class: 'difficult_diagnosis' }, routes: [] } }), ctx);
  assert.equal(none.title, 'Did not send the diagnosis'); assert.equal(none.body, 'no signed-in account fits');
  const plain = M.fromEvent(ev('auto_decision', { decision: { selected: 'x', reason: 'something new' }, requirements: {}, selected_route: { model: 'm', effort: 'high', profile_id: 'elsewhere' } }), ctx);
  assert.equal(plain.title, 'Sent the subtask to m (high)'); assert.equal(plain.body, 'the best fit it found');
  assert.equal(M.bubbles({ ...sent, started_by: 'overseer' }), false, "a pick stays in the agent's chat, even for a task Overseer started");
});

ok('the bubbling policy: Overseer-started always; owner-started only after the owner asked', () => {
  const at = (by, t) => M.make({ id: 'n' + t, run_id: 'r1', kind: 'finished', started_by: by, created_at: t });
  assert.equal(M.bubbles(at('overseer', 10)), true);
  assert.equal(M.bubbles(at('user', 10)), false, 'an isolated task the owner started stays in its own chat');
  assert.equal(M.bubbles(at('user', 10), { askedAt: 5 }), true, 'once the owner asked Overseer about it');
  assert.equal(M.bubbles(at('user', 4), { askedAt: 5 }), false, 'only what came after the ask');
  assert.equal(M.bubbles(undefined), false);
  const asked = M.askedAbout([
    { source: 'owner', text: 'How is fix login doing?', ts: 50 },
    { source: 'overseer', text: 'Add tests is working', ts: 60 },
    { source: 'owner', text: 'and r-77?', ts: 70 },
  ], [{ id: 'r1', title: 'Fix login' }, { id: 'r2', title: 'Add tests' }, { id: 'r-77', title: 'Docs' }, { id: 'r3', title: 'Fix' }]);
  assert.equal(asked.get('r1'), 50, 'named by its title, case aside');
  assert.equal(asked.has('r2'), false, "Overseer's own words are not the owner asking");
  assert.equal(asked.get('r-77'), 70, 'or by its id');
  assert.equal(asked.get('r3'), 50, 'a whole-word title match');
  assert.equal(M.askedAbout([{ source: 'owner', text: 'prefix', ts: 1 }], [{ id: 'z', title: 'fix' }]).has('z'), false, 'never inside another word');
});

ok('Needs you and Mac banners read the Notice shape (adapters)', () => {
  const run = { id: 'r1', status: 'waiting_for_user', attention: { kind: 'permission', tool: 'Bash', request_id: 'q' }, created_ms: 3 };
  const n = M.fromAttention(run);
  assert.equal(n.kind, 'permission');
  assert.deepEqual((({ notice, ...rest }) => rest)(M.needsYouItem(n)), { run_id: 'r1', rank: 0, label: 'Approve', detail: 'Wants to use Bash' });
  assert.equal(M.needsYouItem(M.fromAttention({ id: 'r2', status: 'waiting_for_user' })).label, 'Reply');
  assert.equal(M.fromAttention({ id: 'r3', status: 'running' }), undefined);
  const rs = fs.readFileSync(path.join(__dirname, '../../daemon/src/notices.rs'), 'utf8');
  const daemonKinds = JSON.parse(/pub const KINDS: &\[&str\] = &(\[[^\]]*\]);/.exec(rs)[1]);
  const mapped = new Set(M.KINDS.map(k => M.macKind({ kind: k })).filter(Boolean));
  assert.deepEqual([...mapped].sort(), [...daemonKinds].sort(), "every Mac banner kind is a Notice kind");
});

ok("the window's NoticeCenter: daemon events in, bubbled notices out, Overseer's own runs quiet", () => {
  const runs = { r1: { id: 'r1', task_id: 't1', title: 'Fix login' }, r2: { id: 'r2', task_id: 't2', title: 'Add tests' }, ov: { id: 'ov', task_id: 't0', title: 'Overseer' }, kid: { id: 'kid', task_id: 't1', parent_run_id: 'r1', title: 'sub' } };
  const tasks = { t1: { prompt: 'fix the login' }, t2: { prompt: 'From Overseer: add tests' }, t0: { prompt: '' } };
  const c = new NoticeCenter();
  c.model = { run: id => runs[id], task: id => tasks[id], state: { runs: Object.values(runs), overseer: { run_id: 'ov' } } };
  c.onEvent(ev('status', { status: 'completed' }, { run_id: 'r1', ts_ms: 100, seq: 1 }));
  c.onEvent(ev('permission', { request_id: 'p', tool: 'Bash' }, { run_id: 'r2', ts_ms: 110, seq: 2 }));
  c.onEvent(ev('status', { status: 'failed' }, { run_id: 'ov', seq: 3 }));
  c.onEvent(ev('status', { status: 'failed' }, { run_id: 'kid', seq: 4 }));
  assert.deepEqual(c.list.all().map(n => [n.run_id, n.kind, n.started_by]), [['r1', 'finished', 'user'], ['r2', 'permission', 'overseer']]);
  assert.deepEqual(c.bubbled().map(b => [b.from, b.notice.kind]), [['Add tests', 'permission']], 'only the task Overseer started bubbles');
  c.setSession({ messages: [{ source: 'owner', text: 'what did Fix login do?', ts: 90 }] });
  assert.deepEqual(c.bubbled().map(b => b.from), ['Fix login', 'Add tests'], 'the owner asked about Fix login: its notices bubble too');
  c.onEvent(ev('turn_started', { turn: { n: 1 } }, { run_id: 'r2', seq: 6 }));
  c.onEvent(ev('error', { class: 'quota', message: 'limit' }, { run_id: 'r2', seq: 7 }));
  c.onEvent(ev('trouble', { kind: 'limit' }, { run_id: 'r2', seq: 8 }));
  assert.equal(c.list.all().filter(n => n.kind === 'limit').length, 1, 'one limit Notice for the turn');
  c.onEvent(ev('turn_started', { turn: { n: 2 } }, { run_id: 'r2', seq: 9 }));
  assert.equal(c.list.get('limit:r2:1').resolved, 'closed', 'the next turn closes it');
  c.onEvent(ev('permission_answered', { request_id: 'p', allow: true }, { run_id: 'r2', seq: 5 }));
  assert.equal(c.list.get('permission:r2:p').resolved, 'allowed');
  clearTimeout(c.timer);
});

ok("the window's NoticeCenter keeps a compaction in its agent's chat, never in Overseer's", () => {
  const runs = { r2: { id: 'r2', task_id: 't2', title: 'Add tests' } };
  const c = new NoticeCenter();
  c.model = { run: id => runs[id], task: () => ({ prompt: 'From Overseer: go' }), state: { runs: Object.values(runs) } };
  c.onEvent(ev('context', { harness: 'claude', compacted: true, trigger: 'auto', pre_tokens: 180412, post_tokens: 30218 }, { run_id: 'r2', seq: 3 }));
  assert.equal(c.list.get('compacted:r2:3').kind, 'compacted');
  assert.deepEqual(c.bubbled(), [], 'a task Overseer started: its compaction does not bubble');
  clearTimeout(c.timer);
});

ok('a usage limit: moved past by Continuity it stays out of Overseer chat; stuck, it bubbles once', () => {
  const runs = { r2: { id: 'r2', task_id: 't2', title: 'Add tests' }, r3: { id: 'r3', task_id: 't2', title: 'Docs' } };
  const c = new NoticeCenter();
  c.model = { run: id => runs[id], task: () => ({ prompt: 'From Overseer: go' }), state: { runs: Object.values(runs) } };
  c.onEvent(ev('turn_started', { turn: { n: 1 } }, { run_id: 'r2', seq: 1 }));
  c.onEvent(ev('error', { class: 'quota', message: 'limit' }, { run_id: 'r2', seq: 2 }));
  assert.equal(c.bubbled().length, 0, 'not yet: Continuity may move it');
  c.onEvent(ev('account_switch', { reason: 'limit', to: { account: 'B' } }, { run_id: 'r2', seq: 3 }));
  assert.equal(c.list.get('limit:r2:1').resolved, 'moved');
  assert.deepEqual(c.bubbled().map(b => b.notice.kind), [], 'a moved limit and its switch never bubble');
  c.onEvent(ev('turn_started', { turn: { n: 1 } }, { run_id: 'r3', seq: 4 }));
  c.onEvent(ev('error', { class: 'quota', message: 'limit' }, { run_id: 'r3', seq: 5 }));
  c.onEvent(ev('status', { status: 'failed' }, { run_id: 'r3', seq: 6 }));
  assert.deepEqual(c.bubbled().map(b => [b.notice.kind, b.notice.title]), [['out_of_usage', 'Docs reached its usage limit, and no other account can take it right now']], 'stuck: one notice, never a second "failed"');
  // The daemon's own reading of the limit (its trouble event) can arrive after the run failed: it
  // is the same limit, and never turns "out of usage" back into a passing limit.
  c.onEvent(ev('trouble', { kind: 'limit' }, { run_id: 'r3', seq: 7 }));
  c.onEvent(ev('error', { class: 'quota', message: 'limit' }, { run_id: 'r3', seq: 8 }));
  assert.deepEqual(c.bubbled().map(b => [b.notice.kind, b.notice.title]), [['out_of_usage', 'Docs reached its usage limit, and no other account can take it right now']], 'a later reading of the same limit keeps it out of usage');
  clearTimeout(c.timer);
});

ok("an agent's question is not a second card in Overseer's chat: the daemon relays it, by the same rule", () => {
  const runs = { r2: { id: 'r2', task_id: 't2', title: 'Add tests' } };
  const c = new NoticeCenter();
  c.model = { run: id => runs[id], task: () => ({ prompt: 'From Overseer: go' }), state: { runs: Object.values(runs) } };
  c.onEvent(ev('pending_request', { key: 'k', revision: 1, lifecycle: 'pending', choices: [{ key: 's', effect: 'submit' }], input: { kind: 'questions', fields: [{ key: 'f', label: 'Which?', options: [{ key: 'a', label: 'A' }] }] } }, { run_id: 'r2', seq: 1 }));
  c.onEvent(ev('pending_request', { key: 'y', revision: 1, lifecycle: 'pending', bool_compatible: true, choices: [{ key: 'yes', label: 'Allow' }] }, { run_id: 'r2', seq: 2 }));
  assert.deepEqual(c.bubbled().map(b => b.notice.id), ['request:r2:y'], 'the yes/no bubbles as its card; the question is the relay');
  clearTimeout(c.timer);
});

ok("a harness's own question about trust is a question like any other: its card, and it bubbles for a task Overseer started", () => {
  // No pinned harness sends one in the way Overseer runs it (docs/rfcs/standalone-vscodium.md). If one
  // does, it arrives on the same typed channel as every question or approval, and nothing reads its words.
  const typed = { key: 'k', revision: 1, lifecycle: 'pending', choices: [{ key: 's', effect: 'submit' }],
    input: { kind: 'questions', fields: [{ key: 'f', label: 'Do you trust the files in this folder?', options: [{ key: 'y', label: 'Yes, I trust this folder' }, { key: 'n', label: 'No' }] }] } };
  const asked = M.fromEvent(ev('pending_request', typed), { startedBy: 'overseer', title: 'Add tests' });
  assert.equal(asked.kind, 'question'); assert.equal(asked.resolved, false);
  assert.deepEqual(asked.actions.map(a => [a.label, a.message.type]), [['1. Yes, I trust this folder', 'nativeAnswer'], ['2. No', 'nativeAnswer']], 'its answers are the request\'s own options');
  assert.equal(M.bubbles(asked), true, 'Overseer started the task: it reaches Overseer\'s chat');
  assert.equal(M.bubbles(M.fromEvent(ev('pending_request', typed), { startedBy: 'user', title: 'Fix login' })), false, 'the owner\'s own task: it stays in that agent\'s chat until the owner asks Overseer about it');
  const approval = M.fromEvent(ev('pending_request', { key: 'a', revision: 1, lifecycle: 'pending', bool_compatible: true, capability: 'Trust this folder', choices: [{ key: 'yes', label: 'Allow' }, { key: 'no', label: 'Deny' }] }), { startedBy: 'overseer', title: 'Add tests' });
  assert.equal(approval.kind, 'permission'); assert.equal(M.bubbles(approval), true, 'an approval about trust is an approval');
});

ok("answering from Overseer's chat takes the agent card's path, and its answer settles it everywhere", async () => {
  const runs = { r2: { id: 'r2', task_id: 't2', title: 'Add tests' } };
  const c = new NoticeCenter(), sent = [];
  c.model = { run: id => runs[id], task: () => ({ prompt: 'From Overseer: go' }), state: { runs: Object.values(runs) } };
  c.onEvent(ev('permission', { request_id: 'p', tool: 'Bash' }, { run_id: 'r2', seq: 1 }));
  await assert.rejects(c.answer('permission:r2:p', 'allow'), /not connected/);
  c.answerer = async (runId, message) => sent.push([runId, message]);
  await c.answer('permission:r2:p', 'allow');
  assert.deepEqual(sent, [['r2', { type: 'permission', request_id: 'p', allow: true }]]);
  await assert.rejects(c.answer('permission:r2:p', 'nope'), /agent's chat/);
  c.onEvent(ev('permission_answered', { request_id: 'p', allow: true }, { run_id: 'r2', seq: 2 }));
  assert.equal(c.bubbled()[0].notice.resolved, 'allowed', "the daemon's answer settles the bubbled card as the agent's");
  await assert.rejects(c.answer('permission:r2:p', 'deny'), /Already answered/);
  clearTimeout(c.timer);
});

ok("an action on an agent that did not work is a card in that agent's chat, in plain words", () => {
  const runs = { r1: { id: 'r1', task_id: 't1', title: 'Fix login' } };
  const c = new NoticeCenter(), events = [], lines = [];
  c.model = { run: id => runs[id], task: () => ({ prompt: 'Fix the login form' }), state: { runs: Object.values(runs) } };
  c.on('event', e => events.push(e)); c.on('line', l => lines.push(l));
  c.shows = () => true;
  const busy = Object.assign(new Error('Unavailable'), { code: 'unavailable' });
  const card = c.problem('r1', '', busy);
  assert.equal(card.kind, 'problem'); assert.equal(card.run_id, 'r1'); assert.equal(card.resolved, 'done', 'it waits for nobody');
  assert.equal(card.title, 'That did not work');
  assert.equal(card.body, 'Overseer could not read or save its own data just now. Try again in a moment.');
  assert.deepEqual(events.map(e => [e.kind, e.run_id, e.payload.notice.id]), [['notice', 'r1', card.id]], 'sent to the agent\'s chat as a notice event');
  assert.equal(lines.length, 0, 'its chat is on screen: nothing more');
  assert.equal(M.bubbles(card), false, 'the owner\'s own action: never a card in Overseer\'s chat');
  assert.deepEqual(c.bubbled(), []);
  // A program error has no words for the owner: the card says only what did not happen.
  const raw = c.problem('r1', 'The worktree was not removed', new TypeError("Cannot read properties of undefined (reading 'path')"));
  assert.equal(raw.title, 'The worktree was not removed'); assert.equal(raw.body, '');
  assert.notEqual(raw.id, card.id, 'each failure is its own card');
  // The daemon's reason, already a sentence, is the card's line.
  assert.equal(c.problem('r1', 'The worktree was not removed', 'the agent is still running').body, 'The agent is still running');
  assert.deepEqual(c.localEvents(new Set(['r1'])).map(e => e.payload.notice.kind), ['problem', 'problem', 'problem'], 'a chat opened later still shows them');
  clearTimeout(c.timer);
});

ok("with the agent's chat off screen, or about no agent, the window's own line says it", () => {
  const runs = { r1: { id: 'r1', task_id: 't1', title: 'Fix login' } };
  const c = new NoticeCenter(), lines = [];
  c.model = { run: id => runs[id], task: () => ({ prompt: 'Fix the login form' }), state: { runs: Object.values(runs) } };
  c.on('line', l => lines.push(l));
  c.shows = () => false;
  c.problem('r1', 'The worktree was not removed', Object.assign(new Error('database is locked'), { code: 'failed' }));
  assert.deepEqual(lines.at(-1), { text: '“Fix login”: The worktree was not removed: Overseer could not read or save its own data just now. Try again in a moment.', error: true });
  assert.equal(c.list.forRun('r1').length, 1, 'and the card is in its chat for when it opens');
  // No agent (a command from the menu), or one that is gone: only the line.
  c.problem(undefined, '', new RangeError('Invalid array length'));
  assert.deepEqual(lines.at(-1), { text: 'That did not work. Try again.', error: true });
  c.problem('r-gone', 'The agent was not stopped', Object.assign(new Error('unknown run r-gone'), { code: 'unknown_run' }));
  assert.deepEqual(lines.at(-1), { text: 'The agent was not stopped: That agent is no longer in Overseer.', error: true });
  c.say('Signed in to ChatGPT Work.');
  assert.deepEqual(lines.at(-1), { text: 'Signed in to ChatGPT Work.', error: false });
  assert.equal(c.say(''), undefined, 'nothing to say is not a line');
  // A surface that opens later shows the last line once.
  assert.deepEqual(c.takeLine(), { text: 'Signed in to ChatGPT Work.', error: false });
  assert.equal(c.takeLine(), undefined);
  for (const l of lines) assert.ok(!/database is locked|RangeError|unknown run|r-gone/.test(l.text), l.text);
  clearTimeout(c.timer);
});

(async () => {
  for (const [name, fn] of queue) { await fn(); passed++; console.log('ok  ', name); }
  console.log(`notice model, bubbling policy and center: ${passed} checks PASS`);
})().catch(error => { console.error(error); process.exitCode = 1; });
