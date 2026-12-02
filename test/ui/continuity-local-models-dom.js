// Real Continuity webview scripts in a DOM; native popover placement is covered by the VS Code scenario.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require(process.env.JSDOM_MODULE || '../../phone/node_modules/jsdom');
const root = process.env.OVERSEER_ROOT || path.resolve(__dirname, '../..');
const errors = [], messages = [], vc = new VirtualConsole(); vc.on('jsdomError', error => errors.push(error.message));
const dom = new JSDOM('<main><div class="composer-hero"><div class="composer big"><div class="composer-choices"><button data-chip="target"></button></div></div></div></main>', { runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
try {
  const w = dom.window, open = new WeakSet(), matches = w.Element.prototype.matches;
  w.Element.prototype.matches = function (selector) { return selector === ':popover-open' ? open.has(this) : matches.call(this, selector); };
  w.HTMLElement.prototype.showPopover = function () { open.add(this); };
  w.HTMLElement.prototype.hidePopover = function () { open.delete(this); };
  w.HTMLElement.prototype.togglePopover = function () { open.has(this) ? open.delete(this) : open.add(this); };
  w.overseerApi = { postMessage: message => messages.push(message) };
  for (const name of ['ui.js', 'automatic-accounts.js', 'continuity-text.js', 'continuity.js']) w.eval(fs.readFileSync(path.join(root, 'extension/media', name), 'utf8'));
  const G = 1024 ** 3;
  const model = (tag, installed, verified, status, bytes) => ({ tag, installed, verified, disk_bytes: bytes, fit: status === 'fits' ? { status, context: 65536, bytes } : { status, download_bytes: bytes }, tools: true, eligible: verified === 'passed' });
  const local = { harness: 'opencode', ollama: { running: true, detail: 'Ollama is running' }, budget: { budget: 32 * G }, models: [
    model('qwen3-coder:30b', true, 'passed', 'fits', 18 * G),
    model('org/a-very-long-local-coder-model-name-that-must-remain-visible:latest', false, 'unverified', 'not_installed', 9 * G),
  ] };
  const publish = settings => w.dispatchEvent(new w.MessageEvent('message', { data: { type: 'continuity', data: { settings, connection: { state: 'online' }, local } } }));
  publish({ enabled: true, localFallbackEnabled: true, allowedLocalModels: null, allowModelDownloads: false, allowOllamaInstall: false });
  let checks = [...w.document.querySelectorAll('input[data-local-model]')];
  assert.deepEqual(checks.map(check => [check.dataset.localModel, check.checked, check.disabled]), [
    ['qwen3-coder:30b', true, false],
    ['org/a-very-long-local-coder-model-name-that-must-remain-visible:latest', true, false],
  ]);
  assert.match(checks[0].closest('label').textContent, /18 GiB installed.*fits at 64k.*passed.*OpenCode/);
  checks[1].click();
  assert.deepEqual(messages.at(-1), { type: 'command', command: 'overseer.continuity.act', args: { action: 'local_model', tag: checks[1].dataset.localModel, allowed: false } });
  assert(checks[1].checked && checks[1].disabled, 'an unconfirmed request cannot change the checkbox');
  publish({ enabled: true, localFallbackEnabled: true, allowedLocalModels: ['qwen3-coder:30b', 'removed:model'], allowModelDownloads: false, allowOllamaInstall: false });
  checks = [...w.document.querySelectorAll('input[data-local-model]')];
  assert.equal(checks.find(check => check.dataset.localModel.includes('very-long')).checked, false);
  assert.match(checks.find(check => check.dataset.localModel === 'removed:model').closest('label').textContent, /No longer reported/);
  publish({ enabled: true, localFallbackEnabled: false, allowedLocalModels: ['qwen3-coder:30b'], allowModelDownloads: false, allowOllamaInstall: false });
  assert([...w.document.querySelectorAll('input[data-local-model]')].every(check => check.disabled));
  assert.deepEqual(errors, []);
  console.log('Continuity local fallback checklist DOM PASS');
} finally { dom.window.close(); }
