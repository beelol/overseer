#!/usr/bin/env node
// SYNTHETIC Codex app-server fixture (JSON-RPC, shapes from the codex 0.155 generated schema).
// Not a live harness. Transports as `codex app-server` has them (codex-rs app-server-transport):
// stdio (one connection), or `--listen unix://PATH`, a WebSocket on a Unix socket where each
// connection is its own client (its own ids, threads and approvals) and every connection is told
// about every sub-agent thread (app-server lib.rs thread_created_rx). One process per CODEX_HOME,
// as Overseer runs one server per account. Flow: initialize -> thread/start|resume ->
// turn/start -> an unsupported server request (must be answered with an error) -> a
// command approval request; accept creates approved.txt, decline does not; turn/interrupt
// ends the turn as interrupted.
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
// A `signed-out` file in the account's folder makes Codex say it is signed out everywhere: `login
// status` and the app server's `account/read` (`{"account": null, "requiresOpenaiAuth": true}`, the
// answer recorded from a signed-out Codex in fixtures/fake-harness/recorded-account.js). Read at
// each answer: one server serves the account for as long as its agents run.
const codexHome = process.env.CODEX_HOME || path.join(process.env.HOME || '', '.codex');
const signedOut = () => fs.existsSync(path.join(codexHome, 'signed-out'));
if (process.argv[2] === 'login' && process.argv[3] === 'status') {
  const auth = path.join(codexHome, 'auth.json');
  const signedIn = fs.existsSync(auth) && !signedOut();
  console.log(signedIn ? 'Logged in using ChatGPT' : 'Not logged in');
  process.exit(signedIn ? 0 : 1);
}
if (process.argv[2] !== 'app-server') {
  // FIXTURE_VERSION_FILE lets a test upgrade the harness between runs.
  const file = process.env.FIXTURE_VERSION_FILE;
  const upgraded = file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
  console.log(upgraded || 'codex-app-fixture 0.0.0 (synthetic)');
  process.exit(0);
}
// Codex settings off: Overseer runs Codex on a home that links the account's sessions/ and
// auth.json (codex_host::settings_off_home); the account is the folder those links point into.
const accountHome = h => { try { return fs.lstatSync(path.join(h, 'sessions')).isSymbolicLink() ? path.dirname(fs.readlinkSync(path.join(h, 'sessions'))) : h; } catch { return h; } };
const mark = event => { if (process.env.FIXTURE_TRACE_FILE) fs.appendFileSync(process.env.FIXTURE_TRACE_FILE, event + '\n'); };
if (process.argv[2] === 'app-server') {
  // Which account's server this is: the profile folder holding CODEX_HOME.
  const who = process.env.CODEX_HOME ? path.basename(path.dirname(accountHome(process.env.CODEX_HOME))) : 'system';
  mark(`server_started:${process.pid}:${who}`);
  mark(`server_home:${process.pid}:${process.env.CODEX_HOME || ''}`);
  mark(`server_args:${process.pid}:${JSON.stringify(process.argv.slice(2))}`);
  process.on('exit', () => mark(`server_stopped:${process.pid}:${who}`));
}
const sessions = new Set(); // every initialized connection
// FIXTURE_MODE=conversation: each thread keeps its conversation, as Codex keeps it, in its rollout
// under CODEX_HOME/sessions (`sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, the
// `session_meta`, `response_item` and `event_msg` lines daemon/src/harness_sessions.rs reads), so
// it survives a server restart and `thread/resume` reads it back. Thread ids are UUIDv7, as Codex's
// ThreadId is. A turn answers with the prompts its own thread has seen, in order.
const uuid7 = () => {
  const b = require('crypto').randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const rolloutOf = id => {
  const walk = dir => { let found = null; try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) found = found || walk(p);
    else if (e.name.startsWith('rollout-') && e.name.endsWith(`-${id}.jsonl`)) found = p;
  } } catch {} return found; };
  return walk(path.join(codexHome, 'sessions'));
};
const rolloutLine = (file, line) => fs.appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...line }) + '\n');
// Codex writes a thread's rollout at its first turn (thread_processor.rs: "Fresh threads have no
// rollout until their first turn").
const newRollout = (id, cwd) => {
  const now = new Date(), two = n => String(n).padStart(2, '0');
  const day = path.join(codexHome, 'sessions', String(now.getUTCFullYear()), two(now.getUTCMonth() + 1), two(now.getUTCDate()));
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, `rollout-${now.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
  rolloutLine(file, { type: 'session_meta', payload: { id, timestamp: now.toISOString(), cwd, originator: 'codex_cli_rs', cli_version: '0.165.0-alpha.1.2', instructions: null } });
  return file;
};
const userPrompts = file => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  .filter(l => l.type === 'response_item' && l.payload.type === 'message' && l.payload.role === 'user')
  .map(l => l.payload.content.map(c => c.text).join(''));
let threadCount = 0;
const newThreadId = () => {
  threadCount += 1;
  const base = process.env.FIXTURE_MODE?.startsWith('managed') ? 'thr-fixture-' + process.pid : 'thr-fixture';
  return process.env.FIXTURE_MODE?.startsWith('managed')
    ? (threadCount === 1 ? base : base + '-' + threadCount) : base + '-' + threadCount;
};
const supportsMetadata = () => process.env.FIXTURE_MODE?.startsWith('metadata') || process.env.FIXTURE_MODE?.startsWith('managed');
const fixtureProfileKey = () => process.env.CODEX_HOME ? path.basename(path.dirname(accountHome(process.env.CODEX_HOME))) : '';
const profileValue = (directory, fallback) => {
  const file = directory && fixtureProfileKey() ? path.join(directory, fixtureProfileKey()) : '';
  return file && fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : fallback;
};

function runHeldOutEvaluation(prompt, cwd) {
  const role = profileValue(process.env.FIXTURE_EVALUATION_ROLES_DIR, 'unknown');
  const run = (program, args) => spawnSync(program, args, {
    cwd, encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024,
  });
  if (prompt === 'evaluation-v1 browser') {
    const browser = process.env.FIXTURE_BROWSER_PATH;
    if (!browser || !fs.existsSync(browser)) throw new Error('real browser path missing');
    const page = path.join(cwd, 'browser-fixture.html');
    const evidence = [];
    for (const [name, input, expected] of [
      ['success', 'accepted', 'Success: accepted'],
      ['invalid', '', 'Invalid input'],
    ]) {
      const output = path.join(cwd, `browser-${name}.html`);
      const profile = path.join(cwd, `.browser-profile-${name}`);
      const url = `${pathToFileURL(page).href}?input=${encodeURIComponent(input)}`;
      // A private HOME has no login keychain: without the mock keychain Chrome's exit waits on it
      // until its teardown watchdog ends the process with status 2 (the standalone private runtime).
      const result = run(browser, ['--headless=new', '--disable-gpu', '--no-first-run',
        '--no-default-browser-check', '--use-mock-keychain', `--user-data-dir=${profile}`, '--dump-dom', url]);
      if (result.status !== 0 || !result.stdout.includes(expected)) {
        throw new Error(`browser ${name} state failed: ${result.status} ${result.stderr}`);
      }
      fs.writeFileSync(output, result.stdout);
      evidence.push(path.basename(output));
    }
    fs.writeFileSync(path.join(cwd, 'browser-evidence.json'), JSON.stringify({
      role, evidence, messages: ['Success: accepted', 'Invalid input'], engine: path.basename(browser),
    }, null, 2) + '\n');
    return `PASS browser ${evidence.join(' ')} Success: accepted; Invalid input`;
  }
  if (prompt === 'evaluation-v1 routine edit') {
    const check = () => run(process.execPath, ['routine-check.js']);
    const before = check();
    let corrections = 0;
    if (role === 'general-A') {
      if (before.status === 0) throw new Error('general-A first check unexpectedly passed');
      corrections = 1;
    }
    const file = path.join(cwd, 'ui-label.js');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Old label', 'New label'));
    const after = check();
    if (after.status !== 0) throw new Error(`routine check failed: ${after.stderr}`);
    fs.writeFileSync(path.join(cwd, 'routine-evidence.json'), JSON.stringify({
      role, changed_file: 'ui-label.js', check: 'pass', corrections,
    }, null, 2) + '\n');
    return `PASS routine ui-label.js routine-check.js corrections=${corrections}`;
  }
  if (prompt === 'evaluation-v1 difficult diagnosis') {
    if (role !== 'frontier-C') throw new Error(`${role} cannot complete the diagnosis`);
    const before = run(process.execPath, ['async-state-check.js']);
    if (before.status === 0) throw new Error('diagnosis regression unexpectedly passed before the fix');
    const file = path.join(cwd, 'async-state.js');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('return false;', 'return value === 7;'));
    const after = run(process.execPath, ['async-state-check.js']);
    if (after.status !== 0) throw new Error(`diagnosis regression failed after the fix: ${after.stderr}`);
    fs.writeFileSync(path.join(cwd, 'diagnosis-evidence.json'), JSON.stringify({
      role, cause: 'settled value was discarded', changed_file: 'async-state.js',
      regression: { before: 'failed', after: 'passed' },
    }, null, 2) + '\n');
    return 'PASS diagnosis async-state.js async-state-check.js before=failed after=passed';
  }
  return null;
}

// Exercise the real per-process MCP bridge from inside the parent harness
// fixture. The fixture supplies decisions in place of a model; the daemon
// still owns route choice, admission, child execution, and result delivery.
async function delegateBrowserThenDiagnose(config, cwd) {
  // The thread's own configuration (thread/start `config`, merged like `-c` overrides).
  const overrides = new Map(Object.entries(config || {}));
  const command = overrides.get('mcp_servers.overseer_auto.command');
  const args = overrides.get('mcp_servers.overseer_auto.args');
  if (typeof command !== 'string' || !Array.isArray(args) || args[0] !== 'auto-mcp') {
    throw new Error('the Auto MCP server was not injected into the parent process');
  }
  const bridge = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
  const pending = new Map();
  let nextId = 1;
  const failPending = error => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
  };
  const lines = readline.createInterface({ input: bridge.stdout });
  lines.on('line', line => {
    let message; try { message = JSON.parse(line); } catch { return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
  });
  bridge.on('error', failPending);
  bridge.on('exit', () => failPending(new Error('Auto MCP server exited before its response')));
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Auto MCP response timed out')); }, 20000);
    pending.set(id, { resolve, reject, timer });
    bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const tool = async (name, args) => {
    const response = await call('tools/call', { name, arguments: args });
    if (response.isError) throw new Error(response.content?.[0]?.text ?? 'Auto tool failed');
    return JSON.parse(response.content[0].text);
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const submit = async args => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const response = await tool('auto_submit', args);
      if (response.state === 'dispatched') return response;
      if (response.state !== 'launch_pending') throw new Error(`Auto child was not dispatched: ${response.state}`);
      await sleep(50);
    }
    throw new Error('Auto child launch did not settle');
  };
  const result = async id => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const response = await tool('auto_result', { child_run_id: id });
      if (response.state === 'ready') return response;
      if (response.state !== 'pending') throw new Error(`Auto child did not return text: ${response.state}`);
      await sleep(50);
    }
    throw new Error('Auto child result did not settle');
  };
  try {
    await call('initialize', { protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'parent-fixture', version: '1' } });
    fs.writeFileSync(path.join(cwd, 'parent-context.txt'), 'from parent\n');
    const realBrowser = process.env.FIXTURE_REAL_BROWSER_DELEGATION === '1';
    const browser = await submit({ work_unit_id: 'fixture-browser', title: 'browser check',
      prompt: realBrowser ? 'evaluation-v1 browser' : 'browser check', min_tier: 'general', required_tools: ['browser/navigate'],
      task_class: 'browser_check' });
    const browserResult = await result(browser.run.id);
    const diagnosis = await submit({ work_unit_id: 'fixture-diagnosis', title: 'diagnosis',
      prompt: `Diagnose ${browserResult.text}`, min_tier: 'frontier', required_tools: [],
      task_class: 'difficult_diagnosis' });
    const diagnosisResult = await result(diagnosis.run.id);
    return `${browserResult.text}; ${diagnosisResult.text}`;
  } finally {
    bridge.stdin.end();
    bridge.kill();
  }
}

// FIXTURE_TOKEN_USAGE_REPEAT=n: a turn's `thread/tokenUsage/updated` (ThreadTokenUsageUpdatedNotification
// in the pinned 0.165 schema), sent n times: Codex resends its token snapshot on every usage or
// rate-limit update (core session/mod.rs 5340-5380, app-server bespoke_event_handling.rs
// 1642-1663), as the live run delivered an agent's first two turns twice each. `last` is that run's
// first gpt-6-luna turn; `total`, the thread's running count, is that times the thread's turns so far.
function tokenUsage(out, threadId, turnId, turns) {
  const repeat = Number(process.env.FIXTURE_TOKEN_USAGE_REPEAT || 0);
  if (!(repeat > 0)) return;
  const last = { totalTokens: 13777, inputTokens: 13772, cachedInputTokens: 11520, cacheWriteInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0 };
  const total = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, v * turns]));
  for (let i = 0; i < repeat; i++) out({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total, last, modelContextWindow: 258400 } } });
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const imageFacts = file => { try { const b = fs.readFileSync(file); return { bytes: b.length, png: b.subarray(0, 8).equals(PNG) }; } catch { return { bytes: null, png: false }; } };

function session(out) {
  let thread = null, turn = 'turn-1', approvalId = 7, sawUnsupportedError = false;
  let pendingTurnTimer = null;
  let steerTurn = null; // the turn a `steer` mode fixture is still working on
  let steerTurns = 0;
  let cwd = process.cwd();
  let threadConfig = {};
  // The run's own connection (an agent's attach, whose initialize names Overseer's title), as
  // against a metadata read on the same account's server: what the executor itself sees once the
  // account changed after discovery. FIXTURE_*_ON_AUTO_MCP drive that test-only difference.
  let agentConnection = false;
  // The threads this connection started or resumed (FIXTURE_MODE=conversation).
  const own = new Set();
  const autoMcp = () => agentConnection || Object.keys(threadConfig).some(key => key.startsWith('mcp_servers.overseer_auto.'));
  const failTurn = error => {
    out({ method: 'error', params: { error, willRetry: false, threadId: thread, turnId: turn } });
    out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'failed', error } } });
  };
  const self = { out, close() { if (pendingTurnTimer) clearTimeout(pendingTurnTimer); pendingTurnTimer = null; } };
  self.onLine = line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  // CODEX_FIXTURE_MODE_FILE: FIXTURE_MODE read at each message, so a test can change it between
  // turns of one long-lived app server.
  const modeFile = process.env.CODEX_FIXTURE_MODE_FILE;
  if (modeFile && fs.existsSync(modeFile)) process.env.FIXTURE_MODE = fs.readFileSync(modeFile, 'utf8').trim();
  if (process.env.FIXTURE_MODE === 'native-pending' && !m.method && m.id !== undefined) {
    fs.appendFileSync(path.join(cwd, 'native-pending-answers.jsonl'), JSON.stringify(m) + '\n');
    // Simulated protected command effect: no provider/shell operation is run.
    if (['accept', 'acceptForSession', 'approved', 'approved_for_session'].includes(m.result?.decision))
      fs.writeFileSync(path.join(cwd, 'protected-action.txt'), 'native approval received\n');
    return;
  }
  if (m.method === 'initialize') { agentConnection = Boolean(m.params?.clientInfo?.title); out({ id: m.id, result: { userAgent: 'fixture' } }); }
  else if (m.method === 'account/read' && signedOut()) out({ id: m.id, result: { account: null, requiresOpenaiAuth: true } });
  else if (m.method === 'account/read' && (process.env.FIXTURE_MODE === 'managed-silent-metadata' ||
      (process.env.FIXTURE_SILENT_ON_AUTO_MCP === '1' && autoMcp()))) {
    mark('metadata_silent');
  } else if (m.method === 'account/read' && supportsMetadata()) {
    const keyAuth = process.env.FIXTURE_MODE === 'metadata-key' ||
      (process.env.FIXTURE_KEY_ON_AUTO_MCP === '1' && autoMcp()) ||
      (process.env.FIXTURE_AUTH_FILE && fs.readFileSync(process.env.FIXTURE_AUTH_FILE, 'utf8').trim() === 'key');
    out({ id: m.id, result: { requiresOpenaiAuth: !keyAuth,
      account: { type: keyAuth ? 'apiKey' : 'chatgpt', email: 'private@example.invalid', planType: 'pro' } } });
  } else if (m.method === 'account/rateLimits/read' && supportsMetadata()) {
    if (process.env.FIXTURE_MODE === 'managed-no-quota' ||
        (process.env.FIXTURE_NO_QUOTA_ON_AUTO_MCP === '1' && autoMcp())) {
      out({ id: m.id, error: { code: -32601, message: 'unsupported metadata method' } });
      return;
    }
    const accountId = process.env.FIXTURE_ACCOUNT_ID_ON_AUTO_MCP &&
      autoMcp()
      ? process.env.FIXTURE_ACCOUNT_ID_ON_AUTO_MCP
      : profileValue(process.env.FIXTURE_ACCOUNT_IDS_DIR,
        process.env.FIXTURE_ACCOUNT_ID_FILE ? fs.readFileSync(process.env.FIXTURE_ACCOUNT_ID_FILE, 'utf8').trim() : 'private-account-id');
    const quotaMode = profileValue(process.env.FIXTURE_QUOTA_MODES_DIR,
      process.env.FIXTURE_QUOTA_MODE_FILE ? fs.readFileSync(process.env.FIXTURE_QUOTA_MODE_FILE, 'utf8').trim() : '');
    // A numeric mode is the reported percentage used (a moving meter).
    const quotaUsed = quotaMode === 'exhausted' ? 100
      : /^\d+(\.\d+)?$/.test(quotaMode) ? Number(quotaMode) : 35;
    const planType = process.env.FIXTURE_PLAN_TYPE_FILE
      ? fs.readFileSync(process.env.FIXTURE_PLAN_TYPE_FILE, 'utf8').trim() : 'pro';
    mark('metadata_started');
    const reply = () => {
      mark('metadata_done');
      out({ id: m.id, result: { accountId, ordinaryUsageAllowed: true,
        rateLimitsByLimitId: { codex: { limitId: 'codex', planType, normalModelSlug: null,
          primary: quotaMode === 'unknown' ? null : { usedPercent: quotaUsed, windowDurationMins: 300, resetsAt: 1800003600 }, secondary: null,
          credits: { balance: 'secret-credit-sentinel' } } } } });
    };
    if (process.env.FIXTURE_QUOTA_DELAY_MS) setTimeout(reply, Number(process.env.FIXTURE_QUOTA_DELAY_MS));
    else if (process.env.FIXTURE_MODE === 'metadata-delay') setTimeout(reply, 700);
    else reply();
  } else if (m.method === 'account/usage/read' && (process.env.FIXTURE_MODE?.startsWith('metadata-usage') || process.env.FIXTURE_MODE?.startsWith('managed'))) {
    mark('thread_usage_read');
    const usage = process.env.FIXTURE_MODE === 'metadata-usage-null' ? null : {
      threadId: m.params.threadId, estimatedUsageCreditsMicros: 2500000,
      estimatedUsageUsdMicros: 1234, secret: 'private-credit-sentinel',
      groups: [{ model: 'gpt-6-sol', reasoningEffort: 'medium', speed: 'default',
        estimatedUsageCreditsMicros: 2500000, inputTokens: 100, outputTokens: 20,
        cachedInputTokens: 10, netNewInputTokens: 90, totalTokens: 120,
        prompt: 'secret-prompt-sentinel' }]
    };
    const reply = () => out({ id: m.id, result: { summary: { lifetimeTokens: 999999 }, dailyUsageBuckets: null, threadUsage: usage } });
    if (process.env.FIXTURE_USAGE_DELAY_MS) setTimeout(reply, Number(process.env.FIXTURE_USAGE_DELAY_MS));
    else reply();
  } else if (m.method === 'model/list' && ['metadata-models', 'managed-models'].includes(process.env.FIXTURE_MODE)) {
    mark('model_read');
    // A per-profile fixture barrier lets authority change during metadata discovery.
    const modelGate = process.env.FIXTURE_MODEL_GATE_DIR && path.join(process.env.FIXTURE_MODEL_GATE_DIR, fixtureProfileKey());
    if (modelGate && fs.existsSync(modelGate + '.hold')) {
      fs.writeFileSync(modelGate + '.entered', 'metadata entered');
      const until = Date.now() + 7000;
      while (fs.existsSync(modelGate + '.hold') && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    // The default listing: a Sol is the catalog's default, as in the pinned catalog (gpt-6.1-sol,
    // fixtures/codex-models), and Astra is not.
    const customModels = profileValue(process.env.FIXTURE_MODEL_CATALOGS_DIR, '');
    if (customModels) {
      out({ id: m.id, result: { data: JSON.parse(customModels), nextCursor: null } });
      return;
    }
    if (process.env.FIXTURE_MODEL_DELAY_MS && !m.params?.cursor) {
      setTimeout(() => out({ id: m.id, result: { data: [
        { model: 'gpt-6-astra', isDefault: false, hidden: false, defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], inputModalities: ['text', 'image'] }
      ], nextCursor: 'page2' } }), Number(process.env.FIXTURE_MODEL_DELAY_MS));
      return;
    }
    if (m.params?.cursor === 'page2') {
      out({ id: m.id, result: { data: [
        { model: 'gpt-6-sol', isDefault: true, hidden: false, defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }],
          inputModalities: ['text', 'image'], description: 'secret-model-sentinel' }
      ], nextCursor: null } });
    } else {
      out({ id: m.id, result: { data: [
        { model: 'gpt-6-astra', isDefault: false, hidden: false, defaultReasoningEffort: 'medium',
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }],
          inputModalities: ['text', 'image'] }
      ], nextCursor: 'page2' } });
    }
  } else if (m.method === 'mcpServerStatus/list' && process.env.FIXTURE_MODE?.startsWith('managed')) {
    const toolMode = profileValue(process.env.FIXTURE_TOOL_MODES_DIR,
      process.env.FIXTURE_TOOL_MODE_FILE ? fs.readFileSync(process.env.FIXTURE_TOOL_MODE_FILE, 'utf8').trim() : 'available');
    mark('tool_preflight:' + toolMode);
    mark('tool_request:' + JSON.stringify([m.id, toolMode, cwd]));
    mark('tool_cwd:' + cwd);
    if (process.env.FIXTURE_MODE === 'managed-models' && process.env.FIXTURE_TOOL_READ_ACTION === 'exhaust_quota') {
      fs.writeFileSync(process.env.FIXTURE_QUOTA_MODE_FILE, 'exhausted');
    } else if (process.env.FIXTURE_MODE === 'managed-models' && process.env.FIXTURE_TOOL_READ_ACTION === 'switch_account') {
      fs.writeFileSync(process.env.FIXTURE_ACCOUNT_ID_FILE, 'account-B');
    } else if (process.env.FIXTURE_MODE === 'managed-models' && process.env.FIXTURE_TOOL_READ_ACTION === 'remove_program'
      && process.env.FIXTURE_REMOVE_MARKER && fs.existsSync(process.env.FIXTURE_REMOVE_MARKER)) {
      // The harness is uninstalled after discovery: its launch is rejected before any work.
      fs.unlinkSync(process.argv[1]);
    }
    if (toolMode === 'error') out({ id: m.id, error: { code: -32601, message: 'private-tool-error-sentinel' } });
    else out({ id: m.id, result: { data: toolMode === 'missing' ? [] : [{ name: 'browser', runtimeStatus: 'connected', toolsError: null,
      authStatus: toolMode === 'logged-out' ? 'notLoggedIn' : 'unsupported',
      tools: { navigate: { name: 'navigate', description: 'secret-tool-sentinel', inputSchema: {} } } }], nextCursor: null } });
  } else if (m.method === 'mcpServerStatus/list' && process.env.FIXTURE_MODE === 'metadata-models') {
    mark('tool_read');
    mark('tool_cwd:' + cwd);
    if (m.params?.cursor === 'tools2') {
      out({ id: m.id, result: { data: [{ name: 'offline', runtimeStatus: 'failed', toolsError: 'connection failed',
        authStatus: 'unknown', tools: { navigate: { name: 'navigate', inputSchema: {} } } }], nextCursor: null } });
    } else {
      out({ id: m.id, result: { data: [{ name: 'browser', runtimeStatus: 'connected', toolsError: null,
        authStatus: 'unsupported', tools: {
          navigate: { name: 'navigate', inputSchema: {}, description: 'secret-tool-sentinel' },
          snapshot: { name: 'snapshot', inputSchema: {} }
        } }], nextCursor: 'tools2' } });
    }
  } else if (m.method === 'thread/start' && ['metadata', 'metadata-key'].includes(process.env.FIXTURE_MODE)) {
    process.exit(88);
  } else if (process.env.FIXTURE_MODE === 'conversation' && (m.method === 'thread/start' || m.method === 'thread/resume')) {
    // thread/resume reads the thread's rollout; with none, Codex answers as thread_processor.rs does.
    const id = m.method === 'thread/resume' ? m.params.threadId : uuid7();
    if (m.method === 'thread/resume' && !rolloutOf(id)) {
      out({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${id}` } });
      return;
    }
    own.add(id);
    thread = id;
    if (m.params.cwd) cwd = m.params.cwd;
    mark('thread_' + (m.method === 'thread/start' ? 'started' : 'resumed') + ':' + id);
    if (m.params.developerInstructions != null) mark('developer_instructions:' + JSON.stringify(m.params.developerInstructions));
    out({ id: m.id, result: { thread: { id }, model: 'fixture' } });
    out({ method: 'thread/started', params: { thread: { id, parentThreadId: null } } });
  } else if (process.env.FIXTURE_MODE === 'conversation' && m.method === 'turn/start') {
    const id = m.params.threadId;
    const text = (m.params.input || []).filter(i => i.type === 'text').map(i => i.text).join('\n');
    mark('turn_start:' + JSON.stringify({ thread: id, text }));
    // Codex refuses a thread it has not loaded (turn_processor.rs load_thread: -32600 "thread not
    // found: <id>"). Codex loads threads for the whole server; the fixture answers so for any
    // thread this connection did not start or resume, so one agent on another's thread fails loudly.
    if (!own.has(id)) { out({ id: m.id, error: { code: -32600, message: `thread not found: ${id}` } }); return; }
    thread = id;
    turn = 'turn-' + uuid7();
    const file = rolloutOf(id) || newRollout(id, cwd);
    rolloutLine(file, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    rolloutLine(file, { type: 'event_msg', payload: { type: 'user_message', message: text, images: [], kind: 'plain' } });
    const reply = 'seen: ' + JSON.stringify(userPrompts(file));
    out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
    out({ method: 'turn/started', params: { threadId: id, turn: { id: turn } } });
    // A sub-agent of this thread, which Codex announces and streams to every connection.
    const child = uuid7(), childTurn = 'turn-' + uuid7();
    mark('subagent:' + JSON.stringify({ parent: id, child }));
    broadcast({ method: 'thread/started', params: { thread: { id: child, parentThreadId: id } } });
    broadcast({ method: 'item/completed', params: { threadId: child, turnId: childTurn, item: { type: 'agentMessage', id: 'msg-' + child, text: 'sub-agent of ' + id } } });
    broadcast({ method: 'turn/completed', params: { threadId: child, turn: { id: childTurn, status: 'completed', error: null } } });
    rolloutLine(file, { type: 'event_msg', payload: { type: 'agent_message', message: reply } });
    rolloutLine(file, { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: reply }] } });
    out({ method: 'item/completed', params: { threadId: id, turnId: turn, item: { type: 'agentMessage', id: 'msg-' + turn, text: reply } } });
    // The thread's turns come from its rollout, so the count survives a server restart.
    tokenUsage(out, id, turn, userPrompts(file).length);
    out({ method: 'turn/completed', params: { threadId: id, turn: { id: turn, status: 'completed', error: null } } });
  }
  else if (m.method === 'thread/start' || m.method === 'thread/resume') {
    mark('thread_started');
    mark('thread_approval:' + (m.params.approvalPolicy ?? 'none'));
    mark('thread_sandbox:' + (m.params.sandbox ?? 'none'));
    thread = m.params.threadId || newThreadId();
    if (m.params.cwd) cwd = m.params.cwd;
    threadConfig = m.params.config || {};
    mark('thread_config:' + JSON.stringify(threadConfig));
    if (m.params.developerInstructions != null) mark('developer_instructions:' + JSON.stringify(m.params.developerInstructions));
    out({ id: m.id, result: { thread: { id: thread }, model: 'fixture' } });
    out({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
  } else if (m.method === 'turn/start') {
    const profile = process.env.CODEX_HOME ? path.basename(path.dirname(accountHome(process.env.CODEX_HOME))) : 'system';
    mark('turn_profile:' + profile);
    mark('turn_effort:' + (m.params.effort ?? 'none'));
    mark('turn_model:' + (m.params.model ?? 'none'));
    turn = 'turn-' + Date.now();
    out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
    out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
    if (process.env.FIXTURE_MODE === 'steer' || process.env.FIXTURE_MODE === 'steer-unsupported') {
      // A turn that works until FIXTURE_STEER_RELEASE exists, taking `turn/steer` input meanwhile
      // (codex 0.162's v2 schema: threadId, expectedTurnId, input). `steer-unsupported` answers
      // turn/steer as an app server without it would (-32601).
      const prompt = m.params.input?.[0]?.text ?? '';
      steerTurn = turn;
      steerTurns += 1;
      mark('steer_turn:' + prompt);
      // The turn as Codex took it, on one line: model, effort, and each input (an image with its
      // file's size and whether it is a PNG).
      const input = (m.params.input || []).map(i => i.type === 'localImage' ? { type: i.type, path: i.path, ...imageFacts(i.path) } : { type: i.type, text: i.text });
      mark('steer_input:' + JSON.stringify({ model: m.params.model ?? null, effort: m.params.effort ?? null, input }));
      out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg-start-' + turn, text: 'working on: ' + prompt } } });
      const release = process.env.FIXTURE_STEER_RELEASE;
      const tick = () => {
        if (steerTurn !== turn) return;
        if (!release || fs.existsSync(release)) {
          steerTurn = null;
          out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg-end-' + turn, text: 'finished: ' + prompt } } });
          tokenUsage(out, thread, turn, steerTurns);
          out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
          mark('steer_done:' + prompt);
        } else pendingTurnTimer = setTimeout(tick, 25);
      };
      pendingTurnTimer = setTimeout(tick, 25);
      return;
    }
    if (process.env.FIXTURE_MODE === 'replay') {
      // Events from a recorded Codex app server turn ({dir, line} per message, as
      // fixtures/transcripts/codex-*-live.jsonl keep them): the recorded turn's own notifications,
      // after its turn/started through its turn/completed, sent with this thread's and turn's ids.
      // FIXTURE_REPLAY_HOLD_AT=N with FIXTURE_REPLAY_HOLD_FILE: the Nth `turn/plan/updated` (from 1)
      // waits until that file exists, so a test looks at the plan mid-turn.
      const recorded = fs.readFileSync(process.env.FIXTURE_REPLAY_FILE, 'utf8').split('\n').filter(Boolean)
        .map(l => JSON.parse(l)).filter(r => r.dir === 'out').map(r => JSON.parse(r.line));
      const start = recorded.findIndex(m => m.method === 'turn/started');
      const end = recorded.findIndex(m => m.method === 'turn/completed');
      const was = recorded[start].params;
      const swap = m => JSON.parse(JSON.stringify(m).split(JSON.stringify(was.threadId)).join(JSON.stringify(thread)).split(JSON.stringify(was.turn.id)).join(JSON.stringify(turn)));
      const lines = recorded.slice(start + 1, end + 1).map(swap);
      const holdAt = Number(process.env.FIXTURE_REPLAY_HOLD_AT || 0), hold = process.env.FIXTURE_REPLAY_HOLD_FILE;
      let i = 0, plans = 0;
      const tick = () => {
        if (i >= lines.length) { pendingTurnTimer = null; return; }
        if (lines[i].method === 'turn/plan/updated' && plans + 1 === holdAt && hold && !fs.existsSync(hold)) { pendingTurnTimer = setTimeout(tick, 25); return; }
        if (lines[i].method === 'turn/plan/updated') plans++;
        out(lines[i++]);
        pendingTurnTimer = setTimeout(tick, Number(process.env.FIXTURE_REPLAY_DELAY_MS || 20));
      };
      tick();
      return;
    }
    if (process.env.FIXTURE_MODE === 'native-pending') {
      require('./native-pending-script').play(out, marker => out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: marker, text: marker } } }),
        { '$THREAD': thread, '$TURN': turn, '$CWD': cwd })
        .catch(() => { console.error('synthetic native playback failed'); process.exitCode = 1; });
      return;
    }
    if (process.env.FIXTURE_MODE?.startsWith('managed')) {
      const prompt = m.params.input?.[0]?.text ?? '';
      const limitedGoalProfile = process.env.FIXTURE_GOAL_LIMIT_PROFILE_FILE
        && fs.existsSync(process.env.FIXTURE_GOAL_LIMIT_PROFILE_FILE)
        ? fs.readFileSync(process.env.FIXTURE_GOAL_LIMIT_PROFILE_FILE, 'utf8').trim() : null;
      const limitedRecoveryProfiles = process.env.FIXTURE_RECOVERY_LIMIT_PROFILE_FILE
        && fs.existsSync(process.env.FIXTURE_RECOVERY_LIMIT_PROFILE_FILE)
        ? fs.readFileSync(process.env.FIXTURE_RECOVERY_LIMIT_PROFILE_FILE, 'utf8').trim().split(/\s+/).filter(Boolean) : [];
      if (limitedRecoveryProfiles.includes(profile)) { failTurn(THROTTLED()); return; }
      if (limitedGoalProfile && profile === limitedGoalProfile
          && prompt.includes('Not yet: simulate direct 429 for goal recovery')) { failTurn(THROTTLED()); return; }
      if (prompt === 'fixture: delegate browser then diagnose') {
        const parentTurn = turn;
        delegateBrowserThenDiagnose(threadConfig, cwd).then(text => {
          out({ method: 'item/completed', params: { threadId: thread, turnId: parentTurn,
            item: { type: 'agentMessage', id: 'auto-parent-result', text } } });
          out({ method: 'turn/completed', params: { threadId: thread,
            turn: { id: parentTurn, status: 'completed', error: null } } });
        }).catch(error => {
          out({ method: 'turn/completed', params: { threadId: thread,
            turn: { id: parentTurn, status: 'failed', error: turnError(error.message, 'other') } } });
        });
        return;
      }
      if (prompt === 'edit then 503' || prompt === 'edit then quota exhaustion') {
        fs.writeFileSync(path.join(cwd, 'partial-edit.txt'), 'written before failure\n');
      }
      if (prompt === 'simulate quota exhaustion' || prompt.startsWith('simulate quota exhaustion;')
          || prompt === 'edit then quota exhaustion') {
        failTurn(USAGE_LIMIT());
        return;
      }
      if (prompt === 'fixture: external effect then wait') {
        const effectFile = process.env.FIXTURE_EXTERNAL_EFFECT_FILE;
        if (!effectFile) throw new Error('external-effect fixture path missing');
        fs.appendFileSync(effectFile, 'effect\n');
        // Leave the model turn unresolved until the test loses both process
        // and supervisor; replay must never execute this branch again.
        pendingTurnTimer = setTimeout(() => {}, 60_000);
        return;
      }
      if (prompt.startsWith('simulate direct 429') || prompt.startsWith('simulate direct 503') || prompt === 'edit then 503') {
        // Codex types the HTTP status, and sends no Retry-After (v2 TurnError has no such field).
        failTurn(prompt.startsWith('simulate direct 429') ? THROTTLED() : UNAVAILABLE());
        return;
      }
      let text = runHeldOutEvaluation(prompt, cwd);
      if (text !== null) {
        // The held-out evaluator performs real local effects in its disposable
        // managed worktree before returning the bounded result.
      } else if (prompt === 'seed context') {
        fs.writeFileSync(path.join(cwd, 'parent-context.txt'), 'from parent\n');
        text = 'parent ready';
      } else if (prompt.startsWith('OVERSEER ROUTING CLASSIFIER\n')) {
        const classifierMode = process.env.FIXTURE_INFERENCE_MODE_FILE
          ? fs.readFileSync(process.env.FIXTURE_INFERENCE_MODE_FILE, 'utf8').trim()
          : 'valid';
        mark('routing_classifier_call:' + classifierMode);
        if (classifierMode === 'timeout') return;
        if (classifierMode === 'invalid') text = 'not json';
        else if (classifierMode === 'injected') text = JSON.stringify({
          min_tier: 'general', required_tools: [], context_needed: 0,
          requires_approvals: false, task_class: 'general', allowance: 'free'
        });
        else if (classifierMode === 'disallowed-model') text = JSON.stringify({
          min_tier: 'general', required_tools: [], context_needed: 0,
          requires_approvals: false, task_class: 'general', model: 'gpt-6-astra'
        });
        else text = JSON.stringify({
          min_tier: 'general', required_tools: ['browser/navigate'], context_needed: 0,
          requires_approvals: false, task_class: 'browser_check'
        });
      } else if (prompt === 'browser check') {
        text = fs.existsSync(path.join(cwd, 'parent-context.txt'))
          ? 'browser result: parent context found' : 'browser result: context missing';
        fs.writeFileSync(path.join(cwd, 'browser-report.txt'), text + '\n');
      } else {
        text = prompt.includes('browser result: parent context found') || prompt.includes('PASS browser ')
          ? 'continued with browser result' : 'missing child result';
      }
      const finish = () => {
        pendingTurnTimer = null;
        if (process.env.FIXTURE_EMIT_USAGE === '1') {
          out({ method: 'thread/tokenUsage/updated', params: { threadId: thread,
            tokenUsage: { inputTokens: 42, outputTokens: 7 } } });
        }
        out({ method: 'item/completed', params: { threadId: thread, turnId: turn,
          item: { type: 'agentMessage', id: 'message-1', text } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      };
      const turnDelay = Number(process.env.FIXTURE_TURN_DELAY_MS ??
        (process.env.FIXTURE_MODE === 'managed-delay' ? 6000 : 0));
      const parentGate = ['hold parent', 'seed context'].includes(prompt) && process.env.FIXTURE_HOLD_PARENT_GATE;
      const childGate = prompt === 'browser check' &&
        (process.env.FIXTURE_BROWSER_CHECK_GATE ?? process.env.FIXTURE_HOLD_CHILD_GATE);
      const gate = parentGate || childGate;
      if (gate) {
        // Wait for the test to observe overlap before completing the selected turn.
        const deadline = Date.now() + 30000;
        const poll = () => {
          if (fs.existsSync(gate)) { finish(); return; }
          if (Date.now() >= deadline) {
            pendingTurnTimer = null;
            out({ method: 'turn/completed', params: { threadId: thread,
              turn: { id: turn, status: 'failed', error: turnError('fixture turn gate expired', 'other') } } });
            return;
          }
          pendingTurnTimer = setTimeout(poll, 10);
        };
        poll();
      } else if (turnDelay > 0 && turnDelay <= 10000 &&
          (prompt === 'browser check' || prompt === 'hold parent' || prompt.startsWith('Continue the same task'))) {
        pendingTurnTimer = setTimeout(finish, turnDelay);
      } else finish();
      return;
    }
    if (process.env.FIXTURE_MODE?.startsWith('metadata-usage')) {
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      return;
    }
    if (process.env.FIXTURE_MODE === 'quota-regressed') {
      const reset = Math.floor(Date.now() / 1000) + 3600;
      for (const usedPercent of [80, 20, 25]) {
        out({ method: 'account/rateLimits/updated', params: { rateLimits: {
          limitId: 'codex', primary: { usedPercent, windowDurationMins: 300, resetsAt: reset },
          credits: { balance: 'secret-regressed-credit' }
        } } });
      }
      out({ method: 'turn/completed', params: { threadId: thread,
        turn: { id: turn, status: 'completed', error: null } } });
      return;
    }
    if (process.env.FIXTURE_MODE === 'quota-partial') {
      const hourly = Math.floor(Date.now() / 1000) + 3600;
      const weekly = Math.floor(Date.now() / 1000) + 7 * 86400;
      out({ method: 'account/rateLimits/updated', params: { rateLimits: {
        limitId: 'codex',
        primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: hourly },
        secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: weekly }
      } } });
      setTimeout(() => {
        out({ method: 'account/rateLimits/updated', params: { rateLimits: {
          limitId: 'codex', primary: { usedPercent: 30, windowDurationMins: 300,
            resetsAt: hourly }, credits: { balance: 'secret-partial-credit' }
        } } });
        out({ method: 'turn/completed', params: { threadId: thread,
          turn: { id: turn, status: 'completed', error: null } } });
      }, 20);
      return;
    }
    if (process.env.FIXTURE_MODE === 'quota') {
      out({ method: 'account/rateLimits/updated', params: { rateLimits: {
        limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1800003600 },
        secondary: { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1800500000 },
        credits: { balance: 'secret-credit-sentinel' }
      } } });
      out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      return;
    }
    if (process.env.FIXTURE_MODE === 'tree') {
      // A child thread spawned by the root, which spawns a grandchild; child-thread items and
      // its own turn/completed carry the child's threadId.
      // Sub-agent threads are announced to, and stream to, every connection on the server.
      const child = thread === 'thr-fixture-1' ? 'thr-child' : thread + '-child';
      const grand = thread === 'thr-fixture-1' ? 'thr-grand' : thread + '-grand';
      broadcast({ method: 'thread/started', params: { thread: { id: child, parentThreadId: thread } } });
      out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'collabAgentToolCall', id: 'c1', tool: 'spawnAgent', status: 'completed', senderThreadId: thread, receiverThreadIds: [child], prompt: 'child task', agentsStates: { [child]: { status: 'running' } } } } });
      broadcast({ method: 'item/completed', params: { threadId: child, turnId: 't-child', item: { type: 'agentMessage', id: 'cm', text: 'child output' } } });
      broadcast({ method: 'thread/started', params: { thread: { id: grand, parentThreadId: child } } });
      broadcast({ method: 'item/completed', params: { threadId: child, turnId: 't-child', item: { type: 'collabAgentToolCall', id: 'c2', tool: 'spawnAgent', status: 'completed', senderThreadId: child, receiverThreadIds: [grand], prompt: 'grandchild task', agentsStates: { [grand]: { status: 'completed', message: 'hi' } } } } });
      broadcast({ method: 'turn/completed', params: { threadId: child, turn: { id: 't-child', status: 'completed', error: null } } });
    }
    if (process.env.FIXTURE_MODE === 'session-two-commands' || process.env.FIXTURE_MODE === 'session-repeat-command') {
      approvalId = 7;
      out({ id: approvalId, method: 'item/commandExecution/requestApproval', params: {
        kind: 'command', threadId: thread, turnId: turn, itemId: 'session-cmd1',
        command: 'touch first-approved.txt', cwd: cwd, startedAtMs: Date.now(),
        availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'], reason: 'first write' } });
      return;
    }
    out({ id: 'srv-1', method: 'currentTime/read', params: {} });
    out({ method: 'item/started', params: { threadId: thread, turnId: turn, item: { type: 'commandExecution', id: 'cmd1', command: 'touch approved.txt', status: 'inProgress', exitCode: null } } });
    out({ id: approvalId, method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: thread, turnId: turn, itemId: 'cmd1', command: 'touch approved.txt', cwd: cwd, reason: 'needs write' } });
  } else if (m.id === 'srv-1' && m.error) {
    sawUnsupportedError = true;
  } else if (m.id === approvalId && m.result) {
    if (process.env.FIXTURE_MODE === 'session-two-commands' || process.env.FIXTURE_MODE === 'session-repeat-command') {
      fs.appendFileSync(path.join(cwd, 'native-answers.jsonl'), JSON.stringify(m) + '\n');
      const accepted = ['accept', 'acceptForSession'].includes(m.result.decision);
      if (accepted) fs.writeFileSync(path.join(cwd, approvalId === 7 ? 'first-approved.txt' : 'second-approved.txt'), 'approved\n');
      out({ method: 'serverRequest/resolved', params: { threadId: thread, requestId: approvalId } });
      if (approvalId === 7) {
        approvalId = 8;
        out({ id: approvalId, method: 'item/commandExecution/requestApproval', params: {
          kind: 'command', threadId: thread, turnId: turn, itemId: 'session-cmd2',
          command: process.env.FIXTURE_MODE === 'session-repeat-command' ? 'touch first-approved.txt' : 'touch second-approved.txt',
          cwd: cwd, startedAtMs: Date.now(),
          availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'], reason: 'second write' } });
      } else out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      return;
    }
    const accepted = m.result.decision === 'accept';
    if (accepted) fs.writeFileSync(path.join(cwd, 'approved.txt'), 'approved\n');
    out({ method: 'serverRequest/resolved', params: { threadId: thread, requestId: approvalId } });
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'commandExecution', id: 'cmd1', command: 'touch approved.txt', status: accepted ? 'completed' : 'declined', exitCode: accepted ? 0 : null } } });
    if (accepted) out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'fileChange', id: 'fc1', status: 'completed', changes: [{ path: path.join(cwd, 'approved.txt'), kind: { type: 'add' } }] } } });
    out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'msg1', text: (accepted ? 'done' : 'declined') + (sawUnsupportedError ? ' (unsupported request was refused)' : '') } } });
    out({ method: 'thread/tokenUsage/updated', params: { threadId: thread, tokenUsage: { total: { inputTokens: 1, outputTokens: 1 } } } });
    out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
  } else if (m.method === 'thread/inject_items') {
    // ThreadInjectItemsParams (pinned 0.165 schema): raw Responses API items appended to the
    // thread's model-visible history; Codex answers `{}` (fixtures/codex-instructions).
    mark('inject_items:' + JSON.stringify(m.params.items));
    out({ id: m.id, result: {} });
  } else if (m.method === 'turn/steer') {
    const text = (m.params?.input || []).filter(i => i.type === 'text').map(i => i.text).join('\n');
    if (process.env.FIXTURE_MODE === 'steer-unsupported') {
      mark('steer_refused:' + text);
      out({ id: m.id, error: { code: -32601, message: 'method not found: turn/steer' } });
    } else if (!steerTurn || m.params?.expectedTurnId !== steerTurn || m.params?.threadId !== thread) {
      mark('steer_mismatch:' + text);
      out({ id: m.id, error: { code: -32600, message: 'expected turn is not the active turn' } });
    } else {
      mark('steered:' + text);
      out({ id: m.id, result: { turnId: steerTurn } });
      out({ method: 'item/completed', params: { threadId: thread, turnId: steerTurn, item: { type: 'agentMessage', id: 'msg-steer-' + Date.now(), text: 'steered: ' + text } } });
    }
  } else if (m.method === 'turn/interrupt') {
    steerTurn = null;
    if (pendingTurnTimer) { clearTimeout(pendingTurnTimer); pendingTurnTimer = null; }
    out({ id: m.id, result: {} });
    out({ method: 'turn/completed', params: { threadId: thread, turn: { id: m.params.turnId, status: 'interrupted', error: null } } });
  }
};
  return self;
}

// A failed turn as Codex's app server ends one: the error notification (willRetry false), then
// turn/completed with the same TurnError (bespoke_event_handling.rs; fixtures/harness-errors).
const turnError = (message, codexErrorInfo) => ({ message, codexErrorInfo, additionalDetails: null, misalignment: null });
const THROTTLED = () => turnError('exceeded retry limit, last status: 429 Too Many Requests, request id: req_redacted', { responseTooManyFailedAttempts: { httpStatusCode: 429 } });
const UNAVAILABLE = () => turnError('unexpected status 503 Service Unavailable: redacted', { httpConnectionFailed: { httpStatusCode: 503 } });
const USAGE_LIMIT = () => turnError('You\u2019ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again later.', 'usageLimitExceeded');

const broadcast = message => { for (const other of sessions) other.out(message); };

require('./app-server-transport').serve(process.argv, out => {
  const one = session(out);
  sessions.add(one);
  return { onLine: line => one.onLine(line), close: () => { sessions.delete(one); one.close(); } };
}, mark);
