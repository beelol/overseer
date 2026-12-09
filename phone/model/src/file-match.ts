// The Mac's review filter: a port of extension/src/shared/file-match.js and branch-diff/review/file-filter.js.

// Lower is better. Below IN_FOLDER the file's own name matched; IN_FOLDER means only its folders did.
const RANK = { EXACT: 0, NAME_START: 1, WORD_START: 2, IN_NAME: 3, IN_FOLDER: 4 } as const;
const WORD_BREAK = /[-_. ]/;

/** What was typed as lower-case words, each of which must match. Slashes stay: "api/user" is one word. */
export function parseQuery(text: string): string[] {
  const typed = String(text || '').toLowerCase().replace(/\\/g, '/');
  const words = typed.split(/\s+/).map(word => word.replace(/^(\.?\/)+/, '').replace(/\/{2,}/g, '/'));

  return words.filter(Boolean);
}

/** The rank of a word in a lower-case path: the best place in the file's name, else in its folders. */
function place(word: string, lower: string): number | undefined {
  const nameStart = lower.lastIndexOf('/') + 1;
  const tail = word.lastIndexOf('/') + 1;

  // The word's last part must reach into the name for the match to be about the file itself.
  const earliest = Math.max(0, nameStart - tail);
  const at = tail && nameStart < tail ? -1 : lower.indexOf(word, earliest);
  if (at < 0 || at + word.length <= nameStart) return lower.includes(word) ? RANK.IN_FOLDER : undefined;

  const rest = lower.slice(at + word.length);
  const starts = at === 0 || lower[at - 1] === '/';
  if (starts && (rest === '' || /^\.[^./]+$/.test(rest))) return RANK.EXACT;
  if (starts) return RANK.NAME_START;
  return WORD_BREAK.test(lower[at - 1] as string) ? RANK.WORD_START : RANK.IN_NAME;
}

/** The rank of a path for parsed words: its weakest word's. undefined when a word is missing. */
function rankPath(words: ReadonlyArray<string>, lower: string): number | undefined {
  let rank: number = RANK.EXACT;

  for (const word of words) {
    const placed = place(word, lower);
    if (placed === undefined) return undefined;
    rank = Math.max(rank, placed);
  }
  return rank;
}

/** The paths the text matches, best first: files whose own name matched; folder matches only when no name did. */
export function matching(paths: ReadonlyArray<string>, text: string): string[] {
  const words = parseQuery(text);
  const found: Array<{ path: string; rank: number }> = [];
  for (const path of paths) {
    const rank = rankPath(words, path.toLowerCase());
    if (rank !== undefined) found.push({ path, rank });
  }

  const named = found.filter(file => file.rank < RANK.IN_FOLDER);
  const shown = named.length ? named : found;
  // By rank, then the shorter and earlier path.
  return shown.sort((a, b) => (a.rank - b.rank) || (a.path.length - b.path.length) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(file => file.path);
}

export interface FoundFolder {
  readonly name: string;
  /** From the root, with no "/" at its end; empty for the root. */
  readonly path: string;
  readonly folders: ReadonlyArray<FoundFolder>;
  readonly files: ReadonlyArray<string>;
}

interface Building { name: string; path: string; folders: Map<string, Building>; files: string[] }

const byName = (a: string, b: string): number => a.localeCompare(b);
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function sorted(folder: Building): FoundFolder {
  const folders = [...folder.folders.values()].sort((a, b) => byName(a.name, b.name));
  const files = [...folder.files].sort((a, b) => byName(nameOf(a), nameOf(b)));

  return { name: folder.name, path: folder.path, folders: folders.map(sorted), files };
}

/** The folders that hold the files, and nothing else: folders first, by name, then files, by name. */
export function treeOf(paths: ReadonlyArray<string>): FoundFolder {
  const root: Building = { name: '', path: '', folders: new Map(), files: [] };

  for (const path of paths) {
    const parts = path.split('/');
    parts.pop();
    let parent = root;
    for (const part of parts) {
      let next = parent.folders.get(part);
      if (next === undefined) parent.folders.set(part, next = { name: part, path: parent.path ? `${parent.path}/${part}` : part, folders: new Map(), files: [] });
      parent = next;
    }
    parent.files.push(path);
  }
  return sorted(root);
}
