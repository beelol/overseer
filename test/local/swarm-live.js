#!/usr/bin/env node
// One-attempt live Swarm qualification. This intentionally uses the existing
// personal CLI login and the light model allowed by AGENTS.md. It never signs
// in, signs out, copies credentials, or retries a model turn.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execFileSync } = require('child_process');

const root = path.resolve(__dirname, '../..');
const bin = process.env.OVERSEERD || path.join(root, 'target/debug/overseerd');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-swarm-live-'));
const out = process.env.OUT || path.join(root, 'docs/verification/evidence/swarm-live-light-isolated');
const env = { ...process.env, OVERSEER_HOME: home, OVERSEER_CONTINUITY_PROBES: 'off',
  OVERSEER_PUBLIC_STATUS: 'off' };
const results = [];
const transcript = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ctl = (method, params = {}) => {
  const p = spawnSync(bin, ['ctl', method, JSON.stringify(params)], {
    env, encoding: 'utf8', timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  const row = JSON.parse((p.stdout || '').split('\n').find(Boolean) || '{"error":{"message":"no response"}}');
  if (row.error) throw new Error(`${method}: ${row.error.message}`);
  return row.result;
};
const clean = value => value === undefined ? null : JSON.parse(JSON.stringify(value, (key, item) => {
  if (/token|credential|secret/i.test(key)) return undefined;
  if (typeof item !== 'string') return item;
  return item.replaceAll(home, '/OVERSEER_HOME')
    .replaceAll(os.homedir(), '~')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, 'EMAIL');
}));
const events = runId => ctl('events.list', { run_id: runId, limit: 5000 }).events;
async function until(name, fn, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = fn();
    if (value) return value;
    await sleep(500);
  }
  throw new Error(`${name} did not happen within ${timeoutMs / 1000}s`);
}

(async () => {
  let daemon;
  let repo;
  let swarmId;
  try {
    repo = path.join(home, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
    execFileSync('git', ['config', 'user.name', 'Overseer live test'], { cwd: repo });
    execFileSync('git', ['config', 'user.email', 'overseer@example.invalid'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'README.md'), '# Live Swarm fixture\n\nRead only.\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['commit', '-q', '-m', 'fixture'], { cwd: repo });

    daemon = spawn(bin, ['serve'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
    await until('daemon startup', () => {
      try { return ctl('hello'); } catch { return null; }
    }, 30_000);

    const auth = ctl('profile.status', { id: 'system-codex' });
    check('the existing Codex CLI login is available', auth.logged_in === true,
      auth.logged_in ? 'ChatGPT login detected' : (auth.detail || 'signed out'));
    if (!auth.logged_in) throw new Error('the existing Codex CLI login is signed out');
    const catalog = ctl('auto.models.refresh', { profile_id: 'system-codex', timeout_ms: 5_000 });
    check('the metadata-only account read includes Luna',
      catalog.catalog?.models?.some(model => model.model === 'gpt-6-luna'),
      `${catalog.catalog?.models?.length || 0} models discovered`);

    ctl('agents.limit.set', { max_active: 1 });
    ctl('swarm.policy.set', { scope: 'application', allowed_targets: ['system-codex'],
      policy: { max_workers: 1 } });
    const params = {
      category: 'Live light-model qualification',
      objective: 'In the private worktree, create RESULT.md containing exactly the first heading from README.md, then verify the file and complete with evidence.',
      repositories: [repo], source_change_permission: 'isolated',
      allowed_targets: ['system-codex'], policy: { max_workers: 1 },
      director: { harness: 'codex', profile_id: 'system-codex', model: 'gpt-6-luna',
        effort: 'low', permission_mode: 'workspace-write' },
    };
    const preview = ctl('swarm.start', params);
    check('read-back binds the personal Codex light route',
      preview.status === 'readback' && preview.readback.director?.state === 'qualified' &&
        preview.readback.director?.harness === 'codex' &&
        preview.readback.director?.model === 'gpt-6-luna' &&
        preview.readback.director?.effort === 'low',
      JSON.stringify(clean(preview.readback.director)));
    check('one app slot gives an explicit serial run',
      preview.readback.ceiling?.workers === 0 && preview.readback.fanout === 'serial' &&
        preview.readback.fanout_reason === 'no_worker_slots',
      JSON.stringify(clean({ ceiling: preview.readback.ceiling, fanout: preview.readback.fanout,
        reason: preview.readback.fanout_reason })));

    const started = ctl('swarm.start', { ...params, request_id: 'live-light-one-attempt',
      confirm_readback_sha256: preview.readback_sha256 });
    check('the confirmed start launches exactly one native director',
      started.status === 'started' && started.director?.status === 'launched',
      JSON.stringify(clean(started.director)));
    swarmId = started.run.id;
    const directorId = started.director.overseer_run_id;

    const final = await until('Swarm completion', () => {
      const state = ctl('swarm.get', { id: swarmId });
      return ['completed', 'blocked', 'stopped', 'failed', 'stalled'].includes(state.status) ? state : null;
    }, 10 * 60_000);
    const director = final.status === 'completed'
      ? await until('director exit after Swarm completion', () => {
          const run = ctl('state').runs.find(row => row.id === directorId);
          return run && ['completed', 'failed', 'stopped'].includes(run.status) ? run : null;
        }, 30_000)
      : ctl('state').runs.find(run => run.id === directorId);
    const directorEvents = events(directorId);
    const globalEvents = ctl('events.list', { limit: 5000 }).events;
    transcript.push(...directorEvents.filter(event =>
      ['swarm_tool_call', 'usage', 'status', 'output', 'error'].includes(event.kind)).map(clean));
    const calls = globalEvents.filter(event => event.kind === 'swarm_tool_call' &&
        (event.run_id === directorId || event.payload?.swarm_run_id === swarmId))
      .map(event => event.payload?.tool || event.payload?.name).filter(Boolean);
    check('the real director used Overseer Swarm tools', calls.length > 0,
      [...new Set(calls)].join(', ') || 'no tool calls');
    check('the one-agent Swarm completed with accepted evidence', final.status === 'completed',
      `${final.status}: ${final.blocked_reason || final.reason || ''}`);
    check('the director completed on Luna-low', director?.status === 'completed' &&
      director?.harness === 'codex' && director?.model === 'gpt-6-luna' && director?.effort === 'low',
      clean({ status: director?.status, harness: director?.harness, model: director?.model,
        effort: director?.effort }));
    check('the isolated Swarm changed no owner-source files',
      execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }) === '',
      execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim());
  } catch (error) {
    check('the one-attempt live qualification reached completion', false, error.message);
  } finally {
    try {
      if (swarmId) {
        const state = ctl('swarm.get', { id: swarmId });
        if (!['completed', 'stopped'].includes(state.status)) ctl('swarm.stop', { run_id: swarmId });
      }
    } catch {}
    try { ctl('daemon.shutdown'); } catch {}
    if (daemon) daemon.kill();
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify({
      date: new Date().toISOString(), harness: 'codex', model: 'gpt-6-luna', effort: 'low',
      model_attempt_count: 1, checks: clean(results),
    }, null, 2));
    fs.writeFileSync(path.join(out, 'events.jsonl'), transcript.map(row => JSON.stringify(row)).join('\n') + '\n');
    spawnSync('/usr/bin/pkill', ['-f', home]);
    fs.rmSync(home, { recursive: true, force: true });
    process.exitCode = results.some(result => !result.ok) ? 1 : 0;
  }
})();
