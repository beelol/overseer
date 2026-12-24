// A new agent's draft survives a renderer restart before the account is a saved default.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const model = tag => ({ tag, installed: true, verified: 'passed', tools: true, context: 32768,
  fit: { status: 'fits', bytes: 5 * 2 ** 30, context: 32768 } });
function discovery(tag = 'demo:4b') {
  const sharedManual = { account: 'team', harness: 'codex', model: 'small' };
  return {
    trusted: true, sendTo: 'overseer', defaults: sharedManual, sharedManual,
    repos: [{ path: '/example', name: 'Example' }],
    accounts: [{ id: 'team', name: 'Team', harnesses: ['codex'], signedIn: true }],
    harnesses: ['codex', 'opencode', 'opencode-serve'].map(harness => ({ harness, installed: true })),
    continuity: { connection: { state: 'online' }, local: { models: [model(tag)], pick: model(tag) } },
  };
}
const words = 'Create the contacts view';
function open(saved, run) {
  const w = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true }).window;
  try {
    w.HTMLElement.prototype.scrollIntoView = () => {};
    for (const file of ['ui', 'logos', 'plain-words', 'automatic-accounts', 'workspace-choice',
      'prompt-tools', 'continuity-text', 'continuity', 'composer']) {
      w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', file + '.js'), 'utf8'));
    }
    const get = selector => w.document.querySelector(selector);
    const out = [];
    const view = w.OverseerComposer.create(get('main'), {
      ...saved, post: m => { if (m.type === 'start' || m.type === 'overseerSend') out.push(m); },
      onTarget: target => { saved.targetState = JSON.parse(JSON.stringify(target)); },
      onDraft: (draft, mentions, account, recovery) => {
        saved.draft = draft; saved.draftAccount = account;
        saved.recovery = recovery && JSON.parse(JSON.stringify(recovery));
      },
    });
    const task = get('#task');
    const type = text => { task.value = text; task.dispatchEvent(new w.Event('input')); };
    const enter = () => task.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const pick = (...labels) => {
      get('#target').click();
      for (const label of labels) [...w.document.querySelectorAll('.menu-item')]
        .find(e => e.querySelector('.menu-label')?.textContent === label).click();
    };
    run({ view, get, task, type, enter, pick, out });
  } finally { w.close(); }
}
open({}, ({ view, task, type, enter, out, get }) => {
  const route = { account: 'team', harness: 'claude', model: '' };
  const defaults = { ...discovery(), sendTo: 'agent', defaults: route, sharedManual: route,
    accounts: [{ id: 'team', name: 'Team', harnesses: ['claude'], signedIn: true }],
    harnesses: [{ harness: 'claude', installed: true }] };
  view.data(defaults);
  type(words);
  view.data({ ...defaults, accounts: [{ ...defaults.accounts[0], manualOnly: true }] });
  enter();
  assert.equal(out.length, 0, 'a billing change cannot silently spend on an existing draft');
  assert.equal(task.value, words);
  assert.match(get('.composer-note').textContent, /separate billing/);
  get('.composer-note button.fix').click();
  enter();
  assert.equal(out[0].form.manualBilling, true);
  assert.equal(out[0].form.account, 'team');
});
console.log('PASS switching to Claude API billing needs a fresh choice and keeps the draft');

function localDraft(best = false) {
  const saved = {};
  open(saved, ({ view, type, pick }) => {
    view.data(discovery());
    type(words);
    pick('OpenCode', best ? 'Best fit · demo:4b' : 'demo:4b');
  });
  return saved;
}
for (const best of [false, true]) {
  open(localDraft(best), ({ view, task, enter, out }) => {
    assert.equal(task.value, words);
    enter();
    assert.equal(out.length, 0, 'a restored draft cannot launch before discovery');
    const data = discovery();
    data.repos.unshift({ path: '/other', name: 'Other' });
    view.data(data);
    view.onState({ accounts: data.accounts, sharedManual: { ...data.sharedManual, model: 'newer' } });
    enter();
    assert.equal(out.length, 1);
    const f = out[0].form;
    assert.deepEqual([f.routing, f.harness, f.account, f.model, f.repo, f.prompt],
      ['manual', 'opencode-serve', 'local-ollama', best ? '' : 'ollama/demo:4b', '/example', words]);
  });
}
console.log('PASS local name and Best fit survive restart without a profile, despite changed defaults');

open(localDraft(), ({ view, task, enter, out }) => {
  const data = discovery();
  view.data({ ...data, harnesses: data.harnesses.slice(0, 2) });
  enter();
  assert.equal(out.length, 0, 'missing local harness must block delivery');
  assert.equal(task.value, words);
});

open(localDraft(), ({ view, task, enter, pick, out, get }) => {
  view.data(discovery('other:4b'));
  enter();
  assert.equal(out.length, 0, 'missing local harness or tag never permits substitution');
  assert.match(get('.composer-note').textContent, /demo:4b/);
  assert.equal(task.value, words);
  pick('Codex', 'Default model');
  enter();
  assert.equal(out[0].form.harness, 'codex', 'the user can deliberately choose a different destination');
  assert.equal(out[0].form.prompt, words);
});
console.log('PASS missing model holds the draft until an explicit choice');

open(localDraft(), ({ view, task, enter, pick, out, get }) => {
  view.data(discovery());
  enter();
  pick('Codex', 'Default model');
  view.notice({ kind: 'startFailed', message: 'Launch failed' });
  get('#restore-unsent').click();
  assert.equal(task.value, words);
  enter();
  assert.deepEqual(out.map(m => m.form.harness), ['opencode-serve', 'opencode-serve']);
});
console.log('PASS restoring a rejected launch also restores its original local model');

for (const previous of [undefined, { harness: 'opencode-serve', account: 'other', model: '' },
  { harness: 'codex', account: 'different', model: 'small' }]) {
  const saved = { draft: words, targetState: { target: 'agent', explicit: true, agent: previous } };
  for (const retry of [false, true]) open(saved, ({ view, task, enter, pick, out }) => {
    view.data(discovery());
    enter();
    assert.equal(out.length, 0, 'an unknown or changed route stays held across repeated reloads');
    assert.equal(task.value, words);
    if (retry) {
      pick('OpenCode', 'demo:4b');
      enter();
      assert.equal(out[0].form.account, 'local-ollama');
    }
  });
}
console.log('PASS older and mismatched routes need a fresh choice even after another restart');

for (const chat of [true, false]) {
  const saved = chat ? {} : localDraft();
  const local = { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/demo:4b' };
  let interrupted;
  open(saved, ({ view, type, enter, out }) => {
    view.data(discovery());
    view.onState({ overseerDestination: local });
    type(words);
    enter();
    assert.equal(out.length, 1);
    assert.equal(saved.draft, '');
    assert.equal(saved.recovery?.[0]?.text, words, 'keep the pending text before acknowledgment');
    type('Already working on the next task');
    interrupted = structuredClone(saved);
    const receipt = { kind: chat ? 'overseerDelivery' : 'started', ok: true };
    view.notice({ ...receipt, sendId: out[0].sendId - 1 });
    assert.equal(saved.recovery[0].text, words, 'stale receipts cannot clear an unrelated send');
    view.notice({ ...receipt, sendId: out[0].sendId });
    assert(!saved.recovery?.length);
    assert.equal(saved.draft, 'Already working on the next task');
  });
  open(interrupted, ({ view, get, task, type, enter, out }) => {
    view.data(discovery());
    view.onState({ overseerDestination: discovery().sharedManual });
    const restore = get('#restore-unsent');
    assert(restore.disabled);
    assert.equal(task.value, 'Already working on the next task');
    type('');
    assert.match(restore.textContent, /unconfirmed/i);
    restore.click();
    assert.equal(task.value, words);
    assert.equal(out.length, 0, 'restoring uncertain delivery never submits it');
    enter();
    if (chat) assert.equal(out.length, 0, 'a different Overseer account needs confirmation');
    else assert.equal(out[0].form.account, local.account, 'a local task stays local');
  });
}
console.log('PASS uncertain chat and task sends are recoverable without touching newer text');

for (const prefix of ['@overseer.js ', '@overseer-tools ', '@overseer/workflows ', '  @Overseer\n']) {
  open({}, ({ view, type, pick, enter, out }) => {
    const data = discovery();
    view.data(data);
    view.onState({ overseerDestination: data.sharedManual });
    pick('OpenCode', 'demo:4b');
    type(prefix + words);
    enter();
    assert.equal(out.length, 1);
    if (prefix.endsWith('\n')) {
      assert.equal(out[0].type, 'overseerSend');
      assert.equal(out[0].text, words);
    } else {
      assert.equal(out[0].type, 'start');
      assert.equal(out[0].form.account, 'local-ollama');
      assert.equal(out[0].form.prompt, prefix + words);
    }
  });
}
console.log('PASS only the complete @overseer command redirects a local task');

for (const refresh of ['data', 'onState']) {
  const saved = {};
  open(saved, ({ view, task, type, enter, get, out, pick }) => {
    const data = discovery();
    data.accounts.push({ ...data.accounts[0], id: 'second', name: 'Second' });
    view.data({ ...data, sendTo: 'agent' });
    type(words);
    task.focus();
    task.setSelectionRange(2, 6);
    const next = { ...data, sharedManual: { ...data.sharedManual, account: 'second' } };
    view[refresh](next);
    enter();
    assert.equal(out.length, 0, refresh + ' cannot move a direct draft to another account');
    assert.equal(saved.targetState.agent.account, 'team');
    assert.match(get('.composer-note').textContent, /choose an agent/i);
    assert.equal(task.value, words);
    assert.equal(task.ownerDocument.activeElement, task);
    assert.deepEqual([task.selectionStart, task.selectionEnd], [2, 6]);
    pick('Codex', 'Default model');
    enter();
    assert.equal(out[0].form.account, 'second', 'an explicit picker change is respected');
  });
}
console.log('PASS a live agent draft is held across account changes in other windows');
