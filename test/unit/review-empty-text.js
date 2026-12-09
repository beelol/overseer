// Diffs with nothing to list says so in the app's own words, and names no view that does not exist.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { noChangesText } = require('../../extension/branch-diff/review/file-change');
const browser = fs.readFileSync(path.resolve(__dirname, '../../extension/branch-diff/review/browser.js'), 'utf8');

assert.equal(noChangesText(true), 'This agent has no changes in this comparison yet.');
assert.equal(noChangesText(false), 'No changes in this comparison yet.');
assert.doesNotMatch(browser, /Workspace Dirty/, 'the Workspace Dirty view is gone: nothing points to it');
assert.doesNotMatch(browser, /dirty work/i);
assert.match(browser, /next\.checking \? 'Checking files…' : noChangesText\(!!identity\.runId\)/, 'the empty Diffs uses these words');
console.log('PASS empty Diffs: plain words, no view that does not exist');
