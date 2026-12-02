// The Notice card: one renderer for every card an agent shows the owner, in
// the Continuity switch card's style and with no visible "Notice" word: drawn whole for a plain notice
// (a run that failed), marked in place for the cards that keep their own controls
// (a permission, a usage limit, a native question), and the same card in Overseer's chat when it
// bubbles up, with its answers working from there. Run: node test/unit/notice-card.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log('ok  ', name); };

const dom = new JSDOM('<main id="host"></main><main id="home"></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = function () {};
for (const name of ['ui.js', 'logos.js', 'notice-model.js', 'notice-card.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'pending-requests.js', 'conversation.js', 'home.js']) w.eval(media(name));
const NC = w.OverseerNoticeCard, M = w.OverseerNoticeModel;
const plain = x => JSON.parse(JSON.stringify(x));
const noWord = e => assert(!/\bNotice\b/.test(e.textContent), `no "Notice" on screen: ${e.textContent}`);

try {
  ok("a plain notice: the switch card's structure (head with icon and title, a muted line), its ready actions", () => {
    const acted = [];
    const n = M.make({ id: 'n1', run_id: 'r1', kind: 'failed', title: 'Fix login stopped with an error', body: 'exit 1', actions: [{ id: 'retry', label: 'Retry', primary: true }, { id: 'later', label: 'Later', todo: 'not built' }] });
    const card = NC.render(n, { onAction: (x, a) => acted.push([x.id, a.id]) });
    assert.deepEqual([...card.children].map(c => c.className), ['notice-head', 'notice-line', 'notice-actions']);
    assert.equal(card.dataset.noticeKind, 'failed'); assert.equal(card.dataset.noticeId, 'n1');
    assert.equal(card.querySelector('.notice-head .notice-title').textContent, 'Fix login stopped with an error');
    assert.equal(card.querySelector('.notice-line').textContent, 'exit 1');
    assert.deepEqual([...card.querySelectorAll('[data-notice-action]')].map(b => b.textContent), ['Retry'], 'a planned action is left out');
    card.querySelector('[data-notice-action]').click();
    assert.deepEqual(acted, [['n1', 'retry']]);
    noWord(card);
    const done = NC.render({ ...n, resolved: 'native_resolved' });
    assert.equal(done.querySelectorAll('[data-notice-action]').length, 0, 'a settled notice has no buttons');
    assert.equal(done.querySelector('.notice-resolved').textContent, 'Answered in the agent', 'how it ended, in words');
    const away = NC.render(n, { from: 'Fix login' });
    assert.equal(away.querySelector('.notice-from').textContent, 'From Fix login', 'outside its chat it says whose it is');
    noWord(away);
  });

  ok('marking an existing card adds its class and data, nothing visible', () => {
    const e = w.document.createElement('div'); e.className = 'perm-card'; e.append(w.document.createElement('p'));
    NC.label(e, M.make({ id: 'p', run_id: 'r1', kind: 'permission' }));
    assert.equal(e.children.length, 1);
    assert(e.classList.contains('perm-card') && e.classList.contains('notice-card') && e.classList.contains('notice-permission'));
  });

  // In an agent's chat.
  const host = w.document.getElementById('host');
  const conv = new w.OverseerConversation(host, { post: () => {} });
  conv.setRun({ run: { id: 'r1', status: 'running', harness: 'claude', pending_requests: [] }, prompt: 'From Overseer: fix login', children: [] });
  let seq = 0;
  const add = (kind, payload, extra) => conv.add({ seq: ++seq, run_id: 'r1', kind, ts_ms: Date.now(), payload, ...extra });

  ok("a notice the window makes is a card in the agent's chat, redrawn in place when settled", () => {
    const n = M.make({ id: 'made:r1:1', run_id: 'r1', kind: 'failed', title: 'Fix login could not open its folder', body: '~/code/app', data: { code: true } });
    conv.add({ seq: 'notice:a', run_id: 'r1', kind: 'notice', ts_ms: Date.now(), payload: { notice: n } });
    let cards = host.querySelectorAll('.notice-failed');
    assert.equal(cards.length, 1);
    assert.equal(cards[0].querySelector('.notice-title').textContent, 'Fix login could not open its folder');
    assert.equal(cards[0].querySelector('.notice-line').textContent, '~/code/app');
    assert(cards[0].querySelector('.notice-line > code'), 'a path is drawn as code');
    noWord(cards[0]);
    conv.add({ seq: 'notice:b', run_id: 'r1', kind: 'notice', ts_ms: Date.now(), payload: { notice: { ...n, resolved: 'closed' } } });
    cards = host.querySelectorAll('.notice-failed');
    assert.equal(cards.length, 1, 'one card per notice');
    assert.equal(cards[0].dataset.noticeResolved, 'closed');
    assert.equal(cards[0].querySelector('.notice-resolved').textContent, 'Closed');
  });

  ok('Overseer has no trust card and names no editor underneath', () => {
    assert.throws(() => M.make({ id: 't', run_id: 'r1', kind: 'trust' }), /unknown notice kind/);
    assert.equal(NC.ICON.trust, undefined);
    for (const name of ['notice-model.js', 'notice-card.js', 'conversation.js', 'chat.css']) assert(!/VSCodium|notice-trust/.test(media(name)), `${name} has no trust card and no "VSCodium"`);
    for (const file of ['notice-center.js', 'review.js', 'run-feed.js']) assert(!/VSCodium/.test(fs.readFileSync(path.join(__dirname, '../../extension/src', file), 'utf8')), `${file} does not say "VSCodium"`);
    assert(!fs.existsSync(path.join(__dirname, '../../extension/src/trust-notice.js')), 'the trust notice is gone');
  });

  ok("a compaction the tool reported is one card in the agent's chat: its words, the fold mark, nothing to answer", () => {
    add('context', { harness: 'claude', compacted: true, trigger: 'auto', pre_tokens: 180412, post_tokens: 30218 });
    add('context', { harness: 'claude', used: 30218, window: 200000, fraction: 0.15 });
    add('context', { harness: 'claude', compacted: true, pre_tokens: 9000 }, { run_id: 'child-1' });
    const cards = host.querySelectorAll('.notice-compacted');
    assert.equal(cards.length, 1, "one card, for the agent's own compaction: a reading is the meter, a sub-agent's is its own");
    assert.equal(cards[0].querySelector('.notice-title').textContent, 'Conversation compacted (auto) · 180k → 30k tokens');
    assert(cards[0].querySelector('.notice-head .codicon-fold'), 'its mark');
    assert.equal(cards[0].querySelectorAll('button, .notice-line, .notice-resolved').length, 0, 'no line, no answers, no ending sentence');
    assert.equal(cards[0].dataset.noticeResolved, 'done');
    noWord(cards[0]);
  });

  ok('a permission keeps Allow / Deny as a Notice card; answered, it is a quiet line', () => {
    add('turn_started', { turn: { n: 1, prompt: 'go' } });
    add('permission', { request_id: 'q1', tool: 'Bash', input: { command: 'npm test' } });
    conv.attention = 'q1'; conv.renderPermission('q1', conv.perms.get('q1'));
    const card = host.querySelector('.perm-card');
    assert(card.classList.contains('notice-card') && card.classList.contains('notice-permission'));
    assert.equal(card.dataset.startedBy, 'overseer', 'the chat knows Overseer started this task');
    assert(card.querySelector('[data-permission="allow"]') && card.querySelector('[data-permission="deny"]'));
    noWord(card);
    add('permission_answered', { request_id: 'q1', allow: true });
    assert.equal(host.querySelector('.perm-card').dataset.noticeResolved, 'allowed');
  });

  ok('a usage limit and an error are Notice cards that keep their own heads and choices; the switch card is unchanged', () => {
    add('error', { class: 'quota', message: 'You hit your limit', resets_text: 'at 3 PM' });
    const limit = host.querySelector('.limit-card');
    assert.equal(limit.dataset.noticeKind, 'limit');
    assert(limit.querySelector('.error-head'));
    noWord(limit);
    add('account_switch', { from: { account: 'A' }, to: { group: 'Work', account: 'B' }, why: 'the limit was reached' });
    const sw = host.querySelector('.switch-card');
    assert.equal(sw.textContent, 'ContinuitySwitched this agent toWork · B', 'the switch card, as before');
    assert(!sw.classList.contains('notice-card') && !('noticeId' in sw.dataset), 'unchanged markup (test/unit/notice-switch-card.js)');
    add('turn_started', { turn: { n: 2, prompt: 'again' } });
    add('error', { class: 'auth', message: 'Not logged in' });
    assert.equal([...host.querySelectorAll('.error-block:not(.limit-card)')].pop().dataset.noticeKind, 'failed');
  });

  ok('a run that failed with no footer to say it is a whole Notice card', () => {
    const c2 = new w.OverseerConversation(w.document.createElement('div'), { post: () => {} });
    c2.setRun({ run: { id: 'r2', status: 'running', harness: 'codex', pending_requests: [] }, children: [] });
    c2.add({ seq: 1, run_id: 'r2', kind: 'status', ts_ms: 1, payload: { status: 'disconnected', reason: 'the process exited' } });
    const card = c2.root.querySelector('.status-line');
    assert.equal(card.dataset.noticeKind, 'failed');
    assert.equal(card.querySelector('.notice-line').textContent, 'The process exited', 'its reason in plain words');
  });

  ok("a bubbled permission is the same card in Overseer's chat, from its agent, with its answers working", () => {
    const sent = [];
    const home = w.OverseerHome.create(w.document.getElementById('home'), { post: m => sent.push(m), getState: () => ({ runs: [], attention: [] }) });
    const msgs = [{ id: 'm1', seq: 1, ts: 1, source: 'owner', surface: 'vscode', text: 'How is Fix login?' }];
    home.session({ id: 's', run_id: 'ov', messages: msgs, proposals: [], cards: [] });
    const n = M.fromEvent({ seq: 4, ts_ms: 2, run_id: 'r1', kind: 'permission', payload: { request_id: 'q9', tool: 'Bash' } }, { title: 'Fix login', startedBy: 'overseer' });
    home.notices([{ notice: n, from: 'Fix login' }]);
    const card = () => w.document.querySelector('.home-notice .notice-card');
    assert.equal(card().querySelector('.notice-from').textContent, 'From Fix login');
    assert.equal(card().querySelector('.notice-title').textContent, 'Fix login asks to use Bash');
    assert.deepEqual([...card().querySelectorAll('[data-notice-action]')].map(b => b.textContent), ['Allow once', 'Deny', 'Open Fix login']);
    noWord(card());
    card().querySelector('[data-notice-action="allow"]').click();
    assert.deepEqual(plain(sent.filter(m => m.type === 'noticeAction')), [{ type: 'noticeAction', noticeId: 'permission:r1:q9', action: 'allow' }], 'Allow once goes to NoticeCenter.answer');
    home.noticeStatus('permission:r1:q9', 'Already answered (denied).');
    assert.equal(card().querySelector('.notice-status').textContent, 'Already answered (denied).');
    assert(!card().querySelector('[data-notice-action="allow"]').disabled, 'a refused answer can be given again');
    home.session({ id: 's', run_id: 'ov', messages: msgs, proposals: [], cards: [] });
    assert.equal(w.document.querySelectorAll('.home-notice').length, 1, 'a session redraw keeps it');
    home.notices([{ notice: { ...n, resolved: 'allowed' }, from: 'Fix login' }]);
    assert.deepEqual([...card().querySelectorAll('[data-notice-action]')].map(b => b.textContent), ['Open Fix login'], 'answered (here or in the agent): only Open stays');
    assert.equal(card().dataset.noticeResolved, 'allowed');
    card().querySelector('[data-notice-action="open"]').click();
    assert.deepEqual(plain(sent.filter(m => m.type === 'openAgent')), [{ type: 'openAgent', runId: 'r1', from: 'notice' }]);
    home.notices([]);
    assert.equal(w.document.querySelectorAll('.home-notice').length, 0);
  });
} catch (error) { dom.window.close(); throw error; }
// Home's timers (its layout settling) run out before the window closes.
setTimeout(() => { dom.window.close(); console.log(`notice card renderer: ${passed} checks PASS`); }, 800);
