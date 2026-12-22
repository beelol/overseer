// Real composer entry points and host relay preserve synthetic PNG content.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
async function composer(entry, text, direct = false) {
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
    if (direct) {
      view.data({ trusted: true, repos: [{ path: '/example', name: 'Contacts' }],
        accounts: [{ id: 'agent', name: 'Test', harnesses: ['claude'], signedIn: true }],
        harnesses: [{ harness: 'claude', installed: true }], defaults: { account: 'agent', harness: 'claude' } });
      view.setTarget('agent');
    }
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
    if (direct) {
      const started = posts.find(m => m.type === 'start');
      assert.equal(started.form.options.images[0].data, png);
      assert.equal(task.value, '');
      view.notice({ kind: 'startFailed', message: 'Task refused' });
      assert.equal(task.value, text);
      assert.equal(w.document.querySelectorAll('.attach-chip').length, 1, 'failed task keeps its attachment');
      return;
    }
    const sent = posts.find(m => m.type === 'overseerSend');
    assert(sent, entry + ' sends even with only an image');
    if (withImage) assert.equal(sent.images[0].data, png, entry + ' carries bytes');
    else assert.equal(sent.images, undefined, 'text-only payload stays unchanged');
    assert.equal(sent.how, entry === 'drop' ? 'queue' : 'steer');
    assert.equal(w.document.querySelectorAll('.attach-chip').length, 0);
    assert(sent.sendId, 'each send has a receipt');
    const failed = { kind: 'overseerDelivery', ok: false, sendId: sent.sendId, message: 'Message refused' };
    if (entry === 'drop') {
      task.value = 'Newer edits';
      task.dispatchEvent(new w.Event('input'));
      view.notice(failed);
      assert.equal(task.value, 'Newer edits');
      assert.equal(w.document.querySelectorAll('.attach-chip').length, 0, 'earlier attachments never join the new draft');
      task.value = '';
      task.dispatchEvent(new w.Event('input'));
      w.document.querySelector('#restore-unsent').click();
    } else view.notice(failed);
    assert.equal(task.value, text);
    assert.equal(w.document.querySelectorAll('.attach-chip').length, withImage ? 1 : 0);
    assert.equal(w.document.querySelector('#start').disabled, false, 'the restored message is editable and ready to send');
    task.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const retry = posts.filter(m => m.type === 'overseerSend').pop();
    assert.notEqual(retry.sendId, sent.sendId);
    if (withImage) assert.equal(retry.images[0].data, png);
    view.notice({ kind: 'overseerDelivery', ok: true, sendId: retry.sendId });
    view.notice(failed);
    assert.equal(task.value, '', 'late responses leave delivered messages alone');
    assert.equal(w.document.querySelectorAll('.attach-chip').length, 0);
    if (entry === 'change') {
      const setAccount = id => view.onState({ overseerAccount: { id, harness: 'codex' } });
      setAccount('one');
      const sendText = text => {
        task.value = text;
        task.dispatchEvent(new w.Event('input'));
        task.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
        return posts.filter(m => m.type === 'overseerSend').at(-1);
      };
      const older = sendText('Older task');
      const latest = sendText('Latest task');
      setAccount('two');
      view.notice({ ...failed, sendId: latest.sendId });
      view.notice({ ...failed, sendId: older.sendId });
      assert.equal(task.value, '', 'the previous account cannot supply an automatic draft to the next account');
      setAccount('one');
      const restore = w.document.querySelector('#restore-unsent');
      restore.click();
      assert.equal(task.value, 'Latest task');
      assert.ok(restore.disabled);
      task.value = '';
      task.dispatchEvent(new w.Event('input'));
      restore.click();
      assert.equal(task.value, 'Older task');
      assert.ok(restore.hidden);
      const another = sendText('Hand off this project');
      view.setTarget('agent');
      view.notice({ ...failed, sendId: another.sendId });
      assert.equal(task.value, '', 'switching destinations prevents automatic recovery');
      assert.equal(w.document.querySelector('#target').dataset.target, 'agent');
      restore.click();
      assert.equal(w.document.querySelector('#target').dataset.target, 'overseer');
      assert.equal(task.value, 'Hand off this project');
    }
    return sent;
  } finally { w.close(); }
}
const workspace = { isTrusted: true, getConfiguration: () => ({ get: (_key, fallback) => fallback }) };
async function relay(message) {
  const original = Module._load;
  Module._load = function (name, ...args) {
    return name === 'vscode' ? { workspace } : original.call(this, name, ...args);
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
  assert(notices.some(m => m.kind === 'overseerDelivery' && m.ok && m.sendId === message.sendId));
  assert.equal(requests[0].method, 'overseer.send');
  assert.deepEqual(requests[0].params.images, message.images);
  assert.equal(requests[0].params.steer, message.how === 'queue' ? undefined : true);
  const deliveries = [
    [{ queued: true, why: 'Already running' }, 'queued'],
    [{ steered: true, queued: false }, 'steered'],
    [{ queued: false, refused: { message: 'Account unavailable' } }, 'refused'],
    [{ queued: true, moved_to: 'Alternate' }, 'moved'],
    [{ queued: false, turn: 'first' }, 'started'],
  ];
  for (const [result, delivery] of deliveries) {
    center.client.request = async () => result;
    await center.receive(message);
    const notice = notices.at(-1);
    assert.equal(notice.delivery, delivery);
    assert.equal(notice.ok, delivery !== 'refused');
    if (delivery === 'refused') assert.equal(notice.message, result.refused.message);
    if (delivery === 'queued') assert.match(notice.message, /Queued.*Already running/);
  }
  center.client.request = async () => { throw new Error('Images unavailable'); };
  await center.receive(message);
  assert(notices.some(m => m.type === 'overseerNotice' && m.sendId === message.sendId && !m.ok && m.message.includes('Images unavailable')));
  if (message.how === 'queue') {
    workspace.isTrusted = false;
    await assert.rejects(center.receive(message), /Trust this workspace/);
    assert.equal(notices.at(-1).ok, false);
    assert.equal(notices.at(-1).sendId, message.sendId);
    assert.match(notices.at(-1).message, /Trust this workspace/);
    workspace.isTrusted = true;
  }
}
(async () => {
  for (const entry of ['paste', 'drop', 'change', 'text']) await relay(await composer(entry, entry === 'paste' ? '' : 'Inspect this image'));
  await composer('change', 'Add this contact', true);
  console.log('Overseer images: paste, drop, picker, image-only send, host relay and existing failure feedback PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
