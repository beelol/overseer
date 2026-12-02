#!/usr/bin/env node
// SYNTHETIC Codex and Claude Code for the Continuity tests (not live harnesses, no model and no
// account): one script stands in for both, and a control file says how each behaves right now.
//
//   $CONTINUITY_FIXTURE   a JSON file read at every start, e.g. {"codex": "network", "claude": "ok"},
//                         and "homes": {"<an account's CODEX_HOME>": "quota"} for one account alone
//        ok        the turn completes; "write <file> <text>" in the prompt is carried out
//        network   the turn fails because the provider's host cannot be reached
//        outage    the turn fails because the provider answers 503
//        quota     the turn fails because this account reached its usage limit
//        quota-reset  the same, saying the limit resets in "reset_seconds" seconds (5 by default)
//        stall     the turn starts and then says nothing, until it is interrupted
//        early     the turn fails on the network before any session is reported
//        reconnect the turn never fails: it keeps saying it is reconnecting, as Codex does, until interrupted
//   $CONTINUITY_LOG       every start is appended here as one JSON line (who, arguments, prompt)
//
//   codex:  --version | login status | app-server [--listen unix://…] (each connection one agent's thread)
//   claude: --version | auth status  | -p ... [--resume <id>] [--permission-mode <m>]   (stream-json)
//
// Both are always signed in (as "fixture"). Sessions get an id the first time and keep it.
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('continuity-fixture 0.0.0 (synthetic)'); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { console.log('Logged in using ChatGPT'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.invalid', subscriptionType: 'max' })); process.exit(0); }

const who = args.includes('-p') ? 'claude' : 'codex';
let control = {};
const readControl = () => { try { control = JSON.parse(fs.readFileSync(process.env.CONTINUITY_FIXTURE, 'utf8')); } catch { control = {}; /* everything works */ } };
readControl();
// One account may behave apart from the others: "homes" maps its CODEX_HOME or CLAUDE_CONFIG_DIR.
// Codex settings off: Overseer runs Codex on a home that links the account's sessions/ and
// auth.json (codex_host::settings_off_home); the account is the folder those links point into.
const accountHome = h => { try { return fs.lstatSync(path.join(h, 'sessions')).isSymbolicLink() ? path.dirname(fs.readlinkSync(path.join(h, 'sessions'))) : h; } catch { return h; } };
const behaviourNow = () => (control.homes || {})[(who === 'codex' ? process.env.CODEX_HOME && accountHome(process.env.CODEX_HOME) : process.env.CLAUDE_CONFIG_DIR) || ''] || control[who] || 'ok';
let behaviour = behaviourNow();
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const NETWORK = { codex: 'stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses): client error (Connect): dns error: failed to lookup address information', claude: 'API Error: Connection error.' };
const OUTAGE = { codex: 'unexpected status 503 Service Unavailable', claude: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' };
const QUOTA = { codex: "You've hit your usage limit.", claude: 'Usage limit reached' };
const RESET = control.reset_seconds || 5;
const QUOTA_RESET = { codex: `You've hit your usage limit. Try again in ${RESET} seconds.`, claude: `Usage limit reached. Try again in ${RESET} seconds.` };

function act(prompt) {
  // The script is the pending message of a handoff prompt, else its task, else the prompt itself.
  // A handoff prompt may follow the guardrails the successor took over, so it is found on any line.
  const handed = /^You are continuing a task/m.test(prompt);
  const script = !handed ? prompt : ((/^The user's last message, not yet answered: (.*)$/m.exec(prompt) || /^Task: (.*)$/m.exec(prompt) || [])[1] || '');
  const done = [];
  for (const step of script.split(';').map(s => s.trim())) {
    const m = /^write (\S+) (.+)$/.exec(step);
    if (m) { fs.mkdirSync(path.dirname(path.resolve(m[1])), { recursive: true }); fs.writeFileSync(path.resolve(m[1]), m[2] + '\n'); done.push(m[1]); }
  }
  return done;
}
function record(prompt, session) {
  if (process.env.CONTINUITY_LOG) fs.appendFileSync(process.env.CONTINUITY_LOG, JSON.stringify({ who, behaviour, args, prompt, session, cwd: process.cwd(), codex_home: process.env.CODEX_HOME && accountHome(process.env.CODEX_HOME), at: Date.now() }) + '\n');
}
const stall = () => { process.on('SIGINT', () => process.exit(130)); process.on('SIGTERM', () => process.exit(143)); setInterval(() => {}, 1000); };

if (who === 'codex') {
  // Codex's app server (Overseer runs no `codex exec`): each connection is one agent's thread, its
  // failures typed as Codex types them (fixtures/harness-errors/codex-app-server).
  if (!args.includes('app-server')) { console.error('this fixture is a Codex app server'); process.exit(2); }
  const failure = {
    network: () => ({ message: NETWORK.codex, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } }, additionalDetails: null, misalignment: null }),
    early: () => ({ message: NETWORK.codex, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: null } }, additionalDetails: null, misalignment: null }),
    outage: () => ({ message: OUTAGE.codex, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 503 } }, additionalDetails: null, misalignment: null }),
    quota: () => ({ message: QUOTA.codex, codexErrorInfo: 'usageLimitExceeded', additionalDetails: null, misalignment: null }),
    'quota-reset': () => ({ message: QUOTA_RESET.codex, codexErrorInfo: 'usageLimitExceeded', additionalDetails: null, misalignment: null }),
  };
  require('./app-server-transport').serve(args, out => {
    let thread = null, cwd = process.cwd(), config = {}, policy = {}, turn = null, timer = null;
    const stop = () => { if (timer) clearInterval(timer); timer = null; };
    return { close: stop, onLine(line) {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'continuity-fixture' } });
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        thread = m.params?.threadId || `fixture-thread-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
        if (m.params?.cwd) cwd = m.params.cwd;
        config = m.params?.config || {};
        policy = { method: m.method, approval: m.params?.approvalPolicy ?? null, sandbox: m.params?.sandbox ?? null };
        out({ id: m.id, result: { thread: { id: thread }, model: m.params?.model || 'fixture' } });
        out({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
      } else if (m.method === 'turn/start') {
        // The account's server outlives one agent's turn: how it behaves is read for each turn.
        readControl();
        behaviour = behaviourNow();
        const prompt = (m.params?.input || []).filter(i => i.type === 'text').map(i => i.text).join('\n');
        if (process.env.CONTINUITY_LOG) fs.appendFileSync(process.env.CONTINUITY_LOG, JSON.stringify({ who, behaviour, args, config, ...policy, turn_sandbox: m.params?.sandboxPolicy?.type ?? null, model: m.params?.model ?? null, prompt, session: thread, cwd, codex_home: process.env.CODEX_HOME && accountHome(process.env.CODEX_HOME), at: Date.now() }) + '\n');
        turn = `turn-${Date.now()}`;
        out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
        out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
        if (behaviour === 'stall') return;
        if (behaviour === 'reconnect') {
          timer = setInterval(() => out({ method: 'error', params: { error: { message: 'Reconnecting... waiting for network',
            codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: 'Connection failed: redacted', misalignment: null },
            willRetry: true, threadId: thread, turnId: turn } }), 400);
          return;
        }
        if (failure[behaviour]) {
          const error = failure[behaviour]();
          if (behaviour === 'quota-reset') {
            // The meter Codex sends before the refusal, with its window's reset.
            out({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', limitName: null, normalModelSlug: null,
              primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: Math.ceil(Date.now() / 1000) + RESET }, secondary: null,
              credits: null, individualLimit: null, spendControlReached: null, planType: 'pro', rateLimitReachedType: 'rate_limit_reached' } } });
          }
          out({ method: 'error', params: { error, willRetry: false, threadId: thread, turnId: turn } });
          out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'failed', error } } });
          return;
        }
        const here = process.cwd();
        process.chdir(cwd);
        const files = act(prompt);
        process.chdir(here);
        for (const f of files) out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'fileChange', id: `item_${f}`, status: 'completed', changes: [{ path: path.resolve(cwd, f), kind: { type: 'add' } }] } } });
        out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: 'item_m', text: `codex fixture: done${files.length ? ' (' + files.join(', ') + ')' : ''}` } } });
        out({ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: turn, tokenUsage: { total: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 }, last: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningOutputTokens: 0, totalTokens: 15 }, modelContextWindow: null } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      } else if (m.method === 'turn/interrupt') {
        stop();
        out({ id: m.id, result: {} });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: m.params?.turnId || turn, status: 'interrupted', error: null } } });
      } else if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: `${m.method} is not in this fixture` } });
    } };
  });
  return;
}

// Claude Code, stream-json on both sides.
const session = flag('--resume') || `fixture-session-${process.pid}`;
require('readline').createInterface({ input: process.stdin }).once('line', line => {
  let prompt = '';
  try { const c = JSON.parse(line).message.content; prompt = typeof c === 'string' ? c : c.filter(x => x.type === 'text').map(x => x.text).join('\n'); } catch { prompt = line; }
  record(prompt, session);
  out({ type: 'system', subtype: 'init', session_id: session, model: flag('--model') || 'fixture', cwd: process.cwd(), tools: [], permissionMode: flag('--permission-mode') || 'default' });
  if (behaviour === 'stall') return stall();
  if (behaviour === 'network' || behaviour === 'outage' || behaviour === 'quota' || behaviour === 'quota-reset') {
    const message = (behaviour === 'network' ? NETWORK : behaviour === 'outage' ? OUTAGE : behaviour === 'quota' ? QUOTA : QUOTA_RESET).claude;
    // Typed as Claude Code 2.1.311 types them (fixtures/harness-errors/claude): no HTTP answer,
    // a 529, or the account's own limit with its reset.
    const rate_limit_info = { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + (behaviour === 'quota-reset' ? RESET : 3600), rateLimitType: 'five_hour' };
    const typed = behaviour === 'network' ? { error: 'server_error', is_api_error_message: true }
      : behaviour === 'outage' ? { error: 'server_error', is_api_error_message: true, api_error_status: 529 }
      : { error: 'rate_limit', is_api_error_message: true, api_error_status: 429, api_error: 'usage_limit_reached', api_error_params: { rate_limit_info } };
    out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: message }] }, ...typed });
    out({ type: 'result', subtype: 'success', is_error: true, terminal_reason: 'api_error', api_error_status: typed.api_error_status ?? null,
      ...(typed.api_error ? { api_error: typed.api_error } : {}), result: message, session_id: session, usage: {} });
    return setTimeout(() => process.exit(1), 50);
  }
  const files = act(prompt);
  for (const f of files) {
    out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${f}`, name: 'Write', input: { file_path: path.resolve(f), content: 'fixture' } }] } });
    out({ type: 'user', session_id: session, parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${f}`, content: 'File created successfully' }] } });
  }
  out({ type: 'assistant', session_id: session, parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: `claude fixture: done${files.length ? ' (' + files.join(', ') + ')' : ''}` }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session, usage: { input_tokens: 10, output_tokens: 5 }, total_cost_usd: 0 });
  setTimeout(() => process.exit(0), 200);
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
