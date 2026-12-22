// No internal event name ever prints in an agent's chat. Every event kind the daemon can emit
// (read from daemon/src, outside its test modules) has a rule: drawn by the chat (KNOWN, or a line
// in plain words), drawn by Continuity (CONTINUITY), or hidden (QUIET). A new kind without one
// fails here. Found: Auto's account meter (`auto_quota`) printed "auto quota" between turns.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const repo = path.join(__dirname, '../..');
/** The arguments of the call whose `(` ends at `i`, split at top-level commas. */
function args(s, i) {
  let depth = 0, out = [], cur = '', str = false;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (str) { cur += c; if (c === '\\') { cur += s[++j]; continue; } if (c === '"') str = false; continue; }
    if (c === '"') { str = true; cur += c; } else if ('([{'.includes(c)) { depth++; cur += c; }
    else if (')]}'.includes(c)) { if (!depth) { out.push(cur.trim()); return out; } depth--; cur += c; }
    else if (c === ',' && !depth) { out.push(cur.trim()); cur = ''; } else cur += c;
  }
  return out;
}
/** Every event kind written by `emit(task, run, kind, …)`, `insert_event(ts, task, run, kind, …)`, a
 * run loop's `ev(kind, …)`, the local runtimes' `emit(d, kind, …)` and queued `(run, kind, json!)` pairs. */
function daemonKinds() {
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.rs') ? [path.join(d, e.name)] : []);
  const kinds = new Map();
  for (const file of walk(path.join(repo, 'daemon/src'))) {
    let s = fs.readFileSync(file, 'utf8');
    const tests = s.search(/#\[cfg\(test\)\]\s*mod /);
    if (tests >= 0) s = s.slice(0, tests);
    const call = /(\.emit|\bemit|\binsert_event|\bev|\.push)\(/g;
    for (let m; (m = call.exec(s));) {
      const a = args(s, m.index + m[0].length);
      const k = m[1] === '.emit' ? a[2] : m[1] === 'emit' ? (a[0] === 'd' ? a[1] : null) : m[1] === 'insert_event' ? a[3] : m[1] === 'ev' ? a[0]
        : (/^\((?:[^",()]+,\s*)?("[a-z][a-z0-9_]*"),\s*(?:"[a-z]+",\s*)?json!/.exec(a[0] || '') || [])[1];
      const lit = /^"([a-z][a-z0-9_]*)"$/.exec(k || '');
      if (lit) kinds.set(lit[1], path.relative(repo, file));
    }
  }
  return kinds;
}

const kinds = daemonKinds();
assert(kinds.size > 100 && kinds.has('auto_quota') && kinds.has('turn_started') && kinds.has('account_switch'), `the scan found ${kinds.size} kinds`);

const media = name => fs.readFileSync(path.join(repo, 'extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  const warned = [];
  window.console.warn = m => warned.push(String(m));
  for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));
  const { QUIET } = window.OverseerConversationText;
  const { KNOWN, CONTINUITY } = window.OverseerConversation;
  // OpenCode sends a human-readable request title alongside its internal call id.
  for (const [permission, title] of [['edit', 'edit: contacts.txt'], ['bash', 'command: npm test']]) {
    const input = { call: 'internal-call', permission, patterns: ['contacts.txt'] };
    const d = window.OverseerConversation.describe(title, input);
    assert.equal([d.pending || d.verb, d.target].filter(Boolean).join(' '), title);
  }
  // Every kind has a rule.
  const none = [...kinds].filter(([k]) => !QUIET.has(k) && !KNOWN.has(k) && !CONTINUITY.has(k)).map(([k, f]) => `${k} (${f})`);
  assert.deepEqual(none, [], `event kinds with no chat rule: give each a plain-words line (KNOWN) or hide it (QUIET in conversation-text.js)`);
  // No kind prints its own name, the auto_quota case from the pictures included.
  const host = window.document.getElementById('host');
  const conv = new window.OverseerConversation(host, { post: () => {} });
  conv.setRun({ run: { id: 'r-1', status: 'completed', harness: 'claude', pending_requests: [] }, children: [] });
  let seq = 0;
  const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'r-1', kind, ts: Date.now(), payload });
  add('turn_started', { turn: { n: 1, prompt: 'say OK' } });
  add('output', { role: 'assistant', text: 'OK' });
  add('auto_quota', { pool_id: 'p-1', snapshot: { windows: [{ name: 'five_hour', used_percent: 2 }] } });
  add('turn_done', { ok: true });
  const transcript = host.textContent;
  add('local_idle', {});
  assert.equal(host.textContent, transcript, 'a background model inventory refresh must be silent');
  assert.doesNotMatch(host.textContent, /auto quota|auto_quota/, host.textContent);
  const said = (kind, payload) => {
    const box = window.document.createElement('main');
    const c = new window.OverseerConversation(box, { post: () => {} });
    c.setRun({ run: { id: 'r-2', status: 'completed', harness: 'claude', pending_requests: [] }, children: [] });
    c.add({ seq: 1, run_id: 'r-2', kind, ts: Date.now(), payload });
    said.lines = [...box.querySelectorAll('*')].filter(e => !e.children.length).map(e => e.textContent.trim());
    return box.textContent;
  };
  const raw = [];
  for (const [kind] of kinds) {
    if (!kind.includes('_')) continue; // a one-word kind is a word anywhere ("output", "status")
    let added = '';
    try { added = said(kind, {}); } catch { /* a bare payload may not draw; it must not print the name either */ }
    // The internal name, as a line of its own ("auto quota") or anywhere in its raw form ("auto_quota").
    if (added.includes(kind) || said.lines.some(l => l.toLowerCase() === kind.replace(/_/g, ' '))) raw.push(kind + ': ' + added);
  }
  assert.deepEqual(raw, [], 'kinds whose internal name printed in the chat');
  assert.deepEqual(warned, [], 'no kind reached the no-rule fallback');
  // The plain-words lines for the kinds the review chose to show.
  assert.match(said('role_moved', { role: 'reviewer' }), /Took over the reviewer role/);
  assert.match(said('swarm_advisory', { text: 'Pause the migration' }), /Swarm note from Overseer: Pause the migration/);
  assert.match(said('claim_refused', { resource: 'src/a.rs', claimant: { kind: 'agent' }, holder: { kind: 'agent' } }), /Could not take src\/a\.rs/);
  assert.match(said('guardrail_removed', { id: 'g-1' }), /A guardrail was removed/);
  assert.match(said('answer', { question: 'Which branch?', answer: 'Use main' }), /Overseer answered: Use main/);
  assert.match(said('cadence', { cadence: 'every 30 minutes', by: 'owner' }), /Check-ins: every 30 minutes/);
  assert.match(said('daemon_error', { message: 'database is locked' }), /Overseer hit an error while following this agent/);
  // A kind with no rule (not one the daemon emits today) still prints nothing raw.
  assert.equal(said('some_new_kind', {}).includes('some new kind'), false);
  console.log(`chat-internal-events: ok (${kinds.size} daemon event kinds, each with a rule)`);
} finally { dom.window.close(); }
