// "Follow Overseer's agents" (the eye in Overseer chat): off, Overseer starting or messaging an agent
// changes no view; on, the Agent view shows that agent and the keyboard stays where it is.
// Run: node test/unit/follow-overseer-agents.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');
const { OverseerAgentFollow, SETTING } = require('../../extension/src/overseer-agent-follow');

const file = name => fs.readFileSync(path.join(__dirname, '../../extension', name), 'utf8');
const source = file('src/extension.js');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const between = (from, to) => { const start = source.indexOf(from), end = source.indexOf(to, start); assert(start >= 0 && end > start, from); return source.slice(start, end); };

const started = { seq: 5, kind: 'overseer_action', run_id: 'notes', payload: { action: 'start', proposal: 'p1' } };
const firstTurn = { seq: 6, kind: 'turn_started', run_id: 'notes', payload: { turn: { n: 1, prompt: 'From Overseer: write the notes' } } };
const sentTurn = { seq: 7, kind: 'turn_started', run_id: 'totals', payload: { turn: { n: 2, prompt: 'From Overseer: add tests' } } };
const queued = { seq: 8, kind: 'queued', source: 'overseer', run_id: 'stock', payload: { text: 'add tests' } };
const queuedTurn = { seq: 9, kind: 'turn_started', run_id: 'stock', payload: { turn: { n: 3, prompt: 'From Overseer: add tests' } } };

function follow(value = false) {
  const stored = { value, writes: [] };
  const it = new OverseerAgentFollow({ read: () => stored.value, write: on => { stored.writes.push(on); stored.value = on; } });
  return { it, stored };
}

function itNamesTheAgentOverseerActedOn() {
  const { it } = follow();
  assert.strictEqual(it.actedOn(started), undefined, 'nothing from the replayed log');
  it.started(4);

  assert.strictEqual(it.actedOn(started), 'notes', 'an agent Overseer started');
  assert.strictEqual(it.actedOn(firstTurn), undefined, 'its first turn is that same start');
  assert.strictEqual(it.actedOn(sentTurn), 'totals', 'a turn Overseer sent to an existing agent');
  assert.strictEqual(it.actedOn(queued), 'stock', 'a message Overseer queued for a busy agent');
  assert.strictEqual(it.actedOn(queuedTurn), undefined, 'that message starting later is not a second act');
  assert.strictEqual(it.actedOn({ ...queuedTurn, seq: 10 }), 'stock', 'the next turn Overseer sends is');

  assert.strictEqual(it.actedOn({ seq: 11, kind: 'turn_started', run_id: 'totals', payload: { turn: { n: 3, prompt: 'my own words' } } }), undefined, 'the owner\'s own turn');
  assert.strictEqual(it.actedOn({ seq: 12, kind: 'queued', source: 'owner', run_id: 'totals' }), undefined, 'the owner\'s own queued message');
  assert.strictEqual(it.actedOn({ seq: 13, kind: 'turn_started', run_id: 'moved', payload: { copied: true, turn: { n: 2, prompt: 'From Overseer: add tests' } } }), undefined, 'a turn copied into a successor');
  assert.strictEqual(it.actedOn({ seq: 14, kind: 'overseer_action', run_id: 'totals', payload: { action: 'stop' } }), undefined, 'another action');
  const act = (seq, run_id, payload) => it.actedOn({ seq, kind: 'overseer_action', run_id, payload });
  assert.strictEqual(act(15, 'routed', { action: 'start', route: { how: 'auto' } }), 'routed', 'an agent Auto picked the route for');
  assert.strictEqual(act(16, 'asker', { action: 'answer' }), 'asker', 'an agent whose open question Overseer answered');
  assert.strictEqual(act(17, 'successor', { action: 'continue' }), 'successor', 'an agent Overseer continued on another account');
  assert.strictEqual(act(18, 'stuck', { action: 'retry' }), 'stuck', 'an agent whose turn Overseer sent again');
  assert.strictEqual(act(19, 'director', { action: 'swarm', op: 'start' }), 'director', 'a swarm Overseer started');
  assert.strictEqual(act(20, 'director', { action: 'swarm', op: 'pause' }), undefined, 'a swarm paused is no new agent');
  for (const action of ['pin', 'focus', 'mode', 'add_repo', 'pull_request']) assert.strictEqual(act(21, 'totals', { action }), undefined, action);
  assert.strictEqual(it.actedOn({ ...started, seq: 3 }), undefined, 'an event from before the app started');
}

function itIsOneStoredSettingOffByDefault() {
  const { it, stored } = follow(undefined);
  assert.strictEqual(it.on, false);
  it.set(true);
  assert.strictEqual(it.on, true);
  it.set('yes');
  assert.deepStrictEqual(stored.writes, [true, false], 'only true turns it on');

  const settings = JSON.parse(file('package.json')).contributes.configuration.properties;
  assert.strictEqual(SETTING, 'chat.followOverseerAgents');
  assert.strictEqual(settings[`overseer.${SETTING}`].default, false, 'off unless the owner turns it on');
  assert.strictEqual(settings['overseer.followNewRuns'].type, 'boolean', 'the Agent view\'s own Follow keeps its own setting');
  assert(/vscode\.ConfigurationTarget\.Global/.test(between('  // The eye in Overseer chat:', '  const center = new CommandCenter')), 'stored once, for every window');
}

/** The extension's wiring for the toggle, with its neighbours stubbed. */
function wiring({ on, here = true }) {
  const calls = [], handlers = { event: [], replayed: [], config: [] };
  const client = { on(kind, handler) { handlers[kind].push(handler); } };
  const { it } = follow(on);
  const vscode = { workspace: { onDidChangeConfiguration(handler) { handlers.config.push(handler); return {}; } } };
  const code = between('  // "Follow Overseer\'s agents" on:', '  // A repository added to Overseer\'s projects');
  new Function('client', 'overseerAgentFollow', 'model', 'selectRun', 'ownerIsHere', 'say', 'center', 'context', 'vscode', 'FOLLOW_OVERSEER_AGENTS', code)(
    client, it, { run: id => ({ id }), refresh: async () => {} }, async (id, options) => calls.push(['selectRun', id, options]), () => here, () => {},
    { followOverseerAgents: value => calls.push(['eye', value]) }, { subscriptions: [] }, vscode, SETTING);
  for (const handler of handlers.replayed) handler({ cursor: 4 });
  return { calls, it, send: async event => { for (const handler of handlers.event) handler(event); await tick(); await tick(); },
    configChanged: key => handlers.config.forEach(handler => handler({ affectsConfiguration: name => name === key })) };
}

async function offChangesNoView() {
  const w = wiring({ on: false });
  for (const event of [started, firstTurn, sentTurn, queued, queuedTurn]) await w.send(event);
  assert.deepStrictEqual(w.calls, [], 'no agent is selected, revealed or focused');
}

async function onShowsTheAgentAndKeepsTheKeyboard() {
  const w = wiring({ on: true });
  await w.send(started);
  await w.send(firstTurn);
  await w.send(sentTurn);
  await w.send(queued);
  await w.send(queuedTurn);

  const quiet = { automatic: true, focusHead: false };
  assert.deepStrictEqual(w.calls, [['selectRun', 'notes', quiet], ['selectRun', 'totals', quiet], ['selectRun', 'stock', quiet]],
    'the started agent, then each messaged agent, once each, never taking the keyboard and never the Agent view\'s Follow');

  const away = wiring({ on: true, here: false });
  await away.send(started);
  assert.deepStrictEqual(away.calls, [], 'a window the owner is not in stays as it is');
}

async function turnedOnLaterItActsFromThenOn() {
  const w = wiring({ on: false });
  await w.send(started);
  w.it.set(true);
  w.configChanged('overseer.chat.followOverseerAgents');
  w.configChanged('overseer.followNewRuns');
  await w.send(sentTurn);
  assert.deepStrictEqual(w.calls, [['eye', true], ['selectRun', 'totals', { automatic: true, focusHead: false }]],
    'every Overseer chat learns the new state; the Agent view\'s Follow setting changes nothing here');
}

/** The real composer of Overseer chat. */
function composer() {
  const dom = new JSDOM('<body><section id="host"></section></body>', { runScripts: 'outside-only' }), w = dom.window, posts = [];
  w.requestAnimationFrame = () => {}; w.setTimeout = () => {};
  for (const name of ['ui.js', 'logos.js', 'automatic-accounts.js', 'workspace-choice.js']) w.eval(file('media/' + name));
  w.OverseerPromptTools = { create: () => ({ refresh() {}, take() { return { prompt: '' }; } }) };
  w.eval(file('media/composer.js'));
  const api = w.OverseerComposer.create(w.document.querySelector('#host'), { post: message => posts.push(message) });
  return { w, api, posts, eye: w.document.querySelector('#follow-overseer-agents'), close: () => w.close() };
}

function theEyeIsOneToggleInTheMessageBox() {
  const c = composer();
  try {
    assert(c.eye.closest('.composer-row'), 'in the message box\'s own row');
    assert(!c.eye.closest('.composer-choices'), 'not in the choices under it');
    assert.strictEqual(c.eye.nextElementSibling?.dataset.action, 'composer-more', 'just left of "…"');
    assert(c.eye.classList.contains('icon-btn') && c.eye.classList.contains('sm'), 'the row\'s icon button');
    assert.strictEqual(c.eye.tagName, 'BUTTON');
    assert.strictEqual(c.eye.getAttribute('aria-label'), 'Follow Overseer\'s agents');
    assert.strictEqual(c.eye.title, 'Follow Overseer\'s agents');
    assert(c.eye.querySelector('.codicon-eye'), 'an eye');
    assert.strictEqual(c.eye.getAttribute('aria-pressed'), 'false', 'off until told otherwise');

    c.eye.click();
    assert.strictEqual(c.eye.getAttribute('aria-pressed'), 'true');
    c.eye.click();
    assert.strictEqual(c.eye.getAttribute('aria-pressed'), 'false');
    assert.strictEqual(JSON.stringify(c.posts.filter(m => m.type === 'followOverseerAgents')), JSON.stringify([{ type: 'followOverseerAgents', on: true }, { type: 'followOverseerAgents', on: false }]));

    c.api.setFollowOverseerAgents(true);
    assert.strictEqual(c.eye.getAttribute('aria-pressed'), 'true', 'the stored state, changed in another window');
    assert.strictEqual(c.w.document.querySelectorAll('[aria-label="Follow Overseer\'s agents"]').length, 1, 'one control');
  } finally { c.close(); }
}

function itsColoursComeFromTheTokens() {
  assert(/\.icon-btn\[aria-pressed="true"\] \{ color: var\(--ov-accent\); background: var\(--ov-accent-soft\); \}/.test(file('media/base.css')), 'on: the row\'s pressed state, in the accent');
  const own = ['media/dashboard.css', 'media/chat.css', 'media/base.css'].flatMap(name => file(name).split('\n')).filter(line => line.includes('follow-overseer-agents'));
  assert.strictEqual(own.length, 0, 'no look of its own');
}

function itIsNotTheAgentViewsFollow() {
  const page = file('media/composer.js'), host = file('src/command-center.js');
  assert(/case 'followOverseerAgents': await this\.handlers\.overseerAgentFollow\?\.set\(m\.on === true\); return;/.test(host), 'the eye writes its own setting and nothing else');
  assert(!/followNewRuns/.test(file('src/overseer-agent-follow.js')), 'it never reads or writes the Agent view\'s Follow');
  assert(!/followOverseerAgents/.test(file('branch-diff/review/panel.js') + file('src/review.js')), 'and the Agent view never reads or writes it');
  assert(page.includes('post({ type: \'followOverseerAgents\', on })'));
}

(async () => {
  itNamesTheAgentOverseerActedOn();
  itIsOneStoredSettingOffByDefault();
  await offChangesNoView();
  await onShowsTheAgentAndKeepsTheKeyboard();
  await turnedOnLaterItActsFromThenOn();
  theEyeIsOneToggleInTheMessageBox();
  itsColoursComeFromTheTokens();
  itIsNotTheAgentViewsFollow();
  console.log('Follow Overseer\'s agents: off changes no view, on shows the agent Overseer acted on, one stored toggle PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
