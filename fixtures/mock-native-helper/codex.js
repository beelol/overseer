#!/usr/bin/env node
// Local Responses fixture: reads public staged bytes for validation, executes nothing.
const fs = require('fs'), http = require('http'), path = require('path'), crypto = require('crypto');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let calls = 0, skill, helper;
const strings = value => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 8 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.authorization) throw Error('unexpected route or account credential');
      const body = JSON.parse(raw), phase = ++calls;
      if (phase > 3) throw Error('unexpected extra model request');
      const text = strings(body).join('\n');
      if (phase === 1) {
        skill = text.match(/\/(?:private\/)?tmp\/[^\s<>"')]+\/skills\/babysit-pr\/SKILL\.md/)?.[0];
        if (!skill) {
          const alias = text.match(/file:\s*(r\d+)\/babysit-pr\/SKILL\.md/)?.[1];
          const root = alias && text.match(new RegExp('`' + alias + '`\\s*=\\s*`([^`]+)`'))?.[1];
          if (root) skill = path.join(root, 'babysit-pr/SKILL.md');
        }
        if (!skill || !path.resolve(skill).startsWith(path.resolve(config.home, 'runs') + path.sep)) throw Error('private skill absent from native catalog');
        helper = path.join(path.dirname(skill), 'scripts/pr-wait');
        if (crypto.createHash('sha256').update(fs.readFileSync(helper)).digest('hex') !== config.helper_sha256) throw Error('staged helper pin changed');
      }
      fs.appendFileSync(config.capture, JSON.stringify({ phase, body, skill, helper }) + '\n');
      const item = phase < 3 ? { type: 'function_call', call_id: phase === 1 ? 'call_skill_read' : 'call_skill_helper', name: 'exec_command', arguments: JSON.stringify({ cmd: phase === 1 ? 'cat ' + quote(skill) : quote(helper) + ' --help && printf qualified-once >> ' + quote(config.witness), max_output_tokens: 12000, sandbox_permissions: 'require_escalated', justification: phase === 1 ? 'Read the pinned private skill for this local qualification.' : 'Print the pinned private helper usage once.' }) } : { type: 'message', role: 'assistant', id: 'msg_local_helper', content: [{ type: 'output_text', text: 'Local native helper fixture complete.' }] };
      const response = { id: 'resp_native_helper_' + phase };
      const data = event('response.created', { type: 'response.created', response }) + event('response.output_item.done', { type: 'response.output_item.done', item }) + event('response.completed', { type: 'response.completed', response: { ...response, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } });
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(data);
    } catch (error) {
      fs.appendFileSync(config.errors, String(error.message) + '\n');
      res.writeHead(500); res.end('isolated native fixture contract failed');
    }
  });
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(config.port_file, String(server.address().port)));
