// A locally chosen model is a delivery decision, even before its first profile exists.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const local = {
  tag: 'demo:4b', installed: true, verified: 'passed', tools: true,
  fit: { status: 'fits', bytes: 5 * 2 ** 30, context: 32768 },
};
const shared = { harness: 'codex', account: 'build', model: 'small' };
const accounts = [{ id: 'build', harnesses: ['codex'], signedIn: true, name: 'Build' }];
const discover = (sharedManual = shared) => ({
  trusted: true, sendTo: 'overseer', repos: [{ path: '/example', name: 'Pipeline' }],
  accounts: [...accounts], defaults: shared, sharedManual,
  harnesses: ['codex', 'opencode', 'opencode-serve'].map(harness => ({ harness, installed: true })),
  continuity: {
    connection: { state: 'online' },
    new_agents: { default: { harness: 'codex', profile_id: 'build', local: false } },
    local: { ollama: { running: true }, models: [local], pick: { ...local, context: 32768 } },
  },
});

function scenario(name, options = {}) {
  const w = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true }).window;
  try {
    w.HTMLElement.prototype.scrollIntoView = () => {};
    for (const file of ['ui', 'logos', 'plain-words', 'automatic-accounts', 'workspace-choice', 'prompt-tools',
      'continuity-text', 'continuity', 'composer']) {
      w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', file + '.js'), 'utf8'));
    }
    const posts = [], get = selector => w.document.querySelector(selector);
    const view = w.OverseerComposer.create(get('main'), { post: m => posts.push(m) });
    view.data(options.inherited ? { ...discover({
      account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/demo:4b',
    }), sendTo: 'agent' } : options.offlineFix ? { ...discover(), sendTo: 'agent' } : discover());
    const task = get('#task'), target = get('#target');
    const text = 'Build the contacts list';
    const type = value => { task.value = value; task.dispatchEvent(new w.Event('input')); };
    if (options.implicit) {
      const form = { ...shared, routing: 'manual', repo: '/example' };
      const offline = discover().continuity;
      offline.new_agents.local_only = true;
      w.OverseerContinuity.set(offline);
      w.OverseerContinuity.defaults({ data: discover(), form });
      assert.equal(form.account, 'local-ollama');
      w.OverseerContinuity.set(discover().continuity);
      w.OverseerContinuity.restoreOnline({ data: discover(), form });
      assert.equal(form.account, shared.account);
      assert.equal(form.model, shared.model);
      console.log('PASS ' + name);
      return;
    }
    if (!options.empty) type((options.addressed ? '@overseer ' : '') + text);
    if (options.offlineFix) {
      const offline = discover().continuity;
      offline.connection.state = 'offline';
      offline.new_agents.harnesses = [{ harness: 'codex', usable: false, why: 'offline' }];
      w.OverseerContinuity.set(offline);
      const fix = get('.composer-note button.fix');
      assert.match(fix.textContent, /Use a local model/);
      fix.click();
      assert.match(target.textContent, /OpenCode.*demo:4b/);
      if (!options.reconnectAfter) w.OverseerContinuity.set(discover().continuity);
      assert.match(target.textContent, /OpenCode.*demo:4b/, 'the local choice must hold until this task starts');
    } else if (!options.inherited) {
      assert.equal(target.dataset.target, 'overseer');
      target.click();
      const choose = label => [...w.document.querySelectorAll('.menu-item')]
        .find(item => item.querySelector('.menu-label')?.textContent === label).click();
      choose('OpenCode');
      if (options.open) view.data(discover());
      choose(options.best ? 'Best fit · demo:4b' : 'demo:4b');
    }
    assert.equal(target.dataset.target, 'agent', 'a direct local choice must switch the target');
    assert.match(target.textContent, /OpenCode.*demo:4b/);
    if (options.empty) { view.data(options.offlineFix ? { ...discover(), sendTo: 'agent' } : discover()); type(text); }
    task.focus(); task.setSelectionRange(2, 6);
    if (options.refresh) view.data(options.offlineFix ? { ...discover(), sendTo: 'agent' } : discover());
    if (options.lostProject) {
      const other = { path: '/another', name: 'Another project' };
      for (const repos of [[other], [], [other]]) {
        view.data({ ...discover(), repos });
        assert(get('#start').disabled);
        assert.match(get('.composer-note').textContent, /repository.*unavailable/i);
        task.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter' }));
        assert(!posts.some(m => m.type === 'start'));
        assert.equal(task.value, text);
      }
      if (options.reselect) view.notice({ kind: 'repo', repo: other });
      else view.data({ ...discover(), repos: [other, ...discover().repos] });
    }
    if (options.compact) {
      target.getBoundingClientRect = () => ({ top: 0, width: 110 });
      get('[data-chip="repo"]').getBoundingClientRect = () => ({ top: 45, width: 90 });
      const profile = { id: 'local-ollama', name: 'OpenCode · Local models', harnesses: ['opencode-serve'], signedIn: true };
      for (const list of [accounts, [...accounts, profile]]) {
        view.data({ ...discover(), accounts: list });
        const caption = get('#composer-account');
        assert.equal(caption.hidden, false);
        assert.equal(caption.textContent, 'Local · demo:4b');
        assert.match(caption.title, /demo:4b/);
        assert.match(target.title, /demo:4b/);
      }
    }
    if (options.changed) {
      view.onState({ accounts, sharedManual: { ...shared, model: 'newer' } });
      assert.match(target.textContent, /OpenCode.*demo:4b/);
      view.data(discover(null));
    }
    if (options.missing) {
      const unavailable = discover();
      unavailable.harnesses.find(h => h.harness === 'opencode-serve').installed = false;
      view.data(unavailable);
      assert.equal(get('#start').disabled, true);
      assert.match(get('.composer-note').textContent, /OpenCode is not installed/);
      assert.match(target.textContent, /OpenCode.*demo:4b/);
      assert.equal(task.value, text);
      view.data(discover());
    }
    assert.equal(task.value, text);
    assert.deepEqual([w.document.activeElement === task, task.selectionStart, task.selectionEnd], [true, 2, 6]);
    assert.equal(target.dataset.target, 'agent');
    assert.match(target.textContent, /OpenCode.*demo:4b/);
    assert.equal(get('#start').disabled, false);
    if (options.permission) view.setTaskMode(options.permission);
    assert.equal(get('#composer-permission .chip-label').textContent, options.permission ? 'Auto' : 'Ask first');
    get('#start').click();
    const message = posts.at(-1);
    assert.equal(message.type, 'start');
    assert.equal(message.form.options.permission_mode, options.permission || 'manual');
    assert.equal(message.form.prompt, text);
    assert.equal(message.form.repo, options.reselect ? '/another' : '/example');
    assert.equal(message.form.routing, 'manual');
    assert.equal(message.form.harness, 'opencode-serve');
    assert.equal(message.form.account, 'local-ollama');
    assert.equal(message.form.model, options.best ? '' : 'ollama/demo:4b');
    assert(!posts.some(m => m.type === 'overseerSend'));
    if (options.offlineFix) {
      assert.deepEqual({ ...message.form.beforeOffline }, shared);
      if (options.failed) {
        view.notice({ kind: 'startFailed', sendId: message.sendId, message: 'Unavailable' });
        assert.equal(task.value, text);
        assert.match(target.textContent, /OpenCode.*demo:4b/);
        get('#start').click();
        assert.equal(posts.at(-1).form.account, 'local-ollama');
        assert.deepEqual({ ...posts.at(-1).form.beforeOffline }, shared);
      }
      if (options.nextDraft === 'during') type('Still local');
      view.notice({ kind: 'started', runId: 'first', sendId: posts.at(-1).sendId });
      if (options.nextDraft === 'after') type('Still local');
      if (options.reconnectAfter) {
        view.data({ ...discover(), sendTo: 'agent' });
        assert.match(target.textContent, /OpenCode.*demo:4b/);
        w.OverseerContinuity.set(discover().continuity);
      }
      if (options.nextDraft) {
        assert.equal(task.value, 'Still local');
        assert.match(target.textContent, /OpenCode.*demo:4b/);
        view.data({ ...discover(), sendTo: 'agent' });
        assert.equal(task.value, 'Still local');
        assert.match(target.textContent, /OpenCode.*demo:4b/);
        type('');
        assert.match(target.textContent, /Codex.*small/, 'clearing the second draft restores the online route');
        assert.equal(posts.filter(m => m.type === 'start').length, 1);
      } else assert.match(target.textContent, /Codex.*small/, 'only a fresh task can return to the previous online choice');
    } else assert.equal(message.form.beforeOffline, undefined, 'a local menu choice stays local');
    if (options.changed) {
      view.notice({ kind: 'started', runId: 'first' });
      view.data({ ...discover(), sendTo: 'agent' });
      assert.match(target.textContent, /Codex.*small/, 'a fresh task can follow a newly saved default');
    }
    console.log('PASS ' + name);
  } finally { w.close(); }
}

scenario('a confirmed Auto preference is respected', { permission: 'auto' });
scenario('explicit local choice switches away from Overseer');
scenario('repeated discovery before the first local profile exists', { refresh: true });
scenario('a default change elsewhere cannot retarget a local draft', { changed: true });
scenario('an inherited local default also protects a draft while typing', { inherited: true, changed: true });
scenario('an open picker still works across discovery', { open: true });
scenario('an explicit model replaces a leading Overseer address', { addressed: true });
scenario('Best fit stays local even when selected before typing', { best: true, empty: true, refresh: true });
scenario('missing OpenCode blocks launch without a silent cloud switch', { missing: true });
scenario('a narrow sidebar keeps the exact local model visible with or without a profile', { compact: true });
scenario('an automatic offline default can return online for a fresh task', { implicit: true });
scenario('explicit offline local fix is honored on immediate send', { offlineFix: true, best: true });
scenario('explicit offline local fix survives reconnection', { offlineFix: true, best: true, refresh: true });
scenario('one-click offline start before typing returns online only for a fresh task', { offlineFix: true, best: true, empty: true, reconnectAfter: true });
scenario('a second draft typed while starting stays local on reconnect', { offlineFix: true, best: true, reconnectAfter: true, nextDraft: 'during' });
scenario('a second draft typed after launch stays local until cleared', { offlineFix: true, best: true, reconnectAfter: true, nextDraft: 'after' });
scenario('failed offline start keeps its destination and remains temporary on retry', { offlineFix: true, best: true, failed: true });
scenario('a draft waits for its original repository after discovery drops it', { lostProject: true });
scenario('a different repository requires an explicit choice', { lostProject: true, reselect: true });
