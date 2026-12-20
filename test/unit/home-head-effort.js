// Overseer's own reasoning effort: the host names the harness, model and account Overseer's next turn
// runs on, by the daemon's rule (overseer/session.rs `overseer_effort`), and the head's effort
// picker lists that model's efforts from the account's own list, in the composers' "Reasoning
// effort" menu, and posts the choice.
const assert = require('assert'), fs = require('fs'), path = require('path'), Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const originalLoad = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { getConfiguration: () => ({ get: (key, fallback) => fallback }) } } : originalLoad.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = originalLoad;

// The host: no shared store, no effort choice (it is kept only in the daemon's shared choice).
const center = Object.create(CommandCenter.prototype);
center.model = { clientPreferences: { manual: undefined } };
assert.equal(center.overseerEffort(undefined), undefined);
center.model.clientPreferences.manual = { account: 'claude-a', harness: 'claude', model: '', efforts: { 'claude/': 'high', 'codex/': 'ultra' } };
assert.deepEqual(center.overseerEffort(undefined), { accountId: 'claude-a', harness: 'claude', model: '', key: 'claude/', chosen: 'high' }, 'before a run: the chosen account');
// A Continuity move put the conversation's run on a Codex account (the app server's harness name).
assert.deepEqual(center.overseerEffort({ harness: 'codex-app', profile_id: 'codex-b' }), { accountId: 'codex-b', harness: 'codex', model: '', key: 'codex/', chosen: 'ultra' }, 'the account the run is on now, and the choice for its harness');
center.model.clientPreferences.manual = { account: 'claude-a', harness: 'claude', model: 'haiku', efforts: { 'claude/': 'high' } };
assert.equal(center.overseerEffort(undefined).chosen, '', 'a choice is per model: none yet for haiku');

const dom = new JSDOM('<body><main id="host"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
try {
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of ['ui.js', 'plain-words.js', 'prompt-tools.js', 'home.js']) w.eval(fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8'));
  const sol = { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] };
  const accounts = [
    { id: 'claude-a', harness: 'claude', signedIn: true, modelCatalog: { models: [{ id: '', label: 'Default (recommended)', isDefault: true }] } },
    { id: 'codex-b', harness: 'codex', signedIn: true },
  ];
  const posted = [];
  let state = { runs: [], attention: [], overseerAccounts: accounts, overseerAccount: { id: 'claude-a', harness: 'claude', label: 'Claude A', short: 'Claude A', signedIn: true },
    overseerModel: { id: '', label: 'Default model' }, overseerEffort: { accountId: 'claude-a', harness: 'claude', model: '', key: 'claude/', chosen: '' } };
  const home = w.OverseerHome.create(w.document.getElementById('host'), { post: m => posted.push(m), getState: () => state });
  home.state();
  const picker = w.document.getElementById('home-effort'), account = w.document.getElementById('home-account');
  assert.equal(account.nextElementSibling, picker, 'the effort sits right after the model and account');
  assert.equal(picker.hidden, false);
  const checkDefault = () => {
    assert.equal(picker.textContent.trim(), 'Effort');
    assert.equal(picker.dataset.effort, '');
    assert.match(picker.title, /Reasoning effort.*the model's default/);
    assert.equal(picker.getAttribute('aria-label'), picker.title);
  };
  checkDefault();
  const grid = w.document.getElementById('home-agent-grid');
  assert.equal(grid.title, 'Agent grid');
  assert.equal(grid.getAttribute('aria-label'), grid.title);
  grid.click();
  assert.deepEqual(posted.pop(), { type: 'command', command: 'overseer.toggleGrid' });
  const menu = () => [...w.document.querySelectorAll('.menu .menu-head, .menu .menu-item')].map(e => e.classList.contains('menu-head') ? '# ' + e.textContent : e.querySelector('.menu-label').textContent + (e.getAttribute('aria-checked') === 'true' ? ' *' : ''));
  picker.click();
  assert.deepEqual(menu(), ['# Reasoning effort', 'Default *', 'low', 'medium', 'high', 'xhigh', 'max'], "Claude Code's pinned levels, as every composer lists them");
  w.document.getElementById('home-effort-high').click();
  assert.deepEqual(posted.pop(), { type: 'overseerEffort', effort: 'high' });
  state = { ...state, overseerEffort: { ...state.overseerEffort, chosen: 'high' } };
  home.state();
  assert.equal(picker.textContent.trim(), 'high effort');
  assert.equal(picker.dataset.effort, 'high');
  // On the Codex account, before its list is read: nothing to offer, so no picker.
  state = { ...state, overseerAccount: { id: 'codex-b', harness: 'codex', label: 'Codex B', short: 'Codex B', signedIn: true }, overseerEffort: { accountId: 'codex-b', harness: 'codex', model: '', key: 'codex/', chosen: 'ultra' } };
  home.state();
  assert.equal(picker.hidden, true, 'no efforts until the Codex account reports its list');
  accounts[1].modelCatalog = { models: [sol, { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium'] }] };
  home.state();
  assert.equal(picker.hidden, false);
  assert.equal(picker.textContent.trim(), 'ultra effort');
  w.OverseerUI.closeMenu(); picker.click();
  assert.deepEqual(menu(), ['# Reasoning effort', 'Default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra *'], "the default model's own efforts");
  w.document.getElementById('home-effort-default').click();
  assert.deepEqual(posted.pop(), { type: 'overseerEffort', effort: '' }, 'Default clears the choice');
  // A model that does not offer the kept effort: it reads as the default.
  state = { ...state, overseerEffort: { accountId: 'codex-b', harness: 'codex', model: 'gpt-6-luna', key: 'codex/gpt-6-luna', chosen: 'ultra' } };
  home.state();
  checkDefault();
  console.log("PASS Overseer's head offers the efforts of the model it is on now and posts the choice");
} finally { w.close(); }
