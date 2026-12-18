// Plan view: the agent's own plan as one checklist, drawn from the daemon's `plan` events (each the
// whole plan) and updated in place. Open while steps are left, folded to one line when they are all
// done unless the owner opened it; a plan proposed in plan mode shows as Markdown under the
// checklist, one line until opened; a proposal alone is one line. The steps are the recorded Codex
// turn's (fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-tool-live.jsonl) as the daemon keeps them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const repo = path.join(__dirname, '../..');
const media = name => fs.readFileSync(path.join(repo, 'extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
const { window } = dom;
for (const name of ['vendor/marked.umd.js', 'vendor/purify.min.js', 'ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));

// The recorded turn's plan updates, as the daemon's payloads (daemon/src/plan.rs Plan::payload).
const updates = fs.readFileSync(path.join(repo, 'fixtures/transcripts/codex-0.165.0-alpha.1.2-plan-tool-live.jsonl'), 'utf8').split('\n').filter(Boolean)
  .map(l => JSON.parse(l)).filter(r => r.dir === 'out').map(r => JSON.parse(r.line)).filter(m => m.method === 'turn/plan/updated').map(m => m.params.plan);
assert.equal(updates.length, 4);
const status = s => (s === 'inProgress' ? 'in_progress' : s);
const payload = (plan, extra = {}) => {
  const items = plan.map(s => ({ text: s.step, active: null, status: status(s.status) }));
  const current = items.find(i => i.status === 'in_progress');
  return { items, explanation: null, proposal: null, source: 'codex:turn/plan/updated', done: items.filter(i => i.status === 'completed').length, total: items.length, current: current ? current.text : null, ...extra };
};

const host = window.document.getElementById('host');
const conv = new window.OverseerConversation(host, { post: () => {} });
conv.setRun({ run: { id: 'r-1', status: 'running', harness: 'codex-app', pending_requests: [] }, children: [] });
let seq = 0;
const add = (p, run = 'r-1') => conv.add({ seq: ++seq, run_id: run, kind: 'plan', ts: Date.now(), payload: p });
const panel = () => host.querySelector('.plan-panel');
const read = () => { const p = panel(), fold = p.querySelector('.plan-fold');
  return { hidden: p.hidden, open: fold.open, head: [...fold.querySelector(':scope > summary').children].map(c => c.textContent.trim()).filter(Boolean).join(' '),
    items: [...p.querySelectorAll('.plan-item')].map(li => `${li.className.replace('plan-item ', '')}: ${li.textContent.trim()}`), proposal: p.querySelector('.plan-proposal') }; };

assert.equal(panel().hidden, true, 'no plan, no panel');
add(payload(updates[0]));
let shown = read();
assert.equal(shown.hidden, false);
assert.equal(shown.open, true, 'open while steps are left');
assert.match(shown.head, /^Plan 0 of 3/);
assert.deepEqual(shown.items, ['in_progress: Create one.txt containing one', 'pending: Create two.txt containing two', 'pending: Create three.txt containing three']);
add(payload(updates[2]));
shown = read();
assert.match(shown.head, /^Plan 2 of 3/);
assert.equal(host.querySelectorAll('.plan-panel').length, 1, 'one panel, redrawn in place');
assert.equal(host.querySelector('.plan-bar').getAttribute('aria-valuenow'), '2');
add(payload(updates[3]));
shown = read();
assert.equal(shown.open, false, 'folded when every step is done');
assert.match(shown.head, /^Plan done 3 of 3/);

// The owner opens it: their choice stays through later updates.
host.querySelector('.plan-fold > summary').click();
host.querySelector('.plan-fold').open = true;
add(payload(updates[3]));
assert.equal(read().open, true, "the owner's open stays");

// A plan proposed in plan mode: Markdown, under the checklist, one line until opened.
const proposal = '# Add a greeting file\n\n1. Create `greet.txt` containing `hello`.\n2. Add one line to `README.md`.';
add(payload(updates[1], { proposal }));
shown = read();
assert.ok(shown.proposal && !shown.proposal.open, 'the proposal is one line under the checklist');
assert.equal(shown.proposal.querySelector('h1').textContent, 'Add a greeting file');
assert.equal(shown.proposal.querySelectorAll('ol li').length, 2);
assert.equal(shown.proposal.querySelectorAll('script, iframe').length, 0);

// A proposal alone: one line naming it, folded.
const box = window.document.createElement('main');
const alone = new window.OverseerConversation(box, { post: () => {} });
alone.setRun({ run: { id: 'r-2', status: 'running', harness: 'claude', pending_requests: [] }, children: [] });
alone.add({ seq: 1, run_id: 'r-2', kind: 'plan', ts: Date.now(), payload: { items: [], explanation: null, proposal, source: 'claude:ExitPlanMode', done: 0, total: 0, current: null } });
const only = box.querySelector('.plan-panel');
assert.equal(only.hidden, false);
assert.equal([...only.querySelector('summary').children].map(c => c.textContent.trim()).filter(Boolean).join(' '), 'Proposed plan Add a greeting file');
assert.equal(only.querySelector('.plan-fold').open, false);

// A child's plan is not the agent's: the panel stays as it was.
const before = host.querySelector('.plan-panel').outerHTML;
conv.add({ seq: ++seq, run_id: 'r-child', kind: 'plan', ts: Date.now(), payload: payload(updates[0]) });
assert.equal(host.querySelector('.plan-panel').outerHTML, before, "a sub-agent's plan does not replace the agent's");
console.log('plan-panel: the checklist, its folding, the proposal and a child\'s plan drawn as the owner reads them');
window.close();
