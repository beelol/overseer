// Localhost Responses API mock for skill versions: no account, no paid turn. Each turn's first
// request asks Codex to `cat` the SKILL.md of the skill named by SKILL (found in the skill list
// Codex sends); the request after the command's output gets a short answer. Logs each request.
// Usage: PORT_FILE=<file> LOG=<file> SKILL=<name> node rotation-mock.js
const http = require('http'), fs = require('fs'), path = require('path');
const strings = v => typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const ev = (r, t, d) => r.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
let n = 0;
function skillFile(text) {
  const name = process.env.SKILL;
  const direct = text.match(new RegExp(`(/[^\\s<>"'\`)]+/${name}/SKILL\\.md)`))?.[1];
  if (direct) return direct;
  // Codex may name a root by alias: `r1` = `/path`, then `r1/<name>/SKILL.md`.
  const alias = text.match(new RegExp(`(r\\d+)/${name}/SKILL\\.md`))?.[1];
  const root = alias && text.match(new RegExp('`' + alias + '`\\s*=\\s*`([^`]+)`'))?.[1];
  return root && path.join(root, name, 'SKILL.md');
}
const server = http.createServer((q, r) => {
  let b = '';
  q.on('data', c => b += c);
  q.on('end', () => {
    if (q.method !== 'POST' || !q.url.includes('responses')) { r.writeHead(404); return r.end(); }
    const body = JSON.parse(b);
    const answered = (body.input || []).some(i => i.type === 'function_call_output');
    const file = answered ? null : skillFile(strings(body).join('\n'));
    fs.appendFileSync(process.env.LOG, JSON.stringify({ n: ++n, answered, file, input: body.input }) + '\n');
    r.writeHead(200, { 'content-type': 'text/event-stream' });
    ev(r, 'response.created', { response: { id: 'resp_' + n } });
    const names = (body.tools || []).map(t => t.name);
    if (file) {
      const call = names.includes('exec_command') ? { name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${file}` }) }
        : { name: 'shell', arguments: JSON.stringify({ command: ['cat', file] }) };
      ev(r, 'response.output_item.done', { item: { type: 'function_call', id: 'fc_' + n, call_id: 'call_' + n, ...call } });
    } else {
      ev(r, 'response.output_item.done', { item: { type: 'message', role: 'assistant', id: 'msg_' + n, content: [{ type: 'output_text', text: 'Used.' }] } });
    }
    ev(r, 'response.completed', { response: { id: 'resp_' + n, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
    r.end();
  });
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(process.env.PORT_FILE, String(server.address().port)));
