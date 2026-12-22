// Both chat views keep the destination shown before dispatch. No provider is called.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const load = Module._load;
const workspace = { isTrusted: true, getConfiguration: () => ({ get: (_key, fallback) => fallback }) };
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace } : load.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
const { OverseerChat } = require('../../extension/src/overseer-chat');
Module._load = load;

const local = { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/fixture:4b' };
const cloud = { account: 'fixture', harness: 'claude', model: '' };
const accounts = [{ id: cloud.account, harness: cloud.harness, signedIn: true }];
const model = {
  clientPreferences: { manual: local, supported: true }, accounts, state: { runs: [] },
  run: () => ({ profile_id: local.account }), refresh: async () => {}, scheduleRefresh() {},
};
const requests = [];
const client = { request: async (method, params) => {
  requests.push({ method, params });
  throw new Error('The destination changed. Check the account and model before sending again.');
} };

async function test(w) {
  w.requestAnimationFrame = () => {};
  for (const name of ['ui', 'logos', 'automatic-accounts', 'workspace-choice', 'account-groups-text', 'prompt-tools', 'composer']) {
    w.eval(fs.readFileSync(require.resolve('../../extension/media/' + name + '.js'), 'utf8'));
  }
  const posts = [], replies = [];
  const composer = w.OverseerComposer.create(w.document.querySelector('main'), { post: m => posts.push(m) });
  const center = Object.assign(Object.create(CommandCenter.prototype), {
    client, model, pushOverseer: async () => {},
    handlers: { launcher: { accounts: () => accounts }, selected() {}, attention() {}, pinned() {}, archived() {} },
    panel: { webview: { postMessage(m) {
      if (m.type === 'state') composer.onState(m.state);
      if (m.type === 'overseerNotice') { replies.push(m); composer.notice(m); }
    } } },
  });
  await center.push();
  const field = w.document.querySelector('#task');
  const send = () => {
    field.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    return posts.filter(m => m.type === 'overseerSend').at(-1);
  };
  field.value = 'Keep these notes local';
  field.dispatchEvent(new w.Event('input'));
  const first = send();
  assert.equal(field.value, '');
  model.clientPreferences.manual = cloud;
  await center.receive(first);
  assert.equal(requests.length, 0, 'a stale webview never submits a local draft to a changed account');
  assert.equal(replies.at(-1).ok, false);
  assert.equal(field.value, 'Keep these notes local');

  model.clientPreferences.manual = local;
  await center.receive(send());
  assert.deepEqual(requests[0].params.expected_route, local);
  assert.equal(field.value, 'Keep these notes local', 'daemon refusal restores the plain draft');
  await center.receive({ ...first, reviewed: { account: local.account, model: local.model }, images: [{ mime: 'image/png' }] });
  assert.deepEqual(requests[1].params.expected_route, local, 'documents and images carry the same guard');

  // A second window updates the visible selection while the owner is typing.
  field.focus();
  field.setSelectionRange(4, 9);
  model.clientPreferences.manual = cloud;
  await center.push();
  const count = posts.length;
  send();
  assert.equal(posts.length, count, 'an account refresh must not redirect an existing draft');
  assert.equal(field.value, 'Keep these notes local');
  assert.equal(w.document.activeElement, field);
  assert.deepEqual([field.selectionStart, field.selectionEnd], [4, 9]);
  const accept = w.document.querySelector('[data-action=confirm-chat-account]');
  assert.ok(accept);
  accept.click();
  assert.equal(posts.length, count, 'the separate approval click does not send');
  assert.deepEqual({ ...send().expectedRoute }, cloud);

  // A picker click in this window is different from a background change.
  field.value = 'Use the selected local model';
  field.dispatchEvent(new w.Event('input'));
  composer.choosingOverseer({ type: 'overseerAccount', id: local.account, harness: local.harness, model: local.model });
  assert.deepEqual({ ...send().expectedRoute }, local, 'immediate Send waits for this explicit choice');
  model.clientPreferences.manual = local;
  await center.push();

  const chat = Object.assign(Object.create(OverseerChat.prototype), { model, client, session: { run_id: 'primary' } });
  const follow = { type: 'followUp', text: 'Check the draft', sendId: 7 };
  await assert.rejects(chat.intercept('primary', follow, m => replies.push(m)), /destination changed/);
  assert.deepEqual(requests[2].params.expected_route, local);
  assert.deepEqual(replies.at(-1), { type: 'sendResult', runId: 'primary', sendId: 7, ok: false });
  model.refresh = async () => { model.clientPreferences.manual = cloud; };
  await assert.rejects(chat.start('first message'), /destination changed/);
  await assert.rejects(chat.intercept('primary', follow), /destination changed/);
  assert.equal(requests.length, 3, 'neither the first message nor an older local session moved to cloud');
  console.log('PASS stale account and model choices stop delivery and keep chat drafts recoverable');
}

const w = new JSDOM('<main></main>', { runScripts: 'outside-only' }).window;
test(w).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => w.close());
