// Home's head names the model and account Overseer's own run uses, and no longer repeats the
// "Overseer" title the editor tab already shows.
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

// The host: which model it reports, by the same rule the daemon applies to Overseer's next turn.
let configured = '';
const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (key, fallback) => key === 'chat.model' ? configured : fallback }) } } : originalLoad.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = originalLoad;
const center = Object.create(CommandCenter.prototype);
const catalog = { models: [{ id: '', label: 'Default (recommended)', isDefault: true }, { id: 'haiku', label: 'Haiku' }] };
const accounts = [{ id: 'fixture', modelCatalog: catalog }];
center.model = { clientPreferences: { manual: undefined } };
assert.deepEqual(center.overseerModel(accounts[0], undefined, accounts), { id: '', label: 'Default model' }, 'nothing pinned reads as the default model');
configured = 'haiku';
assert.deepEqual(center.overseerModel({ id: 'fixture' }, undefined, accounts), { id: 'haiku', label: 'Haiku' }, 'the host setting, named from the account catalog');
configured = '';
assert.deepEqual(center.overseerModel({ id: 'other' }, { model: 'sonnet' }, accounts), { id: 'sonnet', label: 'sonnet' }, 'the run\'s own model, by id when no catalog names it');
center.model.clientPreferences.manual = { account: 'fixture', harness: 'claude', model: '' };
configured = 'haiku';
assert.deepEqual(center.overseerModel({ id: 'fixture' }, { model: 'sonnet' }, accounts), { id: '', label: 'Default model' }, 'the shared choice wins, and its empty model is the default');
center.model.clientPreferences.manual = { account: 'fixture', harness: 'claude', model: 'haiku' };
assert.equal(center.overseerModel({ id: 'fixture' }, undefined, accounts).label, 'Haiku');

// The page: the head as rendered.
const dom = new JSDOM('<body><main id="host"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
try {
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of ['ui.js', 'plain-words.js', 'prompt-tools.js', 'home.js']) w.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8'));
  let state = { runs: [], attention: [], overseerAccounts: [{ id: 'fixture', harness: 'claude', signedIn: true }] };
  const posted = [];
  const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => state });
  const head = w.document.querySelector('#home .home-head'), chip = w.document.getElementById('home-account');
  assert.equal(head.querySelector('.home-title'), null, 'no "Overseer" title in the head');
  assert.equal(head.querySelector('.overseer-mark'), null, 'no Overseer mark in the head');
  assert.ok(!/\bOverseer\b/.test(head.textContent), 'the head does not repeat the tab\'s name: ' + head.textContent);
  const model = w.document.getElementById('home-model');
  assert.ok(model && head.contains(model), "Overseer has its own model picker");
  assert.equal(model.nextElementSibling, chip, 'the model and account lead the head');
  const account = { id: 'fixture', harness: 'claude', label: 'Claude Fixture · fixture@example.com', short: 'Claude Fixture · fix…@example.com', signedIn: true };
  state = { ...state, overseerAccount: account, overseerModel: { id: 'haiku', label: 'Haiku' } };
  home.state();
  assert.equal(chip.hidden, false);
  assert.equal(chip.textContent.trim(), account.short);
  assert.equal(model.textContent.trim(), 'Haiku');
  assert.equal(model.getAttribute('aria-haspopup'), 'menu');
  assert.match(model.getAttribute('aria-label'), /model.*Haiku/i);
  const menu = () => [...w.document.querySelectorAll('.menu .menu-item')];
  const labels = () => menu().map(item => item.querySelector('.menu-label').textContent);
  model.click();
  assert.ok(labels().includes('Reading the model list…'));
  state.overseerAccounts[0].modelCatalog = catalog;
  home.state();
  assert.deepEqual(labels(), ['Default (recommended)', 'Haiku', 'Other model…'], 'an open picker updates when discovery finishes');
  assert.equal(menu()[1].getAttribute('aria-checked'), 'true');
  menu()[0].click();
  assert.deepEqual(posted.pop(), { type: 'overseerModel', account: 'fixture', model: '' });
  model.click();
  menu()[1].click();
  assert.deepEqual(posted.pop(), { type: 'overseerModel', account: 'fixture', model: 'haiku' });
  model.click();
  menu()[2].click();
  assert.deepEqual(posted.pop(), { type: 'overseerModel', account: 'fixture', other: true });
  assert.equal(chip.title, 'Overseer runs on Claude Fixture · fixture@example.com, model Haiku. Click to change account.');
  assert.equal(chip.getAttribute('aria-haspopup'), 'menu', 'the chip still opens Overseer\'s account picker');
  state = { ...state, overseerModel: { id: '', label: 'Default model' } };
  home.state();
  assert.equal(model.textContent.trim(), 'Default model', 'an unpinned model reads as the default');
  model.click();
  state = { ...state, overseerAccount: { ...account, id: 'second' } };
  home.state();
  assert.equal(menu().length, 0, 'an account change closes the previous catalog');
  assert.match(chip.title, /the default model\. Click to change account\.$/);
  state = { ...state, overseerAccount: undefined };
  home.state();
  assert.equal(chip.textContent.trim(), 'Choose account', 'with no account there is still a way to choose one');
  assert.equal(chip.title, 'Choose the account Overseer will use.');
  assert.equal(model.hidden, true);
  console.log('PASS home head names Overseer\'s model and account, without repeating the tab\'s title');
} finally { w.close(); }
