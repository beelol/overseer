// A reset time is written one way: the limit card (conversation-text.js resetClock) and Overseer's
// chat (the daemon's handoff.rs reset_clock) give the same words for the same table of times
// (fixtures/reset-clock/cases.json, which the daemon's own test reads too).
// Run: node test/unit/reset-clock.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../..');
const { resetClock } = require('../../extension/media/conversation-text.js');
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/reset-clock/cases.json'), 'utf8'));
const ms = ([year, month, day, hour, minute]) => new Date(year, month - 1, day, hour, minute).getTime();

assert.ok(cases.length >= 9);
for (const c of cases) assert.strictEqual(resetClock(ms(c.at), ms(c.now)), c.says, JSON.stringify(c));

// One writer on each side: the card has no clock of its own, and the chat's words use the daemon's.
const card = fs.readFileSync(path.join(root, 'extension/media/conversation.js'), 'utf8');
assert.ok(!/function resetClock/.test(card) && /resetClock \} = window\.OverseerConversationText/.test(card), 'the card takes resetClock from conversation-text.js');
const trouble = fs.readFileSync(path.join(root, 'daemon/src/overseer/trouble.rs'), 'utf8');
assert.ok(/handoff::reset_clock\(/.test(trouble) && !/handoff::clock\(/.test(trouble), "Overseer's chat says a reset with reset_clock");
const daemon = fs.readFileSync(path.join(root, 'daemon/src/handoff.rs'), 'utf8');
assert.ok(daemon.includes('fixtures/reset-clock/cases.json'), 'the daemon tests the same table');

console.log(`a reset time, the same on the card and in the chat: ${cases.length} cases PASS`);
