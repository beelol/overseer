// An agent's reply box, as Claude Code's prompt behaves (daily-use audit), as the page
// renders it (no VS Code, no daemon):
//   - Up in an empty box brings back the owner's earlier messages to this agent, newest first, never
//     Overseer's; Down goes back towards an empty box; with words typed, Up and Down move the caret;
//   - Shift+Tab moves to the next permission mode: Ask first, Accept edits, Plan only (this message),
//     Auto, then Ask first again, changing the agent's own mode as its menu does;
//   - a request card names a file inside the agent's worktree from the repository's root, with the
//     whole path as its tooltip, and a file outside the worktree in full.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

function page(scripts, body) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of scripts) w.eval(media(name));
  return w;
}

{
  const w = page(['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'pending-requests.js', 'conversation.js', 'chat.js'], '<main id="root"></main>');
  try {
    const posted = [];
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: m => posted.push(m), mode: 'panel' });
    const run = { id: 'r-1', title: 'cart', status: 'completed', harness: 'claude', capabilities: {} };
    chat.setRun({ run, active: false, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'Fix the cart total', workspace: { path: '/work/trees/cart' } });
    const ev = (seq, kind, payload, source = 'daemon') => ({ event: { seq, run_id: 'r-1', kind, source, payload, ts_ms: Date.now() + seq } });
    chat.events([ev(1, 'turn_started', { turn: { n: 1, prompt: 'Fix the cart total' } }), ev(2, 'turn_done', { ok: true }),
      ev(3, 'turn_started', { turn: { n: 2, prompt: 'From Overseer: rebase onto main' } }), ev(4, 'turn_done', { ok: true }),
      ev(5, 'turn_started', { turn: { n: 3, prompt: 'Now add a test' } }), ev(6, 'steered', { text: 'use the fixture data', id: 's-1' }, 'user'), ev(7, 'turn_done', { ok: true })]);
    const key = (k, opts = {}) => { const e = new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts }); chat.prompt.dispatchEvent(e); return e.defaultPrevented; };
    assert.equal(chat.prompt.value, '');
    assert.equal(key('ArrowUp'), true, 'Up in an empty box is taken');
    assert.equal(chat.prompt.value, 'use the fixture data', 'the newest message first');
    key('ArrowUp'); assert.equal(chat.prompt.value, 'Now add a test');
    key('ArrowUp'); assert.equal(chat.prompt.value, 'Fix the cart total', "Overseer's own message is skipped");
    key('ArrowUp'); assert.equal(chat.prompt.value, 'Fix the cart total', 'the oldest stays');
    key('ArrowDown'); assert.equal(chat.prompt.value, 'Now add a test');
    key('ArrowDown'); key('ArrowDown'); assert.equal(chat.prompt.value, '', 'Down past the newest empties the box');
    chat.prompt.value = 'half typed'; chat.prompt.dispatchEvent(new w.Event('input'));
    assert.equal(key('ArrowUp'), false, 'with words typed, Up is the caret\'s');
    assert.equal(chat.prompt.value, 'half typed');
    chat.prompt.value = ''; chat.prompt.dispatchEvent(new w.Event('input'));
    // A message just sent comes back first, before the daemon has said it.
    chat.prompt.value = 'and update the changelog'; chat.prompt.dispatchEvent(new w.Event('input'));
    key('Enter');
    assert.equal(chat.prompt.value, '');
    key('ArrowUp'); assert.equal(chat.prompt.value, 'and update the changelog');
    key('ArrowDown');
    console.log('PASS Up recalls the owner\'s earlier messages to this agent, newest first');

    // Shift+Tab: the next permission mode, changed on the agent at once (Plan only is this message's).
    posted.length = 0;
    chat.tools.setLive('manual');
    const cycle = () => { assert.equal(key('Tab', { shiftKey: true }), true, 'Shift+Tab is taken'); return { live: chat.tools.state.live, mode: chat.tools.state.mode }; };
    assert.deepEqual(cycle(), { live: 'acceptEdits', mode: '' });
    assert.deepEqual(posted.pop(), { type: 'runMode', mode: 'acceptEdits' });
    assert.deepEqual(cycle(), { live: 'acceptEdits', mode: 'plan' }, 'Plan only is for this message');
    assert.equal(posted.length, 0, 'Plan only changes nothing on the agent');
    assert.deepEqual(cycle(), { live: 'auto', mode: '' });
    assert.deepEqual(posted.pop(), { type: 'runMode', mode: 'auto' });
    assert.deepEqual(cycle(), { live: 'manual', mode: '' });
    assert.deepEqual(posted.pop(), { type: 'runMode', mode: 'manual' });
    // OpenCode has no modes to move between: Shift+Tab is left alone.
    chat.setRun({ run: { ...run, id: 'r-2', harness: 'opencode' }, active: false, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'x', workspace: { path: '/work/trees/other' } });
    assert.equal(key('Tab', { shiftKey: true }), false, 'no modes, no change');
    console.log('PASS Shift+Tab moves to the next permission mode');
  } finally { w.close(); }
}

// A request card's path, from the repository's root when it is inside the agent's worktree.
{
  const w = page(['ui.js', 'pending-requests.js'], '<main id="host"></main>');
  try {
    const cards = new w.OverseerNativeRequests(w.document.getElementById('host'), () => {}, 'run-a');
    cards.root = '/work/trees/cart';
    const tool = (key, target) => ({ key, revision: 1, run_id: 'run-a', process_run_id: 'run-a', family: 'tool', lifecycle: 'pending', reason_code: 'ready',
      capability: { name: 'Write' }, target, agent: { run_id: 'run-a', harness: 'claude' }, choices: [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once' }] });
    cards.snapshot([tool('inside', '/work/trees/cart/src/cart.js'), tool('outside', '/etc/hosts'), tool('sibling', '/work/trees/cart-old/a.js')]);
    const target = key => w.document.querySelector(`[data-native-request="${key}"] .native-target`);
    assert.equal(target('inside').textContent, 'src/cart.js');
    assert.equal(target('inside').title, '/work/trees/cart/src/cart.js', 'the whole path is the tooltip');
    assert.equal(target('outside').textContent, '/etc/hosts', 'outside the worktree: in full');
    assert.equal(target('sibling').textContent, '/work/trees/cart-old/a.js', 'a folder that only starts the same is outside');
    console.log('PASS a request card names a worktree file from the repository root');
  } finally { w.close(); }
}
