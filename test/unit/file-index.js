// The files of agents' worktrees (file-index.js, AC-351) and how typed text matches them (shared/file-match.js),
// on real Git checkouts: what is found, in which order, for which worktrees, and what is not.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { FileIndex } = require('../../extension/src/file-index');
const { RANK, parseQuery, rankPath, matchRanges, narrow } = require('../../extension/src/shared/file-match');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ov-file-index-')));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });
const write = (base, files) => {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.writeFileSync(path.join(base, file), file + '\n');
  }
};
const paths = result => result.files.map(file => file.path);
const tests = [];
const test = (name, run) => tests.push([name, run]);

/** A repository with two linked worktrees, "one" and "two". */
function project(name, files, ignore = '') {
  const main = path.join(root, name);
  write(main, files);
  fs.writeFileSync(path.join(main, '.gitignore'), ignore);
  git(main, 'init', '-q');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'files');

  return ['one', 'two'].map(id => {
    const tree = path.join(root, `${name}-${id}`);
    git(main, 'worktree', 'add', '-q', '-b', id, tree);
    return { path: tree, repo: main };
  });
}
async function read(index, worktrees) { for (const worktree of worktrees) await index.refresh(worktree); }

test('a file name ranks above a folder name, and an exact or early match above a later one', () => {
  const rank = (query, file) => rankPath(parseQuery(query), file.toLowerCase());

  assert.equal(rank('user', 'src/api/user.ts'), RANK.EXACT);
  assert.equal(rank('user', 'src/userList.ts'), RANK.NAME_START);
  assert.equal(rank('user', 'src/edit-user.ts'), RANK.WORD_START);
  assert.equal(rank('user', 'src/superuser.ts'), RANK.IN_NAME);
  assert.equal(rank('user', 'user/list.ts'), RANK.IN_FOLDER);
  assert.equal(rank('user', 'src/list.ts'), undefined);
});

test('a path fragment matches across folders, and several words must all match', () => {
  const rank = (query, file) => rankPath(parseQuery(query), file.toLowerCase());

  assert.equal(rank('api/user', 'src/api/user.ts'), RANK.EXACT);
  assert.equal(rank('./API\\User', 'src/api/userList.ts'), RANK.NAME_START);
  assert.equal(rank('api/user', 'src/api/user/list.ts'), RANK.IN_FOLDER);
  assert.equal(rank('api/user', 'src/api/v1/user.ts'), undefined);
  assert.equal(rank('api/', 'src/api/list.ts'), RANK.IN_FOLDER);
  assert.equal(rank('test user', 'test/user.ts'), RANK.IN_FOLDER);
  assert.equal(rank('test user', 'src/user.ts'), undefined);
});

test('letters in order match only when asked for, after everything else', () => {
  assert.equal(rankPath(parseQuery('stsl'), 'src/standalone-slots.js'), undefined);
  assert.equal(rankPath(parseQuery('stsl'), 'src/standalone-slots.js', { loose: true }), RANK.LETTERS);
});

test('the matched letters are marked where they are, without overlaps', () => {
  assert.deepEqual(matchRanges(parseQuery('api/us'), 'src/API/User.ts'), [[4, 10]]);
  assert.deepEqual(matchRanges(parseQuery('user ser'), 'src/user.ts'), [[4, 8]]);
  assert.deepEqual(matchRanges(parseQuery('src user'), 'src/user.ts'), [[0, 3], [4, 8]]);
});

test('a filter keeps folder matches only when no file name matched', () => {
  const named = { path: 'src/user.ts', rank: RANK.EXACT }, foldered = { path: 'user/list.ts', rank: RANK.IN_FOLDER };

  assert.deepEqual(narrow([foldered, named]), [named]);
  assert.deepEqual(narrow([foldered]), [foldered]);
});

test('every file Git would commit is found at any depth, new ones too, and deleted ones are not', async () => {
  const [one] = project('depth', ['a/b/c/d/deep-target.ts', 'gone-target.ts', 'ünï target.ts']);
  write(one.path, ['new/fresh-target.ts']);
  fs.rmSync(path.join(one.path, 'gone-target.ts'));
  const index = new FileIndex();
  await read(index, [one]);

  assert.deepEqual(paths(index.search([one], 'target')).sort(), ['a/b/c/d/deep-target.ts', 'new/fresh-target.ts', 'ünï target.ts'].sort());
  assert.deepEqual(index.search([one], 'nothing-like-it'), { total: 0, files: [] });
});

test('one path in many worktrees is one result that names them, in the order they were given', async () => {
  const [one, two] = project('shared', ['src/user.ts', 'src/only.ts']);
  write(two.path, ['src/user-two.ts']);
  fs.rmSync(path.join(one.path, 'src/only.ts'));
  const index = new FileIndex();
  await read(index, [one, two]);

  const found = index.search([two, one], 'src/');
  const holders = Object.fromEntries(found.files.map(file => [file.path, file.worktrees.map(tree => path.basename(tree.path))]));
  assert.equal(found.total, 3);
  assert.deepEqual(holders, { 'src/user.ts': ['shared-two', 'shared-one'], 'src/only.ts': ['shared-two'], 'src/user-two.ts': ['shared-two'] });
  assert.equal(index.pools.get(one.repo).paths.filter(file => file === 'src/user.ts').length, 1, 'the path is kept once');
});

test('the same path in two repositories is two results', async () => {
  const [a] = project('first', ['src/user.ts']), [b] = project('second', ['src/user.ts']);
  const index = new FileIndex();
  await read(index, [a, b]);

  assert.deepEqual(index.search([a, b], 'user').files.map(file => file.repo), [a.repo, b.repo]);
});

test('of equal matches, those in the first worktree come first', async () => {
  const [a] = project('near', ['deep/er/user.ts']), [b] = project('away', ['user.ts']);
  const index = new FileIndex();
  await read(index, [a, b]);

  assert.deepEqual(paths(index.search([a, b], 'user')), ['deep/er/user.ts', 'user.ts']);
  assert.deepEqual(paths(index.search([b, a], 'user')), ['user.ts', 'deep/er/user.ts']);
});

test('a small ignored folder is searched by name, after the files Git tracks', async () => {
  const [one] = project('generated', ['src/long-name-for-a-client.ts'], 'gen/\n*.log\n');
  write(one.path, ['gen/api/client.ts', 'client.log']);
  const index = new FileIndex();
  await read(index, [one]);

  const found = index.search([one], 'client');
  assert.deepEqual(paths(found), ['src/long-name-for-a-client.ts', 'client.log', 'gen/api/client.ts']);
  assert.deepEqual(found.files.map(file => file.ignored), [false, true, true]);
});

test('a large ignored folder is read only when the search names it, and only the part it names', async () => {
  const [one] = project('large', ['src/a.ts'], 'Vendor/\n');
  write(one.path, ['Vendor/Kit/client.ts', ...Array.from({ length: 12 }, (_, i) => `Vendor/other/file-${i}.ts`)]);
  const index = new FileIndex({ limits: { smallFolder: 5, opened: 8 } });
  await read(index, [one]);

  assert.deepEqual(paths(index.search([one], 'client')), [], 'not read for a name alone');
  assert.deepEqual(index.foldersToOpen(one, 'ven'), ['Vendor'], 'the folder is offered');

  await index.openNamed(one, 'vendor/kit/cl');
  assert.deepEqual(paths(index.search([one], 'vendor/kit/cl')), ['Vendor/Kit/client.ts'], 'spelled as on disk');
  assert.deepEqual(paths(index.search([one], 'file-1')), [], 'the rest of the folder stays unread');
  assert.equal(index.cutShort(one, 'vendor/kit/cl'), false);

  await index.openNamed(one, 'vendor/file');
  assert.equal(index.search([one], 'vendor/').total, 8, 'one named folder stops at the limit');
  assert.equal(index.cutShort(one, 'vendor/'), true, 'and says so');
});

test('a list is read again once it is old, and a removed worktree leaves the results', async () => {
  const [one, two] = project('again', ['a.ts']);
  let now = 10_000;
  const index = new FileIndex({ now: () => now, freshMs: 1000 });
  await read(index, [one, two]);
  write(one.path, ['added.ts']);

  assert.equal(await index.refresh(one), false, 'fresh: not read');
  now += 1001;
  assert.equal(await index.refresh(one), true);
  assert.deepEqual(paths(index.search([one, two], 'added')), ['added.ts']);

  fs.rmSync(two.path, { recursive: true });
  await index.refresh(two);
  assert.deepEqual(index.search([one, two], 'a.ts').files.map(file => file.worktrees.length), [1]);
});

test('overlapping reads of one worktree are one read, and nothing is kept once searches stop', async () => {
  const [one] = project('idle', ['a.ts']);
  const index = new FileIndex({ idleMs: 1 });
  let reads = 0;
  const original = index.read.bind(index);
  index.read = (...args) => { reads++; return original(...args); };

  await Promise.all([index.refresh(one), index.refresh(one)]);
  assert.equal(reads, 1);
  assert.ok(index.has(one), 'a read slower than the wait is still kept');
  while (index.worktrees.size) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual([index.worktrees.size, index.pools.size], [0, 0]);
});

(async () => {
  let failed = 0;
  for (const [name, run] of tests) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error.stack); }
  }
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`${tests.length - failed}/${tests.length} file index checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
