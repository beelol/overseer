// Mods v2 list tags (MODHOOK-AC-02): a recipe mod reads as what its steps do, with its source and
// version, and the harnesses it reaches.
const assert = require('assert');
const T = require('../../extension/src/mods-text.js');
const v2 = (hooks, extra = {}) => ({ manifest: { schema_version: 2, hooks }, ...extra });
const cases = [
  [v2({ turn: [{ action: 'add_text', target: 'system', slot: 'style', file: 'style.md' }] }), 'Style', 'All harnesses'],
  [v2({ turn: [{ action: 'add_text', target: 'system', file: 'rules.md' }] }), 'Rules', 'All harnesses'],
  [v2({ before_launch: [{ action: 'write_file', harness: ['claude'], file: 'mcp.json', name: 'mcp.json' }, { action: 'add_args', harness: ['claude'], args: ['--mcp-config', '${file:mcp.json}'] }] }), 'MCP server', 'Claude Code'],
  [v2({ before_launch: [{ action: 'add_args', harness: ['claude'], args: ['--settings', '${file:settings.json}'] }] }), 'Claude Code hooks', 'Claude Code'],
  [v2({ agent_end: [{ action: 'run', file: 'notify.sh', interpreter: 'sh' }] }), 'Program', 'All harnesses'],
  [{ manifest: { schema_version: 1, style: { file: 'style.md' } } }, 'Style', 'All harnesses'],
];
for (const [v, kind, applies] of cases) {
  assert.strictEqual(T.kind(v), kind);
  assert.strictEqual(T.applies(v), applies);
}
assert.ok(T.isStyle(cases[0][0]) && T.isStyle(cases[5][0]) && !T.isStyle(cases[1][0]));
assert.strictEqual(T.origin({ source: 'github.com/example-owner/example-mod@v1', version: '1.0.0', pin: { commit: 'a'.repeat(40) } }), 'GitHub · v1.0.0');
assert.strictEqual(T.origin({ source: 'bundled:caveman', version: '2' }), 'Overseer · v2');
assert.strictEqual(T.origin({ source: '/private/tmp/mods/mcp-echo', version: '1.0.0' }), 'Folder · v1.0.0');
assert.strictEqual(T.origin({ source: 'builtin:claude-settings' }), 'Built-in');
console.log('PASS Mods v2 recipe rows read as what they do, with source, version and harnesses');

// A recipe's build shows how long it took (R7), and a mod without a build shows nothing.
{
  assert.strictEqual(T.buildText({ duration_ms: 8234, downloads: 43, pnpm: '12.24.0' }), "Built in 8.2 s · 43 packages · Overseer's pnpm 12.24.0");
  assert.strictEqual(T.buildText({ duration_ms: 82000, downloads: 43, pnpm: '12.24.0' }), "Built in 1 min 22 s · 43 packages · Overseer's pnpm 12.24.0");
  assert.strictEqual(T.buildText(undefined), null);
  const data = { installed: [{ id: 'trail-code', version: '2.0.0', fingerprint: 'fp', source: 'bundled:trail-code', manifest: { name: 'Trail Code' }, build: { duration_ms: 25000, downloads: 43, pnpm: '12.24.0' } }], bindings: [] };
  const row = T.library(data).find(r => r.id === 'trail-code');
  assert.strictEqual(row.buildText, "Built in 25 s · 43 packages · Overseer's pnpm 12.24.0");
  console.log('mods recipes: build time ok');
}
