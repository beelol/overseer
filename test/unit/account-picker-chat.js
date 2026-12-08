// The account chip in an agent's chat header (extension/media/chat.js): its picker is one list
// that stays open and follows the chat. A newer account menu (a group turned off, a sign-in, the
// agent's own account) redraws it in place although the chip itself is drawn again; a refused
// switch shows its reason in the picker; a made switch closes it; another agent's chat closes it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const media = name => fs.readFileSync(path.resolve(__dirname, '../../extension/media', name), 'utf8');
const CHAT = ['ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'context-meter.js', 'prompt-tools.js', 'slash-menu.js', 'continuity-text.js', 'continuity.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'conversation.js', 'chat.js'];
const dom = new JSDOM('<body><main id="root"></main></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
try {
  const w = dom.window, doc = w.document;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const name of CHAT) w.eval(media(name));

  const posted = [];
  const chat = new w.OverseerChat(doc.getElementById('root'), { post: m => posted.push(JSON.parse(JSON.stringify(m))), mode: 'panel' });
  const menuOf = change => {
    const menu = {
      group: 'Personal', nowLabel: 'Personal · Claude A',
      groups: [{ id: 'personal', name: 'Personal', enabled: true }, { id: 'work', name: 'Work', enabled: true }],
      accounts: [
        { id: 'p-a', name: 'Claude A', provider: 'anthropic', group_id: 'personal', enabled: true, usable: false, why: 'Not signed in', current: true },
        { id: 'w-b', name: 'Claude B', provider: 'anthropic', group_id: 'work', enabled: true, usable: true, why: '' },
        { id: 'w-c', name: 'ChatGPT C', provider: 'openai', group_id: 'work', enabled: true, usable: false, why: 'Not signed in' }],
    };
    if (change) change(menu);
    return menu;
  };
  const show = (runId, change) => chat.setRun({ run: { id: runId, status: 'completed', harness: 'claude', pending_requests: [] }, children: [], profile: 'Claude A', accountMenu: menuOf(change) });
  const chip = () => doc.querySelector('.meta-account');
  const box = () => doc.querySelector('.atree-popup');
  const row = id => box().querySelector(`.atree-row[data-row="profile:${id}"]`);
  const said = id => row(id).querySelector('.atree-desc')?.textContent || '';

  show('r1');
  posted.length = 0;
  chip().click();
  assert.ok(box(), 'the chip opens the picker');
  assert.deepEqual([...box().querySelectorAll('.menu-head')].map(h => h.textContent), ['Switch to'], 'one list');
  assert.equal(said('p-a'), 'This agent\'s account · Not signed in');
  assert.equal(said('w-c'), 'Not signed in');
  assert.ok(row('w-b').classList.contains('pickable'));

  // The chat is drawn again with a newer menu: the same picker, redrawn in place, on the new chip.
  const opened = box(), keptRow = row('w-b'), oldChip = chip();
  show('r1', m => { m.groups[1].enabled = false; m.accounts[1].usable = false; m.accounts[1].why = 'Work is off'; });
  assert.notEqual(chip(), oldChip, 'the header drew its chip again');
  assert.equal(box(), opened, 'the picker stayed open');
  assert.equal(row('w-b'), keptRow, 'and kept its rows');
  assert.equal(said('w-b'), 'Work is off');
  assert.equal(row('w-b').getAttribute('aria-disabled'), 'true');
  assert.equal(chip().getAttribute('aria-expanded'), 'true');
  show('r1', m => { m.accounts[2].usable = true; m.accounts[2].why = ''; });
  assert.ok(row('w-c').classList.contains('pickable'), 'a sign-in shows while it is open');
  assert.ok(row('w-b').classList.contains('pickable'), 'and the group back on');

  // A pick asks the host; a refusal shows in the picker, in the host's plain words.
  row('w-b').click();
  assert.deepEqual(posted.pop(), { type: 'switchAccount', profileId: 'w-b' });
  assert.ok(box());
  chat.accountSwitch({ type: 'accountSwitch', runId: 'r1', ok: false, refused: 'Claude B is not signed in' });
  assert.equal(box().querySelector('.atree-note').textContent, 'Claude B is not signed in');
  assert.equal(box().querySelector('.atree-note').hidden, false);

  // A group's checkbox is the Accounts view's own switch.
  box().querySelector('.atree-row[data-row="group:work"] .atree-check').click();
  assert.deepEqual(posted.pop(), { type: 'accountEnabled', kind: 'group', id: 'work', enabled: false });
  assert.equal(said('w-b'), 'Work is off', 'everything in the group is off at once');
  show('r1', m => { m.accounts[2].usable = true; m.accounts[2].why = ''; });

  // Made: the picker closes.
  row('w-c').click();
  assert.deepEqual(posted.pop(), { type: 'switchAccount', profileId: 'w-c' });
  chat.accountSwitch({ type: 'accountSwitch', runId: 'r1', ok: true });
  assert.ok(!box());

  // The chat follows a successor run: a picker left open on the old one closes.
  chip().click();
  assert.ok(box());
  show('r2');
  assert.ok(!box(), 'another agent\'s chat: its picker is not this one');
  console.log('chat account chip: one list that follows the chat, shows a refusal and closes on a switch PASS');
} finally {
  dom.window.close();
}
