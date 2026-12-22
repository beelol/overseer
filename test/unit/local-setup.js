// No VS Code installation, daemon, signed-in account or model required.
const assert = require('node:assert/strict');
const pkg = require('../../extension/package.json');
assert(pkg.contributes.commands.some(c => c.command === 'overseer.setupLocal'));
const { setupLocal } = require('../../extension/src/local-setup');

const tag = 'qwen3.5:4b';
const profile = { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/' + tag };
const fit = { status: 'fits', bytes: 4 * 2 ** 30 };
const qwen = { tag, installed: true, tools: true, fit };
function fixture(options = {}) {
  const writes = [], calls = [], menus = [], actions = [...(options.actions || [])];
  let automatic = !!options.auto, check = 0;
  const local = { ollama: { running: true }, models: [qwen], ...options.local };
  const client = { request: async method => {
    calls.push(method);
    if (method === 'harness.list') return [{ harness: 'opencode-serve', installed: !options.missing }];
    if (method === 'auto.mode.get') return { enabled: automatic };
    if (method === 'local.models') return ++check === 2 && options.stale ? options.stale : local;
    throw Error('Unexpected daemon request ' + method);
  } };
  const model = { clientPreferences: { supported: true, manual: options.manual,
    set: async value => writes.push({ preferences: value }) } };
  const launcher = {
    accounts: () => options.accounts || [],
    defaults: () => ({ routing: automatic ? 'auto' : 'manual' }),
    setAutoRouting: async enabled => { writes.push({ automatic: enabled }); automatic = enabled; },
    saveDefaults: async value => writes.push({ defaults: value })
  };
  const vscode = {
    window: {
      showQuickPick: async rows => {
        if (rows.some(r => r.confirm || r.target)) {
          if (options.decline) return;
          return rows.find(r => r.confirm || r.target === (options.target || 'overseer'));
        }
        menus.push(rows);
        const action = actions.shift();
        if (!action) return;
        const selected = rows.find(r => r.action === action);
        assert(selected, 'expected action ' + action);
        return selected;
      }
    },
    commands: { executeCommand: async id => writes.push({ command: id }) },
    env: { clipboard: { writeText: async text => writes.push({ clipboard: text }) } },
    workspace: { isTrusted: true, getConfiguration: () => ({ get: () => true }) }
  };
  const center = { pushComposerData: async () => {}, composerTarget: target => writes.push({ target }) };
  const continuity = { refresh: async () => {} };
  return { calls, writes, menus, start: () => setupLocal({ client, model, center, launcher, continuity, vscode }) };
}

(async () => {
  for (const [options, match] of [
    [{ missing: true }, /OpenCode/],
    [{ local: { ollama: { running: false, installed: 'fixture' } } }, /Start Ollama/],
    [{ local: { ollama: { running: false } } }, /Install Ollama/],
    [{ local: { models: [] } }, /ollama pull qwen3.5:4b/],
    [{ local: { models: [{ ...qwen, tools: false }] } }, /tool calling/],
    [{ local: { models: [{ ...qwen, fit: { status: 'too_big' } }] } }, /memory/],
    [{ local: { models: [{ ...qwen, tag: 'qwen:cloud' }] } }, /ollama pull/],
    [{ accounts: [{ id: profile.account, unusable: 'group off' }] }, /Accounts/],
    [{ auto: true }, /manual/]
  ]) {
    const f = fixture(options);
    await f.start();
    assert.match(JSON.stringify(f.menus[0]), match);
    assert.ok(!f.menus[0].some(r => r.action === 'choose'));
    assert.deepEqual(f.writes, []);
  }
  const stopped = fixture({ actions: ['choose'], decline: true });
  await stopped.start();
  assert.deepEqual(stopped.writes, []);
  const stale = fixture({ actions: ['choose'], stale: { ollama: { running: false }, models: [] } });
  await stale.start();
  assert.deepEqual(stale.writes, []);
  assert.equal(stale.menus.length, 2, 'a disappearing model returns to the current diagnosis');
  const copy = fixture({ local: { models: [] }, actions: ['copy'] });
  await copy.start();
  assert.deepEqual(copy.writes, [{ clipboard: 'ollama pull qwen3.5:4b' }], 'copy never runs the download');

  const efforts = { 'codex/example': 'low' };
  const ready = fixture({ actions: ['choose'], manual: { efforts }, local: { models: [
    { ...qwen, tag: 'large:32b', fit: { ...fit, bytes: fit.bytes * 4 } }, qwen
  ] } });
  await ready.start();
  assert.equal(ready.menus[0].find(r => r.action === 'choose').tag, tag);
  assert.deepEqual(ready.writes[0], { preferences: { manual: { ...profile, efforts }, agent_manual: profile } });
  assert.ok(ready.writes.some(w => w.command === 'overseer.openCenter'));
  assert.ok(ready.writes.some(w => w.target === 'overseer'));
  const automatic = fixture({ auto: true, actions: ['manual', 'choose'] });
  await automatic.start();
  assert.deepEqual(automatic.writes[0], { automatic: false });
  assert.ok(automatic.writes.some(w => w.preferences?.manual?.model === profile.model));
  console.log('Offline setup checks passed without sign-in, cloud routes, downloads or agent turns.');
})().catch(error => { console.error(error); process.exitCode = 1; });
