// Measures what the app does while agents work (fixture only, no model tokens): three fixture
// Claude agents stream tool calls and file edits for ten seconds, and the script counts the
// `state` requests the app sends, the whole-list messages Home receives, and the extension host's
// live timers with an Agent view open and after it is closed.
//
// It runs in a hidden test app like a UI scenario (README, "To run one UI scenario by hand"):
//   HOME=/var/empty OVERSEER_TEST_PRIVATE_RUNTIME=1 OVERSEER_UI_REQUIRE_HIDDEN=1 \
//     OVERSEER_STANDALONE_TEST_BUILD=/absolute/standalone-test node test/perf/agent-events.js --label after
//
// For the numbers before a change, run this same script with `--label before` against a test app
// built from the older code: its OVERSEER_STANDALONE_TEST_BUILD, and OVERSEER_TEST_UI_VSIX set to
// the package that app was built from. An older build that cannot count requests leaves those out.
//
// Each run keeps its numbers in /private/tmp/overseer-perf-agent-events/<label>.json and prints
// them beside the other label's once both exist. It opens one isolated test app and closes it.
'use strict';
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('../ui/harness');

const AGENTS = 3;
const STREAM_MS = 10000;
const KEPT = '/private/tmp/overseer-perf-agent-events';
if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) { console.error('Set OVERSEER_STANDALONE_TEST_BUILD to a hidden test app (see the top of this file).'); process.exit(2); }
const label = (() => { const at = process.argv.indexOf('--label'); return at > 0 && /^[a-z0-9-]+$/.test(process.argv[at + 1] || '') ? process.argv[at + 1] : 'after'; })();

/** The fewest live timers seen over a few seconds: the ones that stay, not the passing ones. */
async function steadyTimers(probe) {
  const seen = [];
  for (let n = 0; n < 10; n++) { seen.push((await probe.call('counts')).timers); await delay(500); }
  return Math.min(...seen);
}

function report(numbers) {
  fs.mkdirSync(KEPT, { recursive: true });
  fs.writeFileSync(path.join(KEPT, label + '.json'), JSON.stringify(numbers, null, 2));
  const read = name => { try { return JSON.parse(fs.readFileSync(path.join(KEPT, name + '.json'), 'utf8')); } catch { return undefined; } };
  const before = read('before'), after = read('after');
  const rows = [['state requests in 10 s of streaming', 'stateRequests'], ['all daemon requests in those 10 s', 'allRequests'], ['whole-list messages to Home in those 10 s', 'homeStateMessages'],
    ['live timers, Agent view open', 'timersAgentViewOpen'], ['live timers, Agent view closed', 'timersAgentViewClosed'], ['daemon requests in 10 s idle, Agent view closed', 'idleRequestsViewClosed']];
  console.log(`\n${'measure'.padEnd(52)}${'before'.padStart(10)}${'after'.padStart(10)}`);
  for (const [words, key] of rows) console.log(`${words.padEnd(52)}${String(before?.[key] ?? '-').padStart(10)}${String(after?.[key] ?? '-').padStart(10)}`);
  console.log(`\nthis run (${label}): ${JSON.stringify(numbers)}`);
}

(async () => {
  const s = new Session('perf-agent-events');
  const gate = path.join(s.root, 'stream-gate'), edit = path.join(s.root, 'edit-gate'), release = path.join(s.root, 'release-gate');
  let numbers, failure;
  try {
    const repo = makeRepo(path.join(s.root, 'shop-api'), { dirty: false }), system = path.join(s.root, 'system');
    fs.mkdirSync(path.join(system, '.claude'), { recursive: true });
    s.settings({ 'overseer.followNewRuns': false });
    s.install(latestVsix());
    const probe = s.enableHostProbe();
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_TEST_SYSTEM_HOME: system,
      CLAUDE_FIXTURE_MODE: 'grid-live', CLAUDE_FIXTURE_GRID_GATE: gate, CLAUDE_FIXTURE_GRID_EDIT: edit, CLAUDE_FIXTURE_GRID_RELEASE: release,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_GRID_GATE,CLAUDE_FIXTURE_GRID_EDIT,CLAUDE_FIXTURE_GRID_RELEASE' });
    const cdp = await s.connect();
    await cdp.waitFor("[...document.querySelectorAll('.statusbar-item')].some(e=>/Overseer/.test(e.textContent))", 60000, 'connected');

    // Three fixture accounts, one agent on each, held at the fixture's gate.
    const made = [];
    for (let i = 0; i < AGENTS; i++) {
      const profile = s.ctl('profile.create', { name: 'Perf fixture ' + i, harness: 'claude' });
      fs.writeFileSync(path.join(profile.home, 'claude', 'fixture-account.json'), JSON.stringify({ email: 'perf-' + i + '@example.test', plan: 'fixture', orgId: 'perf-org-' + i }));
      if (!s.ctl('profile.status', { id: profile.id }).logged_in) throw new Error('The fixture account is not ready');
      made.push(s.ctl('task.create', { repo, harness: 'claude', profile_id: profile.id, prompt: 'Grid ' + i + ' editor', title: 'Stream ' + i, workspace_mode: 'worktree' }));
    }
    const status = id => s.ctl('state').runs.find(r => r.id === id)?.status;
    for (const task of made) await until(() => status(task.run.id), st => st === 'running', 60000, 200);

    // Home and one Agent view (Diffs) on screen, as the owner has them.
    await cdp.command('Overseer: Talk to Overseer');
    const home = await s.editorView("document.body.dataset.gridOnly!=='1'");
    await home.eval("window.__perfState=0;window.addEventListener('message',e=>{if(e.data&&e.data.type==='state')window.__perfState++});true");
    await probe.command('overseer.selectRun', [made[0].run.id], 30000);
    await s.agentView(made[0].run.id, { view: 'diffs' });
    await delay(3000);

    // The request counter must see Overseer's own client: a Refresh is one `state` request.
    await probe.call('counts', { reset: true });
    await probe.command('overseer.refresh', [], 30000);
    const counting = (await probe.call('counts', { reset: true })).requests.state >= 1;
    if (!counting) s.note('this build does not let the probe count daemon requests: request numbers are left out');

    // Ten seconds of three agents streaming: 20 tool calls, then 20 file edits each.
    await home.eval('window.__perfState=0;true');
    await probe.call('counts', { reset: true });
    fs.writeFileSync(gate, ''); fs.writeFileSync(edit, '');
    await delay(STREAM_MS);
    const streamed = await probe.call('counts', { reset: true });
    const homeStateMessages = await home.eval('window.__perfState');
    const timersAgentViewOpen = await steadyTimers(probe);

    fs.writeFileSync(release, '');
    for (const task of made) await until(() => status(task.run.id), st => st !== 'running', 60000, 200);
    await delay(3000);

    // The Agent view closed: what still runs for it.
    await probe.closeEditors('^Agent:', true);
    await delay(3000);
    await probe.call('counts', { reset: true });
    const timersAgentViewClosed = await steadyTimers(probe);
    await delay(5000);
    const idle = await probe.call('counts', { reset: true });

    const total = counts => Object.values(counts.requests).reduce((a, b) => a + b, 0);
    numbers = { label, agents: AGENTS, seconds: STREAM_MS / 1000,
      stateRequests: counting ? streamed.requests.state || 0 : null, allRequests: counting ? total(streamed) : null, requestsByMethod: counting ? streamed.requests : null,
      homeStateMessages, timersAgentViewOpen, timersAgentViewClosed,
      idleRequestsViewClosed: counting ? total(idle) : null, idleRequestsByMethod: counting ? idle.requests : null };
  } catch (error) {
    failure = error;
    s.note('ERROR ' + (error.stack || error.message));
  } finally {
    // Everything this script started ends here: the fixture agents, the app, its daemon.
    for (const file of [gate, edit, release]) { try { fs.writeFileSync(file, ''); } catch {} }
    s.writeLog();
    const processes = require('../processes'), cleanup = setTimeout(() => processes.reap([s.root]), 15000);
    try { await s.quit(); } finally { clearTimeout(cleanup); processes.reap([s.root]); s.stopDaemon(); }
  }
  if (failure) { console.error('MEASUREMENT FAILED: ' + failure.message + '\n' + path.join(s.evidence, 'scenario.log')); process.exit(1); }
  report(numbers);
  process.exit(0);
})();
