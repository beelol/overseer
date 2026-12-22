// Exercise the same picker and postMessage path used by Overseer chat.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const w = new JSDOM('<section></section>', { runScripts: 'outside-only' }).window;
try {
  w.requestAnimationFrame = () => {};
  for (const name of ['ui', 'logos', 'automatic-accounts', 'workspace-choice', 'prompt-tools', 'composer']) {
    w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media', name + '.js'), 'utf8'));
  }
  const agents = [
    { id: 'short', title: 'CRM' }, { id: 'long', title: 'CRM tests' },
    ...Array.from({ length: 14 }, (_, i) => ({ id: String(i), title: 'Review ' + i })),
    { id: 'back', title: 'Billing', status: 'running' },
    { id: 'front', title: 'Billing', status: 'completed' },
  ].map(a => ({ harness: 'claude', ...a }));
  const posts = [];
  const get = selector => w.document.querySelector(selector);
  const view = w.OverseerComposer.create(get('section'), { agents: () => agents, post: m => posts.push(m) });
  const task = get('#task');
  const type = text => { task.value = text; task.dispatchEvent(new w.Event('input')); };
  const key = key => task.dispatchEvent(new w.KeyboardEvent('keydown', { key, cancelable: true }));
  const send = () => { key('Enter'); return posts.filter(m => m.type === 'overseerSend').at(-1); };
  const pick = (query, position) => {
    type(query);
    assert.equal(get('#mentions').hidden, false, 'search the entire agent list');
    for (let i = 0; i < position; i++) key('ArrowDown');
    key('Enter');
  };

  pick('Ask @cr', 1);
  assert.equal(task.value, 'Ask @CRM tests ');
  type(task.value + 'to verify filters');
  assert.equal(send().text, 'Ask @CRM tests (long) to verify filters');
  type('Ask @CRM tests to contact demo@CRM.invalid about @CRM.');
  assert.equal(send().text, 'Ask @CRM tests (long) to contact demo@CRM.invalid about @CRM (short).');
  console.log('PASS longer names, repeated references and email addresses are unambiguous');

  pick('Ask @review', 13);
  assert.equal(send().text, 'Ask @Review 13 (13)');
  pick('Ask @review 13', 0);
  assert.equal(send().text, 'Ask @Review 13 (13)');
  console.log('PASS navigating past the twelfth match and typing a multiword prefix');

  pick('First @bill', 1);
  pick(task.value + 'then @bill', 0);
  type('Please ' + task.value);  type(task.value + 'review.');
  agents.reverse();
  const sent = send();
  assert.equal(sent.text, 'Please First @Billing (front) then @Billing (back) review.');
  view.notice({ kind: 'overseerDelivery', ok: false, sendId: sent.sendId, message: 'Offline' });
  assert.equal(send().text, sent.text, 'recovering a failed send retains the chosen agents');
  console.log('PASS a duplicate title beyond the first twelve keeps its identity across edits, sort and retry');

  const count = posts.length;
  type('Please ask @Billing about this');
  send();
  assert.equal(posts.length, count, 'ambiguous typed mentions wait for a selection');
  assert.match(get('.composer-note').textContent, /choose/i);
  type('Ask @cr');
  get('#mentions button').dispatchEvent(new w.MouseEvent('mousedown'));
  assert.equal(task.value, 'Ask @CRM tests ');
  agents.splice(agents.findIndex(a => a.id === 'long'), 1);
  send();
  assert.equal(posts.length, count, 'removing a selected agent cannot retarget the prompt');
  assert.equal(task.value, 'Ask @CRM tests ');
  console.log('PASS ambiguous and missing agents keep the draft safe');
} finally { w.close(); }
