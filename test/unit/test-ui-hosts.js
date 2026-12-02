// scripts/test-ui-hosts.js: the gate's one UI host is an isolated standalone build under a
// standalone-* root (scripts/standalone refuses any other name), never VS Code; VSCODE ONLY scenarios
// are recognised; without the pinned archive the plan says why instead of falling back.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path');
const hosts = require('../../scripts/test-ui-hosts');
const root = path.resolve(__dirname, '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-ui-hosts-'));
try {
  const archive = path.join(tmp, 'VSCodium.zip'); fs.writeFileSync(archive, 'zip');
  const plan = hosts.plan({ root, vsix: '/v.vsix', env: { HOME: tmp, OVERSEER_VSCODIUM_ARCHIVE: archive } });
  try {
    assert.ok(path.basename(plan.build).startsWith('standalone-'), plan.build);
    assert.strictEqual(fs.realpathSync(plan.dir), plan.dir, 'a canonical path: the harness refuses any other');
    assert.deepStrictEqual(plan.command[1].slice(1), ['build', '--root', plan.build, '--archive', archive, '--vsix', '/v.vsix', '--connection', 'isolated', '--distribution', 'development', '--test-host'], 'a hidden test host, never in the Dock');
  } finally { fs.rmSync(plan.dir, { recursive: true, force: true }); }
  const none = hosts.plan({ root, vsix: '/v.vsix', env: { HOME: path.join(tmp, 'empty') } });
  assert.match(none.error, /no pinned VSCodium archive.*not run in VS Code/);
  const env = hosts.scenarioEnv('/b/standalone-gate');
  const { PLAYWRIGHT_BROWSERS_PATH: browsers, ...rest } = env;
  assert.deepStrictEqual(rest, { HOME: '/var/empty', OVERSEER_TEST_PRIVATE_RUNTIME: '1', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_STANDALONE_TEST_BUILD: '/b/standalone-gate' });
  assert.ok(path.isAbsolute(browsers) && !browsers.startsWith('/var/empty'), browsers);
  console.log('test-ui-hosts: 3 of 3 passed');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
