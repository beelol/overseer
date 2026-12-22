const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
const vscode = {window:{createStatusBarItem:()=>({hide(){},show(){}})},StatusBarAlignment:{Left:0},workspace:{onDidChangeConfiguration:()=>({})},commands:{registerCommand:()=>({}),executeCommand:()=>{}}};
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : originalLoad.call(this, name, ...args); };
const { Continuity } = require('../../extension/src/continuity');
Module._load = originalLoad;

// Exercise real refresh state handling; only RPC transport and UI drawing are controlled.
function fixture() {
  const pending = [], drawn = [];
  const controller = Object.create(Continuity.prototype);
  controller.client = { connected: true, request: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) };
  controller.model = { emitter: { fire() {} } };
  controller.draw = () => drawn.push(controller.data);
  controller.push = () => {};
  controller.mirror = async () => {};
  controller.say = () => {};
  return { controller, pending, drawn };
}
function snapshot(excludedProfiles) {
  return { settings: { enabled: true, excludedProfiles }, connection: { state: 'online', acts_offline: false }, local: { models: [], pick: null }, waiting: [] };
}
(async () => {
  const f = fixture();
  const older = f.controller.refresh(), newer = f.controller.refresh();
  const confirmed = snapshot(['personal']);
  f.pending[1].resolve(confirmed); await newer;
  f.pending[0].resolve(snapshot([])); await older;
  assert.deepEqual(f.controller.data, confirmed, 'late refresh must not undo the newer confirmed account policy');
  assert.deepEqual(f.drawn, [confirmed], 'old state must not be drawn or broadcast');

  const g = fixture();
  const stale = g.controller.refresh(), current = g.controller.refresh();
  g.pending[1].resolve(confirmed); await current;
  g.pending[0].reject(new Error('the daemon went away')); await stale;
  assert.deepEqual(g.controller.data, confirmed, 'an obsolete failure cannot clear current settings');

  const h = fixture();
  const disconnected = h.controller.refresh();
  h.controller.client.connected = false;
  h.pending[0].resolve(confirmed); await disconnected;
  assert.equal(h.controller.data, undefined, 'a disconnected client must not publish an old response');
  assert.equal(h.drawn.length, 0);
  const {EventEmitter}=require('events');
  const client=new EventEmitter(), pending=[];
  client.connected=true;client.request=()=>new Promise(resolve=>pending.push(resolve));
  const controller=new Continuity({subscriptions:[]},client,{onDidChange(){},emitter:{fire(){}}},{say(){},views:()=>({})});
  controller.data=snapshot([]);controller.draw=()=>{};controller.push=()=>{};controller.mirror=async()=>{};
  const beforeMutation=controller.refresh();
  client.emit('event',{kind:'continuity_settings',payload:{settings:confirmed.settings}});
  clearTimeout(controller.timer);
  pending[0](snapshot([]));await beforeMutation;
  assert.deepEqual(controller.data.settings,confirmed.settings,'a read started before a confirmed settings event cannot reallow an excluded account');
  // A warm model can change availability without a load or unload.
  const { catalog } = require('../../extension/src/local-chat');
  const calls = [];
  function inventory(status) {
    const state = snapshot([]);
    state.local.ollama = { running: true };
    state.local.models = [{ tag: 'sample:2b', tools: true, installed: true, fit: { status, context: 32768 } }];
    return state;
  }
  let update, next;
  controller.soon = () => { update = controller.refresh(); };
  client.request = async method => { calls.push(method); return inventory(next); };
  controller.data = inventory('too_big');
  const disabled = () => catalog(controller.snapshot()).models[0].disabled;
  assert.equal(disabled(), true);
  next = 'fits';
  client.emit('event', { kind: 'local_idle', payload: {} });
  await update;
  assert.equal(disabled(), false, 'the last agent finishing makes another model selectable');
  next = 'too_big';
  client.emit('event', { kind: 'local_model', payload: {} });
  await update;
  assert.equal(disabled(), true, 'resuming the warm model updates the picker again');
  assert.deepEqual(calls, ['continuity.ui', 'continuity.ui'], 'only read inventory, never send a chat or alert');
  console.log('Continuity refresh preserves the latest confirmed state');
})().catch(error => { console.error(error); process.exitCode = 1; });
