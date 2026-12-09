// An agent's chat follows the newest message (the page as rendered: no app, no daemon):
//   - a chat at the end stays at the end when the bottom bar grows (a queued message, Stop) or the
//     messages change size;
//   - a scroll event that arrives after the content grew does not let go of the end;
//   - a chat the owner scrolled up stays where it is and shows "Latest".
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');
const CHAT = ['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js'];

function page() {
  const dom = new JSDOM('<body><main id="root"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  const observers = [];
  w.ResizeObserver = class { constructor(changed) { this.changed = changed; this.watched = []; observers.push(this); } observe(target) { this.watched.push(target); } disconnect() {} };
  for (const name of CHAT) w.eval(media(name));
  return { w, observers };
}

/** jsdom lays nothing out: the scroll box gets a viewport height, a content height and a clamped position. */
function layout(scroll, box) {
  const max = () => Math.max(0, box.full - box.height);
  Object.defineProperty(scroll, 'clientHeight', { get: () => box.height });
  Object.defineProperty(scroll, 'scrollHeight', { get: () => box.full });
  Object.defineProperty(scroll, 'scrollTop', { get: () => Math.min(box.top, max()), set: value => { box.top = Math.max(0, Math.min(value, max())); } });
}

// ---------- The rule itself.
{
  const { w } = page();
  try {
    const follows = w.OverseerChat.follows;
    assert.equal(follows(false, { top: 2370, lastTop: 2000, height: 600, full: 3000 }), true, 'within 40 px of the end is the end');
    assert.equal(follows(true, { top: 2400, lastTop: 2400, height: 480, full: 3000 }), true, 'a taller bottom bar is not the owner scrolling up');
    assert.equal(follows(true, { top: 2400, lastTop: 2400, height: 600, full: 3200 }), true, 'nor are taller messages');
    assert.equal(follows(true, { top: 2100, lastTop: 2400, height: 600, full: 3000 }), false, 'scrolling up lets go');
    assert.equal(follows(false, { top: 2200, lastTop: 2100, height: 600, full: 3000 }), false, 'scrolling down short of the end does not pin');
    console.log('PASS rule: the end pins the chat and only scrolling up lets go');
  } finally { w.close(); }
}

// ---------- The chat, with sizes changing under it.
{
  const { w, observers } = page();
  try {
    const chat = new w.OverseerChat(w.document.getElementById('root'), { post: () => {}, mode: 'panel' });
    const box = { height: 600, full: 600, top: 0 };
    layout(chat.scroll, box);
    const resize = () => { for (const observer of observers) observer.changed([]); };
    const scrollEvent = () => chat.scroll.dispatchEvent(new w.Event('scroll'));
    const atEnd = () => box.top === box.full - box.height;

    const watched = observers.flatMap(observer => observer.watched);
    assert.ok(watched.includes(chat.scroll), 'the chat watches the size of its viewport (the bottom bar takes from it)');
    assert.ok(watched.includes(chat.convEl.parentElement), 'and the size of its messages');

    const run = { id: 'r-1', title: 'busy agent', status: 'running', harness: 'claude', capabilities: { steer: "unsupported (this agent can't take messages mid-turn): queued for after the turn" } };
    const busy = { run, active: true, interruptSupported: true, trusted: true, followUpSupported: true, prompt: 'work' };
    chat.setRun(busy);
    box.full = 3000;
    chat.history([], false);
    assert.ok(atEnd(), 'a chat opens at its end');
    assert.equal(chat.jump.hidden, true);

    // A second message queues: the bottom bar grows by the queue's rows.
    chat.setRun({ ...busy, queued: { messages: [{ id: 7, text: 'and one more thing for later' }] } });
    assert.equal(chat.queuedEl.hidden, false, 'the queued message shows above the reply box');
    box.height = 480;
    resize();
    assert.ok(atEnd(), 'the chat stays at the end when the bottom bar grows');
    scrollEvent();
    assert.equal(chat.stick, true);
    assert.equal(chat.jump.hidden, true, 'no "Latest" over the newest message');

    // Stop: the queue goes, the status row comes, the answer grows.
    chat.setRun({ ...busy, active: false, run: { ...run, status: 'interrupted' } });
    box.height = 560; box.full = 3120;
    resize();
    assert.ok(atEnd(), 'the chat stays at the end after Stop');

    // The scroll event of that move arrives after more content: the chat does not let go.
    box.full = 3400;
    scrollEvent();
    assert.equal(chat.stick, true, 'content that grew before the scroll event is not the owner scrolling up');
    assert.equal(chat.jump.hidden, true);
    resize();
    assert.ok(atEnd());

    // The grid opens beside the chat: narrower, so the same messages are taller.
    box.full = 4100;
    resize();
    assert.ok(atEnd(), 'the chat stays at the end when its messages rewrap');

    // The owner scrolls up to read: the chat stays there, with "Latest".
    chat.scroll.scrollTop = box.top - 900;
    scrollEvent();
    assert.equal(chat.stick, false);
    assert.equal(chat.jump.hidden, false, '"Latest" shows once the owner scrolled up');
    const reading = box.top;
    chat.setRun({ ...busy, queued: { messages: [{ id: 8, text: 'queued while reading' }] } });
    box.height = 480; box.full = 4300;
    resize();
    scrollEvent();
    assert.equal(box.top, reading, 'a chat scrolled up stays where it is');
    assert.equal(chat.jump.hidden, false);
    assert.equal(chat.state().stick, false);

    // Scrolling down a little is still reading; "Latest" goes back to the end and follows again.
    chat.scroll.scrollTop = reading + 200;
    scrollEvent();
    assert.equal(chat.stick, false);
    chat.jump.click();
    assert.ok(atEnd(), '"Latest" goes to the end');
    box.full = 4600;
    resize();
    assert.ok(atEnd(), 'and the chat follows again');
    assert.equal(chat.jump.hidden, true);

    // Raw output opens at its start, not its end.
    chat.raw({ lines: [{ s: 'out', d: 'line' }] });
    assert.equal(chat.stick, false, 'raw output is read from its start');
    console.log('PASS chat: at the end it stays at the end through size changes; scrolled up it stays put with "Latest"');
  } finally { w.close(); }
}
