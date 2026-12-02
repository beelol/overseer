// G3: the "/" menu's descriptions come from Claude Code's own metadata-only `initialize` answer,
// read in the agent's worktree (so its project commands count), never a prompt. The fixture plays
// Claude Code's print mode; the worktree is kept, the answer's `commands` are cleaned and cached.
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { CommandDiscovery, normalizeCommands, readCLI } = require('../../extension/src/model-discovery');

(async () => {
  assert.deepEqual(normalizeCommands([{ name: '/review', description: ' Review   a PR ', argumentHint: '[pr]', builtin: true }, { name: 'review' }, { name: 'bad name' }, { name: 'x'.repeat(200) }, null]),
    [{ name: 'review', description: 'Review a PR', hint: '[pr]', builtin: true }]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-unit-commands-'));
  try {
    const worktree = path.join(dir, 'worktree'); fs.mkdirSync(worktree);
    const log = path.join(dir, 'discovery.jsonl');
    fs.writeFileSync(path.join(dir, 'fixture-session.json'), JSON.stringify({ discovery_log: log, commands: [{ name: 'compact', description: 'Free up context', argumentHint: '<instructions>', builtin: true }, { name: 'deploy', description: 'Ship it' }] }));
    const fixture = path.join(__dirname, '../../fixtures/fake-harness/claude-fixture.js');
    const read = await readCLI(fixture, 'claude', { CLAUDE_CONFIG_DIR: dir }, 10000, { cwd: worktree, pick: r => r?.commands });
    assert.deepEqual(read.map(c => c.name), ['compact', 'deploy']);
    assert.ok(fs.existsSync(worktree), "the agent's worktree is never removed");
    const seen = JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').pop());
    assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(worktree), 'read in the worktree');
    assert.ok(seen.argv.includes('--print') && !seen.argv.includes('-p') && seen.argv.includes('{"disableAllHooks":true}'), 'metadata only: print mode, hooks off');
    // The discovery: the run's account and worktree, cached five minutes.
    let now = 1000, calls = 0;
    const client = { request: async (method, params) => { assert.equal(method, 'profile.login_command'); assert.equal(params.id, 'system-claude'); return { program: fixture, env: { CLAUDE_CONFIG_DIR: dir } }; } };
    const discovery = new CommandDiscovery(client, () => now, (...args) => { calls++; return readCLI(...args); });
    const first = await discovery.read({ profileId: 'system-claude', harness: 'claude', cwd: worktree });
    assert.deepEqual(first.commands, [{ name: 'compact', description: 'Free up context', hint: '<instructions>', builtin: true }, { name: 'deploy', description: 'Ship it', hint: '' }]);
    await discovery.read({ profileId: 'system-claude', harness: 'claude', cwd: worktree });
    assert.equal(calls, 1, 'cached');
    now += 300001; await discovery.read({ profileId: 'system-claude', harness: 'claude', cwd: worktree });
    assert.equal(calls, 2, 'read again after five minutes');
    discovery.noteReported('system-claude', { terminal: ['compact'], skills: ['deploy'] });
    assert.deepEqual((await discovery.read({ profileId: 'system-claude', harness: 'claude', cwd: worktree })).commands, [{ name: 'deploy', description: 'Ship it', hint: '', skill: true }],
      "what the account's agents reported: terminal-only commands left out, skills marked");
    const codex = await discovery.read({ profileId: 'system-codex', harness: 'codex-app', cwd: worktree });
    assert.equal(codex.unavailable, true); assert.deepEqual(codex.commands, []);
    console.log('PASS command descriptions come from Claude Code\'s initialize answer in the worktree, cached');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exit(1); });
