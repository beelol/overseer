// G9: the agent chat's model list is the account's own catalogue, as the New Agent composer shows
// it: the harness's names and versions ("Default (recommended)", "Opus"), never the raw aliases
// "sonnet / opus / haiku", and "Other model…" for any other name.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name), 'utf8');
const dom = new JSDOM('<main><div id="bar"></div><textarea id="prompt"></textarea><div id="tray"></div></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'prompt-tools.js']) window.eval(media(name));
  const d = window.document, posted = [];
  // The catalogue as the composer's model discovery normalizes Claude Code's `initialize` models.
  let catalog = { models: [
    { id: '', label: 'Default (recommended)', resolved: 'claude-fixture-default-1', isDefault: true },
    { id: 'opus', label: 'Opus', resolved: 'claude-opus-4-9' },
    { id: 'haiku', label: 'Haiku', resolved: 'claude-haiku-4-7' }], checked: 1, stale: false };
  const tools = window.OverseerPromptTools.create(d.getElementById('prompt'), d.getElementById('bar'), d.getElementById('tray'),
    { post: m => posted.push(JSON.parse(JSON.stringify(m))), harness: () => 'claude', target: () => null, catalog: () => catalog });
  const open = () => { window.OverseerUI.closeMenu(); d.querySelector('#bar [data-action="tune"]').click(); };
  const models = () => {
    let head = '';
    return [...d.querySelectorAll('.menu .menu-head, .menu .menu-item')].flatMap(e => {
      if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
      return head === 'Model' ? [[e.querySelector('.menu-label').textContent, e.querySelector('.menu-hint')?.textContent || '', e.getAttribute('aria-checked')]] : [];
    });
  };
  open();
  assert.deepEqual(models(), [
    ['Default (recommended)', 'claude-fixture-default-1', 'true'],
    ['Opus', 'claude-opus-4-9', 'false'],
    ['Haiku', 'claude-haiku-4-7', 'false'],
    ['Other model…', '', null]], 'the catalogue, with Default first and Other model… last');
  assert(!models().some(([label]) => /^(sonnet|opus|haiku)$/.test(label)), 'no raw alias');
  [...d.querySelectorAll('.menu .menu-item')].find(b => b.textContent.includes('Opus')).click();
  assert.equal(tools.take().options.model, 'opus', 'the turn goes with the model id');
  assert.match(d.getElementById('tray').textContent, /Opus/, 'the chip names it as the list does');
  open();
  [...d.querySelectorAll('.menu .menu-item')].find(b => b.textContent.includes('Other model…')).click();
  assert.deepEqual(posted.pop(), { type: 'chatModel', harness: 'claude', current: 'opus' });
  tools.setModel('claude-opus-4-9[1m]');
  assert.equal(tools.take().options.model, 'claude-opus-4-9[1m]', 'a typed name is sent as typed');
  open();
  assert.deepEqual(models().find(([label]) => label === 'claude-opus-4-9[1m]'), ['claude-opus-4-9[1m]', '', 'true'], 'a typed name stays listed and checked');
  // Not read yet: Default and Other model…, never the aliases.
  catalog = undefined; tools.setModel('');
  open();
  assert.deepEqual(models().map(([label]) => label), ['Default model', 'Reading the model list…', 'Other model…']);
  // Efforts: Claude Code's documented levels until a model reports its own; a Codex model's own
  // levels from its account's list, and none before the list is read (no list kept here).
  const effortsShown = () => {
    let head = '';
    return [...d.querySelectorAll('.menu .menu-head, .menu .menu-item')].flatMap(e => {
      if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
      return head === 'Reasoning effort' ? [e.querySelector('.menu-label').textContent] : [];
    });
  };
  assert.deepEqual(effortsShown(), ['Default', 'low', 'medium', 'high', 'xhigh', 'max']);
  window.OverseerUI.closeMenu();
  let codexCatalog;
  const bar2 = d.createElement('div'), prompt2 = d.createElement('textarea'), tray2 = d.createElement('div');
  bar2.id = 'bar2'; d.body.append(bar2, prompt2, tray2);
  const codex = window.OverseerPromptTools.create(prompt2, bar2, tray2,
    { post: () => {}, harness: () => 'codex', target: () => null, catalog: () => codexCatalog });
  const openCodex = () => { window.OverseerUI.closeMenu(); bar2.querySelector('[data-action="tune"]').click(); };
  openCodex();
  assert.deepEqual(effortsShown(), [], 'no Codex effort list before its catalogue is read');
  codexCatalog = { models: [
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', isDefault: true, efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }], stale: false };
  openCodex();
  assert.deepEqual(effortsShown(), ['Default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], "the default model's own levels");
  assert(!models().some(([label]) => /gpt-5/.test(label)), 'no model the account does not list');
  codex.setModel('gpt-6-luna');
  openCodex();
  assert.deepEqual(effortsShown(), ['Default', 'low', 'medium', 'high', 'xhigh', 'max'], "the chosen model's own levels");
  window.OverseerUI.closeMenu();
  // The New Agent composer picks its model in its agent menu (noModel, ctx.model): the efforts follow it.
  let composerModel = '';
  const bar3 = d.createElement('div'), prompt3 = d.createElement('textarea'), tray3 = d.createElement('div');
  d.body.append(bar3, prompt3, tray3);
  window.OverseerPromptTools.create(prompt3, bar3, tray3, { post: () => {}, noModel: true, harness: () => 'codex', target: () => null, catalog: () => codexCatalog, model: () => composerModel });
  const openComposer = () => { window.OverseerUI.closeMenu(); bar3.querySelector('[data-action="tune"]').click(); };
  openComposer();
  assert.deepEqual(effortsShown(), ['Default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'], "the composer: the account's default model's levels");
  assert.deepEqual(models(), [], 'the composer lists no models in this menu');
  composerModel = 'gpt-6-luna'; openComposer();
  assert.deepEqual(effortsShown(), ['Default', 'low', 'medium', 'high', 'xhigh', 'max'], "the composer: the model chosen in its agent menu");
  window.OverseerUI.closeMenu();
  // A Codex agent's chat (its run is on Codex's app server, codex-app): the same models, and images.
  const bar4 = d.createElement('div'), prompt4 = d.createElement('textarea'), tray4 = d.createElement('div');
  d.body.append(bar4, prompt4, tray4);
  window.OverseerPromptTools.create(prompt4, bar4, tray4, { post: () => {}, liveMode: true, harness: () => 'codex-app', target: () => null, catalog: () => codexCatalog });
  window.OverseerUI.closeMenu(); bar4.querySelector('[data-action="tune"]').click();
  assert.deepEqual(models().map(([label]) => label), ['Default model', 'GPT-6.1-Sol', 'GPT-6-Luna', 'Other model…'], "a Codex agent's chat lists its account's models");
  assert.equal(bar4.querySelector('[data-action="attach"]').hidden, false, "a Codex agent's chat takes images");
  window.OverseerUI.closeMenu();

  // On an existing agent the two controls reflect its actual run until the owner makes a choice.
  const bar5 = d.createElement('div'), prompt5 = d.createElement('textarea'), tray5 = d.createElement('div');
  d.body.append(bar5, prompt5, tray5);
  const choices = { models: [
    { id: 'fast', label: 'Fast', efforts: ['low', 'medium'], isDefault: true, defaultEffort: 'low' },
    { id: 'deep', label: 'Deep', efforts: ['low', 'high'], defaultEffort: 'high' },
  ] };
  const agent = window.OverseerPromptTools.create(prompt5, bar5, tray5, {
    liveMode: true, agentPickers: () => true, harness: () => 'codex-app', catalog: () => choices,
    runModel: () => 'deep', runEffort: () => 'high', post() {}, target: () => null,
  });
  const selector = name => tray5.querySelector('[data-action="agent-' + name + '"]');
  const pick = (name, label) => {
    window.OverseerUI.closeMenu();
    selector(name).click();
    const row = [...d.querySelectorAll('.menu .menu-item')].find(item => item.querySelector('.menu-label')?.textContent === label);
    assert.ok(row, label); row.click();
  };
  assert.equal(selector('model').textContent, 'Deep');
  assert.equal(selector('effort').textContent, 'high effort');
  assert.equal(agent.needsNextTurn(), false);
  selector('model').focus(); agent.refresh();
  assert.equal(d.activeElement, selector('model'), 'refresh retains keyboard focus');
  selector('model').click();
  assert.equal(models().find(([label]) => label === 'Deep')[2], 'true');
  window.OverseerUI.closeMenu();
  pick('model', 'Fast');
  assert.equal(agent.needsNextTurn(), true, 'a changed model cannot be applied to a live turn');
  assert.equal(agent.take().options.effort, 'low', 'the old unsupported effort gives way to the selected model default');
  pick('effort', 'medium');
  const manual = agent.take().options;
  assert.equal(manual.model, 'fast');
  assert.equal(manual.effort, 'medium');
  pick('model', 'Default model'); pick('effort', 'Default');
  const defaults = agent.take().options;
  assert.equal(defaults.model, 'fast', 'name the default Codex model on an existing thread');
  assert.equal(defaults.effort, 'low', 'explicitly restore the account default effort');
  agent.reset();
  assert.equal(agent.take().options.model, undefined);
  assert.equal(agent.take().options.effort, undefined);

  console.log('agent chat model list: the account catalogue with Default and Other model… PASS');
} finally {
  dom.window.close();
}
