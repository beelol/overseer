// The Continuity switch card is a Notice (kind "switched") drawn by the one renderer, and is
// element for element what main drew before Notices. The
// expected markup below was printed by main at ab6b9b3db's extension/media for these same events.
// Run: node test/unit/notice-switch-card.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const MAIN = "<div class=\"sys account-switch switch-card between-turns\" data-reason=\"account_group_off\" role=\"status\" aria-label=\"Continuity. Switched this agent to Work · ChatGPT B (was Personal · ChatGPT A): ChatGPT A was turned off\" title=\"Switched this agent to Work · ChatGPT B (was Personal · ChatGPT A): ChatGPT A was turned off\nStarted on Personal · ChatGPT A\"><div class=\"switch-head\"><span class=\"cont-mark\" aria-hidden=\"true\"></span><strong class=\"switch-title\">Continuity</strong></div><div class=\"switch-line\"><span>Switched this agent to</span><span class=\"switch-account\"><svg class=\"logo logo-codex\"></svg><span class=\"ellipsis\">Work · ChatGPT B</span></span></div></div>\n<div class=\"sys account-switch switch-card\" data-reason=\"limit\" role=\"status\" aria-label=\"Continuity. Switched this agent to Local models (was ChatGPT B): the limit was reached\" title=\"Switched this agent to Local models (was ChatGPT B): the limit was reached\"><div class=\"switch-head\"><span class=\"cont-mark\" aria-hidden=\"true\"></span><strong class=\"switch-title\">Continuity</strong></div><div class=\"switch-line\"><span>Switched this agent to</span><span class=\"switch-account\"><svg class=\"logo logo-opencode\"></svg><span class=\"ellipsis\">Local models</span></span></div></div>\n<div class=\"sys account-switch switch-card\" data-reason=\"owner\" role=\"status\" aria-label=\"Continuity. Switched this agent to another account: the account changed\" title=\"Switched this agent to another account: the account changed\"><div class=\"switch-head\"><span class=\"cont-mark\" aria-hidden=\"true\"></span><strong class=\"switch-title\">Continuity</strong></div><div class=\"switch-line\"><span>Switched this agent to</span><span class=\"switch-account\"><svg class=\"logo logo-codex\"></svg><span class=\"ellipsis\">another account</span></span></div></div>";
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' }); const w = dom.window;
for (const f of ['ui.js', 'logos.js', 'notice-model.js', 'notice-card.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) w.eval(media(f));
const conv = new w.OverseerConversation(w.document.getElementById('host'), { post: () => {} });
conv.setRun({ run: { id: 'r-1', status: 'completed', harness: 'codex', pending_requests: [] }, children: [] });
let seq = 0; const add = (kind, payload) => conv.add({ seq: ++seq, run_id: 'r-1', kind, ts: 1, payload });
add('turn_started', { turn: { n: 1, prompt: 'go' } }); add('output', { role: 'assistant', text: 'ok' }); add('turn_done', { ok: true });
add('account_switch', { from: { group: 'Personal', account: 'ChatGPT A' }, to: { group: 'Work', account: 'ChatGPT B' }, reason: 'account_group_off', why: "its account can't be used now", off: 'ChatGPT A', started_on: 'Personal · ChatGPT A' });
add('turn_started', { turn: { n: 2, prompt: 'again' } });
add('account_switch', { from: { account: 'ChatGPT B' }, to: { account: 'Local models', harness: 'opencode-serve' }, reason: 'limit', why: 'the limit was reached' });
add('account_switch', { to: {}, reason: 'owner' });
const drawn = [...w.document.querySelectorAll('.switch-card')].map(e => e.outerHTML).join('\n')
  // A logo's own shape and colours are checked in logos-official.js.
  .replace(/<svg [^>]*class="(logo logo-\w+)"[\s\S]*?<\/svg>/g, '<svg class="$1"></svg>');
assert.equal(drawn, MAIN, 'the switch card is drawn exactly as on main');
const n = w.OverseerNoticeModel.fromEvent({ seq: 9, run_id: 'r-1', kind: 'account_switch', payload: { to: { account: 'B' }, reason: 'limit' } });
assert.equal(n.kind, 'switched'); assert.equal(w.OverseerNoticeModel.bubbles({ ...n, started_by: 'overseer' }), false, 'and, a Notice, it never bubbles');
dom.window.close();
console.log('the Continuity switch card: a Notice, drawn exactly as on main: PASS');
