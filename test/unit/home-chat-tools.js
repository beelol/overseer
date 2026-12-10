// Overseer's chat as its tool, or restricted (daemon overseer/chat_tools.rs): one choice in the
// message box's "…" menu beside the level, checked from the daemon's session, and the host sends
// a pick to the daemon with `overseer.chat_tools`.
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { isTrusted: true, getConfiguration: () => ({ get: (key, fallback) => fallback }) } } : originalLoad.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = originalLoad;

(async () => {
  // The host: one call to the daemon, then the session again.
  const requests = [];
  const center = Object.create(CommandCenter.prototype);
  center.client = { connected: true, request: async (method, params) => { requests.push([method, params]); return {}; } };
  let pushed = 0;
  center.pushOverseer = async () => { pushed += 1; };
  await center.receive({ type: 'overseerChatTools', mode: 'restricted' });
  assert.deepEqual(requests, [['overseer.chat_tools', { mode: 'restricted' }]]);
  assert.equal(pushed, 1, 'the chat reads its session again');

  const dom = new JSDOM('<body><main id="host"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  try {
    w.HTMLElement.prototype.scrollIntoView = function () {};
    for (const name of ['ui.js', 'plain-words.js', 'prompt-tools.js', 'home.js']) w.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8'));
    const posted = [];
    const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => ({ runs: [], attention: [] }) });
    const session = chat_tools => ({ id: 's-1', level: 'ask_first', messages: [], proposals: [], ...(chat_tools ? { chat_tools } : {}) });
    const choice = () => {
      const items = w.OverseerComposerMore();
      const head = items.findIndex(item => item.head === "Overseer's chat");
      assert.ok(head > 0, 'the choice has its own heading in the chat\'s menu');
      assert.equal(items.filter(item => item.head === "Overseer's chat").length, 1, 'in one place');
      return items.slice(head + 1);
    };

    // Until the daemon says otherwise the chat is its full tool.
    home.session(session());
    let [full, restricted, ...rest] = choice();
    assert.deepEqual(rest, [], 'two values and nothing else');
    assert.deepEqual([full.label, restricted.label], ['Full tool', 'Restricted']);
    assert.deepEqual([full.checked, restricted.checked], [true, false]);
    for (const item of [full, restricted]) {
      assert.ok(item.hint && item.hint.length < 70, 'one short gray line says what it means');
      assert.ok(!/harness|daemon|native|MCP/i.test(item.label + item.hint), 'in plain words: ' + item.hint);
    }

    // A pick is posted; nothing is checked until the daemon's session says so.
    restricted.run();
    assert.deepEqual(posted.pop(), { type: 'overseerChatTools', mode: 'restricted' });
    assert.equal(choice()[1].checked, false);
    home.session(session('restricted'));
    [full, restricted] = choice();
    assert.deepEqual([full.checked, restricted.checked], [false, true]);
    full.run();
    assert.deepEqual(posted.pop(), { type: 'overseerChatTools', mode: 'full' });

    // The level's choice is still there, above it.
    assert.ok(w.OverseerComposerMore().some(item => item.id === 'home-level-steer'));
    // Each hint shows whole on its own line, the Auto level's long one too.
    const anchor = w.document.createElement('button'); w.document.body.append(anchor);
    w.OverseerUI.menu(anchor, w.OverseerComposerMore(), { label: 'More options' });
    for (const id of ['home-level-ask-first', 'home-level-steer', 'home-level-auto', 'home-chat-tools-full', 'home-chat-tools-restricted']) {
      assert.ok(w.document.getElementById(id).classList.contains('menu-wrap'), id + ' wraps its hint');
    }
    w.OverseerUI.closeMenu();
    const css = fs.readFileSync(path.resolve(__dirname, '../../extension/media/base.css'), 'utf8');
    assert.match(css, /\.menu-item\.menu-wrap > \.menu-hint \{[^}]*white-space: normal;[^}]*overflow: visible;/, 'a wrapped hint is never cut');
    // The view's own observers finish before the window goes.
    await new Promise(resolve => setImmediate(resolve));
  } finally { w.close(); }
  console.log("Overseer's chat: Full tool or Restricted, one choice in the chat's menu PASS");
})().catch(e => { console.error(e); process.exitCode = 1; });
