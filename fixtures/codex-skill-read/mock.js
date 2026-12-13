// Localhost Responses API mock: the first request asks Codex to read a SKILL.md with its shell tool.
const http = require('http'), fs = require('fs');
let n = 0;
http.createServer((q, r) => {
  let b = ''; q.on('data', c => b += c); q.on('end', () => {
    const body = b ? JSON.parse(b) : null;
    fs.appendFileSync(process.env.LOG, JSON.stringify({ url: q.url, tools: (body?.tools || []).map(t => t.name || t.type) }) + '\n');
    if (!q.url.includes('responses')) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    const ev = (t, d) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
    ev('response.created', { response: { id: 'resp_' + n } });
    const names = (body?.tools || []).map(t => t.name);
    if (n++ === 0) {
      const file = process.env.SKILL_FILE;
      const call = names.includes('exec_command') ? { name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${file}` }) }
        : { name: 'shell', arguments: JSON.stringify({ command: ['cat', file] }) };
      ev('response.output_item.done', { item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', ...call } });
    } else {
      ev('response.output_item.done', { item: { type: 'message', role: 'assistant', id: 'msg_1', content: [{ type: 'output_text', text: 'ok' }] } });
    }
    ev('response.completed', { response: { id: 'resp_' + n, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    r.end();
  });
}).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening'));
