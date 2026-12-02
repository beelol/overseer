// AC-228: a card never shows an internal token or a raw error. Home's `plain` (the words every
// request stage, card result and proposal status go through) turns the daemon's raw texts into
// plain words. Run: node test/unit/plain-words.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = { OverseerUI: { el: () => ({}) } };
for (const f of ['plain-words.js', 'home.js']) vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../extension/media', f), 'utf8'), { window, self: window });
const plain = window.OverseerHome.plain;
let failures = 0;
const check = (raw, ok, why) => { const out = plain(raw); const good = ok(out); if (!good) failures++; console.log(good ? 'ok  ' : 'FAIL', JSON.stringify(raw).slice(0, 70), '->', JSON.stringify(out), good ? '' : `(${why})`); };
// Tokens and raw errors the owner saw or the daemon can produce.
const TOKEN = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b|\b[a-z]+_[a-z_]+\b/;
const RAW = /\b(Error|anyhow|panicked|Caused by|stack backtrace)\b|\{"|:\d+:\d+/;
const clean = s => !TOKEN.test(s) && !RAW.test(s);
check('NOT_FOR_OVERSEER', s => s === 'Not meant for Overseer: kept as context.', 'the aside in plain words');
check('Done: cadence failed: Error: invalid cadence "auto mode": expected every N turns', s => clean(s) && /^Changing the check-ins did not work/.test(s), 'the failed cadence the owner saw');
check('already_answered: yes by owner (Done: sent)', s => clean(s) && /already answered/i.test(s), 'the second answer');
check('Not done: Phone is now waiting_for_user, not running as when this was proposed. Ask again.', s => clean(s) && /waiting for you/.test(s), 'a state token');
check('Error: {"code":-32601,"message":"unknown method"} at daemon/src/server.rs:120:9', s => clean(s), 'a raw JSON error with a location');
check('start failed: the claude harness is not installed on this Mac\nCaused by:\n  0: spawn', s => clean(s) && /not installed/.test(s), 'an error chain');
check('Failed: turn reported failure; last error [rate_limit]: API Error: Request rejected (429) · rate limited', s => clean(s) && /usage limit/.test(s) && !/429|rate_limit|API Error/.test(s), 'the usage limit the audit saw (AC-245)');
check('Ollama is not answering: http://127.0.0.1:9/api/version: Connection Failed: Connect error: Connection refused (os error 61)', s => clean(s) && !/os error|127\.0\.0\.1|refused/.test(s), 'a raw connection error (AC-245)');
check('Done: start failed: the codex harness is not installed on this Mac.', s => clean(s) && /Codex is not installed/.test(s) && !/\bcodex\b/.test(s), 'a lowercase harness id (AC-245)');
check('tell @Write the copy (r-198adab9b2b0) to use a friendlier tone', s => !/r-[0-9a-f]/.test(s), 'a run id (AC-245)');
check('Used mcp__overseer__propose', s => !/mcp__/.test(s) && /propose \(Overseer\)/.test(s), 'a tool name (AC-245)');
// AC-219: a voice request's id never reaches the owner, in an error, a stage or Overseer's reply.
const VID = /\bV-\d{3,}\b/;
check('V-0004 is not waiting: it has been sent or closed', s => !VID.test(s) && s === 'The request is not waiting: it has been sent or closed', 'a request id in an error (AC-219)');
check('Done: sent your request V-0002 to Phone.', s => !VID.test(s) && /your request to Phone/.test(s), 'a request id in a result (AC-219)');
check('(voice, request V-0003, replaces V-0002, which was already sent) The owner said: “rebase”', s => !VID.test(s) && /^The owner said/.test(s), 'the message head an agent was sent (AC-219)');
{
  const st = window.OverseerPlain.states('Request V-0001 went to Phone. V-0002 is still waiting_for_user.\n  - **Phone** (request V-0001)');
  const good = !VID.test(st) && st.startsWith('The request went to Phone. The request is still waiting for you.') && st.includes('\n  - **Phone**');
  if (!good) failures++;
  console.log(good ? 'ok  ' : 'FAIL', "Overseer's reply naming request ids ->", JSON.stringify(st));
}
// B2 (standalone audit, shots 32, 36, 44): Overseer's briefing never shows as the owner's message,
// and an instruction meant for Overseer never shows in its reply. The UI scenarios' plain-words
// check flags both, on the content its other patterns leave alone.
{
  const P = window.OverseerPlain;
  const { leaks, INTERNAL } = require('../ui/plain-words.js');
  const briefed = '[Briefing from Overseer: 1 other agent works in this repository: “Add input validation” (no area claimed yet). Leave their areas to them. You have Overseer\'s tools: claim the paths you take, report what you are doing, what you changed and what you need, and ask Overseer what you cannot find out yourself; it answers, or asks the agent concerned.]\n\nSpeed up the test suite';
  const replied = 'Check-in: Add a /health route to src/server.js that returns 200 ok: It added what was asked (3 files changed) and `npm test` passes: "2 passing (12 ms)".; Read back to the owner; it needs their yes. (proposal p-f22baf8a7a78)';
  const cases = [
    ['the check flags a briefing in the owner\'s bubble', leaks(briefed, INTERNAL).length === 1],
    ['the check flags an operator note in a reply', leaks(replied, INTERNAL).length === 1],
    ['the owner\'s bubble is their words alone', P.turnPrompt(briefed) === 'Speed up the test suite' && !leaks(P.turnPrompt(briefed), INTERNAL).length],
    ['guardrails ahead of a turn are not the owner\'s words', P.turnPrompt('[Guardrails from Overseer: Only docs. Do not change: src.]\n\nnow write the sessions code') === 'now write the sessions code'],
    ['a turn that is only a briefing has no owner words', P.turnPrompt('[Briefing from Overseer: 1 other agent works in this repository: “Login page” in web/login. Leave their areas to them.]') === ''],
    ['the briefing card reads without its wrapper', P.note('[Briefing from Overseer: Leave their areas to them.]') === 'Leave their areas to them.'],
    ['Overseer\'s reply without the note meant for it', !leaks(P.states(replied), INTERNAL).length && P.states(replied).endsWith('"2 passing (12 ms)".')],
    ['a queued briefing is Overseer\'s note, not the owner\'s words', (() => { const q = P.queued({ source: 'briefing', text: briefed.split('\n\n')[0] }); return q.text.startsWith('Overseer\'s briefing: 1 other agent') && !leaks(q.text, INTERNAL).length && !leaks(q.title, INTERNAL).length; })()],
    ['a queued message from Overseer reads without its prefix, the owner\'s as typed', P.queued({ source: 'overseer', text: 'From Overseer: run the tests' }).text === 'run the tests' && P.queued({ source: 'owner', text: 'Fix [the] login test' }).text === 'Fix [the] login test'],
    ['an owner\'s own words stay as they are', P.turnPrompt('Fix [the] login test') === 'Fix [the] login test' && P.states('Read the logs back to me.') === 'Read the logs back to me.'],
  ];
  for (const [what, good] of cases) { if (!good) failures++; console.log(good ? 'ok  ' : 'FAIL', what); }
}
check('Sent.', s => s === 'Sent.', 'plain words stay as they are');
check('Starting Draft agent', s => s === 'Starting Draft agent', 'plain words stay as they are');
console.log(failures ? `${failures} failed` : 'every raw text became plain words');
process.exit(failures ? 1 : 0);
