// The standalone app and daemon drive two local agents. Both local services are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { localScenario } = require('./local-fixture');
const { until } = require('./harness');
const composerCommandReady = require('./composer-command-ready');

const first = 'qwen3.5:4b';
const second = 'qwen3.5:2b';
const pick = tag => ({ account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/' + tag });

localScenario('local-chat', async (s, cdp, result) => {
  const check = (name, ok) => {
    assert.ok(ok, name);
    result.checks.push({ name, ok: true });
    s.note('PASS ' + name);
  };
  const preferences = () => s.ctl('client.preferences.get');
  const runs = () => s.ctl('state', { include_hidden: true }).runs;
  const run = id => runs().find(x => x.id === id);
  async function done(id) {
    const state = await until(() => run(id), x => x?.status === 'completed', 30000);
    assert.equal(state?.status, 'completed', 'local turn completed');
  }
  const served = new Map([[first, 'overseer/qwen3.5-4b:32k'], [second, 'overseer/qwen3.5-2b:32k']]);
  const requests = path.join(s.home, 'profiles/local-ollama/data/opencode/fixture-requests.jsonl');
  const deliveries = () => fs.readFileSync(requests, 'utf8').trim().split('\n').map(JSON.parse)
    .filter(entry => entry.path?.endsWith('/prompt_async')).map(entry => ({
      session: entry.path.split('/')[2], provider: entry.body.model.providerID, model: entry.body.model.modelID,
      text: entry.body.parts.map(part => part.text || '').join('\n'),
    }));
  async function received(prompt, tag, session) {
    const list = await until(deliveries, items => items?.some(item => item.text === prompt), 15000);
    const group = list.filter(item => item.text === prompt);
    assert.equal(group.length, 1, 'the prompt arrived exactly once');
    const delivery = group[0];
    assert.equal(delivery.provider, 'ollama');
    assert.equal(delivery.model, served.get(tag));
    if (session) assert.equal(delivery.session, session, 'the local session resumed');
    return delivery.session;
  }
  async function click(view, selector) {
    const point = await s.webviewPoint(view, selector, { hit: 8000 });
    await cdp.click(point.x, point.y);
  }
  async function capture(view, selector, label) {
    const point = await s.webviewPoint(view, selector);
    const bounds = await view.eval(`(() => {
      const r = document.querySelector('${selector}').getBoundingClientRect();
      // Keep only the latest prompt and reply. Workspace notices include the private Git revision.
      const from = '${selector}' === '#conv' ? [...document.querySelectorAll('#conv .msg.user')].at(-1).getBoundingClientRect().top : r.top;
      const to = '${selector}' === '#conv' ? [...document.querySelectorAll('#conv .msg.agent .md')].at(-1).getBoundingClientRect().bottom : r.bottom;
      return { dx: Math.min(r.width / 2, 40), dy: Math.min(r.height / 2, 12), offset: from - r.top,
        width: Math.min(r.width, innerWidth - r.x), height: Math.min(to, innerHeight) - from };
    })()`);
    const { dx, dy, offset, width, height } = bounds;
    await s.screenshot(label, { x: point.x - dx, y: point.y - dy + offset, width, height });
  }
  async function type(view, selector, text) {
    await click(view, selector);
    await view.waitFor(`document.activeElement === document.querySelector('${selector}')`, 5000);
    await cdp.type(text);
    await view.waitFor(`document.querySelector('${selector}').value === ${JSON.stringify(text)}`, 10000);
  }
  async function model(view, selector, tag, label) {
    await click(view, selector);
    const item = `[...document.querySelectorAll('.menu .menu-item')].find(b => b.querySelector('.menu-label')?.textContent === ${JSON.stringify(tag)})`;
    await view.waitFor(`!!(${item}) && !(${item}).disabled`, 15000);
    await capture(view, '.menu', label);
    await view.eval(`(${item}).click()`);
    await view.waitFor(`document.querySelector('${selector}').textContent.includes(${JSON.stringify(tag)})`, 15000);
  }
  const composer = () => s.editorView("document.body.dataset.mode === 'composer' && !!document.querySelector('#task')");
  async function create(prompt) {
    const view = await composer();
    await view.waitFor("document.querySelector('[data-chip=target]')?.dataset.target === 'agent' && document.querySelector('[data-chip=target]').textContent.includes('qwen3.5:4b')", 20000);
    await type(view, '#task', prompt);
    await view.waitFor("!document.getElementById('start').disabled", 10000);
    await click(view, '#start');
    const agent = await until(() => runs().find(x => x.title === prompt), Boolean, 20000);
    assert.ok(agent, 'the new agent appears in the sidebar');
    await done(agent.id);
    const session = await received(prompt, first);
    return { id: agent.id, session };
  }
  async function chat(id) {
    await s.selectRun(id);
    const view = await s.agentView(id, { view: 'chat' });
    await view.waitFor("document.querySelector('#agent-chat-view #prompt')?.offsetWidth && !document.querySelector('#prompt').disabled", 20000);
    return view;
  }
  async function visibleReply(view, message, label) {
    const reply = message.slice('say '.length);
    await view.waitFor(`[...document.querySelectorAll('#conv .msg.user .text')].at(-1)?.innerText.trim() === ${JSON.stringify(message)}
      && [...document.querySelectorAll('#conv .msg.agent .md')].at(-1)?.innerText.trim() === ${JSON.stringify(reply)}`, 15000);
    await capture(view, '#conv', label);
  }
  const prompt = '#agent-chat-view #prompt';
  const send = '#agent-chat-view #send';
  const picker = '#agent-chat-view [data-action="agent-model"]';
  const text = view => view.eval("document.querySelector('#agent-chat-view #prompt').value");

  await cdp.command('Overseer: Set Up Local Models…');
  await cdp.waitQuickTitle('Set up local models');
  await cdp.waitFor("document.querySelector('.quick-input-widget')?.textContent.includes('qwen3.5:4b')", 10000, 'local model available');
  await cdp.type(first);
  await cdp.key('Enter');
  await cdp.waitQuickTitle('Use ' + first + ' locally?');
  const firstComposer = await composerCommandReady(cdp);
  try {
    await cdp.type('Use and open New Agent');
    await cdp.key('Enter');
    await firstComposer.wait();
  } finally { await firstComposer.stop(); }
  const configured = await until(preferences, p => p.manual?.model === pick(first).model, 20000);
  assert.deepEqual(configured.manual, pick(first));
  assert.deepEqual(configured.agent_manual, pick(first));
  check('Local setup chooses both defaults before launching an agent', runs().length === 0);
  const contacts = await create('say Contacts ready');
  await cdp.command('Overseer: New Agent');
  const leads = await create('say Leads ready');
  check('Two local agents received their own prompts in separate sessions', contacts.session !== leads.session);

  await cdp.command('Overseer: Open Overseer View');
  const home = await s.editorView("document.querySelector('#home-model')?.checkVisibility()");
  await model(home, '#home-model', second, 'overseer-models');
  await until(preferences, p => p.manual?.model === pick(second).model, 15000);
  check('Changing the top model leaves the agent default alone', preferences().manual.model === pick(second).model && preferences().agent_manual.model === pick(first).model);
  // Overseer prepends project context. Delimit the fixture's reply instruction.
  const topPrompt = 'Check the sample board; say Board ready';
  await type(home, '#task', topPrompt);
  await click(home, '#start');
  const top = await until(() => s.ctl('overseer.session').run_id, Boolean, 20000);
  const topRequest = await until(() => deliveries().find(item => item.text.includes(topPrompt)), Boolean, 20000);
  check('Overseer uses the selected local target', run(top)?.profile_id === 'local-ollama' && topRequest?.provider === 'ollama' && topRequest.model === served.get(second));
  await done(top);
  const boardVisible = await home.waitFor(`[...document.querySelectorAll('.home-msg.from-overseer .home-text')]
    .some(el => el.innerText.trim() === 'Board ready')`, 15000);
  check('Overseer displays the local reply in its own chat', boardVisible);

  let a = await chat(contacts.id);
  await visibleReply(a, 'say Contacts ready', 'contacts-chat');
  const draft = 'say Keep active contacts';
  await type(a, prompt, 'say Keep');
  await capture(a, '#agent-chat-view .chat-bottom-inner', 'typing');
  const request = 'write contacts.txt active contacts; say Contacts saved';
  s.ctl('run.follow_up', { run_id: contacts.id, prompt: request, permission_mode: 'manual' });
  await a.waitFor("!!document.querySelector('#perm [data-permission=allow]')?.offsetWidth", 20000);
  check('The permission preserves keyboard focus and the existing draft', await a.eval("document.activeElement?.id === 'prompt'") && await text(a) === 'say Keep');
  await cdp.type(' active contacts');
  await cdp.key('Enter');
  check('Typing continues and Enter cannot repurpose the draft as a denial',
    await text(a) === draft && run(contacts.id).status === 'waiting_for_user');
  check('The permission shows the edit and filename without an internal call ID',
    await a.eval("document.querySelector('#perm .needs-text').textContent === 'Allow edit: contacts.txt?'"));
  await capture(a, '#agent-chat-view .chat-bottom-inner', 'permission-draft');
  await click(a, '#perm [data-permission=allow]');
  await done(contacts.id);
  await received(request, first, contacts.session);
  check('Allow once preserves the original draft', await text(a) === draft);

  let b = await chat(leads.id);
  await visibleReply(b, 'say Leads ready', 'leads-chat');
  check('The second agent has its own empty composer', await text(b) === '');
  await model(b, picker, second, 'agent-models');
  const count = 'say Count open leads';
  await type(b, prompt, count);
  await capture(b, '#agent-chat-view .chat-bottom-inner', 'local-draft');
  await click(b, send);
  await received(count, second, leads.session);
  await done(leads.id);
  a = await chat(contacts.id);
  check('Switching back restores the first draft and model',
    await text(a) === draft && await a.eval(`document.querySelector('${picker}').textContent.includes('${first}')`));
  await capture(a, '#agent-chat-view .chat-bottom-inner', 'restored-draft');
  cdp = await s.reload();
  await s.waitOnline(60000);
  a = await chat(contacts.id);
  check('Reload keeps the draft for the right agent', await text(a) === draft);
  await click(a, send);
  await received(draft, first, contacts.session);
  await done(contacts.id);
  await visibleReply(a, draft, 'contacts-resumed');
  b = await chat(leads.id);
  check('The second agent kept its chosen model across reload',
    await text(b) === '' && await b.eval(`document.querySelector('${picker}').textContent.includes('${second}')`));
  const resumed = 'say Leads resumed';
  await type(b, prompt, resumed);
  await click(b, send);
  await received(resumed, second, leads.session);
  await done(leads.id);
  await visibleReply(b, resumed, 'leads-resumed');
  check('Both resumed sessions received each exact prompt once and used only local targets',
    deliveries().every(item => item.provider === 'ollama') &&
    [draft, request, count, resumed].every(value => deliveries().filter(item => item.text === value).length === 1));
}, { extraModels: [{ tag: second, size: 2 * 2 ** 30, parameters: 2000000000 }] });
