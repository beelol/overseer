// Every GitHub Actions step uses an action pinned to a full commit SHA, and every workflow states
// its token permissions, so a moved tag or a broad default token cannot change what CI runs.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', '..', '.github', 'workflows');
const files = fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
assert.ok(files.length > 0, 'workflows found');
let uses = 0;
for (const file of files) {
  const text = fs.readFileSync(path.join(dir, file), 'utf8');
  assert.match(text, /^permissions:/m, `${file} states its token permissions`);
  // A Homebrew cask cannot be pinned to a version or a fingerprint: no workflow installs one.
  assert.doesNotMatch(text, /brew\s+install\s+(?:[^\n]*\s)?--cask\b/, `${file} installs an unpinned Homebrew cask`);
  for (const [, ref] of text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)) {
    uses += 1;
    if (ref.startsWith('./')) continue; // a local action in this repository
    assert.match(ref, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${file}: ${ref} is pinned to a commit SHA`);
  }
}
assert.ok(uses > 0, 'actions found');
console.log(`workflow pins: ${files.length} workflows, ${uses} actions pinned by SHA`);
