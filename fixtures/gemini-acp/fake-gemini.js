#!/usr/bin/env node
// SYNTHETIC Gemini CLI (not the real harness, and no model): answers `--version` and speaks the
// agent side of the Agent Client Protocol under `--acp`, in the shapes Gemini CLI 0.71 uses
// (packages/cli/src/acp: initialize, session/new, session/load, session/set_mode, session/prompt,
// session/cancel; session/update notifications; session/request_permission requests).
//
// The prompt is a script: its last non-empty line, steps separated by ";":
//
//   write <file> <text>   the edit tool (kind edit): asks in `default`, runs in `autoEdit`,
//                         refused in `plan`
//   bash <command>        the shell tool (kind execute): asks unless the session allowed it
//                         ("Allow for this session"); refused in `plan`; really runs in the cwd
//   ask <question>        the ask_user tool: a permission request with Allow and Reject only
//   say <text>            a reply, in two chunks
//   recall                a reply naming every prompt this session has had (earlier turns too)
//   sleep <seconds>       waits; session/cancel ends the turn with stopReason "cancelled"
//   limit                 the account's quota: error 429 RESOURCE_EXHAUSTED
//   ratelimit             error 429 "Rate limit exceeded. Try again later."
//
// Signed in means $GEMINI_CLI_HOME/.gemini/settings.json names a method and, for Google sign-in,
// oauth_creds.json exists; otherwise session/new answers ACP's auth_required (-32000), as Gemini
// CLI does. Sessions are kept in fixture-sessions.json beside them, so a later process loads them,
// and every message received is appended to fixture-requests.jsonl (with the process's argv).
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const readline = require('readline');

const argv = process.argv.slice(2);
if (argv[0] === '--version') { console.log(process.env.GEMINI_FIXTURE_VERSION || '0.71.1'); process.exit(0); }
if (!argv.includes('--acp')) { console.error('fake-gemini: only --acp and --version are synthetic'); process.exit(2); }

const home = path.join(process.env.GEMINI_CLI_HOME || require('os').homedir(), '.gemini');
fs.mkdirSync(home, { recursive: true });
const logFile = path.join(home, 'fixture-requests.jsonl');
const sessionsFile = path.join(home, 'fixture-sessions.json');
const log = v => fs.appendFileSync(logFile, JSON.stringify(v) + '\n');
log({ argv, env: { MODHOOK_GREETING: process.env.MODHOOK_GREETING || null, GEMINI_FORCE_FILE_STORAGE: process.env.GEMINI_FORCE_FILE_STORAGE || null, CLOUDSDK_CONFIG: process.env.CLOUDSDK_CONFIG || null, HOME_GEMINI: home } });
const sessions = () => { try { return JSON.parse(fs.readFileSync(sessionsFile, 'utf8')); } catch { return {}; } };
const saveSession = (id, s) => { const all = sessions(); all[id] = s; fs.writeFileSync(sessionsFile, JSON.stringify(all)); };

const flagMode = (() => { const i = argv.indexOf('--approval-mode'); const m = i >= 0 ? argv[i + 1] : 'default'; return m === 'auto_edit' ? 'autoEdit' : m; })();
const model = (() => { const i = argv.indexOf('--model'); return i >= 0 ? argv[i + 1] : 'gemini-fixture-pro'; })();

const send = v => process.stdout.write(JSON.stringify(v) + '\n');
let nextId = 1000;
const pending = new Map(); // our request id -> resolve
const request = (method, params) => new Promise(resolve => { const id = nextId++; pending.set(id, resolve); send({ jsonrpc: '2.0', id, method, params }); });
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });

const live = {}; // sessionId -> {mode, allowed:Set, cancel:fn|null, cwd, history}

function signedIn() {
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')); } catch { return false; }
  const method = settings.security && settings.security.auth && settings.security.auth.selectedType;
  if (method === 'oauth-personal') return fs.existsSync(path.join(home, 'oauth_creds.json'));
  return !!method;
}

const OPTIONS = {
  edit: [{ optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' }, { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }],
  exec: [{ optionId: 'proceed_always', name: 'Allow for this session', kind: 'allow_always' }, { optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }],
  ask: [{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }],
};

async function ask(s, sessionId, callId, title, kind, content, options) {
  update(sessionId, { sessionUpdate: 'tool_call', toolCallId: callId, status: 'pending', title, content, locations: [], kind });
  const out = await request('session/request_permission', { sessionId, options, toolCall: { toolCallId: callId, status: 'pending', title, content, locations: [], kind } });
  const outcome = out.outcome || {};
  if (outcome.outcome === 'cancelled') return 'cancel';
  return outcome.optionId;
}

async function step(s, sessionId, line, n) {
  const [verb, ...rest] = line.trim().split(/\s+/);
  const arg = rest.join(' ');
  const callId = `${verb}-${n}-${Date.now()}`;
  const fail = (title, kind, why) => { update(sessionId, { sessionUpdate: 'tool_call', toolCallId: callId, status: 'pending', title, kind, content: [], locations: [] }); update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: why } }] }); };
  switch (verb) {
    case 'say': {
      const half = Math.ceil(arg.length / 2);
      update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking about it' } });
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: arg.slice(0, half) } });
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: arg.slice(half) } });
      return;
    }
    case 'recall': {
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `earlier: ${s.history.slice(0, -1).join(' | ')}` } });
      return;
    }
    case 'write': {
      const [file, ...words] = rest; const text = words.join(' ') + '\n';
      const full = path.join(s.cwd, file);
      const content = [{ type: 'diff', path: full, oldText: null, newText: text }];
      const title = `WriteFile ${file}`;
      if (s.mode === 'plan') return fail(title, 'edit', 'Plan mode: edits are not allowed');
      if (s.mode !== 'autoEdit' && !s.allowed.has('edit')) {
        const choice = await ask(s, sessionId, callId, title, 'edit', content, OPTIONS.edit);
        if (choice === 'cancel') { update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: `Tool "write_file" was canceled by the user.` } }] }); return; }
        if (choice === 'proceed_always') s.allowed.add('edit');
      } else update(sessionId, { sessionUpdate: 'tool_call', toolCallId: callId, status: 'in_progress', title, kind: 'edit', content, locations: [{ path: full }] });
      fs.writeFileSync(full, text);
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content });
      return;
    }
    case 'bash': {
      const title = arg;
      if (s.mode === 'plan') return fail(title, 'execute', 'Plan mode: commands are not allowed');
      if (!s.allowed.has('exec')) {
        const choice = await ask(s, sessionId, callId, title, 'execute', [], OPTIONS.exec);
        if (choice === 'cancel') { update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'failed', content: [{ type: 'content', content: { type: 'text', text: `Tool "run_shell_command" was canceled by the user.` } }] }); return; }
        if (choice === 'proceed_always') s.allowed.add('exec');
      } else update(sessionId, { sessionUpdate: 'tool_call', toolCallId: callId, status: 'in_progress', title, kind: 'execute', content: [], locations: [] });
      let out = '';
      try { out = execSync(arg, { cwd: s.cwd, encoding: 'utf8' }); } catch (e) { out = String(e.stdout || e.message); }
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: out } }] });
      return;
    }
    case 'ask': {
      const choice = await ask(s, sessionId, callId, arg, 'other', [{ type: 'content', content: { type: 'text', text: arg } }], OPTIONS.ask);
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: callId, status: choice === 'cancel' ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text: choice === 'cancel' ? 'The user declined to answer.' : 'The user agreed.' } }] });
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: choice === 'cancel' ? 'answer: no' : 'answer: yes' } });
      return;
    }
    case 'sleep': {
      await new Promise(resolve => { const t = setTimeout(resolve, Number(arg) * 1000); s.cancel = () => { clearTimeout(t); resolve(); }; });
      return;
    }
    case 'limit': { const e = new Error("RESOURCE_EXHAUSTED: Quota exceeded for quota metric 'Gemini Code Assist requests per day'"); e.code = 429; throw e; }
    case 'ratelimit': { const e = new Error('Rate limit exceeded. Try again later.'); e.code = 429; throw e; }
    default: return;
  }
}

async function prompt(id, params) {
  const s = live[params.sessionId];
  if (!s) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Session not found: ${params.sessionId}` } });
  const text = (params.prompt || []).map(p => p.text || '').join('');
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  // A Continuity handoff prompt is prose: its script is the pending message, else the task.
  const handoff = lines[0] && lines[0].startsWith('You are continuing a task');
  const from = prefix => (lines.find(l => l.startsWith(prefix)) || '').slice(prefix.length);
  const script = handoff ? (from("The user's last message, not yet answered: ") || from('Task: ')) : (lines.pop() || '');
  s.history.push(script);
  s.cancelled = false;
  saveSession(params.sessionId, { history: s.history, cwd: s.cwd });
  let n = 0;
  try {
    for (const line of script.split(';')) {
      if (s.cancelled) break;
      await step(s, params.sessionId, line, n++);
    }
  } catch (e) {
    return send({ jsonrpc: '2.0', id, error: { code: e.code || 500, message: e.message } });
  }
  update(params.sessionId, { sessionUpdate: 'usage_update', used: 1200 * s.history.length, size: 1048576 });
  send({ jsonrpc: '2.0', id, result: { stopReason: s.cancelled ? 'cancelled' : 'end_turn', usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 }, _meta: { quota: { token_count: { input_tokens: 100, output_tokens: 20 }, model_usage: [{ model, token_count: { input_tokens: 100, output_tokens: 20 } }] } } } });
}

const MODES = { availableModes: [{ id: 'default', name: 'Default' }, { id: 'autoEdit', name: 'Auto Edit' }, { id: 'yolo', name: 'YOLO' }, { id: 'plan', name: 'Plan' }] };

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  log(msg);
  if (msg.id !== undefined && !msg.method) { const r = pending.get(msg.id); if (r) { pending.delete(msg.id); r(msg.result || {}); } return; }
  const { id, method, params = {} } = msg;
  switch (method) {
    case 'initialize':
      return send({ jsonrpc: '2.0', id, result: { protocolVersion: 1, authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Gemini API key' }, { id: 'vertex-ai', name: 'Vertex AI' }], agentInfo: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.71.1-fixture' }, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
    case 'session/new': {
      if (!signedIn()) return send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } });
      const sessionId = `fx-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      live[sessionId] = { mode: flagMode, allowed: new Set(), cwd: params.cwd, history: [] };
      saveSession(sessionId, { history: [], cwd: params.cwd });
      return send({ jsonrpc: '2.0', id, result: { sessionId, modes: { ...MODES, currentModeId: flagMode } } });
    }
    case 'session/load': {
      if (!signedIn()) return send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } });
      const saved = sessions()[params.sessionId];
      if (!saved) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Invalid session identifier "${params.sessionId}"` } });
      live[params.sessionId] = { mode: flagMode, allowed: new Set(), cwd: params.cwd, history: saved.history };
      for (const h of saved.history) update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: h } });
      update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '(replayed reply)' } });
      return send({ jsonrpc: '2.0', id, result: { modes: { ...MODES, currentModeId: flagMode } } });
    }
    case 'session/set_mode': {
      const s = live[params.sessionId];
      if (!s) return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Session not found' } });
      if (fs.existsSync(path.join(home, 'fixture-untrusted')) && params.modeId !== 'default') return send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'Cannot enable privileged approval modes in an untrusted folder.' } });
      s.mode = params.modeId;
      return send({ jsonrpc: '2.0', id, result: {} });
    }
    case 'session/prompt': return void prompt(id, params);
    case 'session/cancel': { const s = live[params.sessionId]; if (s) { s.cancelled = true; if (s.cancel) s.cancel(); } return; }
    default:
      if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
rl.on('close', () => process.exit(0));
