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

module.exports = { RENAMED_ONLY, fileTitle, renamedOnly, noChangesText };
