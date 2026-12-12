#!/usr/bin/env node
// SYNTHETIC Codex and Claude Code that REPLAY recorded accounts (account groups matrix, AC-308 to
// AC-326). No model, no login, no network: what each account says was recorded once from a real
// account (fixtures/recorded-accounts/<name>/, redacted: no email, token, account, user or session
// id of the owner) and is played back here.
//
// Which account: the harness's own folder (CLAUDE_CONFIG_DIR or CODEX_HOME) holds
// recorded-account.json, {"recording": "<name>"}; the test writes it into each account's folder.
// How it behaves now: an optional `mode` file in the same folder:
//   ok          the next recorded turn (turn 1, 2, … and round again), so a conversation goes on
//   limit       the account's usage-limit answer, in the exact shape each harness prints it
//               (fixtures/recorded-accounts/README.md cites the source of each line)
//   signed-out  the account's recorded signed-out answer; `auth status` / `login status` say so too
//   oauth-expired  Claude Code only: the login is there (`auth status` still says signed in) but its
//               refresh fails mid-turn, the answer recorded from a real run (oauth-expired.jsonl)
// $RECORDED_START_LOG gets one JSON line per session process started (which account, harness,
// prompt, its whole text, and the Overseer tools it was given), so a test can tell that nothing started on an account that is off.
//
// $RECORDED_SKILL_USE=<skill>: each recorded turn first uses that skill, reported as each tool
// reports a use: Claude Code's synthetic message after its Skill tool (the shape the real CLI
// sends, daemon/tests/skill_versions_proof.rs), Codex's read of the served SKILL.md
// (../codex-skill-read/command-item.json). The skill is found where Overseer served it.
//
//   codex:  --version | login status | app-server (account/read) | exec [resume <id>] --json ... -- <prompt>
//   claude: --version | auth status  | -p ... [--resume <id>]   (stream-json both ways)
'use strict';
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const ROOT = process.env.RECORDED_ACCOUNTS_DIR || path.join(__dirname, '..', 'recorded-accounts');
const who = args.includes('-p') || (args[0] === 'auth') ? 'claude' : 'codex';
// Codex settings off: Overseer runs Codex on a home that links the account's sessions/ and
// auth.json (codex_host::settings_off_home); the account is the folder those links point into.
const accountHome = h => { try { return fs.lstatSync(path.join(h, 'sessions')).isSymbolicLink() ? path.dirname(fs.readlinkSync(path.join(h, 'sessions'))) : h; } catch { return h; } };
const home = who === 'claude' ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME && accountHome(process.env.CODEX_HOME);
const read = (file, fallback) => { try { return fs.readFileSync(file, 'utf8'); } catch { return fallback; } };
const pick = home ? JSON.parse(read(path.join(home, 'recorded-account.json'), '{}')) : {};
const name = pick.recording || process.env.RECORDED_DEFAULT_ACCOUNT || '';
const dir = path.join(ROOT, name);
const mode = (home && read(path.join(home, 'mode'), '').trim()) || 'ok';
const out = o => process.stdout.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n');
const identity = JSON.parse(read(path.join(dir, 'identity.json'), '{}'));

if (args[0] === '--version') { out(identity.version || 'recorded-account 0.0.0 (synthetic replay)'); process.exit(0); }
if (who === 'claude' && args[0] === 'auth' && args[1] === 'status') {
  out(mode === 'signed-out' || !name ? { loggedIn: false, authMethod: 'none' } : identity.claude_auth_status || { loggedIn: true, authMethod: 'claude.ai' });
  process.exit(0);
}
if (who === 'codex' && args[0] === 'login' && args[1] === 'status') {
  if (mode === 'signed-out' || !name) { out('Not logged in'); process.exit(1); }
  out(identity.codex_login_status || 'Logged in using ChatGPT'); process.exit(0);
}


/** The recorded lines of one answer, with this session's id, folder and model put in. */
function answer(kind, session, model) {
  let file;
  if (kind === 'turn') {
    const turns = fs.existsSync(path.join(dir, who)) ? fs.readdirSync(path.join(dir, who)).filter(f => /^turn-\d+\.jsonl$/.test(f)).sort() : [];
    if (!turns.length) return null;
    const counter = path.join(home || '/tmp', 'recorded-turns');
    const n = Number(read(counter, '0'));
    fs.writeFileSync(counter, String(n + 1));
    file = path.join(dir, who, turns[n % turns.length]);
  } else file = path.join(dir, who, `${kind}.jsonl`);
  const text = read(file, null);
  if (text === null) return null;
  return text.split('\n').filter(Boolean).map(l => l.replaceAll('{{SESSION}}', session).replaceAll('{{CWD}}', process.cwd()).replaceAll('{{MODEL}}', model || identity.model || 'recorded')
    // A reset time is kept as an offset from when it was recorded, so it is always in the future.
    .replace(/"\{\{RESET:\+(-?\d+)\}\}"/g, (_, n) => String(resetAt(n)))
    // The same reset in each harness's own words (fixtures/recorded-accounts/README.md).
    .replace(/\{\{RESET_CLAUDE:\+(-?\d+)\}\}/g, (_, n) => claudeResetWords(resetAt(n)))
    .replace(/\{\{RESET_CODEX:\+(-?\d+)\}\}/g, (_, n) => codexResetWords(resetAt(n))));
}
const resetAt = n => Math.floor(Date.now() / 1000) + Number(n);
// Claude Code 2.1.311's tk(resetsAt, true): NA() in its bundled JS, this Mac's zone appended.
function claudeResetWords(seconds) {
  const u = new Date(seconds * 1000), a = new Date(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const pm = s => s.replace(/[ \u202f]([AP]M)/i, (_, f) => f.toLowerCase());
  if ((u.getTime() - a.getTime()) / 3600000 > 24) {
    const d = { month: 'short', day: 'numeric', hour: 'numeric', minute: u.getMinutes() === 0 ? undefined : '2-digit', hour12: true };
    if (u.getFullYear() !== a.getFullYear()) d.year = 'numeric';
    return pm(u.toLocaleString('en-US', d)) + ` (${zone})`;
  }
  return pm(u.toLocaleTimeString('en-US', { hour: 'numeric', minute: u.getMinutes() === 0 ? undefined : '2-digit', hour12: true })) + ` (${zone})`;
}
// Codex 0.165.0-alpha.1.2's format_retry_timestamp (codex-rs/protocol/src/error.rs): local time,
// "%-I:%M %p" the same day, else "%b %-d<st|nd|rd|th>, %Y %-I:%M %p".
function codexResetWords(seconds) {
  const u = new Date(seconds * 1000), a = new Date();
  const clock = `${(u.getHours() % 12) || 12}:${String(u.getMinutes()).padStart(2, '0')} ${u.getHours() < 12 ? 'AM' : 'PM'}`;
  if (u.toDateString() === a.toDateString()) return clock;
  const day = u.getDate(), suffix = day >= 11 && day <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
  return `${u.toLocaleString('en-US', { month: 'short' })} ${day}${suffix}, ${u.getFullYear()} ${clock}`;
}
// The flags it was started with, so a test sees the permission mode each harness got (AC-328)
// and the reasoning effort (Claude Code's `--effort`).
const flagsOf = () => who === 'claude'
  ? { permission_mode: args.includes('--permission-mode') ? args[args.indexOf('--permission-mode') + 1] : null,
      effort: args.includes('--effort') ? args[args.indexOf('--effort') + 1] : null,
      tools: args.includes('--allowedTools') ? String(args[args.indexOf('--allowedTools') + 1] || '').split(',').filter(Boolean) : [] }
  : { transport: 'exec', sandbox: args.includes('-s') ? args[args.indexOf('-s') + 1] : (args.includes('--sandbox') ? args[args.indexOf('--sandbox') + 1] : null) };
// The start log is the test's side channel, never harness output: what each start was given,
// Claude Code's appended system prompt included (Overseer's preface goes there, adapters.rs).
function logStart(prompt, flags) {
  const i = args.indexOf('--append-system-prompt');
  const system = who === 'claude' && i >= 0 ? String(args[i + 1] || '').slice(0, 300) : null;
  if (process.env.RECORDED_START_LOG) fs.appendFileSync(process.env.RECORDED_START_LOG, JSON.stringify({ account: name || null, harness: who, mode, flags: flags || flagsOf(), prompt: prompt.slice(0, 200), text: prompt, system, at: Date.now() }) + '\n');
}
const flag = f => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const skillUse = process.env.RECORDED_SKILL_USE;
const frontless = t => t.replace(/^---\n[\s\S]*?\n---\n/, '');
const kindFor = () => mode === 'limit' ? 'limit' : mode === 'signed-out' || !name ? 'signed-out' : mode === 'oauth-expired' && who === 'claude' ? 'oauth-expired' : 'turn';

// The Overseer tools Codex 0.165.0-alpha.1.2 shows a thread's model (openai/codex tag
// rust-v0.165.0-alpha.1.2). Every model of its catalog is `code_mode_only` with
// `supports_search_tool` (codex-rs/models-manager/models.json), and for such a model an MCP server's
// tools are deferred: registered, but left out of the tools the model is told about, to be found by
// searching (core/src/mcp_tool_exposure.rs `append_mcp_tools`; core/src/tools/spec_plan.rs
// `apply_mcp_tool_exposure_policy`). The server's `omit_tools_from = ["deferred"]` keeps them in
// what the model is told (described inside `exec` in code mode), as Codex's own
// core/tests/suite/app_tool_exposure.rs `non_deferred_connector_exposure_and_dispatch` checks.
function listedTools(config, tools) {
  const omit = config['mcp_servers.overseer.omit_tools_from'];
  return Array.isArray(omit) && omit.includes('deferred') ? tools : [];
}

// One call of an Overseer tool through the thread's own `overseer` MCP server (its command and
// arguments from the thread's config, as Codex starts it): MCP over stdio, newline-delimited
// JSON-RPC (initialize, tools/list, tools/call). done({listed, result}) with the server's answers.
function callOverseerTool(config, call, done) {
  const { spawn } = require('child_process');
  const server = spawn(config['mcp_servers.overseer.command'], config['mcp_servers.overseer.args'] || [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const send = m => server.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  let listed = null, finished = false;
  const finish = result => { if (finished) return; finished = true; server.kill(); done({ listed, result }); };
  require('readline').createInterface({ input: server.stdout }).on('line', line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id === 1) {
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list', params: {} });
    } else if (m.id === 2) {
      listed = (m.result?.tools || []).map(t => t.name);
      send({ id: 3, method: 'tools/call', params: { name: call.name, arguments: call.arguments || {} } });
    } else if (m.id === 3) finish(m.result ?? { error: m.error });
  });
  server.on('exit', () => finish({ error: 'the tool server ended' }));
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '0.165.0-alpha.1.2' } } });
}

if (who === 'codex' && args[0] === 'app-server') {
  // Codex's app server: who is signed in, and a thread whose turns replay the account's recorded
  // answers (the agent message of each recorded turn), with the thread's policy logged.
  // Each connection (stdio, or one of `--listen unix://`'s) is its own client with its own thread.
  let threads = 0;
  require('./app-server-transport').serve(args, out => {
  let thread = `recorded-thread-${process.pid}`, policy = {}, config = {}, roots = [];
  return { close() {}, onLine: line => {
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'recorded-account' } });
    else if (m.method === 'skills/extraRoots/set') { roots = m.params?.extraRoots || []; out({ id: m.id, result: {} }); }
    else if (m.method === 'skills/list') {
      const skills = roots.flatMap(root => fs.readdirSync(root).map(n => ({ name: n, path: path.join(root, n, 'SKILL.md'), enabled: true, description: 'Recorded catalog entry' })));
      out({ id: m.id, result: { data: [{ cwd: m.params?.cwds?.[0] || process.cwd(), skills, errors: [] }] } });
    }
    else if (m.method === 'account/read') out({ id: m.id, result: mode === 'signed-out' || !name ? { account: null, requiresOpenaiAuth: true } : { account: identity.codex_account || { type: 'chatgpt', email: null, planType: null }, requiresOpenaiAuth: true } });
    else if (m.method === 'thread/start' || m.method === 'thread/resume') {
      threads += 1;
      thread = m.params?.threadId || (threads === 1 ? `recorded-thread-${process.pid}` : `recorded-thread-${process.pid}-${threads}`);
      // The Overseer tools the thread was given (its `mcp_servers.overseer.tools.<name>` config).
      config = m.params?.config || {};
      const tools = Object.keys(config).map(k => /^mcp_servers\.overseer\.tools\.([^.]+)\./.exec(k)?.[1]).filter(Boolean);
      // `listed`: the ones its model is shown (listedTools).
      // `developer_instructions`: the thread's developerInstructions (ThreadStartParams, pinned 0.165 schema).
      policy = { method: m.method, approval: m.params?.approvalPolicy ?? null, sandbox: m.params?.sandbox ?? null, tools, listed: listedTools(config, tools),
        developer_instructions: m.params?.developerInstructions ?? null };
      out({ id: m.id, result: { thread: { id: thread }, model: identity.model || 'recorded' } });
      out({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
    } else if (m.method === 'turn/start') {
      const prompt = (m.params?.input || []).map(i => i.text || '').join('\n');
      // The turn's reasoning effort (TurnStartParams.effort in the pinned app server's schema).
      logStart(prompt, { transport: 'app-server', ...policy, effort: m.params?.effort ?? null });
      const turn = `turn-${Date.now()}`;
      out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
      out({ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } });
      const kind = kindFor();
      if (kind === 'limit') {
        // The app server's own usage-limit notifications (limit.app-server.jsonl).
        for (const l of answer('limit.app-server', thread, null) || []) out(l.replaceAll('{{TURN}}', turn));
        return;
      }
      if (kind !== 'turn') {
        // The account's signed-out answer on the app server: the 401 the exec recording ends with
        // (codex/signed-out.jsonl), typed as Codex types it (protocol/src/error.rs:
        // UnexpectedStatus -> httpConnectionFailed { httpStatusCode }).
        const error = { message: 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: redacted, request id: req_redacted',
          codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, additionalDetails: null, misalignment: null };
        out({ method: 'error', params: { error, willRetry: false, threadId: thread, turnId: turn } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'failed', error } } });
        return;
      }
      const reply = () => {
        const root = skillUse && roots.find(r => fs.existsSync(path.join(r, skillUse, 'SKILL.md')));
        if (root) {
          const file = path.join(root, skillUse, 'SKILL.md');
          out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'commandExecution', id: `skill-${turn}`, command: `/bin/zsh -lc 'cat ${file}'`,
            cwd: process.cwd(), status: 'completed', exitCode: 0, aggregatedOutput: read(file, ''), commandActions: [{ type: 'read', command: `cat ${file}`, name: 'SKILL.md', path: file }] } } });
        }
        const lines = answer('turn', thread, null) || [];
        const text = lines.map(l => { try { return JSON.parse(l); } catch { return {}; } }).filter(o => o.item?.type === 'agent_message').map(o => o.item.text).pop() || 'OK';
        out({ method: 'item/completed', params: { threadId: thread, turnId: turn, item: { type: 'agentMessage', id: `msg-${turn}`, text } } });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'completed', error: null } } });
      };
      // A turn whose model calls one of Overseer's tools (`tool-call.json` in the account's folder,
      // {"name", "arguments"}, taken once). The model can call only a tool it is shown: the call
      // then goes through the thread's own `overseer` MCP server, as Codex runs it, and its result
      // is added to `tool-calls.jsonl` there. A model that is not shown the tool answers in text
      // instead: the reply Codex gave in exactly that case (text-fallback.app-server.jsonl).
      const scripted = home && read(path.join(home, 'tool-call.json'), null);
      if (scripted) {
        fs.renameSync(path.join(home, 'tool-call.json'), path.join(home, 'tool-call.taken.json'));
        const call = JSON.parse(scripted);
        if (!policy.listed.includes(call.name)) {
          for (const l of answer('text-fallback.app-server', thread, null) || []) out(l.replaceAll('{{TURN}}', turn));
          return;
        }
        callOverseerTool(config, call, result => {
          fs.appendFileSync(path.join(home, 'tool-calls.jsonl'), JSON.stringify({ thread, name: call.name, ...result }) + '\n');
          reply();
        });
        return;
      }
      reply();
    } else if (m.method === 'turn/interrupt') out({ id: m.id, result: {} });
    else if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
  } };
  });
  return;
}
if (who === 'codex' && args[0] === 'exec') {
  const resume = args[1] === 'resume' ? args[2] : undefined;
  const session = resume || `recorded-thread-${process.pid}`;
  const prompt = args[args.indexOf('--') + 1] || '';
  logStart(prompt);
  const kind = kindFor();
  const lines = answer(kind, session, flag('--model') || flag('-m')) || [JSON.stringify({ type: 'thread.started', thread_id: session }), JSON.stringify({ type: 'turn.failed', error: { message: `no recording ${name}/${who}/${kind}` } })];
  for (const l of lines) out(l);
  setTimeout(() => process.exit(kind === 'turn' ? 0 : 1), 30);
  return;
}
if (who === 'claude' && args.includes('-p')) {
  const session = flag('--resume') || `recorded-session-${process.pid}`;
  require('readline').createInterface({ input: process.stdin }).once('line', line => {
    let prompt = '';
    try { const c = JSON.parse(line).message.content; prompt = typeof c === 'string' ? c : c.filter(x => x.type === 'text').map(x => x.text).join('\n'); } catch { prompt = line; }
    logStart(prompt);
    const kind = kindFor();
    const plugins = args.flatMap((a, i) => a === '--plugin-dir' ? [args[i + 1]] : []);
    const served = kind === 'turn' && skillUse && plugins.map(p => path.join(p, 'skills', skillUse)).find(d => fs.existsSync(path.join(d, 'SKILL.md')));
    if (served) out({ type: 'user', isSynthetic: true, parent_tool_use_id: null, session_id: session, message: { role: 'user',
      content: [{ type: 'text', text: `Base directory for this skill: ${served}\n\n${frontless(read(path.join(served, 'SKILL.md'), ''))}` }] } });
    const lines = answer(kind, session, flag('--model')) || [JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: `no recording ${name}/${who}/${kind}`, session_id: session })];
    for (const l of lines) out(l);
    setTimeout(() => process.exit(kind === 'turn' ? 0 : 1), 100);
  });
  process.stdin.on('end', () => setTimeout(() => process.exit(0), 50));
  return;
}
out(`recorded-account: not in this fixture: ${args.join(' ')}`);
process.exit(2);
