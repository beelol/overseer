// Antigravity's effort is part of its model's name (gemini-4-hydrogen-low). The composers still show
// one model and the usual "Reasoning effort" menu, and what they send is agy's own name.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const name = effort => `gemini-4-hydrogen-${effort}`;
const efforts = ['low', 'medium', 'high', 'xhigh'];
const hydrogen = { id: name('medium'), label: 'Gemini 4 Hydrogen', efforts, variants: Object.fromEntries(efforts.map(e => [e, name(e)])) };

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

  // A new agent: the model is picked in the agent menu, its effort here.
  let model = hydrogen.id;
  const start = create({ noModel: true, model: () => model, setModel: id => { model = id; } });
  assert.deepEqual(start.menu().slice(0, 4), ['low', 'medium *', 'high', 'xhigh']);
  start.pick('low');
  assert.equal(model, name('low'));
  assert.equal(start.menu()[0], 'low *');
  assert.equal(start.tray.textContent, 'low effort');
  assert.equal(w.OverseerPromptTools.modelEntry({ models: [hydrogen] }, model), hydrogen, 'still the same model in the agent menu');

  // An effort left over from another agent is not sent beside agy's name.
  start.tools.state.effort = 'max';
  assert.equal(start.tools.take().options.effort, undefined);

  // A chat: the menu shows the effort its agent is on, and a level changes it for the next turn.
  const chat = create({ runModel: () => name('high') });
  assert.equal(chat.menu().filter(item => item.startsWith('Gemini 4 Hydrogen')).length, 1);
  assert.ok(chat.menu().includes('high *'));
  assert.equal(chat.tools.take().options.model, undefined, 'nothing chosen: the agent keeps its model');
  chat.pick('low');
  assert.equal(chat.tray.textContent, 'Gemini 4 Hydrogen · low effort');
  const { options } = chat.tools.take();
  assert.deepEqual([options.model, options.effort], [name('low'), undefined]);

  console.log("PASS Antigravity's effort has its own menu, and agy gets its own model name");
} finally { w.close(); }
