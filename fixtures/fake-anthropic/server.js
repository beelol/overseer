#!/usr/bin/env node
// SYNTHETIC Anthropic Messages API for running the real Claude Code CLI with no account and no
// paid turn: point ANTHROPIC_BASE_URL at it with a throwaway ANTHROPIC_API_KEY and CLAUDE_CONFIG_DIR.
// It records every request body (JSON lines in FAKE_ANTHROPIC_LOG) and answers from a script:
// FAKE_ANTHROPIC_SCRIPT is a JSON array of replies, one per main-conversation request, each either
// {"text": "..."} or {"tool": {"name": "...", "input": {...}}}; after the script, it answers "Done.".
// Requests that are not the main conversation (titles, summaries, quota probes) get a short text.
// FAKE_ANTHROPIC_PER_CONVERSATION=1 picks the reply by the conversation's own assistant turns, so
// agents running at once each follow the script. A reply with "delay_ms" is held that long.
// `${CWD}` in a scripted tool input is the session's working directory and `${PLAN_FILE}` the plan
// file Claude Code names in plan mode, both as Claude Code states them to the model.
// FAKE_ANTHROPIC_HOLD_STEP=N with FAKE_ANTHROPIC_HOLD_FILE: the Nth main reply (from 1) waits until
// that file exists, so a test decides when the conversation goes on instead of racing a delay.
// Prints "listening <port>" once ready. Usage: node server.js [port]
const http = require('http');
const fs = require('fs');
const script = JSON.parse(process.env.FAKE_ANTHROPIC_SCRIPT || '[]');
const log = process.env.FAKE_ANTHROPIC_LOG;
let step = 0;

function sse(res, events) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const [event, data] of events) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
}
async function reply(body, res) {
  const main = Array.isArray(body.tools) && body.tools.length > 0;
  const own = (body.messages || []).filter(m => m.role === 'assistant').length;
  const at = process.env.FAKE_ANTHROPIC_PER_CONVERSATION === '1' ? own : step;
  if (main) step++;
  let item = main ? (script[at] || { text: 'Done.' }) : { text: 'Fixture.' };
  const hold = process.env.FAKE_ANTHROPIC_HOLD_FILE;
  if (main && hold && step === Number(process.env.FAKE_ANTHROPIC_HOLD_STEP)) while (!fs.existsSync(hold)) await new Promise(r => setTimeout(r, 50));
  if (item.delay_ms) {
    const { delay_ms, ...rest } = item;
    return setTimeout(() => send(body, res, rest), delay_ms);
  }
  send(body, res, item);
}
function send(body, res, item) {
  const said = JSON.stringify(body);
  const cwd = (said.match(/Primary working directory: ([^\\"]+?)(?:\\n|")/) || [])[1];
  const planFile = (said.match(/create your plan at (\/[^\s\\"]+?\.md) using the Write tool/) || [])[1];
  if (item.tool) {
    let input = JSON.stringify(item.tool);
    if (cwd) input = input.split('${CWD}').join(cwd);
    if (planFile) input = input.split('${PLAN_FILE}').join(planFile);
    item = { tool: JSON.parse(input) };
  }
  const id = 'msg_fake_' + Date.now() + '_' + step;
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const start = ['message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model: body.model || 'fixture', content: [], stop_reason: null, stop_sequence: null, usage } }];
  let blocks, stop;
  if (item.tool) {
    const toolId = 'toolu_fake_' + step;
    blocks = [
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: toolId, name: item.tool.name, input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(item.tool.input || {}) } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ];
    stop = 'tool_use';
  } else {
    blocks = [
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: item.text } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ];
    stop = 'end_turn';
  }
  const end = [
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  if (body.stream === false) {
    res.writeHead(200, { 'content-type': 'application/json' });
    const content = item.tool ? [{ type: 'tool_use', id: 'toolu_fake_' + step, name: item.tool.name, input: item.tool.input || {} }] : [{ type: 'text', text: item.text }];
    res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model || 'fixture', content, stop_reason: stop, stop_sequence: null, usage }));
    return;
  }
  sse(res, [start, ...blocks, ...end]);
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = { unparsed: raw.slice(0, 2000) }; }
    if (log) fs.appendFileSync(log, JSON.stringify({ method: req.method, url: req.url, body }) + '\n');
    if (req.method === 'POST' && req.url.startsWith('/v1/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ input_tokens: 1 }));
    }
    if (req.method === 'POST' && req.url.startsWith('/v1/messages')) return reply(body, res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
});
server.listen(Number(process.argv[2] || 0), '127.0.0.1', () => console.log('listening ' + server.address().port));
