// AC-327: the Voice pack page, the shipped webview run with a small DOM. One choice (a radio group):
// the Overseer pack or one local pack, which describes itself; no pack name is in the page's code,
// and no folder path is on the page. Assigning HTML is forbidden.
const assert = require('assert'), fs = require('fs'), vm = require('vm'), path = require('path');
class Node {
  constructor(tag, cls, text) { this.tagName = tag; this.className = cls || ''; this.children = []; this.dataset = {}; this.attrs = {}; this.listeners = {}; this.id = ''; this.ownText = text || ''; }
  set innerHTML(_) { throw new Error('Pack text must never be assigned as HTML'); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(' '); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(k, cb) { (this.listeners[k] ||= []).push(cb); }
  click() { if (!this.disabled) for (const cb of this.listeners.click || []) cb({ target: this }); }
  querySelectorAll(selector) { const all = this.children.flatMap(c => [c, ...c.querySelectorAll('*')]); return all.filter(n => selector === '*' || (selector === 'button[data-mutates]' ? n.tagName === 'button' && n.dataset.mutates : n.tagName === selector)); }
}
const source = fs.readFileSync(path.join(__dirname, '../../extension/media/voice-pack.js'), 'utf8');
const host = fs.readFileSync(path.join(__dirname, '../../extension/src/voice-pack.js'), 'utf8');
assert.ok(!source.includes("'Overseer'") && !host.includes("'Overseer'"), 'even the built-in pack\'s name comes from the daemon');
for (const name of ['Harbor', 'British', 'Commander', 'Reactor', 'System voice']) assert.ok(!source.includes(name) && !host.includes(name), `no pack is named in the code: ${name}`);
const root = new Node('main'); root.id = 'voice-pack';
const document = { getElementById: id => (id === 'voice-pack' ? root : undefined) };
const messages = [], listeners = {}, ui = { el: (tag, cls, text) => new Node(tag, cls, text) };
vm.runInNewContext(source, { document, window: { OverseerUI: ui, addEventListener: (k, cb) => { listeners[k] = cb; } }, acquireVsCodeApi: () => ({ postMessage: m => messages.push(JSON.parse(JSON.stringify(m))) }), console });
assert.deepStrictEqual(messages[0], { action: 'ready' });
const KEYS = ['agent_started', 'agent_complete', 'agent_permission_required', 'agent_reply_required', 'agent_sign_in_required', 'agent_cannot_continue', 'agent_failed', 'agent_stopped_unexpectedly', 'agents_need_attention', 'swarm_initiated', 'swarm_complete', 'swarm_needs_attention'];
const pack = (id, extra) => ({ id, name: id, label: 'Label of ' + id, description: 'Described by ' + id, voice: 'Voice of ' + id, version: '', source_kind: 'folder',
  selected: false, available: true, reason: null, lines: KEYS.map(key => ({ key, line: 'Line ' + key, resolvable: true })), ...extra });
const BUILTIN = { id: 'builtin', builtin: true, label: 'Built-in from the daemon', description: 'Described by the daemon', available: true, lines: [] };
const send = data => listeners.message({ data: { type: 'voicePack', connected: true, data: { ...data, packs: [{ ...BUILTIN, selected: data.selected === 'builtin' }, { ...BUILTIN, id: 'system', label: 'Second built-in from the daemon', voice: 'Mac voice from the daemon', selected: data.selected === 'system' }, ...data.packs] } } });
const choices = () => root.querySelectorAll('div').filter(n => n.className === 'vp-choice');
const choice = id => choices().find(n => n.dataset.pack === id);
const radio = id => choice(id).querySelectorAll('button').find(b => b.className === 'vp-radio');
const radios = () => root.querySelectorAll('button').filter(b => b.className === 'vp-radio');

// Default: the Overseer pack is the one selected.
send({ selected: 'builtin', packs: [pack('test-pack-a')], audioOn: false });
assert.strictEqual(root.querySelectorAll('div').find(n => n.className === 'vp-group').getAttribute('role'), 'radiogroup');
assert.deepStrictEqual(radios().map(r => r.getAttribute('aria-checked')), ['true', 'false', 'false'], 'exactly one choice is checked');
assert.ok(choice('system').textContent.includes('Second built-in from the daemon') && choice('system').textContent.includes('Mac voice from the daemon') && !choice('system').textContent.includes('Default'), 'the second built-in row and its Mac voice come from the daemon');
radio('system').click();
assert.deepStrictEqual(messages.at(-1), { action: 'select', id: 'system' });
send({ selected: 'builtin', packs: [pack('test-pack-a')], audioOn: false });
assert.ok(choice('builtin').textContent.includes('Built-in from the daemon') && choice('builtin').textContent.includes('Default'), 'the built-in row comes from the daemon');
const a = choice('test-pack-a').textContent;
assert.ok(a.includes('Label of test-pack-a') && a.includes('Described by test-pack-a') && a.includes('Voice of test-pack-a') && a.includes('Local folder'), 'the pack describes itself: ' + a);
assert.ok(!root.textContent.includes('Mods') && !root.textContent.includes('mod '), 'no Mods wording');
radio('test-pack-a').click();
assert.deepStrictEqual(messages.at(-1), { action: 'select', id: 'test-pack-a' });
console.log('PASS the Overseer pack is the default and a local pack, described by itself, is one radio choice');

// A local pack selected: its twelve lines play, and the Overseer pack is the other choice.
send({ selected: 'test-pack-a', packs: [pack('test-pack-a', { selected: true }), pack('test-pack-b')], audioOn: false });
assert.deepStrictEqual(radios().map(r => r.getAttribute('aria-checked')), ['false', 'false', 'true', 'false']);
const plays = choice('test-pack-a').querySelectorAll('button').filter(b => /vp-play/.test(b.className));
assert.strictEqual(plays.length, 12, 'twelve previews');
plays[1].click();
assert.deepStrictEqual(messages.at(-1), { action: 'preview', id: 'test-pack-a', key: 'agent_complete' });
send({ selected: 'test-pack-a', packs: [pack('test-pack-a', { selected: true }), pack('test-pack-b')], audioOn: false });
radio('builtin').click();
assert.deepStrictEqual(messages.at(-1), { action: 'select', id: 'builtin' });
console.log('PASS a selected local pack previews its twelve lines; choosing Overseer is one click');

// A folder that is gone or no longer a valid pack says so plainly and cannot be chosen; there is
// no "Unavailable" badge, no red warning and no review of a change.
send({ selected: 'builtin', packs: [pack('test-pack-a'), pack('test-pack-b', { available: false, reason: "the pack's folder is missing" })], audioOn: true });
assert.strictEqual(radio('test-pack-b').disabled, true, 'an unreadable pack cannot be chosen');
const gone = choice('test-pack-b');
assert.ok(gone.textContent.includes("Overseer can't read this pack's folder: the pack's folder is missing"), gone.textContent);
assert.ok(!root.textContent.includes('Unavailable') && !root.textContent.includes('Review the change'), 'no change-review wording');
assert.ok(!gone.querySelectorAll('*').some(n => /vp-error|vp-unavailable/.test(n.className)), 'said plainly, not as a red warning');
assert.strictEqual(gone.querySelectorAll('button').filter(b => /vp-play/.test(b.className)).length, 0, 'no previews for an unreadable pack');
assert.strictEqual(radio('test-pack-a').disabled, false);
// A chosen pack whose folder is gone stays chosen, and says nothing plays until it reads again.
send({ selected: 'test-pack-b', packs: [pack('test-pack-b', { selected: true, available: false, reason: "the pack's folder is missing" })], audioOn: true });
assert.strictEqual(radio('test-pack-b').getAttribute('aria-checked'), 'true');
assert.ok(choice('test-pack-b').textContent.includes('Nothing plays until it can'));
assert.ok(!root.textContent.includes('/Users/') && !root.textContent.includes('/tmp/'), 'no path on the page');
assert.ok(!source.includes("'review'") && !host.includes('voice_pack.update') && !host.includes('voice_pack.accept'), 'no change review anywhere');
console.log('PASS a pack whose folder is gone says so plainly and cannot be chosen; nothing reviews a change');

// A partial pack: it says how many alerts are its own, and every other
// line says it plays the Overseer tone; those still preview.
const partialLines = KEYS.map((key, n) => ({ key, line: 'Line ' + key, covered: n < 3, resolvable: n < 3 }));
send({ selected: 'test-pack-p', packs: [pack('test-pack-p', { selected: true, lines: partialLines })], audioOn: false });
const p = choice('test-pack-p');
assert.ok(p.textContent.includes('3 of 12 alerts'), p.textContent);
const rows = p.querySelectorAll('li');
assert.strictEqual(rows.length, 12);
assert.deepStrictEqual(rows.map(r => r.dataset.covered), KEYS.map((_, n) => String(n < 3)));
assert.ok(rows.slice(3).every(r => r.textContent.includes('Overseer tone')) && rows.slice(0, 3).every(r => !r.textContent.includes('Overseer tone')), 'only the lines it leaves out say Overseer tone');
const tonePlay = rows[5].querySelectorAll('button')[0];
assert.ok(!tonePlay.disabled && /Overseer tone/.test(tonePlay.getAttribute('aria-label')));
tonePlay.click();
assert.deepStrictEqual(messages.at(-1), { action: 'preview', id: 'test-pack-p', key: KEYS[5] });
send({ selected: 'test-pack-a', packs: [pack('test-pack-a', { selected: true })], audioOn: false });
assert.ok(!choice('test-pack-a').textContent.includes('alerts') && !choice('test-pack-a').textContent.includes('Overseer tone'), 'a full pack shows no tone lines');
console.log('PASS a partial pack shows which alerts it covers and the rest say Overseer tone');

// System voice is a built-in pack that speaks: its row previews its twelve
// lines and chooses the Mac voice it speaks in. Its words and name come from the daemon.
{
  const speaking = { ...BUILTIN, id: 'system', label: 'Second built-in from the daemon', voice: 'Mac voice from the daemon', speaks: true, lines: KEYS.map(key => ({ key, line: 'Line ' + key, covered: true, resolvable: true })) };
  const sendSpeaking = selected => listeners.message({ data: { type: 'voicePack', connected: true, data: { selected, audioOn: false, packs: [{ ...BUILTIN, selected: selected === 'builtin' }, { ...speaking, selected: selected === 'system' }] } } });
  sendSpeaking('builtin');
  assert.ok(choice('system').textContent.includes('Second built-in from the daemon') && choice('system').textContent.includes('Built in') && !choice('system').textContent.includes('Default'));
  sendSpeaking('system');
  const plays = choice('system').querySelectorAll('button').filter(b => /vp-play/.test(b.className));
  assert.strictEqual(plays.length, 12, 'its twelve lines');
  plays[3].click();
  assert.deepStrictEqual(messages.at(-1), { action: 'preview', id: 'system', key: KEYS[3] });
  sendSpeaking('system');
  choice('system').querySelectorAll('button').find(b => /Choose the Mac voice/.test(b.textContent)).click();
  assert.deepStrictEqual(messages.at(-1), { action: 'macVoice', id: 'system' });
  assert.strictEqual(choice('builtin').querySelectorAll('button').filter(b => /vp-play|Mac voice/.test(b.className + b.textContent)).length, 0, 'the Overseer row has no lines of its own');
  assert.ok(!root.textContent.includes('Mods can add') && !source.includes('System voice'), 'no mod wording, and no pack named in the page');
  console.log('PASS System voice previews its twelve lines and chooses its Mac voice from its row');
}
