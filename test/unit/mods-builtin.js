// Your own harness settings as built-in mods (mods RFC): the Mods list shows the
// three built-ins with their exact paths and on/off per scope, toggles change their default
// rows, and the agent head names them like any other mod. Shipped webview code runs in JSDOM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const T = require('../../extension/src/mods-text');
const root = path.join(__dirname, '../../extension');

const fp = id => id.padEnd(64, '0').slice(0, 64);
const builtin = (id, name, label, family, harnesses, folder, files, off) => ({
  id, version: '1', fingerprint: fp(id), source: `builtin:${id}`, manifest: { name, summary: `${label} summary` }, files: [],
  builtin: { harness: family, label, harnesses, writes: 'never', copies: 'never', off,
    folders: [{ profile_id: `system-${family}`, profile_name: `${label} desktop`, kind: 'desktop', folder, paths: files.map(f => ({ name: f, path: `${folder}/${f.replace(/\/$/, '')}`, folder: f.endsWith('/') })) }] },
  bindings: [
    { id: `builtin-${id}-all-agents`, mod_id: id, version: '1', fingerprint: fp(id), scope: { kind: 'all_agents' }, enabled: true, required: false, locked: false, filters: { harnesses: [], accounts: [], models: [] }, changed_ms: 0, actor: 'default' },
    { id: `builtin-${id}-overseer`, mod_id: id, version: '1', fingerprint: fp(id), scope: { kind: 'overseer' }, enabled: false, required: false, locked: false, filters: { harnesses: [], accounts: [], models: [] }, changed_ms: 0, actor: 'default' },
  ] });
const data = () => ({ revision: 3, installed: [], bindings: [], available_bundled: [], unavailable: [], support: {}, builtin: [
  builtin('claude-settings', 'Claude Code settings', 'Claude Code', 'claude', ['claude'], '/home/fixture/.claude', ['CLAUDE.md', 'settings.json', 'skills/'],
    [{ harness: 'claude', applied: true, launch: '--setting-sources project,local', note: 'Off loads project and local settings only' }]),
  builtin('codex-settings', 'Codex settings', 'Codex', 'codex', ['codex-app'], '/home/fixture/.codex', ['AGENTS.md', 'config.toml'],
    [{ harness: 'codex-app', applied: true, launch: 'CODEX_HOME with login and sessions only', note: 'Off runs Codex on a home holding only your login and sessions' }]),
  builtin('opencode-settings', 'OpenCode settings', 'OpenCode', 'opencode', ['opencode', 'opencode-serve'], '/home/fixture/.config/opencode', ['opencode.json'],
    [{ harness: 'opencode', applied: false, launch: null, note: 'Not applied on OpenCode: no switch' }]),
] });

// The card words.
const cards = T.builtins(data());
assert.deepEqual(cards.map(c => c.name), ['Claude Code settings', 'Codex settings', 'OpenCode settings']);
assert.equal(cards[0].state, 'On: All agents · Off: Overseer', 'default: on for all agents, off for Overseer');
assert.equal(cards[0].folders[0].folder, '/home/fixture/.claude');
assert.match(cards[0].folders[0].kindLabel, /Desktop-linked/);
assert.match(cards[1].off.join('\n'), /Off on Codex: CODEX_HOME with login and sessions only/);
assert.match(cards[2].off[0], /Off on OpenCode: Not applied on OpenCode/, 'unapplied off is said on the card, never dropped');
assert.match(cards[0].promise, /never copies, changes or writes/);
// Owner-facing names only: the account's label and the agent's title, never ids.
const withAgent = data(); withAgent.builtin[0].bindings.push({ ...withAgent.builtin[0].bindings[0], id: 'mb-1', scope: { kind: 'agent', run_id: 'r-7e08496fc05f' }, enabled: false, actor: 'owner' });
const named = T.builtins(withAgent, { profile: id => id === 'system-claude' ? "Claude Code · Mac's default login" : undefined, run: id => id === 'r-7e08496fc05f' ? 'Fix the login bug' : undefined })[0];
assert.equal(named.folders[0].account, "Claude Code · Mac's default login");
assert.ok(named.scopes.some(x => x.label === 'One agent: Fix the login bug') && !JSON.stringify(named.state).includes('r-7e08'), named.state);
assert.equal(T.builtins(data())[0].folders[0].account, 'Desktop login', 'never the raw profile name');

// The agent head's line and the Applied view.
const why = (enabled, extra = {}) => ({ pending: false, desired: { versions: [{ id: 'clear-prose', manifest: { name: 'Clear prose' } }], decisions: [],
  user_settings: { mod_id: 'claude-settings', name: 'Claude Code settings', enabled, applied: true, reason: enabled ? 'The harness\'s own settings load in place' : 'Off: project and local only', ...extra } },
  user_settings_folder: { folder: '/home/fixture/.claude', kind: 'desktop' } });
assert.equal(T.headSummary(why(true)).label, 'Claude Code settings · Clear prose');
assert.equal(T.headSummary(why(false)).label, 'Claude Code settings off · Clear prose');
assert.match(T.headSummary(why(false, { applied: false })).title, /off, not applied on this transport/);
assert.equal(T.headSummary({ desired: { versions: [], decisions: [] } }), undefined, 'nothing to show for a generic agent with no mods');
const tooLong = { ...why(true), text_over_limit: { bytes: 35 * 1024 + 1, limit: 32 * 1024 } };
assert.equal(T.headSummary(tooLong).label, 'Mod rules too long');
assert.match(T.headSummary(tooLong).title, /add up to 36 KB\. This agent takes up to 32 KB, so it gets none of them/);
assert.equal(T.headSummary(why(true)).warning, false);
const applied = T.applied(why(true));
assert.equal(applied.userSettings.text, 'Claude Code settings · On · /home/fixture/.claude');
assert.equal(applied.desired, 'Claude Code settings, Clear prose');
console.log('PASS built-in cards say their files, folder, defaults and how off reaches each transport; the head names them');

// The shipped Mods page.
{
  const dom = new JSDOM('<main id="mods"></main>', { runScripts: 'outside-only' });
  const w = dom.window, posts = [];
  try {
    w.acquireVsCodeApi = () => ({ postMessage: m => posts.push(m) });
    for (const name of ['ui.js', 'mods-panel.js']) w.eval(fs.readFileSync(path.join(root, 'media', name), 'utf8'));
    const d = data();
    const send = state => w.dispatchEvent(new w.MessageEvent('message', { data: state }));
    send({ type: 'mods', connected: true, trusted: true, data: d, library: [], catalog: [], builtins: T.builtins(d), applied: T.applied(), runs: [{ id: 'r1', title: 'One agent' }], repositories: [], story: [], qualification: T.qualification(d) });
    const section = w.document.getElementById('mod-builtins');
    assert.ok(section, 'the Mods list has a section for your harness settings');
    let rows = [...section.querySelectorAll('.mod-builtin')];
    assert.deepEqual(rows.map(r => r.dataset.builtin), ['claude-settings', 'codex-settings', 'opencode-settings']);
    // One plain list: each row is collapsed to its chevron, name, one line and adornments, with one switch.
    assert.deepEqual(rows.map(r => r.querySelector('.mod-name').textContent), ['Claude Code settings', 'Codex settings', 'OpenCode settings']);
    assert.deepEqual(rows.map(r => [...r.querySelectorAll('.mod-tag')].map(t => t.textContent)[0]), ['Harness settings', 'Harness settings', 'Harness settings']);
    assert.ok(rows.every(r => r.querySelector('.mod-body').hidden && r.querySelector('.mod-head').getAttribute('aria-expanded') === 'false'), 'rows start collapsed');
    assert.ok(![...w.document.querySelectorAll('#mods button')].some(b => /^Preview/.test(b.textContent)), 'no Preview in the list');
    rows[0].querySelector('.mod-line > .mod-switch').click();
    assert.deepEqual({ ...posts.at(-1) }, { revision: 3, bindingId: 'builtin-claude-settings-all-agents', fingerprint: fp('claude-settings'), action: 'bind', enabled: false }, 'the row switch turns it off for all agents');
    send({ type: 'mods', connected: true, trusted: true, data: d, library: [], catalog: [], builtins: T.builtins(d), applied: T.applied(), runs: [{ id: 'r1', title: 'One agent' }], repositories: [], story: [], qualification: T.qualification(d) });
    for (const r of w.document.querySelectorAll('#mod-builtins .mod-head')) r.click();
    rows = [...w.document.querySelectorAll('#mod-builtins .mod-builtin')];
    assert.ok(rows.every(r => !r.querySelector('.mod-body').hidden && r.dataset.open === '1'), 'the chevron expands each row');
    assert.ok(rows[0].textContent.includes('/home/fixture/.claude/CLAUDE.md'), 'the exact path is listed');
    const scopes = [...rows[0].querySelectorAll('.mod-binding')].map(n => [n.dataset.scope, n.dataset.enabled]);
    assert.deepEqual(scopes, [['all_agents', 'true'], ['overseer', 'false']]);
    assert.ok(![...rows[0].querySelectorAll('button')].some(b => /Remove/.test(b.textContent)), 'a built-in cannot be removed');
    [...rows[0].querySelectorAll('.mod-binding')][0].querySelector('button').click();
    assert.deepEqual({ ...posts.at(-1) }, { revision: 3, bindingId: 'builtin-claude-settings-all-agents', fingerprint: fp('claude-settings'), action: 'bind', enabled: false });
    const open = [...rows[0].querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Open /home/fixture/.claude/CLAUDE.md');
    open.click();
    assert.deepEqual({ ...posts.at(-1) }, { action: 'openPath', path: '/home/fixture/.claude/CLAUDE.md' });
    assert.ok(!rows[0].textContent.includes('Require delivery'), 'no required-delivery option for the harness settings');
    assert.ok(rows[2].textContent.includes('Not applied on OpenCode'));
    const ids = [...w.document.querySelectorAll('[id]')].map(n => n.id);
    assert.equal(new Set(ids).size, ids.length, 'ids stay unique');
    console.log('PASS the shipped Mods page lists the three built-ins with paths, per-scope on/off and no remove');
  } finally { w.close(); }
}

// The host: a scope form on all agents changes the default row, and only listed paths open.
(async () => {
  const executed = [], shown = [];
  const vscode = { workspace: { isTrusted: true, onDidGrantWorkspaceTrust: () => ({ dispose() {} }), fs: { stat: async uri => { if (!uri.fsPath.endsWith('CLAUDE.md')) throw new Error('missing'); } } },
    ViewColumn: { Active: 1 }, commands: { executeCommand: async (...args) => executed.push(args) },
    Uri: { joinPath: (_, ...p) => ({ toString: () => p.join('/') }), parse: s => s, file: p => ({ fsPath: p }) }, env: { openExternal: async () => true },
    window: { showWarningMessage: async () => undefined, showInformationMessage: async m => shown.push(m), showOpenDialog: async () => undefined } };
  const load = Module._load; Module._load = function (name, ...rest) { return name === 'vscode' ? vscode : load.call(this, name, ...rest); };
  let ModsPanel; try { ({ ModsPanel } = require('../../extension/src/mods')); } finally { Module._load = load; }
  const client = new EventEmitter(); client.connected = true; client.calls = [];
  client.request = async (method, params) => { client.calls.push({ method, params }); if (method === 'mods.list') return data(); if (method === 'mods.compare.list') return { experiments: [] }; return { revision: 4 }; };
  const h = new ModsPanel({ context: { subscriptions: [], extensionUri: {} }, client, model: { all: { runs: [], workspaces: [] } }, log() {} });
  h.data = data();
  await h.handle({ action: 'bind', revision: 3, fingerprint: fp('claude-settings'), scope: { kind: 'all_agents' }, enabled: false, filters: { harnesses: [], accounts: [], models: [] } });
  const bind = client.calls.find(c => c.method === 'mods.bind').params;
  assert.equal(bind.binding.id, 'builtin-claude-settings-all-agents', 'the default row is changed, not a competing one');
  assert.equal(bind.binding.enabled, false);
  h.data = data(); client.calls.length = 0;
  await h.handle({ action: 'bind', revision: 3, fingerprint: fp('codex-settings'), scope: { kind: 'agent', run_id: 'r1' }, enabled: false });
  assert.equal(client.calls.find(c => c.method === 'mods.bind').params.binding.id, null, 'a narrower scope is a new binding');
  h.data = data();
  const filesShown = [];
  h.files = { show: async uri => filesShown.push(uri) };
  await h.handle({ action: 'openPath', path: '/home/fixture/.claude/CLAUDE.md' });
  assert.equal(filesShown.at(-1).fsPath, '/home/fixture/.claude/CLAUDE.md', 'a listed file opens in the File window');
  await h.handle({ action: 'openPath', path: '/home/fixture/.claude/settings.json' });
  assert.match(h.error, /settings\.json does not exist yet/, 'a missing file is said in the Mods window');
  assert.equal(shown.length, 0, 'and never as a VS Code notification');
  await assert.rejects(h.handle({ action: 'openPath', path: '/etc/passwd' }), /not one of the listed settings files/);
  h.dispose();
  console.log('PASS the host turns a built-in off through its default row and opens only listed paths');

  // The head's cache: read once, kept, dropped when mods change.
  const { AppliedMods } = require('../../extension/src/applied-mods');
  const c2 = new EventEmitter(); c2.connected = true; let reads = 0, changed = 0, enabled = true;
  c2.request = async () => { reads++; return why(enabled); };
  const cache = new AppliedMods(c2, () => changed++);
  assert.equal(cache.get('r1'), undefined);
  await new Promise(r => setImmediate(r));
  assert.equal(cache.get('r1').label, 'Claude Code settings · Clear prose');
  assert.equal(reads, 1); assert.equal(changed, 1);
  enabled = false; c2.emit('event', { kind: 'mods_changed' });
  assert.equal(cache.get('r1'), undefined); await new Promise(r => setImmediate(r));
  assert.equal(cache.get('r1').label, 'Claude Code settings off · Clear prose');
  cache.dispose();
  console.log('PASS the agent head reads each agent\'s mods once and again after a change');

  // The shipped agent chat's head.
  const html = fs.readFileSync(path.join(root, 'src/webview-html.js'), 'utf8');
  const list = name => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\])`).exec(html)[1].replace(/'/g, '"'));
  const dom = new JSDOM('<main id="r"></main>', { runScripts: 'outside-only' });
  try {
    const w = dom.window; w.requestAnimationFrame = () => 0;
    for (const name of [...list('SHARED_JS'), ...list('CHAT_JS'), 'agent-chat.js']) w.eval(fs.readFileSync(path.join(root, 'media', name), 'utf8'));
    const posts = [];
    const view = w.OverseerAgentChat.create(w.document.getElementById('r'), { runId: 'r1', vscode: { getState: () => ({}), setState() {}, postMessage: m => posts.push(m) } });
    view.receive({ type: 'run', run: { id: 'r1', harness: 'claude', status: 'done', capabilities: {} }, trusted: true, followUpSupported: true, interruptSupported: true, mods: T.headSummary(why(true)) });
    const chip = w.document.getElementById('agent-chat-meta-mods');
    assert.ok(chip, 'the head has a Mods item');
    assert.equal(chip.parentElement.id, 'meta');
    assert.equal(chip.textContent, 'Claude Code settings · Clear prose');
    assert.match(chip.title, /Claude Code settings: on/);
    chip.click();
    assert.equal(posts.at(-1).type, 'agentChatAction');
    assert.equal(posts.at(-1).message.type, 'openAppliedMods');
    view.receive({ type: 'run', run: { id: 'r1', harness: 'claude', status: 'done', capabilities: {} }, trusted: true, mods: T.headSummary(tooLong) });
    const warned = w.document.getElementById('agent-chat-meta-mods');
    assert.equal(warned.textContent, 'Mod rules too longOpen Mods', 'a warning and its button, no list of mods');
    warned.querySelector('button').click();
    assert.equal(posts.at(-1).message.type, 'openMods');
    view.receive({ type: 'run', run: { id: 'r1', harness: 'generic', status: 'done', capabilities: {} }, trusted: true });
    assert.equal(w.document.getElementById('agent-chat-meta-mods'), null, 'no line when nothing reaches the agent');
    console.log('PASS the agent head lists the harness settings like any other mod and opens the Applied view');
  } finally { dom.window.close(); }
})().catch(e => { console.error(e); process.exit(1); });
