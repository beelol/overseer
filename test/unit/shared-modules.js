// extension/src/shared holds code more than one surface uses (docs/rfcs/shared-code-migration.md):
// the extension host and the phone's parity tests load these files as they are. Each one loads in
// plain Node and requires nothing (no `vscode`, no Node built-ins, no other module).
// Run: node test/unit/shared-modules.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../../extension/src/shared');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'));
assert.ok(files.length > 0, 'extension/src/shared has modules');
for (const file of files) {
  const source = fs.readFileSync(path.join(dir, file), 'utf8');
  assert.ok(!/\brequire\s*\(/.test(source), `${file} requires nothing`);
  assert.ok(!/\b(window|document|acquireVsCodeApi)\b/.test(source), `${file} uses no DOM`);
  const exported = require(path.join(dir, file));
  assert.ok(exported && Object.keys(exported).length > 0, `${file} exports something`);
}

// The review's letters, as the extension's review and the phone's review test use them.
const { STATUS, statusLetter } = require(path.join(dir, 'review-status.js'));
assert.deepStrictEqual(Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [k, statusLetter(v)])), { A: 'A', D: 'D', R: 'R', M: 'M', T: 'M', C: 'A', U: 'M' });
assert.strictEqual(statusLetter(9), 'A');
assert.strictEqual(statusLetter(2), 'D');
assert.strictEqual(statusLetter(7), 'U');
console.log(`shared-modules: ${files.length} module(s) ok`);
