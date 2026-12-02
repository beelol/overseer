#!/usr/bin/env node
// MOCK MODEL RESPONSES, not a real model: a localhost Responses API endpoint for the pinned Codex
// app server. It appends every request body to $LOG and answers one assistant message "ok".
const http = require('http'), fs = require('fs');
http.createServer((q, r) => {
  let b = ''; q.on('data', c => b += c); q.on('end', () => {
    fs.appendFileSync(process.env.LOG, JSON.stringify({ url: q.url, body: b ? JSON.parse(b) : null }) + '\n');
    if (!q.url.includes('responses')) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (t, d) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    ev('response.created', { response: { id: 'resp_1' } });
    ev('response.output_item.done', { item: { type: 'message', role: 'assistant', id: 'msg_1', content: [{ type: 'output_text', text: 'ok' }] } });
    ev('response.completed', { response: { id: 'resp_1', usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    r.end();
  });
}).listen(Number(process.env.PORT), '127.0.0.1');
