// A branch and its repository can end and start with the same words as a
// request attribution. Match the full attribution even when embedded in prose.
const assert = require('node:assert/strict');
const { leaks } = require('../ui/plain-words');
const hasAttribution = text => leaks(text).some(l => l.why === 'who answered and where');
assert.equal(hasAttribution('overseer/asks-overseer · voice-repo'), false);
assert.equal(hasAttribution('overseer · voice'), true);
assert.equal(hasAttribution('answered (agent · phone).'), true);
assert.equal(hasAttribution('overseer/asks-overseer · voice-repo\nowner · ctl'), true);
