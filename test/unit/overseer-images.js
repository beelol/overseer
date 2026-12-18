// Real composer entry points and host relay preserve synthetic PNG content.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
async function composer(entry, text) {
  const dom = new JSDOM('<body><section id="host"></section></body>', { runScripts: 'outside-only' });
  const w = dom.window, posts = [];
  try {
    w.requestAnimationFrame = () => {};
    for (const name of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js', 'prompt-tools.js', 'composer.js']) {
      w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8'));
    }
    const view = w.OverseerComposer.create(w.document.querySelector('#host'), { post: m => posts.push(m) });
    const task = w.document.querySelector('#task');
    view.notice({ kind: 'error', message: 'Test allowance is exhausted' });
    view.onState({ overseerAccount: { harness: 'codex' } });
    await Promise.resolve();
    assert(w.document.querySelector('.composer-note').textContent.includes('allowance is exhausted'),
      'refreshing attachment controls preserves the last delivery error');
    task.value = text;
    task.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert(!w.document.querySelector('.composer-note').textContent.includes('allowance is exhausted'));
    const withImage = entry !== 'text';
    if (withImage) {
      const file = new w.File([Buffer.from(png, 'base64')], 'synthetic.png', { type: 'image/png' });
      const event = new w.Event(entry, { bubbles: true, cancelable: true });
      if (entry === 'change') {
        const input = w.document.querySelector('input[type=file]');
        Object.defineProperty(input, 'files', { value: [file] });
        input.dispatchEvent(event);
      } else {
        Object.defineProperty(event, entry === 'paste' ? 'clipboardData' : 'dataTransfer', { value: { files: [file] } });
        task.dispatchEvent(event);
        assert(event.defaultPrevented);
      }
      const deadline = Date.now() + 5000;
      while (!w.document.querySelector('.attach-chip') && Date.now() < deadline) {
        await new Promise(resolve => w.setTimeout(resolve, 5));
      }
    }
    assert.equal(w.document.querySelectorAll('.attach-chip').length, withImage ? 1 : 0);
    task.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ctrlKey: entry === 'drop' }));
    const sent = posts.find(m => m.type === 'overseerSend');
    assert(sent, entry + ' sends even with only an image');
    if (withImage) assert.equal(sent.images[0].data, png, entry + ' carries bytes');
    else assert.equal(sent.images, undefined, 'text-only payload stays unchanged');
    assert.equal(sent.how, entry === 'drop' ? 'queue' : 'steer');
    assert.equal(w.document.querySelectorAll('.attach-chip').length, 0);
    return sent;
  } finally { w.close(); }
}
async function relay(message) {
  const original = Module._load;
  Module._load = function (name, ...args) {
    return name === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } } : original.call(this, name, ...args);
  };
  let CommandCenter;
  try { ({ CommandCenter } = require('../../extension/src/command-center')); } finally { Module._load = original; }
  const requests = [], notices = [];
  const center = Object.assign(Object.create(CommandCenter.prototype), {
    model: { clientPreferences: { manual: { harness: 'claude', account: 'synthetic' } }, refresh: async () => {} },
    panel: { webview: { postMessage: m => notices.push(m) } }, handlers: {},
    overseerAccount: () => ({ id: 'synthetic' }), pushOverseer: async () => {},
    client: { request: async (method, params) => requests.push({ method, params }) },
  });
  await center.receive(message);
  assert.equal(requests[0].method, 'overseer.send');
  assert.deepEqual(requests[0].params.images, message.images);
  assert.equal(requests[0].params.steer, message.how === 'queue' ? undefined : true);
  center.client.request = async () => { throw new Error('Images unavailable'); };
  await center.receive(message);
  assert(notices.some(m => m.type === 'overseerNotice' && m.message.includes('Images unavailable')));
}
(async () => {
  for (const entry of ['paste', 'drop', 'change', 'text']) await relay(await composer(entry, entry === 'paste' ? '' : 'Inspect this image'));
  console.log('Overseer images: paste, drop, picker, image-only send, host relay and existing failure feedback PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
