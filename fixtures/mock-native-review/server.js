#!/usr/bin/env node
// Deterministic loopback provider: actual native skill/MCP calls, zero paid requests.
const fs = require('fs'), http = require('http');
const cfg = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let phase = 0, selected, child;
const strings = value => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
function object(value, predicate) {
  if (predicate(value)) return value;
  if (typeof value === 'string') { try { return object(JSON.parse(value), predicate); } catch { return; } }
  if (value && typeof value === 'object') for (const item of Object.values(value)) { const found = object(item, predicate); if (found) return found; }
}
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 4 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    try {
      if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer fixture') throw Error('unexpected provider route or credential');
      const body = JSON.parse(raw), step = ++phase;
      if (step > 6) throw Error('unexpected extra provider request');
      const toolMessages = body.messages.filter(m => m.role === 'tool');
      const tool = suffix => { const matches = body.tools.filter(t => t.function?.name.endsWith(suffix)); if (matches.length !== 1) throw Error('required native tool missing or ambiguous: ' + suffix); return matches[0].function.name; };
      let args, name, result, finish = 'tool_calls', message = { role: 'assistant', content: null };
      if (step === 1) { name = tool('skill'); args = { name: cfg.skill_name }; }
      if (step === 2) {
        const pinned = fs.readFileSync(cfg.skill, 'utf8').split('---').slice(2).join('---').trim();
        if (!strings(toolMessages).some(text => text.includes(pinned))) throw Error('actual pinned review skill body missing');
        name = tool('auto_review_routes'); args = {};
      }
      if (step === 3) {
        result = object(toolMessages, value => !!value && Array.isArray(value.routes));
        selected = result?.routes.find(route => route.eligible && route.model === cfg.expected_model);
        if (!selected) throw Error('expected observed review route absent');
        name = tool('auto_review'); args = { work_unit_id: 'native-review-missing', route_id: selected.profile_id + '/missing-model/high', prompt: 'Do not substitute this missing reviewer.' };
      }
      if (step === 4) {
        result = object(toolMessages, value => value?.state === 'paused' && value.work_unit_id === 'native-review-missing');
        if (!result || result.run || result.approved || result.text || result.actions?.includes('choose_manual_route')) throw Error('missing reviewer became a review or alternate launch');
        name = tool('auto_review'); args = { work_unit_id: 'native-review-exact', route_id: selected.route_id, prompt: 'Review the supplied fixture scope read-only. Report only actual findings.' };
      }
      if (step === 5) {
        result = object(toolMessages, value => value?.state === 'dispatched' && value.run?.model === cfg.expected_model);
        if (!result || result.run.profile_id !== selected.profile_id) throw Error('review did not use exact observed account/model');
        child = result.run.id; name = tool('auto_result'); args = { child_run_id: child };
      }
      if (step === 6) {
        result = object(toolMessages, value => value?.state === 'ready' && value.run_id === child);
        if (!result?.text || result.approved || result.score) throw Error('actual child result absent or invented verdict');
        finish = 'stop'; message.content = 'Missing reviewer stayed unavailable. Received the actual fixture reviewer result.';
      } else message.tool_calls = [{ id: 'review_step_' + step, type: 'function', function: { name, arguments: JSON.stringify(args) } }];
      fs.appendFileSync(cfg.capture, JSON.stringify({ phase: step, tool: name, model: selected?.model, child, body }) + '\n');
      const base = { id: 'chatcmpl_review_' + step, object: 'chat.completion', created: 1, model: 'mock-coder', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
      let output, mime;
      if (body.stream) {
        const delta = { ...message }; if (delta.tool_calls) delta.tool_calls[0].index = 0;
        output = 'data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\ndata: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] }) + '\n\ndata: [DONE]\n\n'; mime = 'text/event-stream';
      } else { output = JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: finish }] }); mime = 'application/json'; }
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': Buffer.byteLength(output) }); res.end(output);
    } catch (error) { fs.appendFileSync(cfg.errors, String(error.message) + '\n'); res.writeHead(500); res.end('isolated review fixture contract failed'); }
  });
});
server.listen(0, '127.0.0.1', () => fs.writeFileSync(cfg.port_file, String(server.address().port)));
