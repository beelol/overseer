// The sign-in window (extension/src/sign-in-window.js), without an app:
// 1. One window per account: a second sign-in for the same account brings its window forward.
// 2. The main window is not touched: the prompt opens only in the sign-in window's own groups.
// 3. It closes itself once the account's own status says signed in, and clears that account's models.
// 4. Closed by hand, the sign-in command ends and the row stops saying "Signing in…".
// 5. A sign-in command that fails leaves plain words and Try again, never the raw error.
// 6. Codex's choice and Antigravity's code are in the window: no quick pick, no input box.
// Run: node test/unit/sign-in-window.js
'use strict';
const assert = require('assert'), Module = require('module');

// ---------- A small stand-in for the vscode API.
const groups = [], terminals = [], commands = [], asked = [];
let activeGroup, closeTerminal = () => {};
const emitter = () => { const listeners = []; return { on: listener => { listeners.push(listener); return { dispose() {} }; }, fire: value => listeners.forEach(listener => listener(value)) }; };
const group = viewColumn => { const made = { viewColumn, tabs: [] }; groups.push(made); return made; };

function webviewPanel(viewType, title, { viewColumn }) {
  const received = emitter(), disposed = emitter();
  const panel = { viewType, title, viewColumn, posted: [], gone: false,
    webview: { html: '', cspSource: 'vscode-resource:', asWebviewUri: uri => uri, onDidReceiveMessage: received.on,
      postMessage: async message => { panel.posted.push(message); return true; } },
    onDidDispose: disposed.on, reveal() {},
    dispose() { if (panel.gone) return; panel.gone = true; disposed.fire(); },
    send: message => received.fire(message),
    view: () => panel.posted.filter(message => message.type === 'signIn').pop()?.view };
  return panel;
}

const ask = kind => async () => { asked.push(kind); };
const vscode = {
  Uri: { joinPath: (base, ...parts) => `${base}/${parts.join('/')}` },
  window: {
    tabGroups: { get all() { return groups; }, get activeTabGroup() { return activeGroup; } },
    createWebviewPanel: webviewPanel,
    createTerminal: options => {
      const terminal = { options, shown: 0, gone: false, exitStatus: undefined, show() { terminal.shown++; }, dispose() { terminal.gone = true; } };
      terminals.push(terminal);
      return terminal;
    },
    onDidCloseTerminal: listener => { closeTerminal = listener; return { dispose() {} }; },
    showQuickPick: ask('quick pick'), showInputBox: ask('input box'), showInformationMessage: ask('toast'), showWarningMessage: ask('toast'), showErrorMessage: ask('toast'),
  },
  commands: { executeCommand: async id => { commands.push([id, activeGroup?.viewColumn]); } },
  workspace: { getConfiguration: () => ({ get: () => undefined }) },
};
const load = Module._load;
Module._load = function (name, ...args) { return name === 'vscode' ? vscode : load.call(this, name, ...args); };
const { SignInWindows, SIZE } = require('../../extension/src/sign-in-window');
const { signInView } = require('../../extension/media/sign-in-text');
Module._load = load;

// A step that never comes back would end the run quietly: that is a failure.
let finished = false;
process.on('exit', () => { if (!finished && !process.exitCode) { console.error('sign-in window: the checks did not finish'); process.exitCode = 1; } });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (ok, what) => { for (let i = 0; i < 400; i++) { if (ok()) return; await sleep(5); } assert.fail(`timed out: ${what}`); };

/** One app: a main window with two slots, the accounts, and what the daemon answers. */
function app({ profiles, agy } = {}) {
  groups.length = 0; terminals.length = 0; commands.length = 0; asked.length = 0;
  const main = [group(1), group(2)];
  main[0].tabs.push({ label: 'Agent view' }); main[1].tabs.push({ label: 'Overseer chat' });
  activeGroup = main[1];

  const status = new Map(profiles.map(profile => [profile.id, profile.signedIn === true]));
  const calls = { tools: [], requests: [], focused: [], own: [], forgotten: [], refreshed: 0, logged: [] };
  const model = { signingIn: new Set(), profile: id => profiles.find(profile => profile.id === id) };
  const client = { request: async (method, params) => {
    calls.requests.push([method, params]);
    if (method === 'profile.status') return { logged_in: status.get(params.id) };
    const profile = model.profile(params.id);
    if (profile.harness === 'opencode') return { sign_in: false, profile };
    if (profile.missing) throw new Error('claude not installed');
    const args = profile.harness === 'claude' ? ['auth', 'login', ...(params.console ? ['--console'] : [])] : params.device ? ['login', '--device-auth'] : ['login'];
    return { program: `/tools/${profile.harness}`, args, env: { TOOL_HOME: `/accounts/${profile.id}` }, profile };
  } };
  const windows = {
    panels: new Map(),
    openTool: async (tool, title, create, options) => {
      calls.tools.push({ tool, title, options });
      const own = group(groups.length + 1), panel = create(own.viewColumn);
      windows.panels.set(`tool:${tool}`, { panel, own });
      return panel;
    },
    request: async (method, { role }) => {
      calls.focused.push(role);
      activeGroup = windows.panels.get(role).own;
      return true;
    },
    ownGroup: made => calls.own.push(made),
  };
  const signIns = new SignInWindows({ context: { subscriptions: [], extensionUri: '/extension' }, client, model, windows, accounts: { refresh() {} },
    log: line => calls.logged.push(line), refreshAccounts: async () => { calls.refreshed++; }, refreshStatus: async (id, fresh) => { if (fresh) calls.fresh = id; return status.get(id); },
    forgetModels: id => calls.forgotten.push(id), antigravity: agy, pollMs: 5 });
  const panelOf = id => signIns.sessions.get(id)?.panel;
  return { signIns, calls, model, status, main, panelOf };
}

const claude = { id: 'p-shop', name: 'shop-api', harness: 'claude' };
const codex = { id: 'p-chat', name: 'mira@shop.example', harness: 'codex' };

async function openClaude(signIns) {
  const session = await signIns.open('p-shop');
  if (session?.state !== 'choose') return;
  session.panel.send({ type: 'choose', console: false });
  await until(() => session.terminal || session.state === 'failed', 'Claude sign-in response');
}

(async () => {
  // Only the billing choice goes to the daemon. No API key entry, collection or inheritance.
  {
    const { signIns, calls, panelOf } = app({ profiles: [claude] });
    await signIns.open('p-shop');
    const panel = panelOf('p-shop');
    assert.strictEqual(panel.view().state, 'choose');
    assert.deepStrictEqual(panel.view().actions.map(action => action.id), ['subscription', 'console']);
    assert.match(panel.view().lines.join(' '), /billed separately/);
    assert.strictEqual(panel.view().field, null);
    assert.strictEqual(terminals.length, 0);
    panel.send({ type: 'choose', console: true });
    await until(() => terminals.length === 1, 'Console login starts');
    assert.deepStrictEqual(calls.requests[0], ['profile.login_command', { id: 'p-shop', console: true }]);
    assert.deepStrictEqual(terminals[0].options.shellArgs, ['auth', 'login', '--console']);
    assert.strictEqual(terminals[0].options.env.ANTHROPIC_API_KEY, null);
    assert.strictEqual(terminals[0].options.env.ANTHROPIC_AUTH_TOKEN, null);
    assert.strictEqual(terminals[0].options.env.TOOL_HOME, '/accounts/p-shop');
    terminals[0].exitStatus = { code: 0 };
    await closeTerminal(terminals[0]);
    assert.strictEqual(calls.fresh, 'p-shop');
    assert.deepStrictEqual(asked, []);
    signIns.dispose();
  }
  // ---------- 1. One window per account.
  {
    const { signIns, calls, panelOf } = app({ profiles: [claude, { ...claude, id: 'p-other', name: 'shop-web' }] });
    await openClaude(signIns);
    const first = panelOf('p-shop');
    await openClaude(signIns);

    assert.deepStrictEqual(calls.tools.map(made => made.tool), ['sign-in-a'], 'a second sign-in for the same account opens no second window');
    assert.strictEqual(panelOf('p-shop'), first);
    assert.strictEqual(calls.focused.pop(), 'tool:sign-in-a', 'its window comes forward');
    assert.strictEqual(calls.tools[0].title, 'Sign in to shop-api · Claude Code');
    assert.deepStrictEqual(calls.tools[0].options, { size: SIZE }, 'the window opens at its own small size');
    assert.strictEqual(terminals.length, 1, 'and no second sign-in command starts');

    await signIns.open('p-other');
    assert.deepStrictEqual(calls.tools.map(made => made.tool), ['sign-in-a', 'sign-in-b'], 'another account has its own window');
    signIns.dispose();
  }

  // ---------- 2. The main window is not touched.
  {
    const { signIns, calls, main, panelOf } = app({ profiles: [claude] });
    const before = JSON.stringify(main);
    await openClaude(signIns);

    const page = groups.find(made => made.viewColumn === panelOf('p-shop').viewColumn);
    const prompt = terminals[0].options;
    assert.ok(!main.includes(page), 'the sign-in window has a group of its own');
    assert.strictEqual(prompt.location.viewColumn, page.viewColumn, 'the tool\'s prompt opens in the sign-in window');
    assert.strictEqual(terminals[0].shown, 0, 'and is never shown in the active (main) group');
    assert.deepStrictEqual(calls.own, [page], 'the slot guard is told the group is the sign-in window\'s');
    assert.deepStrictEqual(commands, [], 'no layout command runs at all');
    assert.strictEqual(JSON.stringify(main), before, 'the main window\'s slots are as they were');

    // The prompt begins with a plain heading: whose sign-in it is and what to do.
    const heading = prompt.message.replace(/\x1b\[\d+m/g, '').split('\r\n');
    assert.strictEqual(heading[0], 'Sign in to shop-api · Claude Code');
    assert.deepStrictEqual(heading.slice(1, 5), ['Finish signing in on the browser page that opened. If that page shows a', 'code, paste it below.',
      'If no page opened, ⌘-click the link below. This window closes by itself', 'once the account is signed in.'], 'its lines break between words');
    assert.ok(!/\x1b\[(3|4|9|10)\d/.test(prompt.message), 'bold and dim only: no colour of its own');

    assert.deepStrictEqual(prompt.shellArgs, ['auth', 'login']);
    assert.strictEqual(prompt.isTransient, true, 'a restart does not bring the prompt back');
    signIns.dispose();
  }

  // ---------- 3. It closes itself once the account's status says signed in.
  {
    const { signIns, calls, model, status, panelOf } = app({ profiles: [claude] });
    await openClaude(signIns);
    const panel = panelOf('p-shop'), terminal = terminals[0];

    assert.ok(model.signingIn.has('p-shop'), 'the row says "Signing in…"');
    assert.strictEqual(panel.view().state, 'waiting');
    await sleep(30);
    assert.ok(!panel.gone && !terminal.gone, 'it waits while the account is signed out');

    status.set('p-shop', true);
    await until(() => panel.gone, 'the window closes');
    assert.ok(terminal.gone, 'the sign-in command still waiting at its prompt is ended');
    assert.deepStrictEqual(calls.forgotten, ['p-shop'], 'the account\'s models are read again');
    assert.ok(!model.signingIn.has('p-shop') && !signIns.sessions.size);
    await until(() => calls.refreshed === 1, 'the row shows the account');
  }
  {
    // Signed in before the sign-in began: the status says nothing new, the command's own exit does.
    const { signIns, calls, panelOf } = app({ profiles: [{ ...claude, signedIn: true }] });
    await openClaude(signIns);
    const panel = panelOf('p-shop'), terminal = terminals[0];
    await sleep(40);
    assert.ok(!panel.gone && !terminal.gone, 'an account already signed in keeps its window until its command ends');

    terminal.exitStatus = { code: 0, reason: 3 };
    closeTerminal(terminal);
    await until(() => panel.gone, 'the window closes when the command ends');
    assert.deepStrictEqual(calls.forgotten, ['p-shop']);
  }

  // ---------- 4. Closed by hand.
  {
    const { signIns, calls, model, panelOf } = app({ profiles: [claude] });
    await openClaude(signIns);
    const terminal = terminals[0];
    panelOf('p-shop').dispose();

    assert.ok(terminal.gone, 'the sign-in command ends with its window');
    assert.ok(!model.signingIn.has('p-shop'), 'the row goes back to what the account\'s status says');
    assert.strictEqual(signIns.sessions.size, 0);
    await until(() => calls.refreshed === 1, 'the accounts are read again');
    await sleep(30);
    assert.strictEqual(calls.requests.filter(([method]) => method === 'profile.login_command').length, 1, 'nothing starts again');
  }
  {
    // The owner closed the prompt itself: the window goes with it.
    const { signIns, panelOf } = app({ profiles: [claude] });
    await openClaude(signIns);
    const panel = panelOf('p-shop');
    terminals[0].exitStatus = { code: undefined, reason: 3 };
    closeTerminal(terminals[0]);
    assert.ok(panel.gone);
  }

  // ---------- 5. A sign-in command that fails.
  {
    const { signIns, model, panelOf } = app({ profiles: [claude] });
    await openClaude(signIns);
    const panel = panelOf('p-shop');
    terminals[0].exitStatus = { code: 1, reason: 3 };
    closeTerminal(terminals[0]);
    await until(() => panel.view().state === 'failed', 'the window says the sign-in failed');

    const view = panel.view();
    assert.ok(!panel.gone, 'the window stays');
    assert.deepStrictEqual(view.lines, ['shop-api was not signed in.', 'The sign-in did not finish. Try again to start over.']);
    assert.deepStrictEqual(view.actions.map(action => action.label), ['Try again', 'Close']);
    assert.ok(!model.signingIn.has('p-shop'), 'the row says "Not signed in"');

    panel.send({ type: 'again' });
    await until(() => panel.view().state === 'choose', 'Try again asks for the billing choice');
    panel.send({ type: 'choose', console: false });
    await until(() => terminals.length === 2, 'A new choice starts the sign-in command again');
    assert.strictEqual(panel.view().state, 'waiting');
    signIns.dispose();
  }
  {
    // The tool is missing: plain words, the tool by its name.
    const { signIns, panelOf } = app({ profiles: [{ ...claude, missing: true }] });
    await openClaude(signIns);
    const view = panelOf('p-shop').view();
    assert.strictEqual(view.state, 'failed');
    assert.deepStrictEqual(view.lines, ['shop-api was not signed in.', 'Claude Code not installed']);
    assert.strictEqual(terminals.length, 0);
    signIns.dispose();
  }

  // ---------- 6. Codex's choice and Antigravity's code are in the window.
  {
    const { signIns, calls, panelOf } = app({ profiles: [codex] });
    await signIns.open('p-chat');
    const panel = panelOf('p-chat');

    assert.strictEqual(panel.view().state, 'choose');
    assert.deepStrictEqual(panel.view().actions.map(action => action.label), ['Sign in with ChatGPT in the browser', 'Use a device code']);
    assert.strictEqual(terminals.length, 0, 'nothing starts before the choice');

    panel.send({ type: 'choose', device: true });
    await until(() => terminals.length === 1, 'the device-code sign-in starts');
    assert.deepStrictEqual(calls.requests.find(([method]) => method === 'profile.login_command')[1], { id: 'p-chat', device: true });
    assert.deepStrictEqual(terminals[0].options.shellArgs, ['login', '--device-auth']);
    assert.strictEqual(panel.view().lines[0], 'Open the link below on any device and enter the code shown with it.');
    assert.deepStrictEqual(asked, [], 'no quick pick');
    signIns.dispose();
  }
  {
    const LINK = 'https://accounts.google.com/o/oauth2/auth?client_id=stand-in', opened = [], entered = [];
    let finish;
    const agy = { openPage: async link => { opened.push(link); return true; },
      signIn: async (command, { open, askCode }) => {
        if (await open(LINK) === false) return 'failed';
        const code = await askCode(new Promise(resolve => { finish = resolve; }));
        if (!code) return 'cancelled';
        entered.push(code);
        return code === 'good-code' ? 'signed-in' : 'failed';
      } };
    const { signIns, calls, panelOf } = app({ profiles: [{ id: 'p-agy', name: 'Antigravity Work', harness: 'antigravity' }], agy });
    await signIns.open('p-agy');
    const panel = panelOf('p-agy');
    await until(() => panel.view().state === 'code', 'the window asks for the code');

    assert.deepStrictEqual(panel.view().field, { label: 'Code from Google', submit: 'Sign in' });
    assert.deepStrictEqual(panel.view().actions.map(action => action.label), ['Open the page again']);
    panel.send({ type: 'openPage' });
    await until(() => opened.length === 2, 'Open the page again opens the same page');
    assert.deepStrictEqual(opened, [LINK, LINK]);

    panel.send({ type: 'code', code: 'good-code' });
    await until(() => panel.gone, 'the window closes once signed in');
    assert.deepStrictEqual(entered, ['good-code'], 'the code reaches the tool once');
    assert.deepStrictEqual(calls.forgotten, ['p-agy']);
    assert.strictEqual(terminals.length, 0, 'no terminal');
    assert.deepStrictEqual(asked, [], 'no input box and no toast');
    const kept = JSON.stringify([panel.posted, calls.logged, [...signIns.sessions.values()]]);
    assert.ok(!kept.includes('good-code'), 'the code is not echoed, logged or kept');
    assert.ok(finish);
  }
  {
    // agy stopped waiting before a code came: the field goes, with Try again.
    let stop;
    const agy = { openPage: async () => true, signIn: async (command, { askCode }) => await askCode(new Promise(resolve => { stop = resolve; })) ? 'signed-in' : 'cancelled' };
    const { signIns, panelOf } = app({ profiles: [{ id: 'p-agy', name: 'Antigravity Work', harness: 'antigravity' }], agy });
    await signIns.open('p-agy');
    const panel = panelOf('p-agy');
    await until(() => panel.view().state === 'code', 'the window asks for the code');
    stop();
    await until(() => panel.view().state === 'failed', 'the window says so');
    assert.deepStrictEqual(panel.view().actions.map(action => action.label), ['Try again', 'Close']);
    signIns.dispose();
  }
  {
    // OpenCode has no sign-in: the window says so, and nothing starts.
    const { signIns, model, panelOf } = app({ profiles: [{ id: 'p-local', name: 'Local', harness: 'opencode' }] });
    await signIns.open('p-local');
    assert.deepStrictEqual(panelOf('p-local').view().lines, ['OpenCode runs local models only. It needs no sign-in.']);
    assert.ok(!model.signingIn.has('p-local') && !terminals.length);
    signIns.dispose();
  }

  // ---------- What each step says: plain words, never an id.
  for (const state of ['choose', 'waiting', 'opening', 'code', 'checking', 'already', 'none', 'failed']) {
    const view = signInView({ id: 'p-0123abcd', name: 'shop-api', harness: 'claude', tool: 'Claude Code', state });
    assert.strictEqual(view.title, 'Sign in to shop-api · Claude Code');
    assert.ok(view.lines.length >= 1 && view.lines.length <= 2, `${state}: one or two lines`);
    assert.ok(!/p-0123abcd|harness|daemon|exit code/i.test(JSON.stringify(view)), `${state}: plain words`);
  }
  assert.strictEqual(signInView({ name: 'shop-api', harness: 'claude', tool: 'Claude Code', state: 'waiting' }).lines[0],
    'Finish signing in on the browser page that opened. If that page shows a code, paste it below.');

  finished = true;
  console.log('ok sign-in window');
})().catch(error => { console.error(error); process.exit(1); });
