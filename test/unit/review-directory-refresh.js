// A directory read can overlap a comparison snapshot that adds a file.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'), 'utf8');
const messages = [];
const dirCache = new Map();
let treeRenders = 0;
const context = vm.createContext({
  dirCache, vscode: { postMessage: message => messages.push(message) },
  changesOnly: () => false, renderTree() { treeRenders++; },
});
vm.runInContext(source.slice(source.indexOf('function requestDirectory('), source.indexOf('function renderTree()')), context);
vm.runInContext(`listDir(''); requestDirectory('', dirCache.get('')); requestDirectory('', dirCache.get(''));`, context);
assert.equal(messages.length, 1, 'changes coalesce while the first read is pending');
vm.runInContext(`receiveDirectory({ path: '', entries: [] });`, context);
assert.equal(messages.length, 2, 'the initial response does not discard the intervening refresh');
vm.runInContext(`receiveDirectory({ path: '', entries: [{ path: 'user-note.txt' }] });`, context);
assert.equal(dirCache.get('').entries[0].path, 'user-note.txt');
assert.equal(messages.length, 2, 'the refresh does not loop');
assert.equal(treeRenders, 2, 'initial and changed listings render');
vm.runInContext(`requestDirectory('', dirCache.get('')); receiveDirectory({ path: '', entries: [{ path: 'user-note.txt' }] });`, context);
assert.equal(treeRenders, 2, 'an unchanged poll preserves existing file rows');
vm.runInContext(`requestDirectory('', dirCache.get('')); receiveDirectory({ path: '', entries: [] });`, context);
assert.equal(treeRenders, 3, 'a removal refreshes the visible listing');
assert.deepEqual(Array.from(dirCache.get('').entries), []);
console.log('All files coalesces pending reads and renders only changed listings');
