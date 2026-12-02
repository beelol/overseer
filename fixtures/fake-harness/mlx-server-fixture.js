#!/usr/bin/env node
const fs = require('fs');
const http = require('http');

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('mlx_lm.server --model MODEL --host HOST --port PORT');
  process.exit(0);
}
const value = flag => args[args.indexOf(flag) + 1];
const host = value('--host') || '127.0.0.1';
const port = Number(value('--port') || 8080);
const model = value('--model') || 'fixture-model';
if (process.env.MLX_FIXTURE_LOG) {
  fs.appendFileSync(process.env.MLX_FIXTURE_LOG, JSON.stringify({
    pid: process.pid, args, host, port, model, cwd: process.cwd(),
    hf_home: process.env.HF_HOME || null,
  }) + '\n');
}
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    res.end(JSON.stringify({ id: 'fixture', object: 'chat.completion', model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'fixture' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'not found' }));
});
server.listen(port, host);
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
