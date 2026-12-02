// The production daemon a deploy starts runs in the owner's home, never in the checkout the deploy
// ran from: test-all's leftover check stops processes whose working directory is a worktree, and it stopped the owner's daemon (and its Overseer conversation) for exactly that.
const assert = require('assert'), fs = require('fs'), path = require('path');
const source = fs.readFileSync(path.join(__dirname, '../../scripts/deploy'), 'utf8');
const spawns = source.match(/cp\.spawn\(bin, \['serve'\], \{[^}]*/g) || [];
assert.ok(spawns.length >= 1, 'deploy starts the production daemon');
for (const s of spawns) assert.match(s, /cwd: os\.homedir\(\)/, 'every production daemon start sets cwd to the home folder');
console.log('deploy starts the production daemon in the home folder: PASS');
