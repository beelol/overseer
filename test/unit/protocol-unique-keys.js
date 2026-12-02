'use strict';
// JSON.parse silently keeps the last duplicate. The protocol must describe each
// method/type only once so generated phone types cannot hide an older shape.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const strict = `import json,sys
def unique(pairs):
    out = {}
    for key,value in pairs:
        if key in out: raise ValueError('duplicate protocol key: ' + key)
        out[key] = value
    return out
json.load(sys.stdin, object_pairs_hook=unique)
`;
const parse = input => cp.spawnSync('python3', ['-c', strict], { input, encoding: 'utf8' });
assert.notEqual(parse('{"methods":{"ui.window":{},"ui.window":{}}}').status, 0);
const source = fs.readFileSync(path.join(root, 'protocol/protocol.json'), 'utf8');
const result = parse(source);
assert.equal(result.status, 0, result.error?.message || result.stderr);
const method = JSON.parse(source).methods['ui.window'];
assert.equal(method.class, 'mac_only');
assert.equal(method.phone, 'mac_only');
assert.equal(method.params.focused, 'boolean');
assert.equal(method.result.ok, 'boolean');
cp.execFileSync(process.execPath, ['protocol/gen-ts.mjs', '--check'], { cwd: root, stdio: 'pipe' });
console.log('Protocol keys are unique and local window types remain generated');
