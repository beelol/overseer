// Diffs' Hide accepted: accepted hunks are taken into the baseline (so they no longer show), counts are
// what is left, keys match the diff editor's, and non-UTF-8 text files decode instead of failing.
const assert = require('assert');
const m = require('../../extension/branch-diff/review/hide-accepted');

// Monaco line changes for: base a,b,c,d,e -> working a,B,c,d2,x,e (lines 2 and 4 changed, x inserted).
const base = ['a', 'b', 'c', 'd', 'e'], work = ['a', 'B', 'c', 'd2', 'x', 'e'];
const changes = [
  { originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 },
  { originalStartLineNumber: 4, originalEndLineNumber: 4, modifiedStartLineNumber: 4, modifiedEndLineNumber: 5 },
];
const keys = changes.map(c => { const { orig, mod } = m.changeLines(base, work, c); return m.hunkKey('f.txt', orig, mod); });
assert.notEqual(keys[0], keys[1]);
assert.match(keys[0], /^[0-9a-f]{16}$/);

// Nothing accepted: the baseline is the task's start.
assert.deepEqual(m.acceptedBaseline(base, work, changes, () => false), base);
// The first accepted: it is in the baseline, the second still differs.
assert.deepEqual(m.acceptedBaseline(base, work, changes, (c, i) => i === 0), ['a', 'B', 'c', 'd', 'e']);
// The second accepted (a replacement that also inserts a line).
assert.deepEqual(m.acceptedBaseline(base, work, changes, (c, i) => i === 1), ['a', 'b', 'c', 'd2', 'x', 'e']);
// All accepted: the baseline is the working text, so nothing is left to show.
assert.deepEqual(m.acceptedBaseline(base, work, changes, () => true), work);
// A pure insertion (original end 0: after line 1) and a pure deletion (modified end 0).
const ins = [{ originalStartLineNumber: 1, originalEndLineNumber: 0, modifiedStartLineNumber: 2, modifiedEndLineNumber: 3 }];
assert.deepEqual(m.acceptedBaseline(['a', 'b'], ['a', 'n1', 'n2', 'b'], ins, () => true), ['a', 'n1', 'n2', 'b']);
const del = [{ originalStartLineNumber: 2, originalEndLineNumber: 3, modifiedStartLineNumber: 1, modifiedEndLineNumber: 0 }];
assert.deepEqual(m.acceptedBaseline(['a', 'x', 'y', 'b'], ['a', 'b'], del, () => true), ['a', 'b']);

// The worker's ranges (end exclusive) give the same keys as the editor's line changes.
const ranges = [[2, 3, 2, 3], [4, 5, 4, 6]];
assert.deepEqual(m.keysFromRanges('f.txt', base.join('\n'), work.join('\n'), ranges), keys);
assert.equal(m.baselineFromRanges(base.join('\n'), work.join('\n'), ranges, i => i === 0), 'a\nB\nc\nd\ne');
assert.equal(m.baselineFromRanges(base.join('\r\n'), work.join('\r\n'), ranges, () => true), work.join('\r\n'));
// A new file is drawn as a pure insertion when it ends with a newline (as build-review.js patches Monaco).
assert.deepEqual(m.keysFromRanges('n.txt', '', 'x\ny\n', [[1, 2, 1, 4]]), [m.hunkKey('n.txt', [], ['x', 'y'])]);
assert.deepEqual(m.keysFromRanges('n.txt', '', 'x\ny', [[1, 2, 1, 3]]), [m.hunkKey('n.txt', [''], ['x', 'y'])]);
assert.equal(m.baselineFromRanges('', 'x\n', [[1, 2, 1, 3]], () => true), 'x\n');

// Counts: what is left of a file, only for the revision its keys were read at.
const reviewed = new Set([keys[0]]);
assert.equal(m.leftInFile({ revision: 'r1', keys }, 'r1', reviewed), 1);
assert.equal(m.leftInFile({ revision: 'r1', keys }, 'r2', reviewed), undefined, 'a changed file is not known until read again');
assert.equal(m.leftInFile(undefined, 'r1', reviewed), undefined);
assert.equal(m.leftInFile({ revision: 'r1', keys }, 'r1', new Set(keys)), 0);
assert.equal(m.leftText(3, false), '3 left to review');
assert.equal(m.leftText(3, true), '3+ left to review');

// Non-UTF-8 text decodes (Windows-1252); binary says so; UTF-8 and UTF-16 with a BOM decode as before.
const { decodeText } = require('../../extension/branch-diff/review/text-decoding');
assert.deepEqual(decodeText(Buffer.from('héllo', 'utf8')), { text: 'héllo', encoding: 'utf-8' });
assert.deepEqual(decodeText(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])), { text: 'café\n', encoding: 'windows-1252' });
assert.equal(decodeText(Buffer.from([0x80])).text, '€', 'Windows-1252, not bare Latin-1');
assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hi', 'utf16le')])).text, 'hi');
assert.deepEqual(decodeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])), { binary: true });
assert.deepEqual(decodeText(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 0x41])), { binary: true });
assert.deepEqual(decodeText(Buffer.alloc(0)), { text: '', encoding: 'utf-8' });

console.log('Hide accepted baseline, keys, counts and text decoding PASS');
