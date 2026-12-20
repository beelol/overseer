// Keep the active destination's model and effort visible while editing the task.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.join(__dirname, '../../extension/media', name + '.js'), 'utf8');
const accounts = [
  { id: 'agent', name: 'Build', harnesses: ['codex'], signedIn: true, modelCatalog: { models: [
    { id: 'small', label: 'Quick', isDefault: true, efforts: ['low', 'high'] },
  ] } },
  { id: 'review', name: 'Review', harnesses: ['claude'], signedIn: true, modelCatalog: { models: [
    { id: 'reviewer', label: 'Reviewer', efforts: ['medium'] }, { id: 'light', label: 'Light', efforts: ['low'] },
  ] } },
];
const data = { repos: [{ path: '/example', name: 'Pipeline' }], trusted: true, sendTo: 'agent', accounts,
  harnesses: ['codex', 'claude'].map(harness => ({ harness, installed: true, label: harness })),
  defaults: { harness: 'codex', account: 'agent', model: 'small' } };
const w = new JSDOM('<section id="host"></section>', { runScripts: 'outside-only' }).window;
try {
  w.requestAnimationFrame = () => {};
  for (const src of ['ui', 'logos', 'automatic-accounts', 'workspace-choice', 'prompt-tools', 'composer']) w.eval(media(src));
  const posts = [], get = q => w.document.querySelector(q);
  const view = w.OverseerComposer.create(get('#host'), { post: m => posts.push(m) });
  view.data(data);
  const type = text => { get('#task').value = text; get('#task').dispatchEvent(new w.Event('input')); };
  type('Build a CRM');
  assert.match(get('#target').textContent, /Codex.*Quick/, 'typing keeps the chosen model visible');
  const effort = () => get('[data-action="agent-effort"]');
  const items = () => [...w.document.querySelectorAll('.menu .menu-item')];
  const choose = label => items().find(b => b.querySelector('.menu-label').textContent === label).click();
  effort().click(); choose('low');
  view.onState({ accounts, overseerAccounts: accounts, overseerAccount: { id: 'review', harness: 'claude' },
    overseerModel: { id: 'reviewer', label: 'Reviewer' }, overseerEffort: { accountId: 'review', model: 'reviewer', chosen: 'medium' } });
  type('@overseer review the CRM');
  assert.match(effort().textContent, /medium/);
  effort().click();
  assert.deepEqual(items().map(b => b.querySelector('.menu-label').textContent), ['Default', 'medium']);
  choose('Default');
  assert.equal(posts.at(-1).type, 'overseerEffort');
  get('[data-action="agent-model"]').click(); choose('Light');
  assert.equal(posts.at(-1).type, 'overseerModel');
  assert.equal(posts.at(-1).account, 'review');
  assert.equal(posts.at(-1).model, 'light');
  type('Build a CRM');
  assert.match(effort().textContent, /low/);
  get('#start').click();
  assert.equal(posts.at(-1).form.model, 'small');
  assert.equal(posts.at(-1).form.options.effort, 'low');
  view.notice({ kind: 'started', runId: 'first' });
  view.data({ ...data, sendTo: 'overseer' });
  view.setTarget('agent');
  type('Create a filter');
  get('#start').click();
  assert.equal(posts.at(-1).type, 'start');
  type('Create the export screen');
  view.notice({ kind: 'started', runId: 'second' });
  assert.equal(get('#target').dataset.target, 'agent', 'a late success cannot redirect the next task to Overseer');
  assert.equal(get('#start').disabled, false, 'the previous success banner cannot block a new draft');
  assert.equal(get('#task').value, 'Create the export screen');

  const defaults = { ...data, sharedManual: { account: 'agent', harness: 'codex', model: 'small' } };
  view.data({ ...defaults });
  view.notice({ kind: 'model', model: 'custom' });
  assert.match(get('#target').textContent, /custom/);
  view.data({ ...defaults });
  assert.match(get('#target').textContent, /custom/, 'repeated discovery cannot discard a pending model choice');
  get('#task').focus(); get('#task').setSelectionRange(3, 10);
  view.askOverseer('Review the contacts table', { focus: false });
  assert.equal(get('#task').value, 'Create the export screen', 'a delayed handoff leaves newer edits alone');
  assert.equal(get('#target').dataset.target, 'agent');
  assert.deepEqual([get('#task').selectionStart, get('#task').selectionEnd], [3, 10]);
  type('');
  get('#restore-unsent').click();
  assert.equal(get('#task').value, 'Review the contacts table');
  assert.equal(get('#target').dataset.target, 'overseer');
  type('Ask @ove');
  const ime = new w.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true });
  get('#task').dispatchEvent(ime);
  assert.equal(ime.defaultPrevented, false, 'the mention menu must leave composition keys to the input method');
  assert.equal(get('#task').value, 'Ask @ove');
  const mentions = posts.filter(m => m.type === 'mentionFiles');
  assert.equal(mentions.length, 0, "Overseer mentions cannot be intercepted by the previous agent repository's file matches");
  get('#task').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
  assert.equal(get('#task').value, 'Ask @overseer ');
  type('Ask @ove');
  get('#task').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, cancelable: true }));
  assert.equal(get('#task').value, 'Ask @ove', 'Shift+Enter keeps the draft available for a new line');
  console.log('PASS agent mention keys preserve IME composition and ignore unrelated repository matches');
  console.log('PASS the next draft keeps its destination, model and selection across startup and refresh');
  console.log('PASS composer preserves model and effort across typing and destination changes');
} finally { w.close(); }
