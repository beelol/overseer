// Managed navigation must never silently become the primary conversation.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
function page(initial = {}) {
  const dom = new JSDOM('<body></body>', { runScripts: 'outside-only' });
  const w = dom.window, posts = []; w.requestAnimationFrame = fn => fn(); let saved = { ...initial }, openAgent;
  w.acquireVsCodeApi = () => ({ getState: () => saved, setState: x => { saved = { ...x }; }, postMessage: x => posts.push(x) });
  w.OverseerUI = { el: (tag, cls, text) => { const e = w.document.createElement(tag); e.className = cls; if(text)e.textContent=text; return e; }, icon:()=>w.document.createElement('span') };
  w.__chatResets=[];
  w.OverseerChat = class { constructor(host) { const actions=w.document.createElement('div');actions.className='chat-actions';host.append(actions);this.prompt = w.document.createElement('textarea');this.prompt.id='prompt';host.append(this.prompt); } reset(id) { w.__chatResets.push(id); } state() { return {}; } };
  w.__composerFocusCalls = 0;
  w.OverseerComposer = { create: () => ({ open() {}, focus() { w.__composerFocusCalls++; }, onState() {}, startWith() {} }) };
  w.OverseerHome = { create: () => ({ current: {}, state() {} }) };
  w.OverseerAgentGrid = w.OverseerGrid = { create: (host, opts) => { openAgent = opts.open; return { open() {}, close() {}, onState() {}, tracked: () => false }; } };
  w.eval(fs.readFileSync(path.join(__dirname, '../../extension/media/dashboard.js'), 'utf8'));
  return { w, posts, saved: () => saved, open: id => openAgent(id),
    send: data => w.dispatchEvent(new w.MessageEvent('message', { data })), close: () => w.close() };
}
let p = page({ selected: 'managed', mode: 'chat', chat: { runId: 'managed', draft: 'Keep this draft' } });
try {
  assert.strictEqual(p.w.__overseer.mode(), 'composer', 'a managed-agent chat with no primary chat restores to Overseer');
  assert.strictEqual(p.saved().chat?.draft, 'Keep this draft', 'restoring keeps the agent draft');
  assert(!p.posts.some(m => m.type === 'select' && m.restore), 'the selected agent is not authority for primary agent chat');
} finally { p.close(); }
p = page({ selected: 'direct', mode: 'chat', primaryChatRunId: 'direct' });
try {
  assert.strictEqual(p.w.__overseer.mode(), 'chat');
  const entry=p.w.document.querySelector('.view-chat #chat-agent-grid');
  assert(entry,'direct-agent chat has a persistent named Agent grid control');
  assert.equal(entry.textContent,'Agent grid');entry.click();
  assert(p.posts.some(m=>m.type==='command'&&m.command==='overseer.toggleGrid'),'direct-chat button opens independent grid');
  assert.strictEqual(p.w.__overseer.mode(),'chat','opening grid preserves explicit direct chat');
  assert(p.posts.some(m => m.type === 'select' && m.restore && m.primaryChat && m.runId === 'direct'), 'explicit direct chat restores through its bound agent');
  p.send({ type: 'state', selected: 'managed', state: { runs: [], attention: [] } });
  assert.strictEqual(p.w.__overseer.selected(), 'direct', 'global work selection cannot rebind the primary direct-chat input');
  p.send({ type: 'mode', mode: 'grid' });
  assert.strictEqual(p.w.__overseer.mode(), 'chat', 'grid requests open the separate grid without changing the primary direct chat');
  assert.strictEqual(p.w.__overseer.selected(), 'direct');
  assert(p.posts.some(m => m.type === 'command' && m.command === 'overseer.toggleGrid'));
  p.w.document.body.dispatchEvent(new p.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.strictEqual(p.w.__overseer.mode(), 'chat');
  p.send({ type: 'mode', mode: 'composer' });
  assert.strictEqual(p.saved().primaryChatRunId, undefined, 'returning to Overseer clears primary-agent intent');
} finally { p.close(); }
p = page();
try {
  p.send({ type: 'selected', runId: 'direct', primaryChat: true });
  assert.strictEqual(p.saved().primaryChatRunId, 'direct', 'explicit host launch persists direct-chat intent');
  assert.deepEqual(p.w.__chatResets,['direct'],'bind input to the launched run before exposing direct chat');
  p.send({ type: 'aside', on: true, runId: 'managed' });
  assert.strictEqual(p.w.__overseer.mode(), 'chat');
  assert.strictEqual(p.w.__overseer.selected(), 'direct', 'request-aside messages cannot rebind direct chat');
  assert.strictEqual(p.w.__overseer.aside(), false);
  p.send({ type: 'mode', mode: 'composer' });
  p.send({ type: 'mode', mode: 'grid' });
  p.send({ type: 'mode', mode: 'chat' });
  assert.strictEqual(p.w.__overseer.mode(), 'composer', 'leaving the grid cannot infer direct-chat intent from global work selection');
} finally { p.close(); }
console.log('Primary conversation intent survives managed navigation and restoration');


p = page();
try {
  p.w.document.hasFocus=()=>true;
  p.send({type:'selected',runId:'direct',primaryChat:true});
  const prompt=p.w.document.querySelector('#prompt');
  p.send({type:'focus',target:'chat',restoreOnly:true});
  assert.strictEqual(p.w.document.activeElement,prompt,'restore-only focus repairs a layout blur');
  prompt.blur();p.w.document.hasFocus=()=>false;
  p.send({type:'focus',target:'chat',restoreOnly:true});
  assert.notStrictEqual(p.w.document.activeElement,prompt,'native picker keyboard ownership wins over layout restoration');
  p.w.document.hasFocus=()=>true;
  const other=p.w.document.createElement('input');p.w.document.body.append(other);other.focus();
  p.send({type:'focus',target:'chat',restoreOnly:true});
  assert.strictEqual(p.w.document.activeElement,other,'another input inside this page retains its focus');
} finally {p.close();}

p = page();
try {
  let nativeFocus=false;p.w.document.hasFocus=()=>nativeFocus;
  p.send({type:'selected',runId:'direct',primaryChat:true});
  const prompt=p.w.document.querySelector('#prompt');
  p.send({type:'focus',target:'chat',restoreOnly:true});
  assert.notStrictEqual(p.w.document.activeElement,prompt,'a pending native handoff cannot steal focus');
  nativeFocus=true;p.w.dispatchEvent(new p.w.Event('focus'));
  assert.strictEqual(p.w.document.activeElement,prompt,'the final native layout handoff restores the previous reply when focus actually returns');
  prompt.blur();nativeFocus=false;p.send({type:'focus',target:'chat',restoreOnly:true});
  const other=p.w.document.createElement('input');p.w.document.body.append(other);other.focus();
  nativeFocus=true;p.w.dispatchEvent(new p.w.Event('focus'));
  assert.strictEqual(p.w.document.activeElement,other,'later input selection wins over a pending restore');
  other.blur();nativeFocus=false;p.send({type:'focus',target:'chat',restoreOnly:true});
  p.w.document.dispatchEvent(new p.w.Event('pointerdown',{bubbles:true}));
  nativeFocus=true;p.w.dispatchEvent(new p.w.Event('focus'));
  assert.notStrictEqual(p.w.document.activeElement,prompt,'new pointer intent cancels deferred restoration');
} finally {p.close();}

p = page();
try {
  p.send({type:'focus',target:'composer'});
  assert.strictEqual(p.w.__overseer.mode(),'composer');
  assert.strictEqual(p.w.__composerFocusCalls,1,'explicit native focus request reaches the component focus handoff');
} finally {p.close();}
