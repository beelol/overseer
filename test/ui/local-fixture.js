// One synthetic local catalog and no login, even on a Mac with existing agents.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Session, makeRepo, latestVsix, repoRoot, until } = require('./harness');

async function localScenario(name, exercise, { extraModels = [], emptyWindow = false } = {}) {
  const s = new Session(name, { privateRuntime: true });
  const result = { checks: [] };
  const fixture = file => path.join(repoRoot, 'fixtures/fake-harness', file);
  let server;
  try {
    const repo = makeRepo(path.join(s.root, 'pipeline'));
    const memory = path.join(s.root, 'memory.json');
    fs.writeFileSync(memory, JSON.stringify({ total: 32 * 2 ** 30, available: 24 * 2 ** 30, pressure: 'normal' }));
    const catalog = path.join(s.root, 'catalog.json');
    const models = [{ tag: 'qwen3.5:4b', size: 3 * 2 ** 30, parameters: 4000000000 }, ...extraModels];
    fs.writeFileSync(catalog, JSON.stringify(models.map(model => ({
      arch: 'qwen35', blocks: 32, kv: 4, key: 128, max_context: 32768, capabilities: ['completion', 'tools'], ...model
    }))));
    s.settings({ 'workbench.colorTheme': process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark', 'overseer.experimental.swarm': true,
      ...(emptyWindow ? { 'security.workspace.trust.enabled': true } : {}),
      'overseer.layout.mode': 'composer', 'overseer.sideBar.openOnStartup': true });
    s.install(latestVsix());
    const log = path.join(s.root, 'ollama.json');
    server = cp.spawn(process.execPath, [fixture('ollama-fixture.js'), 'serve'], {
      env: { OLLAMA_HOST: '127.0.0.1:0', OLLAMA_FIXTURE_MODELS: catalog, OLLAMA_FIXTURE_LOG: log },
      stdio: 'ignore'
    });
    const listener = await until(() => fs.existsSync(log) && JSON.parse(fs.readFileSync(log, 'utf8')), Boolean, 5000);
    s.launch(emptyWindow ? undefined : repo, {
      ...(emptyWindow ? { OVERSEER_TEST_TRUST: '1' } : {}),
      OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_SWARM_FIXTURE_API: '0',
      OVERSEER_OPENCODE_PATH: fixture('opencode-serve-fixture.js'),
      OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude',
      OVERSEER_GEMINI_PATH: '/nonexistent/gemini', OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/antigravity',
      OVERSEER_TEST_MEMORY: memory, OVERSEER_OLLAMA_URL: 'http://127.0.0.1:' + listener.bound.port,
      OVERSEER_OLLAMA_CANDIDATES: fixture('ollama-fixture.js'),
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off'
    });
    const cdp = await s.connect();
    await s.waitOnline(60000);
    await exercise(s, cdp, result);
  } catch (error) {
    result.error = error.message;
    s.note(error.stack);
    try { await s.screenshot('error'); } catch {}
  } finally {
    server?.kill();
    try { await s.quit(); } finally { s.stopDaemon(); }
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(result.error ? 1 : 0);
  }
}

module.exports = { localScenario };
