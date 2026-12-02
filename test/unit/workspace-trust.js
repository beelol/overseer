// Trusted-only commands (New Agent and the rest) are enabled by the extension's own statement of
// the window's trust as well as the workbench's isWorkspaceTrusted, which the workbench sets only
// after restoring its editors: after a restart the palette left New Agent out until then.
// Run: node test/unit/workspace-trust.js
const assert = require('assert');
const fs = require('fs');
const manifest = require('../../extension/package.json');
const { TRUSTED, UNTRUSTED, trackWorkspaceTrust } = require('../../extension/src/workspace-trust');

// Every command or welcome text gated on trust accepts either key; none relies on the workbench's alone.
const gated = manifest.contributes.commands.filter(c => /isWorkspaceTrusted/.test(c.enablement || ''));
assert(gated.length >= 20, `trusted commands found: ${gated.length}`);
for (const c of gated) assert(c.enablement === TRUSTED || c.enablement.endsWith(`&& (${TRUSTED})`), `${c.command}: ${c.enablement}`);
assert.strictEqual(manifest.contributes.commands.find(c => c.command === 'overseer.newAgent').enablement, TRUSTED);
for (const w of manifest.contributes.viewsWelcome.filter(w => /isWorkspaceTrusted/.test(w.when || ''))) {
  assert(w.when.startsWith('!') ? w.when.startsWith(UNTRUSTED) : w.when.includes(TRUSTED), w.when);
}
const clauses = JSON.stringify(manifest.contributes).replaceAll(TRUSTED, '').replaceAll(UNTRUSTED, '');
assert(!clauses.includes('isWorkspaceTrusted'), 'no clause uses the workbench key alone');

// The extension states the window's trust at activation, and again when trust is granted.
const fake = trusted => {
  const set = [], grants = [];
  const vscode = { workspace: { isTrusted: trusted, onDidGrantWorkspaceTrust: fn => { grants.push(fn); return { dispose() {} }; } },
    commands: { executeCommand: (...args) => { set.push(args); return Promise.resolve(); } } };
  const context = { subscriptions: [] };
  trackWorkspaceTrust(vscode, context);
  return { vscode, set, grants, context };
};
const trusted = fake(true);
assert.deepStrictEqual(trusted.set, [['setContext', 'overseer.workspaceTrusted', true]]);
assert.strictEqual(trusted.context.subscriptions.length, 1);
const restricted = fake(false);
assert.deepStrictEqual(restricted.set, [['setContext', 'overseer.workspaceTrusted', false]]);
restricted.vscode.workspace.isTrusted = true; restricted.grants[0]();
assert.deepStrictEqual(restricted.set.at(-1), ['setContext', 'overseer.workspaceTrusted', true]);

// It does so first in activate(), before anything there waits.
const source = fs.readFileSync(require.resolve('../../extension/src/extension.js'), 'utf8');
const activate = source.slice(source.indexOf('async function activate('));
const at = activate.indexOf('trackWorkspaceTrust(vscode, context)');
assert(at > 0 && at < activate.indexOf('await '), 'activation states the trust before its first await');
console.log('workspace-trust: all checks passed');
