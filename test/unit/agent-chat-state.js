// A model update while another Agent tab is visible must not erase the Chat reading position.
const assert = require('assert'), vm = require('vm'), fs = require('fs');
const root = { clientHeight: 400 }; let instance, saved = {}, posts = [];
const window = { document: { visibilityState: 'visible' } };
window.OverseerChat = class {
  constructor(_, opts) { this.opts = opts; this.prompt = { value: '' }; this.reviewBtn = {}; this.stick = false; this.position = 0; instance = this; this.scroll = { get scrollTop() { return root.clientHeight ? instance.position : 0; }, set scrollTop(n) { instance.position = n; }, scrollHeight: 1000 }; }
  reset() {} grow() {} show() {} setRun() { this.opts.onState(); }
  history() { this.opts.onState(); } toBottom() { this.position = 1000; }
  state() { return { runId: 'bound', draft: this.prompt.value, view: 'conv', scrollTop: this.scroll.scrollTop, stick: this.stick }; }
};
vm.runInNewContext(fs.readFileSync(require.resolve('../../extension/media/agent-chat.js'), 'utf8'), { window });
const view = window.OverseerAgentChat.create(root, { runId: 'bound', vscode: { getState: () => saved, setState: s => { saved = s; }, postMessage: m => posts.push(m) } });
assert.equal(posts[0].runId, 'bound');
instance.opts.post({ type: 'followUp', text: 'Next step' });
assert.equal(posts.at(-1).runId, 'bound');
view.receive({ type: 'history', root: 'bound', events: [] });
instance.position = 123; instance.stick = false; instance.opts.onState();
assert.equal(posts.at(-1).runId, 'bound');
assert.strictEqual(saved.agentChat.scrollTop, 123);
root.clientHeight = 0;
view.receive({ type: 'run', run: { id: 'bound' } });
assert.strictEqual(saved.agentChat.scrollTop, 123, 'hidden Chat scroll must retain its last visible position');
assert.strictEqual(view.state().scrollTop, 123, 'review state flush cannot capture a hidden zero');
root.clientHeight = 400; instance.position = 0; view.activate();
assert.strictEqual(instance.position, 123, 'returning to Chat restores the reading position');
// The open Chat tab activated again puts the keyboard in the composer, unless it cannot be typed in.
let focused = 0; instance.prompt.focus = () => { focused++; };
assert.strictEqual(view.focusComposer(), true, 'the composer takes the keyboard');
assert.strictEqual(focused, 1);
instance.prompt.disabled = true; assert.strictEqual(view.focusComposer(), false, 'a disabled composer is left alone'); instance.prompt.disabled = false;
root.clientHeight = 0; assert.strictEqual(view.focusComposer(), false, 'a hidden Chat is left alone'); root.clientHeight = 400;
assert.strictEqual(focused, 1);
console.log('PASS hidden Chat updates and state flush preserve the visible reading position; the open Chat tab focuses its composer');
