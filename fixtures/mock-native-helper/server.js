#!/usr/bin/env node
// Synthetic loopback provider only. Never executes the helper or reads credentials.
const fs = require('fs'), http = require('http'), path = require('path'), crypto = require('crypto');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let calls = 0;
const strings = value => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 8 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer fixture') throw Error('unexpected mock provider route or credential');
      const body = JSON.parse(raw), phase = ++calls;
      if (phase > (config.compose ? 4 : 3)) throw Error('unexpected extra model request');
      let message = { role: 'assistant', content: null }, finish = 'tool_calls', helper;
      if (phase === 1) {
        if (!body.tools?.some(t => t.function?.name === 'skill')) throw Error('native skill tool unavailable');
        message.tool_calls = [{ id: 'call_cli_skill', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ name: 'babysit-pr' }) } }];
      } else if (phase === 2) {
        const text = strings(body.messages.filter(m => m.role === 'tool')).join('\n');
        helper = text.match(/\/(?:private\/)?tmp\/[^\s<>"']+\/scripts\/pr-wait/)?.[0];
        if (!helper) {
          const base = text.match(/Base directory for this skill:\s*(?:file:\/\/)?([^\s<>]+)/)?.[1];
          if (base) helper = path.join(base, 'scripts/pr-wait');
        }
        if (!helper || !path.resolve(helper).startsWith(path.resolve(config.home, 'runs') + path.sep)) throw Error('helper path absent from native on-demand result or outside owned run');
        if (crypto.createHash('sha256').update(fs.readFileSync(helper)).digest('hex') !== config.helper_sha256) throw Error('staged helper differs from reviewed pin');
        const command = quote(helper) + ' --help && printf qualified-once >> ' + quote(config.witness);
        message.tool_calls = [{ id: 'call_cli_helper', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command, description: 'Print pinned helper help only' }) } }];
      } else if (phase === 3 && config.compose) {
        message.tool_calls = [{ id: 'call_composed_cargo', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'cargo test --offline --color never -- --test-threads=1', description: 'Run private offline tests once' }) } }];
      } else {
        message.content = 'Local helper fixture complete.'; finish = 'stop';
      }
      fs.appendFileSync(config.capture, JSON.stringify({ phase, body, helper }) + '\n');
      const base = { id: 'chatcmpl_cli_' + phase, object: 'chat.completion', created: 1, model: 'mock-coder', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
      let response, mime;
      if (body.stream) {
        const delta = { ...message }; if (delta.tool_calls) delta.tool_calls[0].index = 0;
        response = 'data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] }) + '\n\ndata: [DONE]\n\n';
        mime = 'text/event-stream';
      } else {
        response = JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: finish }] }); mime = 'application/json';
      }
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': Buffer.byteLength(response) }); res.end(response);
    } catch (error) {
      fs.appendFileSync(config.errors, String(error.message) + '\n');
      res.writeHead(500); res.end('isolated fixture contract failed');
    }
  });
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(config.port_file, String(server.address().port)));
