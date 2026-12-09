// Diffs, a deleted and a renamed file:
//   - a deleted file is all removed lines (the diff provider's patch, and the same hunk key before
//     the editor draws it);
//   - a renamed file's card says "old name → new name", and one renamed without edits shows one
//     plain line instead of the whole file.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { EMPTY_ORIGINAL, WORKER_DIFF, patchEmptySides } = require('../../extension/branch-diff/scripts/empty-sides');
const keys = require('../../extension/branch-diff/review/hide-accepted');
const change = require('../../extension/branch-diff/review/file-change');
const source = name => fs.readFileSync(path.resolve(__dirname, '../../extension', name), 'utf8');

// ---------- The diff provider, around the two places the patch holds on to.
{
  const provider = `(function (original, modified, DetailedLineRangeMapping, LineRange, RangeMapping) {
        if (original.getLineCount() === 1 && original.getLineMaxColumn(1) === 1) {
            return {
                changes: [
                    ${EMPTY_ORIGINAL}
                        new RangeMapping(original.getFullModelRange(), modified.getFullModelRange())
                    ])
                ],
            };
        }
        ${WORKER_DIFF}
        return 'worker';
  })`;
  class LineRange { constructor(start, endExclusive) { this.start = start; this.endExclusive = endExclusive; } }
  class RangeMapping { constructor(original, modified) { this.original = original; this.modified = modified; } }
  class DetailedLineRangeMapping { constructor(original, modified, inner) { this.original = original; this.modified = modified; this.inner = inner; } }
  const model = text => {
    const lines = text.split('\n');
    return { uri: 'file', getLineCount: () => lines.length, getLineMaxColumn: n => lines[n - 1].length + 1,
      getFullModelRange: () => [1, 1, lines.length, lines[lines.length - 1].length + 1] };
  };
  const compute = eval(patchEmptySides(provider));
  const diff = (before, after) => compute(model(before), model(after), DetailedLineRangeMapping, LineRange, RangeMapping);
  const ranges = result => result.changes.map(c => [c.original.start, c.original.endExclusive, c.modified.start, c.modified.endExclusive]);

  assert.deepEqual(ranges(diff('c base\n', '')), [[1, 2, 1, 1]], 'a deleted one-line file: its line removed, nothing added');
  assert.deepEqual(ranges(diff('a\nb\nc\n', '')), [[1, 4, 1, 1]], 'a deleted file: every line removed, no blank removed line after them');
  assert.deepEqual(diff('a\nb\n', '').changes[0].inner[0], { original: [1, 1, 3, 1], modified: [1, 1, 1, 1] }, 'the removed text is the whole file');
  assert.deepEqual(ranges(diff('no newline', '')), [[1, 2, 1, 2]], 'without a final newline the last line becomes the empty one');
  assert.deepEqual(ranges(diff('', 'x\ny\n')), [[1, 1, 1, 3]], 'a new file is still all added lines');
  assert.equal(diff('a\n', 'b\n'), 'worker', 'two files with text go to the diff worker as before');

  assert.throws(() => patchEmptySides(provider.replace(WORKER_DIFF, '')), /update empty-sides\.js/, 'a Monaco that moved the place fails the build');
  assert.throws(() => patchEmptySides(provider.replace(EMPTY_ORIGINAL, '')), /update empty-sides\.js/);
  assert.match(source('branch-diff/scripts/build-review.js'), /contents: patchEmptySides\(source\)/, 'the review build applies it');
  console.log('PASS deleted file: every line removed, no added line and no blank removed line');
}

// ---------- The hunk key of a deleted file, before the editor draws it.
{
  // The editor's line change for the mapping above: lines 1..1 removed, nothing on the working side.
  const drawn = { originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 0, modifiedEndLineNumber: 0 };
  const { orig, mod } = keys.changeLines(['c base', ''], [''], drawn);
  const editorKey = keys.hunkKey('c.txt', orig, mod);
  // The statistics worker's range for the same file (Monaco's own empty-side mapping).
  assert.deepEqual(keys.keysFromRanges('c.txt', 'c base\n', '', [[1, 3, 1, 2]]), [editorKey], 'the same key as the editor gives');
  assert.deepEqual(keys.keysFromRanges('c.txt', 'c base', '', [[1, 2, 1, 2]]), [keys.hunkKey('c.txt', ['c base'], [''])]);
  assert.deepEqual(keys.acceptedBaseline(['c base', ''], [''], [drawn], () => true), [''], 'accepted, the deletion is in the baseline');
  assert.equal(keys.baselineFromRanges('c base\n', '', [[1, 3, 1, 2]], () => true), '');
  console.log('PASS deleted file: one hunk with the same key before and after it is drawn');
}

// ---------- A renamed file.
{
  const renamed = { path: 'renamed-guide.txt', oldPath: 'guide.txt', status: 'R' };
  const modified = { path: 'a.txt', status: 'M' };
  assert.equal(change.fileTitle(renamed), 'guide.txt → renamed-guide.txt', 'the card names the old and the new name');
  assert.equal(change.fileTitle(modified), 'a.txt');
  assert.equal(change.fileTitle({ path: 'a.txt', oldPath: 'a.txt' }), 'a.txt');

  const text = 'L1: original\nL2: original\n';
  assert.equal(change.renamedOnly(renamed, { original: text, modified: text }), true, 'renamed without edits: no lines to show');
  assert.equal(change.renamedOnly(renamed, { original: text, modified: text + 'L3: new\n' }), false, 'renamed and edited: its changed lines show');
  assert.equal(change.renamedOnly(modified, { original: text, modified: text }), false, 'only a rename is told this way');
  assert.equal(change.RENAMED_ONLY, 'Renamed. Its lines did not change.');

  const browser = source('branch-diff/review/browser.js');
  assert.match(browser, /node\('a', 'file-path', fileTitle\(entry\)\)/, 'a new card is titled with both names');
  assert.match(browser, /row\.title\.textContent = fileTitle\(entry\)/, 'and stays so when the list refreshes');
  assert.match(browser, /if \(renamedOnly\(row\.entry, body\)\) \{\s*showRenamedOnly\(row, body\); return;/, 'a rename without edits never builds a diff editor');
  assert.match(browser, /node\('p', 'file-note', RENAMED_ONLY\)/);
  assert.match(source('branch-diff/review/panel.js'), /path: e\.relPath, oldPath: e\.oldPath,/, 'the page is told the old name');
  const review = source('src/review.js');
  assert.match(review, /relPath: change\.path, oldPath: change\.status === 'R' \? change\.old_path : undefined,/, 'which is the one Git reports for a rename');
  assert.match(review, /relPath: f\.path, oldPath: f\.status === 'R' \? f\.old_path : undefined,/, 'staged renames too');
  console.log('PASS renamed file: "old name → new name", and one plain line when nothing else changed');
}
