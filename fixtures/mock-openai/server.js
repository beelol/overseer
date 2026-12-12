#!/usr/bin/env node
// Deterministic OpenAI-compatible Chat Completions mock (MOCK MODEL RESPONSES, not a real
// model). Used to exercise the real OpenCode harness and Overseer's OpenCode adapter
// without paid tokens. Behaviour is keyed off the latest user text:
//   "CHILD: ..."            -> plain text "hi from child" (runs inside a native task child)
//   contains "delegate"     -> tool call `task` spawning a subagent, then "done"
//   contains "write <file>" -> tool call `write` creating <file> in the working directory, then "done"
//   contains "bashnoise"     -> one Bash call with large deterministic output, then "done"
//   contains "slow"         -> streams one word per second for 60 seconds (interrupt tests)
//   "useskill <name>"      -> tool call `skill` loading <name>, then "done"
//   contains "sequence N"   -> N `edit` tool calls alternating a.txt/b.txt at distant lines
//   contains "sequence3 N"  -> the same across a.txt, b.txt and c.txt
//                              ("L<n>: original" -> "L<n>: agent edit <k>"), paced by MOCK_STEP_DELAY_MS
//   anything else           -> "hello from mock"
// Every request is appended to $MOCK_LOG (JSON lines) for evidence.
const http = require('http');
const fs = require('fs');

const port = Number(process.env.MOCK_PORT || 0);
const logFile = process.env.MOCK_LOG;
let markers = {};
try { markers = JSON.parse(process.env.MOCK_MARKERS_JSON || '{}'); } catch {}
let counter = 0;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(c => c.text || '').join('');
  return '';
}

function plan(body) {
  const messages = body.messages || [];
  const last = messages[messages.length - 1] || {};
  const system = messages.filter(m => m.role === 'system').map(m => textOf(m.content)).join('\n');
  const cwd = (system.match(/Working directory:\s*(\S+)/) || [])[1] || process.cwd();
  const users = messages.filter(m => m.role === 'user');
  const user = textOf(users[users.length - 1]?.content);
  // "sequence3 N" cycles three files (a.txt, b.txt, c.txt); "sequence N" alternates a.txt/b.txt.
  const three = /sequence3 \d+/i.test(user);
  const sequence = user.match(/sequence3? (\d+)/i);
  if (sequence && (body.tools || []).some(t => t.function?.name === 'edit')) {
    const lastUser = messages.lastIndexOf(users[users.length - 1]);
    const done = messages.slice(lastUser).filter(m => m.role === 'tool').length;
    if (done < Number(sequence[1])) {
      const lines = [20, 280, 60, 240, 150, 200, 100, 30, 260, 180];
      const line = lines[done % lines.length] + Math.floor(done / lines.length);
      const file = `${cwd}/${three ? ['a.txt', 'b.txt', 'c.txt'][done % 3] : done % 2 ? 'b.txt' : 'a.txt'}`;
      const reviewGate = /^sequence 12$/i.test(user) && process.env.MOCK_REVIEW_DIFFS_GATE;
      // Keep a new, observable edit reserved for the explicit Follow return.
    const followGate = three && (done <= 6 || done === 12 || done === 13) && process.env.MOCK_FOLLOW_STEP_GATE;
      return { tool: 'edit', args: { filePath: file, oldString: `L${line}: original`, newString: `L${line}: agent edit ${done + 1}` },
        pace: !reviewGate && !followGate, gate: followGate ? `${followGate}.${done}` : done === 1 ? reviewGate : undefined };
    }
    return { text: `done after ${done} edits` };
  }
  // Optional private qualification gate: the grandchild reports its own real read and edit.
  if (process.env.MOCK_CHILD_FOLLOW_GATE && /CHILD: reply with hi/.test(user)) {
    const done = messages.slice(messages.lastIndexOf(users[users.length - 1])).filter(m => m.role === 'tool').length;
    if (!done) return { tool: 'read', args: { filePath: `${cwd}/a.txt`, offset: 88, limit: 3 }, gate: process.env.MOCK_CHILD_FOLLOW_GATE };
    if (done === 1) return { tool: 'edit', args: { filePath: `${cwd}/b.txt`, oldString: 'L270: original', newString: 'L270: native grandchild edit' }, gate: process.env.MOCK_CHILD_FOLLOW_GATE + '.edit', pace: true };
    return { text: 'hi from child after its own read and edit' };
  }
  const skill = user.match(/useskill\s+([\w-]+)/i);
  if (skill && last.role !== 'tool' && (body.tools || []).some(t => t.function?.name === 'skill')) return { tool: 'skill', args: { name: skill[1] } };
  if (last.role === 'tool') return { text: /roster/i.test(user) ? 'roster says: ' + textOf(last.content).split('\n')[0].slice(0, 120) : 'done' };
  if (/bashnoise/i.test(user) && (body.tools || []).some(t => t.function?.name === 'bash')) {
    return { tool: 'bash', args: { command: "yes 'running tests' | head -n 80; printf 'warning: keep this café λ warning\\ntest result: ok. 120 passed; 0 failed; 3 skipped\\n'", description: 'Emit deterministic test output' } };
  }
  if (/CHILD: delegate/.test(user) && (body.tools || []).some(t => t.function?.name === 'task')) {
    return { tool: 'task', args: { description: 'grandchild hi', prompt: 'CHILD: reply with hi', subagent_type: 'general' } };
  }
  if (/CHILD:/.test(user)) return { text: 'hi from child' };
  // "roster" -> calls Overseer's MCP tool (OpenCode names it <server>_<tool>), then repeats its first line.
  const roster = (body.tools || []).find(t => /overseer.*roster/.test(t.function?.name || ''));
  if (/roster/i.test(user) && roster) return { tool: roster.function.name, args: {} };
  if (/delegate twice/i.test(user) && (body.tools || []).some(t => t.function?.name === 'task')) {
    return { tool: 'task', args: { description: 'child that delegates', prompt: 'CHILD: delegate once more', subagent_type: 'general' } };
  }
  if (/delegate/i.test(user) && (body.tools || []).some(t => t.function?.name === 'task')) {
    return { tool: 'task', args: { description: 'say hi', prompt: 'CHILD: reply with hi', subagent_type: 'general' } };
  }
  const write = user.match(/write\s+([\w./-]+)/i);
  if (write && (body.tools || []).some(t => t.function?.name === 'write')) {
    const file = write[1].startsWith('/') ? write[1] : `${cwd}/${write[1]}`;
    return { tool: 'write', args: { filePath: file, content: `hello from mock turn ${users.length}\n` } };
  }
  if (/slow/i.test(user)) return { text: Array.from({ length: 60 }, (_, i) => `word${i} `), slow: true };
  if (/title|summar/i.test(system) && !body.tools?.length) return { text: 'Mock task' };
  return { text: 'hello from mock' };
}

function chunk(id, delta, finish = null) {
  return `data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'mock-coder', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-coder', object: 'model' }] }));
    return;
  }
  let raw = '';
  req.on('data', d => { raw += d; });
  req.on('end', async () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch {}
    const p = plan(body);
    if (p.gate) {
      const deadline = Date.now() + 60000;
      while (!fs.existsSync(p.gate) && !res.destroyed && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
      if (res.destroyed) return;
      if (!fs.existsSync(p.gate)) { res.writeHead(504, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Private fixture gate expired' })); return; }
    }
    if (p.pace) await new Promise(r => setTimeout(r, Number(process.env.MOCK_STEP_DELAY_MS || 1500)));
    const id = `mock-${++counter}`;
    const lastContent = textOf((body.messages || []).slice(-1)[0]?.content);
    const markerHits = Object.fromEntries(Object.entries(markers).map(([name, marker]) => [name, raw.includes(marker)]));
    if (logFile) fs.appendFileSync(logFile, JSON.stringify({ t: Date.now(), id, url: req.url, stream: !!body.stream, last: (body.messages || []).slice(-1)[0]?.role, tools: (body.tools || []).map(tool => tool.function?.name).filter(Boolean), plan: p.tool || (p.slow ? 'slow' : 'text'), last_content_bytes: Buffer.byteLength(lastContent), saw_compressed_result: lastContent.includes('[Compressed tool result'), saw_duplicate_raw_lines: lastContent.includes('running tests\nrunning tests'), marker_hits: markerHits }) + '\n');
    if (process.env.MOCK_HTTP_STATUS === '503') {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'controlled upstream unavailable', type: 'service_unavailable' } }));
      return;
    }
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      const message = p.tool ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${counter}`, type: 'function', function: { name: p.tool, arguments: JSON.stringify(p.args) } }] }
        : { role: 'assistant', content: Array.isArray(p.text) ? p.text.join('') : p.text };
      res.end(JSON.stringify({ id, object: 'chat.completion', model: 'mock-coder', choices: [{ index: 0, message, finish_reason: p.tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    let closed = false;
    req.on('close', () => { closed = true; });
    res.write(chunk(id, { role: 'assistant', content: '' }));
    if (p.tool) {
      res.write(chunk(id, { tool_calls: [{ index: 0, id: `call_${counter}`, type: 'function', function: { name: p.tool, arguments: '' } }] }));
      res.write(chunk(id, { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(p.args) } }] }));
      res.write(chunk(id, {}, 'tool_calls'));
    } else {
      const parts = Array.isArray(p.text) ? p.text : [p.text];
      for (const part of parts) {
        if (closed) return;
        res.write(chunk(id, { content: part }));
        if (p.slow) await new Promise(r => setTimeout(r, 1000));
      }
      res.write(chunk(id, {}, 'stop'));
    }
    res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: 'mock-coder', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
server.listen(port, '127.0.0.1', () => {
  const actual = server.address().port;
  // Written whole (a temporary file renamed into place): a reader that sees the file sees the port.
  if (process.env.MOCK_PORT_FILE) { fs.writeFileSync(process.env.MOCK_PORT_FILE + '.tmp', String(actual)); fs.renameSync(process.env.MOCK_PORT_FILE + '.tmp', process.env.MOCK_PORT_FILE); }
  console.log(`mock-openai listening on 127.0.0.1:${actual}`);
});
