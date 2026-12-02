#!/usr/bin/env node
// SYNTHETIC harness for Mods v2 hook tests (not a live harness; never calls a model or reads any
// login). It speaks just enough of each harness's output format for Overseer to see a session,
// one Write tool call with its result and file change, a permission request (Claude Code) and the
// turn's end. Each launch appends {harness, argv, env (MODHOOK_* only), files} to MODHOOK_CAPTURE,
// where `files` holds the contents of any file named after --mcp-config or --settings.
const fs = require('fs');
const path = require('path');
const argv = process.argv.slice(2);
// The synthetic Claude fixture's version text, whose boolean permission requests Overseer accepts.
if (argv.includes('--version')) { console.log('claude-fixture 0.0.0 (synthetic)'); process.exit(0); }
// OpenCode's resolved configuration (`debug config`, the shape OpenCode 1.15.13 prints): a local
// default model, read before an OpenCode turn that names none.
if (argv[0] === 'debug' && argv[1] === 'config') {
  console.log(JSON.stringify({ $schema: 'https://opencode.ai/config.json', model: 'ollama/fixture-local', agent: {}, mode: {}, plugin: [], command: {}, username: 'user' }, null, 2));
  process.exit(0);
}
const harness = argv.includes('-p') ? 'claude' : argv[0] === 'app-server' ? 'codex' : argv[0] === 'run' ? 'opencode' : 'generic';
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('MODHOOK_') && k !== 'MODHOOK_CAPTURE'));
const files = {};
for (const flag of ['--mcp-config', '--settings']) {
  const at = argv.indexOf(flag);
  if (at >= 0 && argv[at + 1]) files[flag] = fs.existsSync(argv[at + 1]) ? fs.readFileSync(argv[at + 1], 'utf8') : null;
}
// Codex is an app server: each turn on it is one launch of the agent (captured at turn/start).
if (harness !== 'codex') fs.appendFileSync(process.env.MODHOOK_CAPTURE, JSON.stringify({ harness, argv, env, files }) + '\n');
const out = v => console.log(JSON.stringify(v));
const target = path.join(process.cwd(), 'hooked.txt');

if (harness === 'claude') {
  const rl = require('readline').createInterface({ input: process.stdin });
  let waiting = null;
  rl.on('line', line => {
    const m = JSON.parse(line);
    if (m.type === 'user' && !waiting && process.env.MODHOOK_SIMPLE === '1') {
      // A plain reply, no tool call: for tests that only look at what reached the launch.
      out({ type: 'system', subtype: 'init', session_id: 'hooks-fixture', model: 'fixture' });
      out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 'hooks-fixture' });
      process.exit(0);
    }
    if (m.type === 'user' && !waiting) {
      out({ type: 'system', subtype: 'init', session_id: 'hooks-fixture', model: 'fixture' });
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_hook', name: 'Write', input: { file_path: target, content: 'hooked\n' } }] } });
      out({ type: 'control_request', request_id: 'req-hook', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: target, content: 'hooked\n' } } });
      waiting = true;
    } else if (m.type === 'control_response' && waiting) {
      const allow = m.response?.response?.behavior === 'allow';
      if (allow) fs.writeFileSync(target, 'hooked\n');
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_hook', content: allow ? 'File created successfully at: ' + target : 'denied', is_error: !allow }] } });
      out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.' }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 'hooks-fixture' });
      process.exit(0);
    }
  });
} else if (harness === 'codex') {
  require('./app-server-transport').serve(argv, send => {
    let thread = 'hooks-fixture-thread', cwd = process.cwd(), config = {};
    return { close() {}, onLine(line) {
      const m = JSON.parse(line);
      if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'hooks-fixture' } });
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        thread = m.params.threadId || thread; cwd = m.params.cwd || cwd; config = m.params.config || {};
        send({ id: m.id, result: { thread: { id: thread } } });
        send({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
      } else if (m.method === 'turn/start') {
        fs.appendFileSync(process.env.MODHOOK_CAPTURE, JSON.stringify({ harness, argv, env, files, config }) + '\n');
        const here = path.join(cwd, 'hooked.txt');
        fs.writeFileSync(here, 'hooked\n');
        send({ id: m.id, result: { turn: { id: 'u1', status: 'inProgress' } } });
        send({ method: 'turn/started', params: { threadId: thread, turn: { id: 'u1' } } });
        send({ method: 'item/completed', params: { threadId: thread, turnId: 'u1', item: { type: 'fileChange', id: 'i1', status: 'completed', changes: [{ path: here, kind: { type: 'add' } }] } } });
        send({ method: 'item/completed', params: { threadId: thread, turnId: 'u1', item: { type: 'agentMessage', id: 'i2', text: 'Done.' } } });
        send({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'u1', status: 'completed', error: null } } });
      } else if (m.id !== undefined && m.method) send({ id: m.id, error: { code: -32601, message: 'not in this fixture' } });
    } };
  });
} else if (harness === 'opencode') {
  fs.writeFileSync(target, 'hooked\n');
  const s = 'ses_hooks_fixture';
  out({ type: 'step_start', sessionID: s, part: { type: 'step-start', sessionID: s } });
  out({ type: 'tool_use', sessionID: s, part: { type: 'tool', tool: 'write', callID: 'call_hook', sessionID: s, state: { status: 'completed', input: { filePath: target, content: 'hooked\n' }, output: 'Wrote file' } } });
  out({ type: 'text', sessionID: s, part: { type: 'text', text: 'Done.', sessionID: s } });
  out({ type: 'step_finish', sessionID: s, part: { type: 'step-finish', reason: 'stop', sessionID: s } });
} else {
  console.log('Done.');
}
