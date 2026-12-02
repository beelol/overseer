// G3: in the shipped agent chat (every chat script, as the webview loads them), the head's meter
// shows the run's latest `context` reading and "/" in the reply box offers the run's latest
// `harness_commands`, described by the host's answer; a sub-agent's readings are not the agent's.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const root = path.join(__dirname, '../../extension');
const html = fs.readFileSync(path.join(root, 'src/webview-html.js'), 'utf8');
const list = name => JSON.parse(new RegExp(`const ${name} = (\\[[^\\]]*\\])`).exec(html)[1].replace(/'/g, '"'));
const dom = new JSDOM('<main id="r"></main>', { runScripts: 'outside-only' });
try {
  const w = dom.window;
  w.requestAnimationFrame = () => 0;
  for (const name of [...list('SHARED_JS'), ...list('CHAT_JS'), 'agent-chat.js']) w.eval(fs.readFileSync(path.join(root, 'media', name), 'utf8'));
  const posts = [];
  const view = w.OverseerAgentChat.create(w.document.getElementById('r'), { runId: 'r1', vscode: { getState: () => ({}), setState() {}, postMessage: m => posts.push(m) } });
  view.receive({ type: 'run', run: { id: 'r1', harness: 'claude', status: 'done', capabilities: {} }, trusted: true, followUpSupported: true, interruptSupported: true });
  const ev = (seq, run_id, kind, payload) => ({ event: { seq, run_id, kind, payload }, label: '' });
  view.receive({ type: 'history', root: 'r1', events: [
    ev(1, 'r1', 'harness_commands', { harness: 'claude', slash_commands: ['compact', 'review', 'statusline'], skills: [], terminal: ['statusline'] }),
    ev(2, 'r1', 'context', { harness: 'claude', used: 124000, window: 200000, compact_at: 167000, warn_at: 147000 }),
    ev(3, 'child', 'context', { harness: 'claude', used: 199000, window: 200000 })] });
  const meter = w.document.getElementById('agent-chat-context-meter');
  assert.equal(meter.hidden, false);
  assert.equal(meter.parentElement.id, 'meta', 'the meter sits in the chat head');
  assert.equal(meter.textContent, '62% context', "a sub-agent's reading is not the agent's");
  view.receive({ type: 'events', items: [{ root: 'r1', ...ev(4, 'r1', 'context', { harness: 'claude', used: 150000, window: 200000, compact_at: 167000, warn_at: 147000 }) }] });
  assert.equal(meter.dataset.tone, 'warn');
  const prompt = w.document.getElementById('prompt');
  prompt.value = '/'; prompt.setSelectionRange(1, 1); prompt.dispatchEvent(new w.Event('input'));
  const ask = posts.find(p => p.type === 'agentChatAction' && p.message.type === 'slashCommands');
  assert.ok(ask, 'the host is asked for the descriptions');
  view.receive({ type: 'slashCommands', runId: 'r1', seq: ask.message.seq, commands: [{ name: 'compact', description: 'Free up context' }, { name: 'review', description: 'Review a pull request' }] });
  const rows = [...w.document.querySelectorAll('#agent-chat-slash-menu .slash-item')].map(r => [r.dataset.name, r.querySelector('.slash-desc')?.textContent]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [['compact', 'Free up context'], ['review', 'Review a pull request']]);
  console.log('PASS the agent chat shows its context meter in the head and its "/" menu from the run\'s own reports');
} finally { dom.window.close(); }
