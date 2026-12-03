// The file list while its filter has text: which folders show, in what order, and which row the arrow
// keys go to. Nothing here touches the page or the folders the unfiltered list has open.
'use strict';
const { parseQuery, rankPath, matchRanges, compareFound, narrow } = require('../../src/shared/file-match');

const byName = (a, b) => a.localeCompare(b);
const overlaps = ([start, end], from, to) => start < to && end > from;

/** The entries ({ path }) whose file the text matches, best first: the Changed list is filtered here. */
function matching(entries, text) {
  const words = parseQuery(text);
  const ranked = entries.map(entry => ({ entry, path: entry.path, ignored: false, rank: rankPath(words, entry.path.toLowerCase()) }));
  const found = ranked.filter(item => item.rank !== undefined);

  return narrow(found).sort(compareFound).map(item => item.entry);
}

/**
 * The folders that hold the files, and nothing else: { folders: [{ name, path, ranges, folders, files }],
 * files: [{ path, name, ranges }] }, folders first, by name. Ranges are the matched letters of a row's name.
 */
function treeOf(paths, text) {
  const words = parseQuery(text);
  const root = { path: '', folders: new Map(), files: [] };

  for (const path of paths) {
    const ranges = matchRanges(words, path);
    const parts = path.split('/');
    const name = parts.pop();
    const parent = parts.reduce((folder, part) => childFolder(folder, part, ranges), root);
    parent.files.push({ path, name, ranges: within(ranges, path.length - name.length, path.length) });
  }
  return sorted(root);
}

function childFolder(parent, name, ranges) {
  const path = parent.path ? `${parent.path}/${name}` : name;
  if (!parent.folders.has(name)) parent.folders.set(name, { name, path, ranges: [], folders: new Map(), files: [] });

  const folder = parent.folders.get(name);
  if (!folder.ranges.length) folder.ranges = within(ranges, path.length - name.length, path.length);
  return folder;
}

/** The ranges that touch [from, to), counted from `from`. */
function within(ranges, from, to) {
  const touching = ranges.filter(range => overlaps(range, from, to));
  return touching.map(([start, end]) => [Math.max(start, from) - from, Math.min(end, to) - from]);
}

function sorted(folder) {
  const folders = [...folder.folders.values()].sort((a, b) => byName(a.name, b.name));
  const files = [...folder.files].sort((a, b) => byName(a.name, b.name));

  return { ...folder, folders: folders.map(sorted), files };
}

/** The row an arrow key goes to: one further, stopping at the ends; from no row, the first or the last. */
function step(paths, current, by) {
  const at = paths.indexOf(current);
  if (at < 0) return by > 0 ? paths[0] : paths[paths.length - 1];

  return paths[Math.min(paths.length - 1, Math.max(0, at + by))];
}

module.exports = { matching, treeOf, step };
