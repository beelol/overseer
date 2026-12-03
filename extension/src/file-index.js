// The files of agents' worktrees, for the Agent view's file filter and Find File. Git lists them; a
// worktree is read when a search needs it and read again when the list is older than FRESH_MS.
//
// Worktrees of one repository hold almost the same files, so each path is kept once per repository,
// and a worktree is one bit per path. A search reads each path once, however many worktrees hold it.
//
// Files Git ignores: Git names the folders it ignores as a whole (node_modules/, dist/). A small one is
// listed like any other folder, so generated code is found by name. A larger one is read only when
// the search names it ("dist/api"). No folder name is special.
// Not found: files in a large ignored folder the search does not name, files past the limits below,
// untracked files inside a submodule, and files of another repository nested in the worktree.
const { execFile } = require('child_process');
const fsp = require('fs').promises;
const path = require('path');
const { parseQuery, rankPath, compareFound } = require('./shared/file-match');

const LIMITS = {
  smallFolder: 500,      // an ignored folder with at most this many files is always listed
  smallTotal: 10000,     // files and folders read to tell small ignored folders from large ones, per worktree
  opened: 20000,         // files read from one large ignored folder a search names
};
const FRESH_MS = 2000;
const IDLE_MS = 5 * 60 * 1000;
const AT_ONCE = 3;

/** One bit per path of a repository: which of them a worktree holds. */
class Bits {
  constructor() { this.bytes = new Uint8Array(0); }

  has(id) { return ((this.bytes[id >> 3] >> (id & 7)) & 1) === 1; }

  add(id) {
    const at = id >> 3;
    if (at >= this.bytes.length) {
      const grown = new Uint8Array(Math.max(at + 1, this.bytes.length * 2, 256));
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[at] |= 1 << (id & 7);
  }
}

/** Every path seen in a repository's worktrees, once. */
class PathPool {
  constructor() { this.paths = []; this.lower = []; this.ids = new Map(); }

  id(found) {
    const known = this.ids.get(found);
    if (known !== undefined) return known;

    // A piece of Git's output would keep the whole output in memory, so the path is copied out of it.
    const own = Buffer.from(found).toString();
    const lower = own.toLowerCase();
    const id = this.paths.length;
    this.paths.push(own);
    this.lower.push(lower === own ? own : lower);
    this.ids.set(own, id);
    return id;
  }
}

function git(root, args) {
  return new Promise((resolve, reject) => {
    execFile('git', ['ls-files', '-z', ...args], { cwd: root, maxBuffer: 512 * 1024 * 1024 }, (error, out) => {
      if (error) reject(error); else resolve(out.split('\0').filter(Boolean));
    });
  });
}

/** What Git says is in a worktree: its files, the ignored files and the folders ignored as a whole. */
async function readGit(root) {
  const [staged, others, ignored] = await Promise.all([
    git(root, ['--stage', '-t', '--recurse-submodules']),
    git(root, ['--deleted', '--others', '--exclude-standard', '-t']),
    git(root, ['--others', '--ignored', '--exclude-standard', '--directory']),
  ]);
  const files = new Set();

  // "H 100644 <hash> 0\t<path>". S is a file sparse checkout left out; mode 160000 is a submodule.
  for (const line of staged) {
    if (line[0] !== 'S' && !line.startsWith('160000', 2)) files.add(line.slice(line.indexOf('\t') + 1));
  }
  // "R <path>" is deleted on disk; "? <path>" is new, and ends with a slash when it is another repository.
  for (const line of others) {
    const name = line.slice(2);
    if (line[0] === 'R') files.delete(name);
    else if (!name.endsWith('/')) files.add(name);
  }

  const folders = ignored.filter(name => name.endsWith('/')).map(name => name.slice(0, -1));
  return { files, ignoredFiles: ignored.filter(name => !name.endsWith('/')), folders };
}

const entriesOf = (root, folder) => fsp.readdir(path.join(root, folder), { withFileTypes: true }).catch(() => []);

/**
 * The files under a folder, nearest first, up to `limit`: { files, more, read }. Links and nested .git
 * folders are skipped.
 */
async function walk(root, folder, limit) {
  const files = [];
  const queue = [folder];
  const result = (more, folders) => ({ files, more, read: files.length + folders });

  for (let next = 0; next < queue.length; next++) {
    for (const item of await entriesOf(root, queue[next])) {
      const name = `${queue[next]}/${item.name}`;
      if (item.isDirectory() && item.name !== '.git') queue.push(name);
      if (!item.isFile()) continue;
      if (files.length === limit) return result(true, next);
      files.push(name);
    }
    // A folder of almost only folders ends too: as many folders as files may be read.
    if (next >= limit) return result(true, next);
  }
  return result(false, queue.length);
}

/**
 * What to read when the typed words name an ignored folder: "dist/api/us" names dist, and only its api
 * folder needs reading. { folder, inside: ['api'] }, or undefined when the words do not name it.
 */
function namedBy(folder, words) {
  const lower = '/' + folder.toLowerCase();

  for (const word of words) {
    const named = word.split('/').slice(0, -1);
    for (let count = 1; count <= named.length; count++) {
      const start = named.slice(0, count).join('/');
      if (lower.endsWith('/' + start)) return { folder, inside: named.slice(count) };
    }
  }
  return undefined;
}

/** The folder `inside` leads to, spelled as it is on disk. undefined when there is none. */
async function descend(root, folder, inside) {
  let at = folder;

  for (const part of inside) {
    const items = await entriesOf(root, at);
    const next = items.find(item => item.isDirectory() && item.name.toLowerCase() === part);
    if (!next) return undefined;
    at = `${at}/${next.name}`;
  }
  return at;
}

/** Whether a worktree that has been read holds a path. */
const holds = (entry, id) => !!entry.files && (entry.files.has(id) || entry.ignored.has(id));

class FileIndex {
  constructor({ now = Date.now, limits = {}, freshMs = FRESH_MS, idleMs = IDLE_MS } = {}) {
    Object.assign(this, { now, freshMs, idleMs, limits: { ...LIMITS, ...limits } });
    this.pools = new Map();
    this.worktrees = new Map();
    this.waiting = [];
    this.reading = 0;
  }

  /** Whether a worktree ({ path, repo }) has been read, so a search can answer from it now. */
  has(worktree) { return !!this.worktrees.get(worktree.path)?.files; }

  /** Reads a worktree unless its list is at most `freshMs` old. True when it was read. One read at a time per worktree. */
  async refresh(worktree, freshMs = this.freshMs) {
    this.keepAwhile();
    const known = this.worktrees.get(worktree.path);
    if (known?.pending) return known.pending;
    if (known && this.now() - known.at < freshMs) return false;

    const entry = known || { repo: worktree.repo, at: 0 };
    this.worktrees.set(worktree.path, entry);
    entry.pending = this.inTurn(() => this.read(worktree, entry));
    try { return await entry.pending; } finally { entry.pending = undefined; }
  }

  async read(worktree, entry) {
    try {
      const listed = await readGit(worktree.path);
      const small = await this.smallFolders(worktree.path, listed.folders);
      const pool = this.pool(worktree.repo);

      const files = new Bits(), ignored = new Bits();
      for (const name of listed.files) files.add(pool.id(name));
      for (const name of [...listed.ignoredFiles, ...small.files]) ignored.add(pool.id(name));
      Object.assign(entry, { files, ignored, folders: small.large, opened: new Map(), cut: new Set(), at: this.now() });
    } catch {
      // The worktree was removed, or its folder is no Git checkout: it has no files to find.
      this.worktrees.delete(worktree.path);
    }
    return true;
  }

  /** The files of small ignored folders, and the folders too large to list without being asked. */
  async smallFolders(root, folders) {
    const files = [], large = [];
    let left = this.limits.smallTotal;

    for (const folder of folders) {
      const found = left > 0 ? await walk(root, folder, this.limits.smallFolder) : { more: true, read: 0 };
      left -= found.read;
      if (found.more) large.push(folder);
      else files.push(...found.files);
    }
    return { files, large };
  }

  /** Reads the large ignored folders the typed text names, each once until the worktree is read again. True when it names any. */
  async openNamed(worktree, text) {
    const words = parseQuery(text);
    const entry = this.worktrees.get(worktree.path);
    const named = (entry?.folders || []).map(folder => namedBy(folder, words)).filter(Boolean);

    for (const { folder, inside } of named) {
      const key = [folder, ...inside].join('/');
      if (!entry.opened.has(key)) entry.opened.set(key, this.openFolder(worktree, entry, folder, inside));
      if ((await entry.opened.get(key)).more) entry.cut.add(key);
    }
    return named.length > 0;
  }

  async openFolder(worktree, entry, folder, inside) {
    const start = await descend(worktree.path, folder, inside);
    if (!start) return { more: false };

    const found = await this.inTurn(() => walk(worktree.path, start, this.limits.opened));
    const pool = this.pool(worktree.repo);
    for (const name of found.files) entry.ignored.add(pool.id(name));
    return found;
  }

  /**
   * The files that match, best first, one for each path of a repository whatever number of `worktrees`
   * hold it: { total, files: [{ path, repo, rank, ignored, worktrees }] }, worktrees in the given order.
   */
  search(worktrees, text, { limit = 200, loose = false, only = found => found } = {}) {
    this.keepAwhile();
    const words = parseQuery(text);
    if (!words.length) return { total: 0, files: [] };

    const first = this.worktrees.get(worktrees[0]?.path);
    const found = [];
    for (const repo of new Set(worktrees.map(worktree => worktree.repo))) {
      const holders = worktrees.filter(worktree => worktree.repo === repo && this.has(worktree));
      found.push(...this.searchRepo(repo, holders, words, { loose, first }));
    }

    const chosen = only(found).sort(compareFound);
    return { total: chosen.length, files: chosen.slice(0, limit).map(file => this.withWorktrees(file)) };
  }

  searchRepo(repo, holders, words, { loose, first }) {
    const pool = this.pool(repo);
    const entries = holders.map(worktree => this.worktrees.get(worktree.path));
    const found = [];

    for (let id = 0; id < pool.paths.length; id++) {
      const rank = rankPath(words, pool.lower[id], { loose });
      if (rank === undefined) continue;

      if (!entries.some(entry => holds(entry, id))) continue;
      const tracked = entries.some(entry => entry.files.has(id));
      const far = first?.repo !== repo || !holds(first, id);
      found.push({ id, path: pool.paths[id], repo, rank, ignored: !tracked, far, holders });
    }
    return found;
  }

  withWorktrees({ id, holders, ...file }) {
    return { ...file, worktrees: holders.filter(worktree => holds(this.worktrees.get(worktree.path), id)) };
  }

  /** Large ignored folders to offer: those whose name starts with the typed text ("dist" offers dist/). */
  foldersToOpen(worktree, text) {
    const typed = String(text || '').trim().toLowerCase();
    const entry = this.worktrees.get(worktree.path);
    if (typed.length < 2 || typed.includes('/') || !entry?.files) return [];

    const names = entry.folders.map(folder => path.posix.basename(folder));
    return [...new Set(names)].filter(name => name.toLowerCase().startsWith(typed));
  }

  /** Whether a folder the typed text names holds more files than were read. */
  cutShort(worktree, text) {
    const words = parseQuery(text);
    const entry = this.worktrees.get(worktree.path);
    const named = (entry?.folders || []).map(folder => namedBy(folder, words)).filter(Boolean);

    return named.some(({ folder, inside }) => entry.cut.has([folder, ...inside].join('/')));
  }

  pool(repo) {
    if (!this.pools.has(repo)) this.pools.set(repo, new PathPool());
    return this.pools.get(repo);
  }

  /** At most AT_ONCE worktrees are read at a time, in the order they were asked for. */
  async inTurn(work) {
    if (this.reading >= AT_ONCE) await new Promise(resolve => this.waiting.push(resolve));
    else this.reading++;

    try { return await work(); }
    finally {
      const next = this.waiting.shift();
      if (next) next(); else this.reading--;
    }
  }

  /** Nothing is kept once no search has run, and no worktree is being read, for a while. */
  keepAwhile() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => (this.reading ? this.keepAwhile() : this.clear()), this.idleMs);
    this.idle.unref?.();
  }

  clear() {
    clearTimeout(this.idle);
    this.pools.clear();
    this.worktrees.clear();
  }
}

let shared;
/** The one index every search of this window uses. */
const fileIndex = () => (shared ||= new FileIndex());

module.exports = { Bits, FileIndex, fileIndex };
