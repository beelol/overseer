#!/usr/bin/env node
// A live, watchable audit of account switching (PR #603, account groups), run in a terminal.
//
//   node scripts/account-switch-audit.js            3 real Codex turns (gpt-6-luna, low effort)
//   node scripts/account-switch-audit.js --dry-run  the same steps on the fake Codex fixture: no model, no account
//   options: --no-app (no Overseer Dev window), --keep (leave the dev instance for a look; clean it later
//            with scripts/dev clean --name NAME)
//
// What it does, in its own isolated dev instance (scripts/dev up --vault: own data folder, socket,
// gateway port; mDNS off; notifications to a log; Overseer's check-ins and channel off and its own
// turns capped at 0, so the only model calls are the three below):
//   1. builds this checkout's debug daemon (nice 20, 2 jobs, only when the 1-minute load is under 10)
//      and opens Overseer Dev on it;
//   2. adds two accounts that use production's existing account folders (live) or fake ones
//      (--dry-run): ChatGPT A (p-f262c1bc4958) in Personal, ChatGPT B (p-52fb6421edd2) in Work;
//      new tasks Auto;
//   3. turn 1: task 1, Personal only; turn 2: task 2, Work only; then task 1 allowed in both groups,
//      ChatGPT A turned off, turn 3 sent to task 1;
//   4. during each turn prints the CODEX_HOME folder id of every Codex process Overseer starts, and
//      after it the Codex session files written in each account folder (file name and the one line
//      with "Audit turn N"; nothing else from them) and Overseer's record of the run;
//   5. prints a summary and stops and removes the dev instance (also on Ctrl-C).
// Everything printed is also written, with /Users paths and email addresses scrubbed, to
// docs/verification/evidence/live/account-switch-audit-2026-11-26/ (audit.log or dry-run.log).
//
// Never touched: production's daemon, any auth.json (no file of a login is read, printed or copied),
// sign-in or sign-out. The live accounts' folders are only listed and their new session files read.
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const cp = require('child_process');

const REPO = path.resolve(__dirname, '..');
const HOME = os.homedir();
const DEV = path.join(REPO, 'scripts/dev');
const DEV_ROOT = path.resolve(process.env.OVERSEER_DEV_ROOT || path.join(HOME, '.overseer-dev'));
const args = process.argv.slice(2);
for (const a of args) if (!['--dry-run', '--no-app', '--keep'].includes(a)) { console.error(`unknown argument ${a}`); process.exit(2); }
const DRY = args.includes('--dry-run');
const NO_APP = args.includes('--no-app');
const KEEP = args.includes('--keep');
const NAME = DRY ? 'acct-audit-dry' : 'acct-audit';
const DIR = path.join(DEV_ROOT, NAME);
const SOCKET = path.join(DIR, 'overseerd.sock');
const DB = path.join(DIR, 'home', 'overseer.sqlite');
const MODEL = 'gpt-6-luna';
const EFFORT = 'low';
const PAUSE_MS = 3000;
const TURN_TIMEOUT_MS = 6 * 60 * 1000;
const PROD_PROFILES = path.join(HOME, 'Library/Application Support/Overseer/profiles');
const PROFILES = DRY ? path.join(DIR, 'fake-profiles') : PROD_PROFILES;
const A = { id: 'p-f262c1bc4958', name: 'ChatGPT A' };
const B = { id: 'p-52fb6421edd2', name: 'ChatGPT B' };
const SYSTEM = ['system-codex', 'system-claude', 'system-opencode'];
const ACTIVE = ['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory'];
const FIXTURE = path.join(REPO, 'fixtures/fake-harness/account-cli.js');
const EVIDENCE = path.join(REPO, 'docs/verification/evidence/live/account-switch-audit-2026-11-26');
const LOG = path.join(EVIDENCE, DRY ? 'dry-run.log' : 'audit.log');

// ------------------------------------------------------------------ output: terminal and log

fs.mkdirSync(EVIDENCE, { recursive: true });
fs.writeFileSync(LOG, '');
const USER_HOME = new RegExp(HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
const scrub = s => String(s)
  .replace(USER_HOME, '~')
  .replace(/\/Users\/[^/\s"']+/g, '/Users/<user>')
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>')
  .replace(/[A-Za-z0-9._%+-]+…@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>');
const say = (...parts) => {
  const line = scrub(parts.join(' '));
  process.stdout.write(line + '\n');
  fs.appendFileSync(LOG, line + '\n');
};
const heading = t => { say(''); say('='.repeat(72)); say(t); say('='.repeat(72)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pause = async () => { say(`(pausing ${PAUSE_MS / 1000} s)`); await sleep(PAUSE_MS); };
const clock = ms => new Date(ms).toISOString().slice(11, 19) + ' UTC';

// ------------------------------------------------------------------ the dev instance

function run(cmd, argv, opts = {}) {
  const r = cp.spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 << 20, ...opts });
  for (const l of `${r.stdout || ''}${r.stderr || ''}`.split('\n').filter(Boolean)) if (!opts.quiet) say('  | ' + l);
  return r;
}

function call(method, params = {}, ms = 60000) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(SOCKET);
    let buf = '';
    const timer = setTimeout(() => { s.destroy(); reject(new Error(`${method}: no answer in ${ms} ms`)); }, ms);
    s.setEncoding('utf8');
    s.on('connect', () => s.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    s.on('data', d => {
      buf += d; const k = buf.indexOf('\n'); if (k < 0) return;
      clearTimeout(timer); s.destroy();
      const msg = JSON.parse(buf.slice(0, k));
      if (msg.error) reject(new Error(`${method}: ${msg.error.message || msg.error.code}`)); else resolve(msg.result);
    });
    s.on('error', e => { clearTimeout(timer); reject(e); });
  });
}

const load1 = () => os.loadavg()[0];
async function waitForQuiet() {
  while (load1() >= 10) { say(`1-minute load is ${load1().toFixed(1)} (needs to be under 10); waiting 15 s`); await sleep(15000); }
}

const sql = s => `'${String(s).replace(/'/g, "''")}'`;
function sqlite(statement) {
  const r = cp.spawnSync('sqlite3', [DB, statement], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`sqlite3: ${r.stderr.trim()}`);
  return r.stdout;
}

let daemonPid = null;
let cleaning = null;
async function cleanup(why) {
  if (cleaning) return cleaning;
  cleaning = (async () => {
    heading(`Cleaning up (${why})`);
    if (!fs.existsSync(path.join(DIR, 'instance.json'))) { say('no dev instance to stop'); return; }
    if (KEEP) {
      run(process.execPath, [DEV, 'down', '--name', NAME]);
      say(`--keep: the instance's folder stays; remove it with: node ${DEV} clean --name ${NAME}`);
    } else {
      run(process.execPath, [DEV, 'clean', '--name', NAME]);
    }
    const left = (cp.spawnSync('pgrep', ['-f', DIR + '/'], { encoding: 'utf8' }).stdout || '').split('\n').filter(Boolean);
    say(left.length ? `still running from the instance folder: ${left.length} process(es): ${left.join(' ')}` : 'nothing from the dev instance is still running');
  })();
  return cleaning;
}
let interrupted = false;
process.on('SIGINT', async () => {
  if (interrupted) return;
  interrupted = true;
  say('\nCtrl-C: stopping the audit');
  await cleanup('Ctrl-C');
  process.exit(130);
});

async function startInstance() {
  heading(`Setting up: dev instance dev-${NAME} from ${REPO} (${DRY ? 'DRY RUN: fake Codex, no model, no account' : 'LIVE: real Codex'})`);
  say(`commit ${run('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { quiet: true }).stdout.trim()} on ${run('git', ['-C', REPO, 'rev-parse', '--abbrev-ref', 'HEAD'], { quiet: true }).stdout.trim()}`);
  if (fs.existsSync(path.join(DIR, 'instance.json'))) {
    say(`an earlier dev-${NAME} is left over; removing it first`);
    run(process.execPath, [DEV, 'clean', '--name', NAME]);
  }
  await waitForQuiet();
  say(`building the debug daemon and TUI if needed (nice 20, 2 jobs; load ${load1().toFixed(1)})`);
  const env = { ...process.env, CARGO_BUILD_JOBS: '2' };
  const b = run('nice', ['-n', '20', 'cargo', 'build', '-p', 'overseerd', '-p', 'overseer-tui'], { cwd: REPO, env, quiet: true });
  if (b.status !== 0) { for (const l of b.stderr.split('\n').slice(-20)) say('  | ' + l); throw new Error('cargo build failed'); }
  say('  build ready');
  const up = run('nice', ['-n', '20', process.execPath, DEV, 'up', '--name', NAME, '--repo', REPO, '--vault', '--no-build', '--no-menubar'], { env, cwd: HOME });
  if (up.status !== 0) throw new Error('scripts/dev up failed');
  if (DRY) await restartOnFixture();
  const hello = await call('hello', {});
  if (hello.instance !== `dev-${NAME}`) throw new Error(`the socket answered as ${hello.instance}, not dev-${NAME}`);
  daemonPid = hello.pid;
  say(`dev daemon dev-${NAME} runs: pid ${hello.pid}, data ${hello.data_dir}`);
}

/** --dry-run: the same instance, restarted with Codex replaced by the account fixture (no model). */
async function restartOnFixture() {
  say('dry run: restarting the dev daemon with Codex replaced by fixtures/fake-harness/account-cli.js');
  const fake = path.join(DIR, 'fake-codex');
  // The fixture, plus what a real Codex writes that the audit reads: one turn_context record and the
  // prompt in the session log, so the session-file listing has something to find.
  fs.writeFileSync(fake, `#!${process.execPath}
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args[0] === 'exec') {
  const thread = args[1] === 'resume' ? args[2] : 'fixture-thread-' + process.pid;
  const prompt = args[args.indexOf('--') + 1] || '';
  const day = path.join(process.env.CODEX_HOME, 'sessions', '2026', '09', '26');
  fs.mkdirSync(day, { recursive: true });
  const ts = new Date().toISOString();
  fs.appendFileSync(path.join(day, 'rollout-fixture-' + thread + '.jsonl'),
    JSON.stringify({ timestamp: ts, type: 'turn_context', payload: { model: 'fixture' } }) + '\\n' +
    JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'user_message', message: prompt } }) + '\\n');
  process.env.FIXTURE_CODEX_DELAY_MS = '1500';
}
require(${JSON.stringify(FIXTURE)});
`, { mode: 0o755 });
  run(process.execPath, [DEV, 'down', '--name', NAME]);
  const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'instance.json'), 'utf8'));
  const { daemonEnv } = require('./dev');
  const i = { id: meta.instance, home: meta.home, socket: meta.socket, bin: meta.bin, dir: DIR, system: path.join(DIR, 'system') };
  const env = { ...daemonEnv(i, meta), OVERSEER_CODEX_PATH: fake, OVERSEER_CLAUDE_PATH: '/nonexistent/dry-run', OVERSEER_OPENCODE_PATH: '/nonexistent/dry-run' };
  fs.rmSync(SOCKET, { force: true });
  const out = fs.openSync(path.join(DIR, 'daemon.out'), 'a');
  const child = cp.spawn(path.join(meta.bin, 'overseerd'), ['serve'], { env, cwd: DIR, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  for (let k = 0; k < 150; k++) { try { await call('hello', {}, 1000); return; } catch { await sleep(100); } }
  throw new Error('the dry-run daemon did not start');
}

async function quietOverseer() {
  // The only model calls are the audit's three turns: no check-ins, no channel, no turns of Overseer's own.
  // Overseer's own conversation may use no account at all, and starts at most 1 turn a day by itself (the lowest cap).
  for (const [m, p] of [['agent.cadence', { cadence: 'off' }], ['agent.channel', { default: 'off' }], ['account_group.overseer_use.set', { groups: [], accounts: [] }], ['overseer.cap', { cap: 1 }]]) {
    try { await call(m, p); say(`  ${m} ${JSON.stringify(p)}: done`); } catch (e) { say(`  ${m}: ${e.message}`); }
  }
}

async function addAccounts() {
  heading('Setting up: accounts and groups');
  for (const p of [A, B]) {
    const codex = path.join(PROFILES, p.id, 'codex');
    if (DRY) {
      fs.mkdirSync(codex, { recursive: true, mode: 0o700 });
      const who = path.join(DIR, `fake-login-${p.id}`);
      fs.writeFileSync(who, `${p.name.toLowerCase().replace(/\s+/g, '-')}:plus\n`);
      // The fixture's fake sign-in (a fake unsigned token in the fake folder); never a real login.
      const r = cp.spawnSync(process.execPath, [FIXTURE, 'login'], { env: { ...process.env, CODEX_HOME: codex, FIXTURE_LOGIN_ACCOUNT_FILE: who }, encoding: 'utf8' });
      if (r.status !== 0) throw new Error('the fixture sign-in failed');
    } else if (!fs.existsSync(codex) || !fs.statSync(codex).isDirectory()) {
      throw new Error(`${p.name}'s folder ${p.id}/codex is not in production's profiles folder; nothing was changed`);
    }
    sqlite(`INSERT OR REPLACE INTO profiles(id, name, harness, home, is_system, created_ms) VALUES(${sql(p.id)}, ${sql(p.name)}, 'codex', ${sql(path.join(PROFILES, p.id))}, 0, ${Date.now()})`);
    say(`  ${p.name} (${p.id}): uses ${DRY ? 'a fake' : "production's"} account folder ${path.join(PROFILES, p.id)}`);
  }
  for (const id of SYSTEM) { try { await call('account.set_enabled', { id, enabled: false }); } catch (e) { say(`  ${id}: ${e.message}`); } }
  say("  the dev vault's own default logins (empty) turned off");
  const work = (await call('account_group.add', { name: 'Work' })).group.id;
  await call('account.move', { id: A.id, group_id: 'personal' });
  await call('account.move', { id: B.id, group_id: work });
  await call('account_group.new_tasks.set', { value: 'start_group' });
  const mode = await call('permission.task_mode', { mode: 'auto' });
  await quietOverseer();
  const groups = await call('account_group.list', {});
  for (const g of groups.groups) say(`  group ${g.name} (${g.id}): ${g.accounts.filter(a => !SYSTEM.includes(a)).map(nameOf).join(', ') || 'no accounts'}${g.enabled ? '' : ' (off)'}`);
  say(`  new tasks use: ${groups.new_tasks}; permission mode for tasks: ${mode.label}`);
  return work;
}
const nameOf = id => id === A.id ? `${A.name} (${A.id})` : id === B.id ? `${B.name} (${B.id})` : id;

// ------------------------------------------------------------------ the app

let app = null;
let appPids = () => [];
async function openApp() {
  if (NO_APP) { say('--no-app: no Overseer Dev window'); return; }
  const { instanceApp, prepareExtension } = require('./dev-app-instance');
  appPids = require('./dev-app-instance').appPids;
  const base = path.resolve(process.env.OVERSEER_DEV_APP || path.join(HOME, 'Applications/standalone-overseer-next/Overseer Dev.app'));
  if (!fs.existsSync(base)) { say(`no Overseer Dev app at ${base}: continuing without the window`); return; }
  try { prepareExtension(REPO, { log: m => say('  ' + m) }); } catch (e) { say(`  the extension's review bundle did not build (${e.message}); continuing without the window`); return; }
  app = instanceApp({ base, dir: DIR, name: NAME, repo: REPO, log: m => say('  ' + m) });
  const meta = JSON.parse(fs.readFileSync(path.join(DIR, 'instance.json'), 'utf8'));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('OVERSEER_') && k !== 'OVERSEERD') env[k] = v;
  const daemon = path.join(meta.bin, 'overseerd');
  Object.assign(env, { OVERSEER_DEV_APP_SOCKET: SOCKET, OVERSEER_DEV_APP_INSTANCE: meta.instance, OVERSEER_DEV_APP_DAEMON: daemon, OVERSEER_INSTANCE: meta.instance, OVERSEER_HOME: meta.home, OVERSEER_SOCKET: SOCKET, OVERSEERD: daemon });
  const log = fs.openSync(path.join(DIR, 'dev-app.log'), 'a');
  const c = cp.spawn(app.exe, [], { detached: true, stdio: ['ignore', log, log], env, cwd: HOME });
  c.unref();
  say(`  ${app.label} opening (its window shows the dev instance; it closes at the end)`);
  await sleep(8000);
  say(`  ${app.label} ${appPids(app.app).length ? 'is open' : 'did not stay open (see dev-app.log in the instance folder); continuing'}`);
}
function showRun(runId) {
  if (!app) return;
  cp.spawnSync('open', [`${app.scheme}://beelol.overseer/open-agent?run=${runId}`], { stdio: 'ignore' });
  say(`  ${app.label}: showing run ${runId}`);
}

// ------------------------------------------------------------------ what Codex did

/** The account folder ids of the Codex processes the dev daemon started (from their CODEX_HOME only). */
function codexProcesses() {
  const rows = (cp.spawnSync('ps', ['-ax', '-o', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 }).stdout || '').split('\n')
    .map(l => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => ({ pid: +m[1], ppid: +m[2], args: m[3] }));
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const mine = [];
  const walk = pid => { for (const r of kids.get(pid) || []) { mine.push(r); walk(r.pid); } };
  if (daemonPid) walk(daemonPid);
  const found = [];
  for (const r of mine) {
    if (!/(^|\/)(codex|fake-codex)(\s|$)/.test(r.args.split(' exec')[0]) && !/fake-codex/.test(r.args)) continue;
    // ps eww adds the environment to the command line: only CODEX_HOME's folder id is kept.
    const line = cp.spawnSync('ps', ['eww', '-o', 'command=', '-p', String(r.pid)], { encoding: 'utf8' }).stdout || '';
    // The value may hold spaces (production's "Application Support"): it runs to the next ` NAME=`.
    const m = /(?:^|\s)CODEX_HOME=(.*?)(?=\s+[A-Za-z_][A-Za-z0-9_]*=|\s*$)/.exec(line);
    const id = m ? (/(p-[0-9a-f]{6,})\/codex\/?$/.exec(m[1]) || [])[1] || 'another folder (not an account profile)' : 'not set';
    found.push({ pid: r.pid, folder: id, exec: /\sexec(\s|$)/.test(r.args), resume: /\sexec\s+resume(\s|$)/.test(r.args) });
  }
  return found;
}

function walkFiles(dir, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(p, out); else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

/** Session files each account folder got or added to since `since`: name, the marker line, new turns. */
function sessionFiles(since, marker) {
  const all = [];
  for (const p of [A, B]) {
    const root = path.join(PROFILES, p.id, 'codex', 'sessions');
    for (const f of walkFiles(root)) {
      const st = fs.statSync(f);
      if (st.mtimeMs < since - 1000) continue;
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      const hits = lines.filter(l => l.includes(marker));
      let turns = 0;
      for (const l of lines) {
        if (!l.includes('"turn_context"')) continue;
        try { const o = JSON.parse(l); if (o.type === 'turn_context' && Date.parse(o.timestamp) >= since - 1000) turns++; } catch {}
      }
      all.push({ folder: p.id, account: p.name, file: path.basename(f), created: (st.birthtimeMs || st.ctimeMs) >= since - 1000, hits: hits.length, line: hits[0] || null, new_turns: turns });
    }
  }
  return all;
}

/** The part of a long line around the marker: what Codex logged the message as, not the whole prompt. */
function around(line, marker) {
  const k = line.indexOf(marker);
  const head = line.slice(0, Math.min(70, k));
  const from = Math.max(head.length, k - 40);
  const tail = line.slice(from, k + marker.length + 60);
  return `${head}${from > head.length ? ' … ' : ''}${tail}${k + marker.length + 60 < line.length ? ' …' : ''}`;
}

function printSessions(files, marker) {
  say(`Codex session files written since this step began (in both account folders):`);
  say('  (a turn production itself runs on the same account at the same time would also show here)');
  if (!files.length) { say('  none'); return; }
  for (const f of files) {
    say(`  ${f.folder} (${f.account}): ${f.file} (${f.created ? 'new file' : 'added to'}; ${f.new_turns} new Codex turn record${f.new_turns === 1 ? '' : 's'})`);
    say(`    line with "${marker}" (${f.hits} line${f.hits === 1 ? '' : 's'} mention it; the first, around the marker):`);
    say(`    ${f.line ? around(f.line, marker) : '(none)'}`);
  }
}

// ------------------------------------------------------------------ what Overseer recorded

async function taskRuns(taskId) {
  const st = await call('state', {});
  const runs = (st.runs || []).filter(r => r.task_id === taskId).sort((a, b) => a.created_ms - b.created_ms);
  return { runs, profiles: st.profiles || [] };
}

async function waitForTurn(taskId, since, label) {
  const seen = new Map();
  const started = Date.now();
  say(`waiting for ${label} (Codex processes are listed as Overseer starts them):`);
  let last = '';
  for (;;) {
    for (const p of codexProcesses()) {
      if (seen.has(p.pid) || !p.exec) continue;
      seen.set(p.pid, p);
      say(`  Codex process ${p.pid}${p.resume ? ' (resume)' : ''} runs with CODEX_HOME folder ${p.folder}${p.folder === A.id ? ` (${A.name})` : p.folder === B.id ? ` (${B.name})` : ''}`);
    }
    const { runs } = await taskRuns(taskId);
    const status = runs.map(r => `${r.id} ${r.status}`).join(', ');
    if (status !== last) { say(`  Overseer: ${status || 'no run yet'}`); last = status; }
    let settled = runs.length && runs.every(r => !ACTIVE.includes(r.status));
    if (settled) {
      // The turn is over when a turn started in this step has ended.
      const turns = (await Promise.all(runs.map(r => call('run.turns', { run_id: r.id })))).flat();
      settled = turns.some(t => (t.started_ms || 0) >= since - 1000 && t.ended_ms);
    }
    if (settled) break;
    if (Date.now() - started > TURN_TIMEOUT_MS) { say(`  no end after ${TURN_TIMEOUT_MS / 60000} minutes: going on (no retry)`); break; }
    await sleep(300);
  }
  await sleep(1500); // the session log's last lines
  return [...seen.values()];
}

async function record(taskId, since) {
  const { runs, profiles } = await taskRuns(taskId);
  const out = [];
  say(`Overseer's record for task ${taskId}:`);
  for (const r of runs) {
    const prof = profiles.find(p => p.id === r.profile_id) || {};
    let mode = null;
    try { const m = await call('run.mode', { run_id: r.id }); mode = m.label || null; } catch {}
    const taskMode = (await call('permission.task_mode', {})).label;
    const turns = await call('run.turns', { run_id: r.id });
    const now = turns.filter(t => (t.started_ms || 0) >= since - 1000);
    const account = prof.name || r.profile_id;
    const plan = prof.account?.plan ? ` (${prof.account.plan})` : '';
    say(`  run ${r.id}: status ${r.status}; account ${account}${plan}, profile ${r.profile_id}; permission mode ${mode || `${taskMode} (the task default; nothing set on the run)`}; model ${r.model || '?'} at ${r.effort || '?'} effort; turns ${turns.length} in all, ${now.length} started in this step`);
    out.push({ run: r.id, status: r.status, profile: r.profile_id, account, mode: mode || taskMode, turns_total: turns.length, turns_this_step: now.length, created_ms: r.created_ms });
  }
  return out;
}

// ------------------------------------------------------------------ the audit

async function turn(n, start, check) {
  const marker = `Audit turn ${n}`;
  const since = Date.now();
  say(`started ${clock(since)}`);
  const { taskId, runId } = await start(`${marker}: reply with exactly OK.`);
  say(`Overseer answered: task ${taskId}${runId ? `, run ${runId}` : ''}`);
  if (runId && n === 1) showRun(runId);
  const procs = await waitForTurn(taskId, since, `turn ${n}`);
  const runs = await record(taskId, since);
  const files = sessionFiles(since, marker);
  printSessions(files, marker);
  const last = runs[runs.length - 1] || {};
  const codexFolders = [...new Set([...procs.map(p => p.folder), ...files.filter(f => f.hits).map(f => f.folder)])];
  const result = { turn: n, task: taskId, runs, codex_processes: procs.map(p => ({ folder: p.folder, resume: p.resume })), session_files: files.map(({ line, ...f }) => f), codex_folders: codexFolders, overseer_profile: last.profile, overseer_account: last.account };
  check?.(result);
  return result;
}

async function main() {
  heading(`Account switch audit: ${DRY ? 'DRY RUN (fake Codex fixture; no model calls)' : `LIVE: 3 Codex turns on ${MODEL} at ${EFFORT} effort`}`);
  say(`log: ${LOG}`);
  if (!DRY) {
    say('Press Ctrl-C in the next 5 seconds to stop before anything starts.');
    await sleep(5000);
  }
  await startInstance();
  const work = await addAccounts();
  const repo = path.join(DIR, 'audit-repo');
  fs.mkdirSync(repo, { recursive: true });
  run('git', ['init', '-q', '-b', 'main', repo], { quiet: true });
  fs.writeFileSync(path.join(repo, 'README.md'), 'Account switch audit scratch repository.\n');
  run('git', ['-C', repo, 'add', '.'], { quiet: true });
  run('git', ['-C', repo, '-c', 'user.name=audit', '-c', 'user.email=audit@example.invalid', 'commit', '-q', '-m', 'scratch'], { quiet: true });
  await openApp();
  await pause();

  const results = [];
  heading(`Turn 1: task 1, allowed only in Personal (${A.name}); prompt "Audit turn 1: reply with exactly OK."`);
  let task1, run1;
  results.push(await turn(1, async prompt => {
    const r = await call('task.create', { repo, harness: 'codex', prompt, title: 'Audit task 1 (Personal)', model: MODEL, effort: EFFORT, profile_id: A.id, allowed_groups: ['personal'], permission_mode: 'auto' });
    task1 = r.task.id; run1 = r.run.id;
    return { taskId: task1, runId: run1 };
  }));
  await pause();

  heading(`Turn 2: task 2, allowed only in Work (${B.name}); prompt "Audit turn 2: reply with exactly OK."`);
  results.push(await turn(2, async prompt => {
    const r = await call('task.create', { repo, harness: 'codex', prompt, title: 'Audit task 2 (Work)', model: MODEL, effort: EFFORT, profile_id: B.id, allowed_groups: [work], permission_mode: 'auto' });
    return { taskId: r.task.id, runId: r.run.id };
  }));
  await pause();

  heading(`Before turn 3: task 1 allowed in Personal and Work; ${A.name} turned off`);
  const allowed = await call('task.account_groups.set', { task_id: task1, groups: ['personal', work] });
  say(`  task 1 may use: ${allowed.groups.join(', ')}`);
  await call('account.set_enabled', { id: A.id, enabled: false });
  say(`  ${A.name} (${A.id}) is off`);
  showRun(run1);
  await pause();

  heading(`Turn 3: send task 1 "Audit turn 3: reply with exactly OK." (expected: Overseer sends it to ${B.name}, same run)`);
  results.push(await turn(3, async prompt => {
    const r = await call('run.follow_up', { run_id: run1, prompt, model: MODEL, effort: EFFORT });
    say(`  Overseer took the message: ${r.id ? `turn ${r.n} (${r.id})` : r.delivery ? `delivery ${typeof r.delivery === 'string' ? r.delivery : JSON.stringify(r.delivery).slice(0, 120)}` : 'yes'}${r.run_id ? ` on run ${r.run_id}` : ''}`);
    return { taskId: task1, runId: r.run_id || run1 };
  }));
  await pause();

  heading('Summary');
  const expected = { 1: A.id, 2: B.id, 3: B.id };
  say('turn | account folder Codex wrote to | Overseer\'s account          | match');
  say('-----+-------------------------------+------------------------------+------');
  for (const r of results) {
    const wrote = r.codex_folders.length ? r.codex_folders.map(nameOf).join(' + ') : 'none seen';
    const ovs = r.overseer_profile ? `${r.overseer_account} (${r.overseer_profile})` : 'none';
    const match = r.codex_folders.length === 1 && r.codex_folders[0] === r.overseer_profile && r.overseer_profile === expected[r.turn];
    r.match = match;
    say(`${String(r.turn).padEnd(4)} | ${wrote.padEnd(29)} | ${ovs.padEnd(28)} | ${match ? 'yes' : 'NO'}`);
  }
  const t3 = results[2];
  const t3Turns = t3.session_files.reduce((s, f) => s + f.new_turns, 0);
  const t3Execs = t3.codex_processes.length;
  const t3Overseer = t3.runs.reduce((s, r) => s + r.turns_this_step, 0);
  const sameRun = t3.runs.length === 1 && t3.runs[0].run === results[0].runs[0]?.run;
  say('');
  say(`Turn 3 one model call: ${t3Execs === 1 && t3Turns === 1 && t3Overseer === 1 ? 'yes' : 'NO'} (Codex processes ${t3Execs}; new Codex turn records in session files ${t3Turns}; session files touched ${t3.session_files.length}; turns Overseer started ${t3Overseer})`);
  say(`Turn 3 same run as turn 1 (one thread): ${sameRun ? `yes (${t3.runs[0].run})` : `NO (${t3.runs.map(r => r.run).join(', ')})`}`);
  const all = (await call('state', {})).runs || [];
  const others = all.filter(r => !results.some(t => t.task === r.task_id));
  say(`Other runs in the dev instance (Overseer's own included): ${others.length ? others.map(r => `${r.id} ${r.harness} ${r.status}`).join(', ') : 'none'}`);
  say(`Model calls in all: ${results.reduce((s, r) => s + r.codex_processes.length, 0)} Codex process(es) for 3 turns${DRY ? ' (fake Codex: no model was called)' : ''}`);
  fs.writeFileSync(path.join(EVIDENCE, DRY ? 'dry-run.json' : 'audit.json'), scrub(JSON.stringify({
    date: new Date().toISOString(), mode: DRY ? 'dry-run (fixtures/fake-harness/account-cli.js as Codex; fake account folders)' : `live: Codex ${MODEL} at ${EFFORT} effort`,
    commit: run('git', ['-C', REPO, 'rev-parse', 'HEAD'], { quiet: true }).stdout.trim(), accounts: { [A.id]: A.name, [B.id]: B.name },
    turns: results, turn3: { one_model_call: t3Execs === 1 && t3Turns === 1 && t3Overseer === 1, same_run: sameRun },
  }, null, 2)) + '\n');
}

main()
  .catch(e => { say(`STOPPED: ${e.message}`); process.exitCode = 1; })
  .then(() => cleanup('the audit is over'))
  .then(() => say(`log written to ${LOG}`));
