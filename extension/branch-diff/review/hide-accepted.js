// Overseer: Diffs' "Hide accepted". Off, Diffs is the plain read-only view of
// every change since the task started. On, an accepted hunk becomes part of the baseline, so only the
// changes not yet accepted show, with their Accept and Reject buttons; a file with nothing left drops
// out. Nothing here touches Git: accepting stays a mark (hunkReview), and the baseline is only what
// the diff editor compares against on screen.
'use strict';

/** The key of a hunk: its file, its base lines and its working lines (a changed hunk is a new one). */
function hunkHash(text) {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
function hunkKey(path, orig, mod) { return hunkHash(path + '\u0000' + orig.join('\n') + '\u0000' + mod.join('\n')); }

/** A Monaco line change's base and working lines (an end of 0 is an empty side). */
function changeLines(originalLines, modifiedLines, change) {
  const orig = change.originalEndLineNumber ? originalLines.slice(change.originalStartLineNumber - 1, change.originalEndLineNumber) : [];
  const mod = change.modifiedEndLineNumber ? modifiedLines.slice(change.modifiedStartLineNumber - 1, change.modifiedEndLineNumber) : [];
  return { orig, mod };
}

/**
 * The baseline with the accepted changes taken into it: each accepted change's base lines are
 * replaced by its working lines, so the diff against the result no longer shows it. Changes are
 * Monaco line changes against `originalLines`; `accepted(change, index)` says which are accepted.
 */
function acceptedBaseline(originalLines, modifiedLines, changes, accepted) {
  const out = originalLines.slice();
  const picked = changes.map((change, index) => ({ change, index })).filter(({ change, index }) => accepted(change, index));
  // Bottom up, so the line numbers of the changes above stay right.
  picked.sort((a, b) => b.change.originalStartLineNumber - a.change.originalStartLineNumber);
  for (const { change } of picked) {
    const { mod } = changeLines(originalLines, modifiedLines, change);
    if (change.originalEndLineNumber) out.splice(change.originalStartLineNumber - 1, change.originalEndLineNumber - change.originalStartLineNumber + 1, ...mod);
    else out.splice(change.originalStartLineNumber, 0, ...mod); // an insertion after originalStartLineNumber
  }
  return out;
}

/**
 * The keys of a file's hunks from the statistics worker's ranges ([originalStart, originalEndExclusive,
 * modifiedStart, modifiedEndExclusive], 1-based), the same algorithm as the diff editor. A new or
 * deleted file is drawn as the editor draws it (empty-sides.js): with a final newline, a pure
 * insertion or deletion.
 */
function keysFromRanges(path, original, modified, ranges) {
  const split = text => text.split(/\r\n|\r|\n/);
  const before = split(original), after = split(modified);
  if (original === '' && modified !== '') {
    const last = after.length > 1 && after[after.length - 1] === '';
    return [hunkKey(path, last ? [] : [''], last ? after.slice(0, -1) : after)];
  }
  if (modified === '' && original !== '') {
    const last = before.length > 1 && before[before.length - 1] === '';
    return [hunkKey(path, last ? before.slice(0, -1) : before, last ? [] : [''])];
  }
  return ranges.map(([os, oe, ms, me]) => hunkKey(path, before.slice(os - 1, oe - 1), after.slice(ms - 1, me - 1)));
}

/**
 * The baseline text with the accepted hunks taken into it, from the same worker ranges, before the
 * diff editor draws anything (so an accepted hunk never shows for a moment). `accepted(index)`.
 */
function baselineFromRanges(original, modified, ranges, accepted) {
  if (original === '' && modified !== '') return accepted(0) ? modified : original;
  const split = text => text.split(/\r\n|\r|\n/);
  const before = split(original), after = split(modified), out = before.slice();
  const picked = ranges.map((range, index) => ({ range, index })).filter(({ index }) => accepted(index));
  picked.sort((a, b) => b.range[0] - a.range[0]);
  for (const { range: [os, oe, ms, me] } of picked) out.splice(os - 1, oe - os, ...after.slice(ms - 1, me - 1));
  return out.join(original.includes('\r\n') ? '\r\n' : '\n');
}

/** How many of a file's hunks are left to accept; undefined when its hunks are not known yet. */
function leftInFile(known, revision, reviewed) {
  if (!known || known.revision !== revision || !Array.isArray(known.keys)) return undefined;
  return known.keys.filter(key => !reviewed.has(key)).length;
}

/** The header's count while Hide accepted is on: the hunks left, and whether some files are still being read. */
function leftText(left, pending) {
  return `${left}${pending ? '+' : ''} left to review`;
}

module.exports = { hunkHash, hunkKey, changeLines, acceptedBaseline, keysFromRanges, baselineFromRanges, leftInFile, leftText };
