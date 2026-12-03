// The Agent view's file filter (AC-351): the filtered tree's shape and marks, its arrow keys, and the list being
// as it was once the filter is cleared (the page's own code, run in jsdom).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require(path.join(__dirname, '../../phone/node_modules/jsdom'));
const { matching, treeOf, step } = require('../../extension/branch-diff/review/file-filter');
const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
const tests = [];
const test = (name, run) => tests.push([name, run]);

const outline = folder => [...folder.folders.map(child => [child.path, outline(child)]), ...folder.files.map(file => file.path)];

test('only folders that hold a match are in the tree, folders first', () => {
  const tree = treeOf(['src/api/user.ts', 'user.md', 'src/api/v1/user.ts', 'docs/user.md'], 'user');

  assert.deepEqual(outline(tree), [['docs', ['docs/user.md']], ['src', [['src/api', [['src/api/v1', ['src/api/v1/user.ts']], 'src/api/user.ts']]]], 'user.md']);
});

test('the matched letters are marked in the file name and in the folder they reach into', () => {
  const [src] = treeOf(['src/api/user.ts'], 'api/us').folders;
  const [api] = src.folders;

  assert.deepEqual(src.ranges, []);
  assert.deepEqual(api.ranges, [[0, 3]]);
  assert.deepEqual(api.files[0].ranges, [[0, 2]]);
});

test('Changed is filtered by the same rules: best first, folder names only when no file name matches', () => {
  const changed = [{ path: 'user/list.ts' }, { path: 'src/superuser.ts' }, { path: 'src/user.ts' }];

  assert.deepEqual(matching(changed, 'user').map(entry => entry.path), ['src/user.ts', 'src/superuser.ts']);
  assert.deepEqual(matching(changed, 'user/').map(entry => entry.path), ['user/list.ts']);
});

test('arrow keys go one row at a time, stop at the ends, and start at an end when no row is marked', () => {
  const rows = ['a', 'b', 'c'];

  assert.equal(step(rows, 'a', 1), 'b');
  assert.equal(step(rows, 'c', 1), 'c');
  assert.equal(step(rows, undefined, 1), 'a');
  assert.equal(step(rows, 'gone', -1), 'c');
  assert.equal(step([], undefined, 1), undefined);
});

// ---- The page: the list's own functions, with the folders the host would list.
const folders = { '': [['docs', true], ['src', true], ['README.md', false]], src: [['api', true], ['main.ts', false]], docs: [['user.md', false]], 'src/api': [['user.ts', false]] };
function page() {
  const dom = new JSDOM('<nav id="navigator"><div id="list-title"></div><input id="filter"><div id="tree"></div></nav>', { pretendToBeVisual: true });
  const { document } = dom.window;
  // jsdom lays nothing out: a row is on screen when every folder above it is open.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'offsetParent', { get() { return this.closest('details:not([open])') ? null : document.body; } });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const asked = [], opened = [];
  const context = vm.createContext({
    document, matching, treeOf, step, setTimeout, clearTimeout, console, asked, opened,
    tree: document.getElementById('tree'), filter: document.getElementById('filter'), listTitle: document.getElementById('list-title'),
    openDirs: new Set(), dirCache: new Map(), idleWrites: new Set(), closedFolders: new Set(), rows: new Map(), closedFound: new Set(),
    vscode: { postMessage: message => asked.push(message) }, persist() {}, fileDone: () => false, navigatorBusy: () => true,
    markFollowed: file => opened.push(file), snapshot: { entries: [] },
  });
  const run = code => vm.runInContext(code, context);
  const part = (from, to) => run(source.slice(source.indexOf(from), source.indexOf(to)));
  run("var view = 'follow', followPath = '', selected, fileOpen, found, askedFor, waitingNote, beforeFilter, cursor, pendingBrowse, revealShown = false;");
  part('function node(tag', 'function message(');
  part('function changedEntries()', "for (const type of ['wheel', 'pointermove', 'pointerdown', 'keydown']) document.getElementById('navigator')");
  part('/** Opens the folders above a file.', 'function showFollowProblem(');

  for (const [dir, items] of Object.entries(folders)) run('receiveDirectory')({ path: dir, entries: items.map(([name, isDir]) => ({ name, dir: isDir })) });
  const type = text => { context.filter.value = text; context.filter.dispatchEvent(new dom.window.Event('input')); };
  const key = name => context.filter.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  const answer = (query, files, more = {}) => run('receiveFound')({ type: 'filesFound', query, files: files.map(file => ({ path: file, ignored: false })), total: files.length, folders: [], cut: false, ...more });
  const shown = () => [...run('visibleFiles()')].map(row => row.dataset.path);
  return { context, document, run, type, key, answer, shown, asked, opened };
}

test('the filter shows a file in a folder never opened, and clearing it brings back the open folders and the scroll', () => {
  const { context, document, run, type, key, answer, shown, asked } = page();
  const navigator = document.getElementById('navigator');
  context.openDirs.add('src');
  run('renderTree()');
  navigator.scrollTop = 120;
  assert.deepEqual(shown(), ['src/main.ts', 'README.md']);

  type('user');
  assert.deepEqual(asked.filter(message => message.type === 'findFiles').map(message => message.query), ['user']);
  answer('user', ['src/api/user.ts', 'docs/user.md']);
  assert.deepEqual(shown(), ['docs/user.md', 'src/api/user.ts']);
  assert.deepEqual([...document.querySelectorAll('summary')].map(row => row.textContent), ['docs', 'src', 'api']);
  assert.deepEqual([...document.querySelectorAll('.match')].map(mark => mark.textContent), ['user', 'user']);

  navigator.scrollTop = 0;
  key('Escape');
  assert.equal(context.filter.value, '');
  assert.deepEqual(shown(), ['src/main.ts', 'README.md']);
  assert.deepEqual([...context.openDirs], ['src']);
  assert.equal(navigator.scrollTop, 120);
});

test('Enter opens the best match, arrows move from it, and focus stays in the filter', () => {
  const { context, type, key, answer, opened } = page();
  context.filter.focus();
  type('user');
  answer('user', ['src/api/user.ts', 'docs/user.md']);

  key('Enter');
  key('ArrowUp');
  key('Enter');
  assert.deepEqual(opened, ['src/api/user.ts', 'docs/user.md']);
  assert.equal(context.document.activeElement, context.filter);
});

test('an answer for text typed before is dropped, and no match is said plainly', () => {
  const { document, type, answer, shown } = page();
  type('us');
  type('zebra');
  answer('us', ['src/api/user.ts']);
  assert.ok(!shown().includes('src/api/user.ts'));

  answer('zebra', []);
  assert.deepEqual([...document.querySelectorAll('#tree > *')].map(row => row.textContent), ['No file matches “zebra”.']);
});

test('what the list leaves out is said: files past its limit and a large ignored folder to look inside', () => {
  const { document, type, answer, asked } = page();
  type('di');
  answer('di', ['docs/user.md'], { total: 900, folders: ['dist'] });
  assert.equal(document.querySelector('.tree-note').textContent, 'The best 1 of 900 files. Type more to narrow it down.');

  document.querySelector('.tree-more').click();
  assert.equal(asked.at(-1).query, 'dist/');
});

(async () => {
  let failed = 0;
  for (const [name, run] of tests) {
    try { await run(); console.log('PASS', name); }
    catch (error) { failed++; console.error('FAIL', name, error.stack); }
  }
  console.log(`${tests.length - failed}/${tests.length} file filter checks passed`);
  process.exitCode = failed ? 1 : 0;
})();
