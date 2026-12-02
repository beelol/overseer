#!/usr/bin/env node
// Read one explicitly selected subscription profile through a disposable
// Overseer daemon. This starts no model turn, copies no credentials and emits
// only normalized, content-free quota evidence.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const root = path.resolve(__dirname, '../..');
const bin = process.env.OVERSEERD || path.join(root, 'target/debug/overseerd');
const harness = process.argv[2];
const loginDir = process.env.OVERSEER_LIVE_LOGIN_DIR;
if (!['codex', 'claude'].includes(harness) || !loginDir) {
  console.error('Usage: OVERSEER_LIVE_LOGIN_DIR=/existing/profile node test/local/auto-quota-live.js codex|claude');
  process.exit(2);
}
if (!path.isAbsolute(loginDir) || !fs.statSync(loginDir).isDirectory()) {
  console.error('OVERSEER_LIVE_LOGIN_DIR must be an existing absolute directory');
  process.exit(2);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-auto-quota-live-'));
const home = path.join(base, 'home');
const key = harness === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR';
const profileId = `system-${harness}`;
const env = {
  ...process.env,
  OVERSEER_HOME: home,
  OVERSEER_HARNESS_ENV_PASSTHROUGH: key,
  [key]: loginDir,
};

function ctl(method, params = {}) {
  const call = cp.spawnSync(bin, ['ctl', method, JSON.stringify(params)], {
    env, encoding: 'utf8', timeout: 30000, maxBuffer: 8 * 1024 * 1024,
  });
  const line = (call.stdout || '').split('\n')[0];
  let message;
  try { message = JSON.parse(line); }
  catch { throw new Error(`${method}: no daemon response (${call.status})`); }
  if (message.error) throw new Error(`${method}: ${message.error.message}`);
  return message.result;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  fs.mkdirSync(home);
  const daemon = cp.spawn(bin, ['serve'], { env, stdio: 'ignore' });
  try {
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try { ready = !!ctl('hello')?.version; } catch {}
      if (ready) break;
      await sleep(100);
    }
    if (!ready) throw new Error('isolated daemon did not start');
    const auth = ctl('profile.status', { id: profileId });
    if (!auth.logged_in) throw new Error(`${harness} subscription login unavailable`);
    const before = harness === 'claude'
      ? ctl('auto.quota.state', { profile_id: profileId, harness, model: 'default' })
      : null;
    const reading = ctl('auto.quota.refresh', { profile_id: profileId, timeout_ms: 10000 });
    const snapshot = reading.snapshot || null;
    const windows = (snapshot?.windows || []).map(window => ({
      bucket_id: window.bucket_id,
      window: window.window,
      model: window.model,
      model_family: window.model_family,
      plan_type: window.plan_type,
      used_percent: window.used_percent,
      reset_ms: window.reset_ms,
      duration_mins: window.duration_mins,
      observed_ms: window.observed_ms,
      expires_ms: window.expires_ms,
    }));
    const report = {
      implementation: cp.execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      harness,
      profile_kind: 'isolated daemon with explicitly selected existing subscription profile',
      auth_method: auth.method || null,
      pre_response_state: before?.state || null,
      identity: reading.identity || null,
      usage: reading.usage || null,
      state: reading.state || null,
      ordinary_usage_allowed: snapshot?.ordinary_usage_allowed ?? null,
      windows,
      no_model_turn: true,
      no_fabricated_token_allowance: !JSON.stringify(reading).match(/total[_ ]?token[_ ]?allowance/i),
    };
    process.stdout.write(JSON.stringify(report) + '\n');
  } finally {
    try { ctl('daemon.shutdown'); } catch {}
    daemon.kill();
    await sleep(200);
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
  fs.rmSync(base, { recursive: true, force: true });
});
