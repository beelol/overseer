// Overseer: what Diffs says about a file beyond its lines. A renamed file names both paths, one
// renamed without edits has no lines to show, and an empty Diffs says so in the app's own words.
'use strict';

const RENAMED_ONLY = 'Renamed. Its lines did not change.';

function renamed(entry) {
  return !!entry.oldPath && entry.oldPath !== entry.path;
}

/** The card's title: "old name → new name" for a renamed file. */
function fileTitle(entry) {
  if (!renamed(entry)) return entry.path;

  return `${entry.oldPath} → ${entry.path}`;
}

/** A renamed file whose text is the same under both names. */
function renamedOnly(entry, body) {
  return renamed(entry) && body.original === body.modified;
}

/** What Diffs says when the comparison lists no file. */
function noChangesText(forAgent) {
  return forAgent ? 'This agent has no changes in this comparison yet.' : 'No changes in this comparison yet.';
}

// Bound both sides independently so a large deletion cannot crowd out the added lines.
function excerpt(prefix, lines) {
  const result = [];
  let remaining = 2200;
  for (const line of lines) {
    if (line.length + 2 > remaining) {
      const count = lines.length - result.length;
      result.push('… [' + count + (count === 1 ? ' line omitted]' : ' lines omitted]'));
      break;
    }
    result.push(prefix + line);
    remaining -= line.length + 2;
  }
  return result;
}

/** A unified diff of just the hunk the reviewer selected, in the displayed comparison. */
function reviewQuote(entry, change, orig, mod) {
  const from = '-' + change.originalStartLineNumber + ',' + orig.length;
  const to = '+' + change.modifiedStartLineNumber + ',' + mod.length;
  return ['Review ' + fileTitle(entry), '@@ ' + from + ' ' + to + ' @@', ...excerpt('-', orig), ...excerpt('+', mod)].join('\n');
}

module.exports = { RENAMED_ONLY, fileTitle, renamedOnly, noChangesText, reviewQuote };
