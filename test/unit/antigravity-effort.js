// Antigravity's model and effort are agy's own `model` and `thought_level` options, as its recorded
// session/new offered them. The composers show one model and the usual "Reasoning effort" menu, and
// send the effort beside the model, never inside its name.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

// What agy 1.5.21 offered a new session (recorded): its model option and thought levels.
const recording = path.resolve(__dirname, '../../fixtures/transcripts/antigravity-acp/session.jsonl');
const opened = fs.readFileSync(recording, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  .find(r => r.dir === 'in' && r.msg.result && r.msg.result.configOptions).msg.result;
const option = id => opened.configOptions.find(o => o.id === id);
const model = option('model').options[0], efforts = option('thought_level').options.map(o => o.value);
const hydrogen = { id: model.value, label: model.name, efforts };

const dom = new JSDOM('<body></body>', { runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window;
const media = file => fs.readFileSync(path.resolve(__dirname, '../../extension/media', file), 'utf8');

/** Prompt tools on a fresh prompt box; `menu()` opens the options and `pick(label)` clicks one. */
function create(ctx) {
  const [prompt, bar, tray] = ['textarea', 'div', 'div'].map(tag => w.document.body.appendChild(w.document.createElement(tag)));
  const tools = w.OverseerPromptTools.create(prompt, bar, tray, { post() {}, harness: () => 'antigravity', catalog: () => ({ models: [hydrogen] }), target: () => null, ...ctx });

  const items = () => [...w.document.querySelectorAll('.menu .menu-item')];
  const label = item => item.querySelector('.menu-label').textContent;
  const menu = () => {
    w.OverseerUI.closeMenu();
    bar.querySelector('[data-action="tune"]').click();
    return items().map(item => label(item) + (item.getAttribute('aria-checked') === 'true' ? ' *' : ''));
  };
  const pick = wanted => { menu(); items().find(item => label(item) === wanted).click(); };

  return { tools, tray, menu, pick };
}

try {
  w.HTMLElement.prototype.scrollIntoView = function () {};
  for (const file of ['ui.js', 'prompt-tools.js']) w.eval(media(file));
  assert.deepEqual(efforts, ['low', 'medium', 'high', 'xhigh'], 'the recorded thought levels');

  // A new agent: the model is picked in the agent menu, its effort here, from agy's thought levels.
  const start = create({ noModel: true, model: () => hydrogen.id });
  const offered = start.menu();
  assert.ok(efforts.every(e => offered.includes(e)), JSON.stringify(offered));
  assert.ok(offered.includes('Default *'), 'agy keeps its own level until one is chosen');
  start.pick('low');
  assert.ok(start.menu().includes('low *'));
  assert.equal(start.tray.textContent, 'low effort');
  assert.deepEqual(start.tools.take().options.effort, 'low');

  // An effort agy does not offer is never sent.
  const other = create({ noModel: true, model: () => hydrogen.id });
  other.tools.state.effort = 'max';
  assert.equal(other.tools.take().options.effort, undefined);

  // A chat: a level changes the effort for the next turn; the agent keeps its model.
  const chat = create({ runModel: () => hydrogen.id });
  assert.equal(chat.menu().filter(item => item.startsWith('Gemini 4 Hydrogen')).length, 1);
  chat.pick('low');
  const { options } = chat.tools.take();
  assert.deepEqual([options.model, options.effort], [undefined, 'low']);

  console.log("PASS Antigravity's effort is agy's thought level, sent beside its model");
} finally { w.close(); }
