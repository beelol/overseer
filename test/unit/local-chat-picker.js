// Local chat must be available before any provider signs in or any agent is launched.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const load = Module._load;
const config = { get: (key, fallback) => fallback };
const vscode = { workspace: { isTrusted: true, getConfiguration: () => config } };
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { CommandCenter } = require('../../extension/src/command-center');
Module._load = load;

const installed = {
  tag: 'demo:4b', context_tags: ['overseer/demo-4b:16k'], installed: true, tools: true,
  fit: { status: 'fits', bytes: 5 * 2 ** 30, context: 32768 }, verified: 'passed',
};
const inventory = { local: {
  ollama: { running: true },
  models: [installed, { ...installed, tag: 'other:8b', context_tags: [], verified: 'unverified' },
    { ...installed, tag: 'too-large', fit: { status: 'too_big' } },
    { ...installed, tag: 'not-on-disk', installed: false }],
} };
const center = Object.create(CommandCenter.prototype);
const prefs = { supported: true, manual: null, async choose(choice) { this.manual = choice; } };
const sent = [];
center.handlers = { launcher: { accounts: () => [], continuity: () => inventory } };
center.client = { request: async (method, params) => sent.push({ method, params }) };
center.model = { state: {}, clientPreferences: prefs, refresh: async () => {} };
center.pushOverseer = async () => {};
center.push = async () => {};
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = () => {};
for (const name of ['ui', 'plain-words', 'prompt-tools', 'home']) {
  w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', name + '.js'), 'utf8'));
}

async function test() {
  const state = { runs: [], attention: [], overseerAccounts: center.overseerAccounts() };
  const posts = [];
  const home = w.OverseerHome.create(w.document.querySelector('main'), {
    post: m => posts.push(m), getState: () => state,
  });
  home.state();
  const click = id => w.document.getElementById(id).click();
  const item = label => [...w.document.querySelectorAll('.menu-item')]
    .find(row => row.querySelector('.menu-label')?.textContent === label);
  click('home-account');
  item('Local models').click();
  item('demo:4b').click();
  await center.receive(posts.pop());
  assert.deepEqual(prefs.manual, { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/demo:4b' });
  state.overseerAccount = center.overseerAccount();
  state.overseerModel = center.overseerModel(state.overseerAccount);
  home.state();
  click('home-model');
  assert.equal(item('demo:4b').getAttribute('aria-checked'), 'true');
  assert.ok(!item('not-on-disk') && !item('Other model…'));
  assert.equal(item('too-large').disabled, true);
  item('other:8b').click();
  await center.receive(posts.pop());
  await center.receive({ type: 'overseerSend', text: 'Use this model' });
  const delivery = sent.find(s => s.method === 'overseer.send');
  assert.equal(delivery.params.model, 'ollama/other:8b');
  assert.equal(delivery.params.harness, 'opencode-serve');
  assert.equal(delivery.params.profile_id, 'local-ollama');
  assert.equal(w.document.querySelector('.home-effort')?.hidden, true);
  const form = w.document.createElement('div');
  const tray = w.document.createElement('div');
  const prompt = w.document.createElement('textarea');
  w.document.body.append(form, tray, prompt);
  const catalog = center.overseerAccounts().find(a => a.id === 'local-ollama').modelCatalog;
  const agent = w.OverseerPromptTools.create(prompt, form, tray, {
    liveMode: true, agentPickers: () => true, harness: () => 'opencode-serve', catalog: () => catalog,
    runModel: () => 'ollama/overseer/demo-4b:16k', post() {}, target: () => null,
  });
  const chooseModel = tray.querySelector('[data-action="agent-model"]');
  assert.equal(chooseModel.textContent, 'demo:4b', 'show the chosen model, not the managed context tag');
  chooseModel.click();
  assert.equal(item('demo:4b').getAttribute('aria-checked'), 'true');
  item('other:8b').click();
  prompt.value = 'Keep the task';
  assert.equal(agent.take().options.model, 'ollama/other:8b');
  console.log('PASS Local-only account, available models, switch and send');
}

test().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => w.close());
