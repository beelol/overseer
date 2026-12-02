#!/usr/bin/env node
// Resumable SWARM-25 live qualification. `plan` is read-only. `advance`
// performs at most the one paid Luna-low attempt returned by the planner.
'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { nextStep, attributionCheck, stopAcknowledged, daemonOwned,
  targetObjective } = require('./swarm-live-plan.js');

const root = path.resolve(__dirname, '../..');
const bin = process.env.OVERSEERD || path.join(root, 'target/debug/overseerd');
const base = process.env.OVERSEER_SWARM_LIVE_STATE;
const command = process.argv[2] || 'plan';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (!base) {
  console.error('Set OVERSEER_SWARM_LIVE_STATE to an isolated persistent folder.');
  process.exit(2);
}

const home = path.join(base, 'home');
const repo = path.join(base, 'repo');
const records = path.join(base, 'records');
const env = { ...process.env, OVERSEER_HOME: home, OVERSEER_CONTINUITY_PROBES: 'off',
  OVERSEER_PUBLIC_STATUS: 'off' };

function evidence() {
  const rows = { agent: [], director: [], target: [] };
  if (!fs.existsSync(records)) return rows;
  for (const name of fs.readdirSync(records).sort()) {
    if (!name.endsWith('.json')) continue;
    const row = JSON.parse(fs.readFileSync(path.join(records, name), 'utf8'));
    if (rows[row.stage]) rows[row.stage].push(row);
  }
  return rows;
}

function ctl(method, params = {}) {
  const result = cp.spawnSync(bin, ['ctl', method, JSON.stringify(params)], {
    env, encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
  });
  const row = JSON.parse((result.stdout || '').split('\n').find(Boolean)
    || '{"error":{"message":"no response"}}');
  if (row.error) throw new Error(`${method}: ${row.error.message}`);
  return row.result;
}

function init() {
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(records, { recursive: true });
  if (fs.existsSync(path.join(repo, '.git'))) return;
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => cp.execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Overseer live qualification');
  git('config', 'user.email', 'overseer@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repo, 'README.md'),
    '# Overseer Swarm live qualification\n\nMarker: cobalt-wren\n');
  git('add', '.');
  git('commit', '-q', '-m', 'fixture');
}

function attemptFile(step) {
  const scenario = step.scenario ? `-${step.scenario}` : '';
  return path.join(records,
    `${step.stage}${scenario}-${step.ordinal}-attempt-${step.attempt}.json`);
}

function writeAttempt(step, values) {
  fs.writeFileSync(attemptFile(step), JSON.stringify({
    stage: step.stage, scenario: step.scenario, ordinal: step.ordinal,
    attempt: step.attempt, ...values,
  }, null, 2) + '\n');
}

async function ready(child) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if (ctl('hello')?.version) {
        const daemonPid = ctl('state')?.daemon?.pid;
        if (!daemonOwned(child.pid, daemonPid, child.exitCode)) {
          throw new Error(`isolated daemon ownership mismatch (started ${child.pid}, connected ${daemonPid})`);
        }
        return;
      }
    } catch (error) {
      if (String(error.message).includes('daemon ownership mismatch')) throw error;
    }
    await sleep(100);
  }
  throw new Error('isolated daemon did not start');
}

async function waitRun(id) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const run = ctl('state').runs.find(item => item.id === id);
    if (run && ['completed', 'failed', 'interrupted'].includes(run.status)) return run;
    if (run?.status === 'waiting_for_user') throw new Error('run requested permission');
    await sleep(500);
  }
  ctl('run.interrupt', { run_id: id });
  throw new Error('live turn exceeded its three-minute bound');
}

async function waitSwarm(id) {
  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    const run = ctl('swarm.get', { id });
    if (['completed', 'blocked', 'stopped', 'failed', 'stalled'].includes(run.status)) return run;
    await sleep(500);
  }
  ctl('swarm.stop', { run_id: id });
  throw new Error('live Swarm exceeded its ten-minute bound');
}

async function settleRun(id) {
  const deadline = Date.now() + 10_000;
  let interrupted = false;
  while (Date.now() < deadline) {
    const run = ctl('state').runs.find(item => item.id === id);
    if (!run || ['completed', 'failed', 'interrupted'].includes(run.status)) return;
    if (!interrupted) {
      ctl('run.interrupt', { run_id: id });
      interrupted = true;
    }
    await sleep(100);
  }
  throw new Error(`run ${id} did not settle during cleanup`);
}

async function agentSample(step) {
  init();
  const daemon = cp.spawn(bin, ['serve'], { env, stdio: 'ignore' });
  let ownsDaemon = false;
  let runId;
  try {
    await ready(daemon);
    ownsDaemon = true;
    const auth = ctl('profile.status', { id: 'system-codex' });
    if (!auth.logged_in) throw new Error('Codex subscription login unavailable');
    const before = ctl('auto.quota.refresh', { profile_id: 'system-codex', timeout_ms: 5000 });
    const created = ctl('task.create', { repo, harness: 'codex', profile_id: 'system-codex',
      model: 'gpt-6-luna', effort: 'low', permission_mode: 'read-only',
      workspace_mode: 'worktree', title: `Swarm live calibration agent ${step.ordinal}`,
      prompt: 'Read README.md and reply with only the Marker value. Do not modify files.' });
    runId = created.run.id;
    const run = await waitRun(runId);
    const output = ctl('events.list', { run_id: runId, limit: 1000 }).events
      .filter(event => event.kind === 'output' && event.payload?.role === 'assistant')
      .map(event => event.payload.text || '');
    const passed = run.status === 'completed' && output.some(text => text.includes('cobalt-wren'));
    if (!passed) throw new Error(`agent sample ${step.ordinal} failed (${run.status})`);
    await sleep(61_000);
    const after = ctl('auto.quota.refresh', { profile_id: 'system-codex', timeout_ms: 5000 });
    const attribution = attributionCheck({ before: before.snapshot, after: after.snapshot,
      run, runs: ctl('state').runs, settle_ms: 60_000 });
    if (!attribution.passed) throw new Error(`agent sample is not attributable: ${attribution.reason}`);
    const record = { stage: 'agent', ordinal: step.ordinal, passed: true,
      at: new Date().toISOString(), run_id: runId, status: run.status,
      harness: run.harness, harness_version: run.harness_version,
      model: run.model, effort: run.effort, marker_read: true,
      movement_milli: attribution.movement_milli };
    fs.writeFileSync(path.join(records, `agent-${step.ordinal}.json`),
      JSON.stringify(record, null, 2) + '\n');
    return record;
  } finally {
    if (runId) {
      try {
        const run = ctl('state').runs.find(item => item.id === runId);
        if (run && !['completed', 'failed', 'interrupted'].includes(run.status)) {
          ctl('run.interrupt', { run_id: runId });
        }
      } catch {}
    }
    if (ownsDaemon) try { ctl('daemon.shutdown'); } catch {}
    daemon.kill();
  }
}

async function directorSample(step) {
  init();
  const daemon = cp.spawn(bin, ['serve'], { env, stdio: 'ignore' });
  let ownsDaemon = false;
  let swarmId;
  let directorId;
  try {
    await ready(daemon);
    ownsDaemon = true;
    const auth = ctl('profile.status', { id: 'system-codex' });
    if (!auth.logged_in) throw new Error('Codex subscription login unavailable');
    const before = ctl('auto.quota.refresh', { profile_id: 'system-codex', timeout_ms: 5000 });
    ctl('agents.limit.set', { max_active: 1 });
    ctl('swarm.policy.set', { scope: 'application', allowed_targets: ['system-codex'],
      policy: { max_workers: 1 } });
    const file = `RESULT-${step.ordinal}.md`;
    const params = { category: `Live director calibration ${step.ordinal}`,
      objective: `In the private worktree, create ${file} containing exactly the Marker value from README.md, verify it, and complete with evidence.`,
      repositories: [repo], source_change_permission: 'isolated',
      allowed_targets: ['system-codex'], policy: { max_workers: 1 },
      director: { harness: 'codex', profile_id: 'system-codex', model: 'gpt-6-luna',
        effort: 'low', permission_mode: 'workspace-write' } };
    const preview = ctl('swarm.start', params);
    if (preview.status !== 'readback' || preview.readback?.fanout !== 'serial'
        || preview.readback?.director?.state !== 'qualified') {
      throw new Error(`director read-back is not qualified serial: ${JSON.stringify(preview.readback)}`);
    }
    const started = ctl('swarm.start', { ...params,
      request_id: `swarm25-director-${step.ordinal}-attempt-${step.attempt}`,
      confirm_readback_sha256: preview.readback_sha256 });
    if (started.status !== 'started' || started.director?.status !== 'launched') {
      throw new Error(`director sample did not launch: ${JSON.stringify(started)}`);
    }
    swarmId = started.run.id;
    directorId = started.director.overseer_run_id;
    writeAttempt(step, { passed: false, at: new Date().toISOString(),
      swarm_id: swarmId, run_id: directorId, status: 'launched' });
    const final = await waitSwarm(swarmId);
    if (final.status !== 'completed') {
      throw new Error(`director sample ${step.ordinal} ended ${final.status}: ${final.blocked_reason || ''}`);
    }
    const director = await waitRun(directorId);
    if (director.status !== 'completed' || director.model !== 'gpt-6-luna'
        || director.effort !== 'low') {
      throw new Error(`director process did not complete on Luna-low (${director.status})`);
    }
    await sleep(61_000);
    const after = ctl('auto.quota.refresh', { profile_id: 'system-codex', timeout_ms: 5000 });
    const attribution = attributionCheck({ before: before.snapshot, after: after.snapshot,
      run: director, runs: ctl('state').runs, settle_ms: 60_000 });
    if (!attribution.passed) throw new Error(`director sample is not attributable: ${attribution.reason}`);
    const record = { stage: 'director', ordinal: step.ordinal, attempt: step.attempt, passed: true,
      at: new Date().toISOString(), swarm_id: swarmId, run_id: directorId,
      status: final.status, harness: director.harness,
      harness_version: director.harness_version, model: director.model,
      effort: director.effort, serial: true,
      movement_milli: attribution.movement_milli };
    writeAttempt(step, record);
    return record;
  } catch (error) {
    if (directorId) writeAttempt(step, { passed: false, at: new Date().toISOString(),
      swarm_id: swarmId, run_id: directorId, status: 'failed', reason: error.message });
    throw error;
  } finally {
    if (swarmId) {
      try {
        const run = ctl('swarm.get', { id: swarmId });
        if (!['completed', 'stopped'].includes(run.status)) ctl('swarm.stop', { run_id: swarmId });
      } catch {}
    }
    if (ownsDaemon) try { ctl('daemon.shutdown'); } catch {}
    daemon.kill();
  }
}

async function terminate(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill(signal);
  await Promise.race([exited, sleep(5000)]);
}

function targetParams(step) {
  const recovery = step.scenario === 'recovery-cancel';
  return {
    category: recovery ? 'Live two-worker recovery and cancellation' : 'Live two-worker completion',
    objective: targetObjective(recovery),
    repositories: [repo], source_change_permission: 'isolated',
    // The conservative learned Luna bounds need more than the default 10%
    // category allocation for the director plus two simultaneous workers.
    // This remains owner-confirmed in the Swarm read-back.
    allowed_targets: ['system-codex'], policy: { max_workers: 2, run_allocation_percent: 20 },
    director: { harness: 'codex', profile_id: 'system-codex', model: 'gpt-6-luna',
      effort: 'low', permission_mode: 'workspace-write' },
  };
}

async function targetSample(step) {
  init();
  let daemon = cp.spawn(bin, ['serve'], { env, stdio: 'ignore' });
  let ownsDaemon = false;
  let swarmId;
  let directorId;
  let observedWorkers = 0;
  let recovered = false;
  try {
    await ready(daemon);
    ownsDaemon = true;
    const auth = ctl('profile.status', { id: 'system-codex' });
    if (!auth.logged_in) throw new Error('Codex subscription login unavailable');
    ctl('agents.limit.set', { max_active: 3 });
    ctl('swarm.policy.set', { scope: 'application', allowed_targets: ['system-codex'],
      policy: { max_workers: 2 } });
    const params = targetParams(step);
    const preview = ctl('swarm.start', params);
    if (preview.status !== 'readback' || preview.readback?.ceiling?.workers !== 2
        || preview.readback?.allocation?.run_allocation_percent !== 20
        || preview.readback?.director?.state !== 'qualified') {
      throw new Error(`two-worker read-back is not qualified: ${JSON.stringify(preview.readback)}`);
    }
    const started = ctl('swarm.start', { ...params,
      request_id: `swarm25-target-${step.ordinal}-attempt-${step.attempt}`,
      confirm_readback_sha256: preview.readback_sha256 });
    if (started.status !== 'started' || started.director?.status !== 'launched') {
      throw new Error(`two-worker Swarm did not launch: ${JSON.stringify(started)}`);
    }
    swarmId = started.run.id;
    directorId = started.director.overseer_run_id;
    writeAttempt(step, { passed: false, at: new Date().toISOString(),
      swarm_id: swarmId, status: 'launched' });
    const workerDeadline = Date.now() + 5 * 60_000;
    let terminal;
    while (Date.now() < workerDeadline) {
      const state = ctl('swarm.get', { id: swarmId });
      observedWorkers = Math.max(observedWorkers, state.active_worker_processes || 0);
      if (observedWorkers >= 2) break;
      if (['completed', 'blocked', 'stopped', 'failed', 'stalled'].includes(state.status)) {
        terminal = state;
        break;
      }
      await sleep(250);
    }
    if (observedWorkers < 2) {
      throw new Error(`two concurrent live workers were not observed (${terminal?.status || 'timeout'}: ${terminal?.blocked_reason || ''})`);
    }

    let final;
    if (step.scenario === 'recovery-cancel') {
      await terminate(daemon, 'SIGKILL');
      ownsDaemon = false;
      daemon = cp.spawn(bin, ['serve'], { env, stdio: 'ignore' });
      await ready(daemon);
      ownsDaemon = true;
      const afterRestart = ctl('swarm.get', { id: swarmId });
      recovered = ['running', 'paused', 'draining'].includes(afterRestart.status)
        && afterRestart.active_worker_processes >= 1;
      if (!recovered) {
        throw new Error(`restart did not recover the live Swarm (${afterRestart.status}, ${afterRestart.active_worker_processes} workers)`);
      }
      const stopped = ctl('swarm.stop', { run_id: swarmId });
      if (!stopAcknowledged(stopped.status)) {
        throw new Error(`Stop was not acknowledged: ${JSON.stringify(stopped)}`);
      }
      const stopDeadline = Date.now() + 30_000;
      do {
        final = ctl('swarm.get', { id: swarmId });
        if (final.status === 'stopped' && final.unconfirmed_exit_count === 0) break;
        await sleep(250);
      } while (Date.now() < stopDeadline);
      if (final.status !== 'stopped' || final.unconfirmed_exit_count !== 0) {
        throw new Error(`workers did not stop cleanly (${final.status}, ${final.unconfirmed_exit_count} unconfirmed)`);
      }
    } else {
      final = await waitSwarm(swarmId);
      const jobs = ctl('swarm.jobs', { id: swarmId, limit: 100 }).jobs || [];
      if (final.status !== 'completed' || jobs.filter(job => job.status === 'accepted').length < 2) {
        throw new Error(`two-worker task did not complete with two accepted jobs (${final.status})`);
      }
    }
    const record = { stage: 'target', scenario: step.scenario, ordinal: step.ordinal,
      attempt: step.attempt,
      passed: true, at: new Date().toISOString(), swarm_id: swarmId,
      status: final.status, observed_concurrent_workers: observedWorkers,
      recovered_after_daemon_crash: recovered,
      cancellation_confirmed: step.scenario === 'recovery-cancel' };
    writeAttempt(step, record);
    return record;
  } catch (error) {
    if (swarmId) writeAttempt(step, { passed: false, at: new Date().toISOString(),
      swarm_id: swarmId, status: 'failed', reason: error.message });
    throw error;
  } finally {
    if (swarmId) {
      try {
        const run = ctl('swarm.get', { id: swarmId });
        if (!['completed', 'stopped'].includes(run.status)) ctl('swarm.stop', { run_id: swarmId });
      } catch {}
    }
    if (directorId) {
      try { await settleRun(directorId); } catch {}
    }
    if (ownsDaemon) try { ctl('daemon.shutdown'); } catch {}
    await terminate(daemon);
  }
}

(async () => {
  const step = nextStep(evidence());
  if (command === 'plan') {
    process.stdout.write(JSON.stringify(step) + '\n');
    return;
  }
  if (command !== 'advance') throw new Error('Choose plan or advance.');
  const execute = { agent: agentSample, director: directorSample, target: targetSample }[step.stage];
  if (!execute) throw new Error('qualification is already complete; no paid turn was started');
  const record = await execute(step);
  process.stdout.write(JSON.stringify(record) + '\n');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
