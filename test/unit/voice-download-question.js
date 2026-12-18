// AC-162, AC-222: before Voice Mode downloads anything the owner is asked, with what it is and the
// size still to fetch: the speech model and the speech detector together on a new Mac, the speech
// detector alone where the speech model is already there, the speech model alone after choosing
// another one. From voice.get's typed `files`, never from words.
// Run: node test/unit/voice-download-question.js
const path = require('path');
const Module = require('module');
const assert = require('assert');
const root = path.resolve(__dirname, '../..');

const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? {} : load.call(this, request, ...rest); };
const { downloadQuestion } = require(path.join(root, 'extension/src/voice.js'));
Module._load = load;

const speech = { name: 'small.en', kind: 'speech', bytes: 487_614_201 };
const detector = { name: 'silero-v6.2.0', kind: 'detector', bytes: 885_098 };
const model = (have) => {
  const files = [speech, detector].map(f => ({ ...f, downloaded: have.includes(f.kind) }));
  return { name: 'small.en', downloaded: files.every(f => f.downloaded), bytes: files.filter(f => !f.downloaded).reduce((n, f) => n + f.bytes, 0), files };
};

const both = downloadQuestion(model([]));
assert.strictEqual(both.text, 'Voice Mode turns speech into words on this Mac with a speech model (small.en) and tells your voice from other sounds with a speech detector: 466 MiB, downloaded once and kept here. Nothing you say leaves the Mac as sound.');
assert.strictEqual(both.button, 'Download 466 MiB');
assert.strictEqual(both.progress, 'Downloading the speech model and detector');

const detectorOnly = downloadQuestion(model(['speech']));
assert.strictEqual(detectorOnly.text, 'Voice Mode tells your voice from other sounds with a speech detector (0.8 MiB), downloaded once and kept here. Nothing you say leaves the Mac as sound.');
assert.strictEqual(detectorOnly.button, 'Download 0.8 MiB');
assert.strictEqual(detectorOnly.progress, 'Downloading the speech detector');

const speechOnly = downloadQuestion(model(['detector']));
assert.strictEqual(speechOnly.text, 'Voice Mode turns speech into words on this Mac with a speech model (small.en, 465 MiB), downloaded once and kept here. Nothing you say leaves the Mac as sound.');
assert.strictEqual(speechOnly.button, 'Download 465 MiB');

console.log('voice download question: 3 cases ok');
