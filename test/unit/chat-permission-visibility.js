// Keep the pinned answer available while the matching card is visible, clipped or replaced.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

async function exercise() {
  const w = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true }).window;
  try {
    const posts = [], observers = [];
    w.IntersectionObserver = class {
      constructor(callback, options) { this.callback = callback; this.options = options; this.targets = new Set(); observers.push(this); }
      observe(node) { this.targets.add(node); }
      disconnect() { this.targets.clear(); }
      report(node, ratio = 1, width = 100) {
        this.callback([{ target: node, isIntersecting: ratio > 0, intersectionRatio: ratio, boundingClientRect: { width, height: 80 } }]);
      }
    };
    for (const script of ['ui', 'plain-words', 'markdown', 'context-meter', 'prompt-tools', 'slash-menu', 'continuity-text', 'continuity',
      'notice-model', 'notice-card', 'conversation-text', 'conversation', 'chat']) {
      w.eval(fs.readFileSync(require.resolve('../../extension/media/' + script + '.js'), 'utf8'));
    }
    const root = w.document.querySelector('main');
    const chat = new w.OverseerChat(root, { mode: 'panel', post: m => posts.push(m) });
    const request = { kind: 'permission', request_id: 'update', tool: 'Write', input: { content: 'Preview text' }, always: { label: 'Writes' } };
    const show = (attention, id = 'contacts') => chat.setRun({ trusted: true, active: true, followUpSupported: true,
      run: { id, harness: 'opencode-serve', status: attention ? 'waiting_for_user' : 'running', attention } });
    const add = (id = 'contacts') => chat.add({ seq: 1, run_id: id, kind: 'permission', payload: request });
    const answers = () => posts.filter(m => m.type === 'permission');
    const get = selector => root.querySelector(selector);
    const pinned = get('#perm');
    show();
    chat.prompt.focus();
    chat.prompt.value = 'Keep the filter';
    chat.prompt.dispatchEvent(new w.Event('input'));
    chat.prompt.setSelectionRange(5, 8);
    show(request);
    assert(!pinned.hidden, 'the pinned prompt is available before history arrives');
    add();
    const card = get('.perm-card.pending'), row = get('.perm-card.pending .perm-actions');
    const observer = observers.find(o => o.targets.has(card) && o.targets.has(pinned));
    observer?.report(card);
    observer?.report(pinned, .99);
    assert(!row.hidden);
    observer?.report(pinned);
    assert(row.hidden && !pinned.hidden, 'only the inline answers disappear');
    assert.equal(observer.options.threshold, 1);
    assert.match(card.querySelector('.perm-preview').textContent, /Preview text/);
    assert(card.querySelector('details') && !card.hidden);
    chat.prompt.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
    assert.equal(answers().length, 0);
    assert.equal(w.document.activeElement, chat.prompt);
    assert.equal(chat.prompt.value, 'Keep the filter');
    assert.deepEqual([chat.prompt.selectionStart, chat.prompt.selectionEnd], [5, 8]);

    observer.report(card, .8);
    assert(!row.hidden && !pinned.hidden, 'a clipped card keeps its controls');
    const matches = row.matches.bind(row);
    row.matches = query => query === ':hover' || matches(query);
    observer.report(card);
    assert(!row.hidden, 'keep the pointer target under the owner');
    row.matches = matches;
    row.dispatchEvent(new w.Event('pointerleave'));
    await Promise.resolve();
    assert(row.hidden);
    observer.report(card, .8);
    const allow = row.querySelector('[data-permission=allow]');
    allow.focus();
    card.querySelector('details').open = true;
    observer.report(card);
    show(request);
    assert.equal(w.document.activeElement, allow, 'a refresh cannot remove the focused answer');
    assert(!row.hidden && card.querySelector('details').open);
    row.querySelector('[data-permission=deny]').focus();
    await Promise.resolve();
    assert(!row.hidden, 'Tab can reach the remaining answers');
    chat.prompt.focus();
    await Promise.resolve();
    assert(row.hidden);
    observer.report(pinned, 1, 0);
    assert(!row.hidden, 'a collapsed bar cannot replace the card');
    observer.report(pinned);
    pinned.querySelector('[data-permission=always]').click();
    assert.deepEqual({ ...answers()[0] }, { type: 'permission', request_id: 'update', allow: true, always: true });
    assert.equal(answers().length, 1);
    show({ ...request, always: undefined });
    assert(!row.hidden && !observer.targets.size, 'a missing session option preserves the inline choice');
    observer.report(card);
    assert(!row.hidden, 'late observations are ignored');
    show(request);
    show(undefined, 'deals');
    add('deals');
    show(request, 'deals');
    const active = observers.filter(o => o.targets.size);
    assert.equal(active.length, 1, 'history first and reused request IDs work across runs');
    const next = get('.perm-card.pending');
    active[0].report(next);
    active[0].report(pinned);
    assert(next.querySelector('.perm-actions').hidden);
    chat.add({ seq: 2, run_id: 'deals', kind: 'permission_answered', payload: { request_id: 'update', allow: true } });
    assert.equal(active[0].targets.size, 0);
    assert.match(next.textContent, /Allowed/);
    show(undefined, 'review');
    delete w.IntersectionObserver;
    show(request, 'review');
    add('review');
    assert(!get('.perm-card.pending .perm-actions').hidden && !pinned.hidden, 'both available without visibility evidence');
    console.log('PASS one visible set of answers, pinned fallback, keyboard safety, run changes and decision history');
  } finally { w.close(); }
}
exercise().catch(error => { console.error(error); process.exitCode = 1; });
