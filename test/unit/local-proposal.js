// An explicit local start uses the normal proposal and answer flow.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const dom = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
const w = dom.window;
w.HTMLElement.prototype.scrollIntoView = () => {};
for (const name of ['ui', 'plain-words', 'notice-model', 'notice-card', 'home']) {
  w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', name + '.js'), 'utf8'));
}

try {
  const sent = [];
  const swarms = [];
  const home = w.OverseerHome.create(w.document.querySelector('main'), {
    post: message => sent.push(JSON.parse(JSON.stringify(message))),
    getState: () => ({ runs: [], attention: [], swarms }),
  });
  const show = (id, actions, lines) => {
    home.session({ id: 's', run_id: 'overseer', messages: [], proposals: [{ id, actions, lines, state: 'open', ts: 1 }], cards: [] });
    return w.document.querySelector('.proposal');
  };
  const local = {
    action: 'start', title: 'Totals', repo: '/examples/pipeline', permission_mode: 'manual',
    profile_id: 'local-ollama', harness: 'opencode-serve', model: 'ollama/qwen3.5:4b',
    prompt: 'Compute the total.\n  Keep <img src="example"> as text.\n' + 'Long task. '.repeat(500),
  };
  const other = { ...local, profile_id: 'elsewhere', harness: 'codex-app' };
  const actions = [local, other, { ...local, action: 'message' }];
  const lines = ['Start in /examples/pipeline', 'Other start', 'Message to the reviewer'];
  let card = show('one', actions, lines);
  const [item, next, message] = card.querySelectorAll('.proposal-list > li');
  const review = item.querySelector('details');
  assert.ok(review && !review.open, 'local task details are collapsed');
  assert.match(item.firstElementChild.textContent, /Totals.*pipeline.*Separate worktree/);
  assert.equal(item.querySelector('.proposal-route').textContent, 'Qwen 3.5 4B · On this Mac · Ask first');
  assert(!item.firstElementChild.textContent.includes(local.repo));
  assert.equal(next.textContent, lines[1]);
  assert.equal(message.textContent, lines[2]);
  assert.equal(card.querySelectorAll('img').length, 0);
  review.querySelector('summary').click();
  assert(review.open);
  assert.equal(review.querySelector('pre').textContent, local.prompt);
  assert(review.textContent.includes(local.repo) && review.textContent.includes(local.model));
  assert.deepEqual(sent, []);
  assert.equal(show('one', actions, lines), card);
  assert(review.open, 'refresh keeps review open');
  const yes = card.querySelector('[data-proposal=yes]');
  yes.click(); yes.click();
  assert.deepEqual(sent, [{ type: 'overseerAnswer', id: 'one', yes: true }]);
  card = show('two', [{ ...local, workspace_mode: 'current', model: 'ollama/example:4b', permission_mode: 'plan' }]);
  assert.match(card.textContent, /Current checkout.*example:4b.*Plan only/);
  card.querySelector('[data-proposal=no]').click();
  assert.deepEqual(sent[1], { type: 'overseerAnswer', id: 'two', yes: false });
  card = show('three', [{ action: 'start', harness: local.harness, profile_id: local.profile_id }]);
  for (const missing of ['Folder unavailable', 'Task text unavailable', 'Model unavailable', 'Permissions unavailable']) assert(card.textContent.includes(missing));
  assert(!card.textContent.includes('Ask first'));
  card = show('four', [{ ...local, profile_id: null }], ['Destination not confirmed']);
  assert.equal(card.querySelector('details'), null);
  assert(card.textContent.includes('Destination not confirmed'));
  const view = {
    category: 'Sample totals', objective: local.prompt, source_change_permission: 'isolated',
    repositories: [{ repo_root: local.repo, source_commit: 'example-revision' }],
    director: { state: 'qualified', harness: 'opencode', profile_id: local.profile_id, model: local.model },
    worker_route: { model: local.model }, account_pool: { targets: ['local-ollama'] },
    summary: 'Local only · up to 2 workers · 60 min',
  };
  const swarm = { action: 'swarm', op: 'start', start_readback: view };
  card = show('five', [swarm], ['Local Swarm']);
  const itemText = card.querySelector('li').firstElementChild.textContent;
  assert.match(itemText, /Start local Swarm.*Sample totals.*pipeline/);
  assert(!itemText.includes(local.repo));
  assert.match(card.textContent, /Qwen 3.5 4B.*up to 2 workers.*60 min/);
  assert.match(card.textContent, /shares one Ollama model/);
  assert.match(card.textContent, /Automatic edits.*isolated worktrees.*No cloud fallback/);
  assert.match(card.querySelector('details').textContent, /Workers use file tools.*director checks the combined changes/i);
  assert.equal(card.querySelectorAll('img').length, 0);
  const scrolled = [];
  card.scrollIntoView = options => scrolled.push(options.block);
  card.querySelector('summary').click();
  card.querySelector('details').dispatchEvent(new w.Event('toggle'));
  assert.deepEqual(scrolled, ['nearest']);
  assert.equal(card.querySelector('pre').textContent, local.prompt);
  assert.deepEqual([...card.querySelectorAll('code')].map(el => el.textContent), [local.repo, local.model, 'example-revision']);
  assert.equal(sent.length, 2);
  card.querySelector('[data-proposal=no]').click();
  assert.deepEqual(sent[2], { type: 'overseerAnswer', id: 'five', yes: false });
  // The answer arrives after the assistant's "waiting for approval" message.
  // Keep the transcript in order and put the actual receipt last, even on reload.
  const receipt = { id: 'five', ts: 1, answered_ms: 3, actions: [swarm], state: 'yes',
    lines: ['Start local Swarm in ' + local.repo + ' ' + local.prompt], result: 'Done: started the sw-123456789abc swarm.',
    rows: [{ action: 'swarm', run_id: 'sw-123456789abc', delivery: 'start', state: 'sent', why: 'named', sent_ms: 3 }] };
  const after = { id: 's', run_id: 'overseer', messages: [
    { id: 'msg', ts: 2, source: 'overseer', text: 'Waiting for your confirmation.' },
  ], proposals: [], cards: [receipt] };
  home.session(after);
  card = w.document.querySelector('.done-card');
  assert.equal(card.querySelector('.proposal-head span:last-child').textContent, 'Swarm started');
  assert.ok(w.document.querySelector('.home-msg').compareDocumentPosition(card) & w.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(card.querySelector('details pre').textContent, local.prompt);
  assert(!card.querySelector('li').firstElementChild.textContent.includes(local.repo));
  assert(!card.textContent.includes('a new agent'));
  assert(!card.querySelector('[data-proposal], .card-row-agent'));
  assert.equal(sent.length, 3);
  const link = card.querySelector('.swarm-director');
  assert(link.hidden);
  swarms.push({ id: receipt.rows[0].run_id, status: 'running', director: 'director-id' });
  home.state();
  assert.equal(card.querySelector('.proposal-status').textContent, 'Swarm running');
  assert(!link.hidden);
  link.click();
  assert.deepEqual(sent[3], { type: 'openAgent', runId: 'director-id' });
  swarms[0].status = 'completed';
  for (const [integrated, label] of [
    [undefined, 'Swarm finished · Check the result'],
    [false, 'Swarm finished · No changes integrated'],
    [true, 'Swarm finished · Changes integrated and checked'],
  ]) {
    swarms[0].integrated = integrated;
    home.state();
    assert.equal(card.querySelector('.proposal-status').textContent, label);
  }
  const changes = card.querySelector('.swarm-review');
  assert(changes.hidden);
  const commit = 'a'.repeat(40);
  swarms[0].reviewCommit = commit;
  home.state();
  assert(!changes.hidden);
  changes.open = true;
  changes.dispatchEvent(new w.Event('toggle'));
  const request = { type: 'swarmReview', id: swarms[0].id, commit };
  assert.deepEqual(sent.pop(), request);
  home.swarmReview({ ...request, commit: 'b'.repeat(40), diff: 'wrong revision' });
  assert(!changes.textContent.includes('wrong revision'));
  home.swarmReview({ ...request, diff: '+<img src="example">' });
  assert(changes.textContent.includes('+<img src="example">'));
  assert.equal(changes.querySelector('img'), null);
  swarms[0] = { id: receipt.rows[0].run_id, status: 'stalled' };
  home.state();
  assert(changes.hidden && !changes.open && !changes.textContent.includes('example'));
  assert.equal(card.querySelector('.proposal-status').textContent, 'Swarm stalled');
  const receiptText = require('../../extension/src/swarm-receipt');
  const blocked = { director: { harness: 'opencode', model: 'ollama/qwen3.5:4b' }, status: 'stalled',
    active_worker_processes: 0, job_counts: { total: 2 }, stall_reason: 'director_termination_unknown',
    benefit: { decision: 'blocked', reason: 'local_deadline_exceeded', estimated_ms: 245000,
      remaining_ms: 151700, timing_source: 'worker_wait_budget' } };
  swarms[0].summary = receiptText.summary(blocked);
  home.state();
  const detail = card.querySelector('.swarm-summary');
  assert.match(detail.textContent, /OpenCode · ollama\/qwen3.5:4b/);
  assert.match(detail.textContent, /245 s estimated · 151.7 s left at planning/);
  assert.match(detail.textContent, /0 active workers · 0 of 2 jobs accepted/);
  assert(!detail.textContent.includes('unknown'));
  swarms[0].summary = receiptText.summary({ director: { model: '<img src="example">' } });
  home.state();
  assert.equal(detail.querySelector('img'), null);
  delete swarms[0].summary;
  home.state();
  assert(detail.hidden && !detail.textContent);
  assert(link.hidden);
  link.click();
  assert.equal(sent.length, 4, 'a missing director never opens a previous agent');
  home.session({ ...after, cards: [{ ...receipt, id: 'declined', state: 'no', rows: [], result: 'Declined' }] });
  assert.match(w.document.querySelector('.done-card').textContent, /Declined/);
  assert(!w.document.querySelector('.done-card').textContent.includes('Swarm started'));
  home.session({ ...after, cards: [{ ...receipt, id: 'delayed', rows: [{ ...receipt.rows[0], state: 'held' }] }] });
  assert.match(w.document.querySelector('.done-card .proposal-head').textContent, /Waiting/);
  for (const [index, action] of [
    { ...swarm, op: 'pause' },
    { ...swarm, start_readback: { ...view, director: { profile_id: 'other' } } },
    { ...swarm, start_readback: { ...view, account_pool: { targets: ['local-ollama', 'other'] } } },
    { ...swarm, start_readback: { ...view, worker_route: { model: 'other' } } },
  ].entries()) {
    card = show('other-' + index, [action], ['Original wording']);
    assert.equal(card.querySelector('li').textContent, 'Original wording');
  }
  console.log('Local proposal review: PASS');
} finally {
  setTimeout(() => dom.window.close(), 800);
}
