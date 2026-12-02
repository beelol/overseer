// Open PR only for an agent whose workstream has changes, as the pages and the host render it (no
// VS Code, no daemon). The changes are what the daemon's merge plan already says for the agent's
// worktree (its uncommitted files, or commits its target does not have): the chat's bar and its …
// menu offer Open PR only when files land; an agent with none, or one whose plan is not read yet,
// gets neither. The agents list offers it only from a plan read since the agent last changed.
const assert = require('assert'), fs = require('fs'), path = require('path');
const Module = require('module');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');

function page(scripts, body) {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of scripts) w.eval(media(name));
  return w;
}

// ---------- The agent's chat: its bar and its … menu (a fresh page for each agent).
{
  const show = (id, land) => {
    const w = page(['ui.js', 'plain-words.js', 'markdown.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js'], '<main id="root"></main>');
    try {
      const chat = new w.OverseerChat(w.document.getElementById('root'), { post: () => {}, mode: 'panel' });
      const $ = sel => w.document.querySelector(sel);
      chat.setRun({ run: { id, title: id, status: 'completed', harness: 'generic', capabilities: {} }, active: false, trusted: true, followUpSupported: false, prompt: 'x',
        workspace: { kind: 'worktree', path: `/work/${id}` }, land: { runId: id, worktree: true, removed: false, active: false, merged: false, conflicts: null, target: 'main', why: '', ...land } });
      const bar = { openPr: !!$('#open-pr'), merge: !!$('#merge-now') };
      $('#more').click();
      return { ...bar, menu: [...w.document.querySelectorAll('[role="menu"] [id]')].map(b => b.id) };
    } finally { w.close(); }
  };
  const work = show('with-work', { canMerge: true, files: 2, github: true, remote: 'origin' });
  assert.deepEqual([work.openPr, work.merge], [true, true], 'files to land: Merge and Open PR on its bar');
  assert(work.menu.includes('pr'), `and Open pull request in its menu: ${work.menu}`);
  const none = show('no-work', { canMerge: false, files: 0, github: true, remote: 'origin', why: 'Nothing to merge: overseer/no-work has no changes that are not already on main.' });
  assert.equal(none.openPr, false, 'no changes: no Open PR on its bar');
  assert(none.menu.includes('merge'), `its menu has Merge (it explains when there is nothing to merge): ${none.menu}`);
  assert(!none.menu.includes('pr'), `and no Open pull request: ${none.menu}`);
  const empty = show('net-empty', { canMerge: true, files: 0, github: true, remote: 'origin' });
  assert.equal(empty.openPr, false, 'commits whose changes cancel out: no file lands, no Open PR');
  assert(!empty.menu.includes('pr'), `${empty.menu}`);
  const unknown = show('not-read', { canMerge: false, files: 0, github: false, remote: undefined });
  assert(!unknown.menu.includes('pr'), `a plan not read yet is not a yes: ${unknown.menu}`);
  console.log('PASS the chat offers Open PR only when the agent\'s workstream has files to land');
}

// ---------- The host: the agents list reads the plan its chat already read, and never a new one.
{
  const load = Module._load;
  Module._load = function (name, ...args) { return name === 'vscode' ? { workspace: { isTrusted: true } } : load.call(this, name, ...args); };
  const { Landing } = require('../../extension/src/landing');
  Module._load = load;
  const runs = { a: { id: 'a', workspace_id: 'wa', status: 'completed', ended_ms: 5 }, b: { id: 'b', workspace_id: 'wb', status: 'completed', ended_ms: 5 }, c: { id: 'c', workspace_id: 'wc', status: 'running' } };
  const model = { run: id => runs[id], rootRun: r => r, workspace: id => ({ id, kind: 'worktree' }), state: { turns: {}, landings: {} } };
  let reads = 0;
  const client = { connected: true, on() {}, request: async () => { reads++; return {}; } };
  const landing = new Landing(client, model, {});
  const plan = (run, p) => landing.plans.set(run.workspace_id, { plan: p, key: landing.key(run), at: Date.now() });
  plan(runs.a, { ok: true, files: [{ path: 'a.txt', status: 'M' }] });
  plan(runs.b, { ok: false, reason: 'Nothing to merge' });
  plan(runs.c, { ok: true, files: [{ path: 'c.txt', status: 'A' }] });
  assert.equal(landing.hasWork('a'), true, 'files to land');
  assert.equal(landing.hasWork('b'), false, 'nothing to merge');
  assert.equal(landing.hasWork('c'), false, 'still working: not yet');
  runs.a.ended_ms = 9;
  assert.equal(landing.hasWork('a'), false, 'a plan read before the agent changed is not trusted');
  assert.equal(reads, 0, 'asking reads no new plan');
  console.log('PASS the agents list offers Open PR only from a current plan with files to land, reading none');
}
