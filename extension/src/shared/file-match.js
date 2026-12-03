// How typed text matches a file's path: one set of rules for the Agent view's file filter and Find
// File. A file's own name counts more than the folders above it.
// No `vscode`, no DOM, no Node built-ins: plain data and functions (test/unit/shared-modules.js).
'use strict';

// Lower is better. Up to IN_NAME the file's own name matched; IN_FOLDER means only its folders did;
// LETTERS means the name holds the typed letters in order, with others between them.
const RANK = { EXACT: 0, NAME_START: 1, WORD_START: 2, IN_NAME: 3, IN_FOLDER: 4, LETTERS: 5 };
const WORD_BREAK = /[-_. ]/;

/** What was typed as lower-case words, each of which must match. Slashes stay: "api/user" is one word. */
function parseQuery(text) {
  const typed = String(text || '').toLowerCase().replace(/\\/g, '/');
  const words = typed.split(/\s+/).map(word => word.replace(/^(\.?\/)+/, '').replace(/\/{2,}/g, '/'));

  return words.filter(Boolean);
}

/** Where a word sits in a lower-case path: the best place in the file's name, else in its folders. */
function place(word, lower) {
  const nameStart = lower.lastIndexOf('/') + 1;
  const tail = word.lastIndexOf('/') + 1;

  // The word's last part must reach into the name for the match to be about the file itself.
  const earliest = Math.max(0, nameStart - tail);
  const at = tail && nameStart < tail ? -1 : lower.indexOf(word, earliest);
  if (at < 0 || at + word.length <= nameStart) {
    const folder = lower.indexOf(word);
    return folder < 0 ? undefined : { at: folder, rank: RANK.IN_FOLDER };
  }

  const rest = lower.slice(at + word.length);
  const starts = at === 0 || lower[at - 1] === '/';
  if (starts && (rest === '' || /^\.[^./]+$/.test(rest))) return { at, rank: RANK.EXACT };
  if (starts) return { at, rank: RANK.NAME_START };
  return { at, rank: WORD_BREAK.test(lower[at - 1]) ? RANK.WORD_START : RANK.IN_NAME };
}

/** The positions of a word's letters, in order, in the file's name ("stsl" in "standalone-slots.js"). */
function letters(word, lower) {
  const found = [];
  let from = lower.lastIndexOf('/') + 1;

  for (const letter of word) {
    const at = lower.indexOf(letter, from);
    if (at < 0) return undefined;
    found.push(at);
    from = at + 1;
  }
  return found;
}

/** The rank of a path for parsed words: its weakest word's. undefined when a word is missing. */
function rankPath(words, lower, { loose = false } = {}) {
  let rank = RANK.EXACT;

  for (const word of words) {
    const placed = place(word, lower);
    if (placed) rank = Math.max(rank, placed.rank);
    else if (loose && word.length > 1 && letters(word, lower)) rank = RANK.LETTERS;
    else return undefined;
  }
  return rank;
}

/** The parts of a path the words matched, as sorted [start, end) pairs that never overlap. */
function matchRanges(words, path) {
  const lower = path.toLowerCase();
  const pairs = [];
  for (const word of words) {
    const placed = place(word, lower);
    if (placed) pairs.push([placed.at, placed.at + word.length]);
  }
  pairs.sort((a, b) => a[0] - b[0]);

  const merged = [];
  for (const [start, end] of pairs) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/**
 * Best first: files Git ignores come after every other, then by rank, then those the first worktree
 * searched does not have (`far`) after those it has, then the shorter and earlier path.
 */
function compareFound(a, b) {
  return (a.ignored - b.ignored) || (a.rank - b.rank) || (!!a.far - !!b.far) || (a.path.length - b.path.length) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** A filter shows the files whose own name matched; folder matches only when no name did. */
function narrow(found) {
  const named = found.filter(file => file.rank < RANK.IN_FOLDER);
  return named.length ? named : found;
}

module.exports = { RANK, parseQuery, rankPath, matchRanges, compareFound, narrow };
