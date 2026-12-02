#!/usr/bin/env node
// Fixture harness: replays a transcript (REPLAY_FILE) line by line with a delay, substituting
// /WORKSPACE with the thread's cwd, and applies REPLAY_WRITE ("path=content") to that folder.
// Labeled fixture coverage only; never counts as a live harness run.
//
// It is a Codex app server (`app-server`, stdio or `--listen unix://`, as fixtures/fake-harness/
// app-server-transport.js serves it): each connection's turn/start plays the transcript as that
// turn's notifications. A transcript line that is already an app-server message ("method") is sent
// as it is. A `codex exec --json` line, the form older transcripts were written in, is sent as the
// app-server message the same Codex event becomes (codex-rs exec/src/event_processor_with_jsonl_output.rs
// maps the app server's notifications to these lines; this is that mapping read backwards). exec
// carries no typed failure kind, so a failed exec turn becomes codexErrorInfo "other".
'use strict';
const fs = require('fs');
const path = require('path');
if (!process.argv.includes('app-server')) { console.log('replay-fixture 0.0.0 (not a real harness)'); process.exit(0); }
const file = process.env.REPLAY_FILE;
const delay = Number(process.env.REPLAY_DELAY_MS || 100);
const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
const recordedThread = (() => {
  for (const l of lines) { try { const v = JSON.parse(l); if (v.type === 'thread.started') return v.thread_id; if (v.method === 'thread/started') return v.params.thread.id; } catch {} }
  return 'replay-thread';
})();
const camel = s => String(s || '').replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const status = s => ({ in_progress: 'inProgress', completed: 'completed', failed: 'failed', declined: 'declined' }[s] || camel(s));
const usage = u => {
  const t = { inputTokens: u?.input_tokens ?? 0, cachedInputTokens: u?.cached_input_tokens ?? 0, outputTokens: u?.output_tokens ?? 0,
    reasoningOutputTokens: u?.reasoning_output_tokens ?? 0 };
  t.totalTokens = t.inputTokens + t.outputTokens;
  return { total: t, last: t, modelContextWindow: null };
};
const turnError = message => ({ message, codexErrorInfo: 'other', additionalDetails: null, misalignment: null });

/** The app-server messages one transcript line stands for. */
function translate(v, thread, turn, cwd) {
  if (v.method || v.id !== undefined) {
    // "$THREAD" and "$TURN", and the recordings' "{{SESSION}}" (fixtures/harness-compaction), are this thread and turn.
    const text = JSON.stringify(v).split('"$THREAD"').join(JSON.stringify(thread)).split('"{{SESSION}}"').join(JSON.stringify(thread)).split('"$TURN"').join(JSON.stringify(turn));
    return [JSON.parse(text)];
  }
  const done = { threadId: thread, turn: { id: turn, status: 'completed', error: null } };
  switch (v.type) {
    case 'thread.started': return [];
    case 'turn.started': return [{ method: 'turn/started', params: { threadId: thread, turn: { id: turn } } }];
    case 'turn.completed': return [{ method: 'thread/tokenUsage/updated', params: { threadId: thread, turnId: turn, tokenUsage: usage(v.usage) } },
      { method: 'turn/completed', params: done }];
    case 'turn.failed': return [{ method: 'turn/completed', params: { threadId: thread, turn: { id: turn, status: 'failed', error: turnError(v.error?.message || 'turn failed') } } }];
    case 'error': {
      const retrying = /^Reconnecting\.\.\./.test(v.message || '');
      return [{ method: 'error', params: { error: retrying ? { message: v.message, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: null } }, additionalDetails: null, misalignment: null } : turnError(v.message),
        willRetry: retrying, threadId: thread, turnId: turn } }];
    }
  }
  if (!/^item\.(started|completed)$/.test(v.type)) return [];
  const method = v.type === 'item.completed' ? 'item/completed' : 'item/started';
  const i = v.item || {};
  let item;
  switch (i.type) {
    case 'agent_message': item = { type: 'agentMessage', id: i.id, text: i.text }; break;
    case 'reasoning': item = { type: 'reasoning', id: i.id, summary: [i.text], content: [] }; break;
    case 'command_execution': item = { type: 'commandExecution', id: i.id, command: i.command, cwd, status: status(i.status),
      exitCode: i.exit_code ?? null, aggregatedOutput: i.aggregated_output ?? null }; break;
    case 'file_change': item = { type: 'fileChange', id: i.id, status: status(i.status),
      changes: (i.changes || []).map(c => ({ path: c.path, kind: { type: c.kind } })) }; break;
    case 'mcp_tool_call': item = { type: 'mcpToolCall', id: i.id, server: i.server, tool: i.tool, status: status(i.status) }; break;
    case 'web_search': item = { type: 'webSearch', id: i.id, query: i.query }; break;
    case 'collab_tool_call': item = { type: 'collabAgentToolCall', id: i.id, tool: camel(i.tool), status: status(i.status),
      senderThreadId: i.sender_thread_id || thread, receiverThreadIds: i.receiver_thread_ids || [], prompt: i.prompt ?? null,
      agentsStates: i.agents_states || {} }; break;
    case 'error': return [{ method: 'warning', params: { threadId: thread, message: i.message } }];
    default: return [];
  }
  return [{ method, params: { threadId: thread, turnId: turn, item } }];
}

require('./app-server-transport').serve(process.argv, out => {
  let thread = recordedThread, cwd = process.cwd(), timer = null, turn = null;
  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  return {
    close: stop,
    onLine(line) {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (m.method === 'initialize') out({ id: m.id, result: { userAgent: 'replay-fixture' } });
      else if (m.method === 'thread/start' || m.method === 'thread/resume') {
        thread = m.params?.threadId || recordedThread;
        if (m.params?.cwd) cwd = m.params.cwd;
        out({ id: m.id, result: { thread: { id: thread }, model: 'replay' } });
        out({ method: 'thread/started', params: { thread: { id: thread, parentThreadId: null } } });
      } else if (m.method === 'turn/start') {
        turn = `replay-turn-${Date.now()}`;
        out({ id: m.id, result: { turn: { id: turn, status: 'inProgress' } } });
        let i = 0, ended = false;
        const tick = () => {
          if (i === Math.floor(lines.length / 2) && process.env.REPLAY_WRITE) {
            const [rel, content] = process.env.REPLAY_WRITE.split('=');
            fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
            fs.appendFileSync(path.join(cwd, rel), content + '\n');
          }
          // REPLAY_HOLD: the last line waits until this file exists, so a test decides when the
          // turn ends instead of racing a delay.
          if (i === lines.length - 1 && process.env.REPLAY_HOLD && !fs.existsSync(process.env.REPLAY_HOLD)) {
            timer = setTimeout(tick, 20); return;
          }
          if (i >= lines.length) {
            // A transcript that never ended its turn: the server goes away without ending it, as a
            // process that stopped would (its connections close; the turn is never completed).
            timer = null;
            if (!ended) process.exit(Number(process.env.REPLAY_EXIT || 0));
            return;
          }
          let v; try { v = JSON.parse(lines[i++].split('/WORKSPACE').join(cwd)); } catch { timer = setTimeout(tick, delay); return; }
          for (const message of translate(v, thread, turn, cwd)) {
            if (message.method === 'turn/completed') ended = true;
            out(message);
          }
          timer = ended ? null : setTimeout(tick, delay);
        };
        tick();
      } else if (m.method === 'turn/interrupt') {
        stop();
        out({ id: m.id, result: {} });
        out({ method: 'turn/completed', params: { threadId: thread, turn: { id: m.params?.turnId || turn, status: 'interrupted', error: null } } });
      } else if (m.id !== undefined && m.method) out({ id: m.id, error: { code: -32601, message: `${m.method} is not in this fixture` } });
    },
  };
});
