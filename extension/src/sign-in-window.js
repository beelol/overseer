// The sign-in window: one window of its own per account being signed in, never a slot of the main
// window. Its page asks what a sign-in needs (Codex's choice, Antigravity's code) and says how it
// ended; a tool with a sign-in prompt of its own runs it in a real terminal in that window, under a
// plain heading. Overseer reads nothing the tool prints: the window follows the account's own status
// (profile.status) and the sign-in command's exit, and closes itself once the account is signed in.
'use strict';
const vscode = require('vscode');
const Plain = require('../media/plain-words.js');
const AntigravitySignIn = require('./antigravity-sign-in');
const { page, localRoots } = require('./webview-html');
const { signInView, signInTitle, promptHeading } = require('../media/sign-in-text.js');

// How often an account's own status is read while its sign-in is open.
const POLL_MS = 3000;
// The window's first size; the owner's own size and place are remembered after that.
const SIZE = { width: 640, height: 380 };
const SLOTS = 'abcdefgh';
// The heading's lines break between words, inside the window's first width.
const HEADING_COLUMNS = 72;

function wrapped(line, columns) {
  const rows = [''];
  for (const word of line.split(' ')) {
    const row = rows[rows.length - 1];
    if (row && row.length + 1 + word.length > columns) rows.push(word);
    else rows[rows.length - 1] = row ? `${row} ${word}` : word;
  }
  return rows;
}

class SignInWindows {
  /**
   * `refreshStatus(id)` reads one account's status onto its row and says whether it is signed in;
   * `forgetModels(id)` clears its models; `antigravity` is that tool's own sign-in (antigravity-sign-in.js).
   */
  constructor({ context, client, model, windows, accounts, log, refreshAccounts, refreshStatus, forgetModels, antigravity = AntigravitySignIn, pollMs = POLL_MS }) {
    Object.assign(this, { context, client, model, windows, accounts, log, refreshAccounts, refreshStatus, forgetModels, antigravity, pollMs });
    this.sessions = new Map();
    context.subscriptions.push(this, vscode.window.onDidCloseTerminal(terminal => this.promptClosed(terminal)));
  }

  /** Sign in to an account: its window opens, or comes forward if it is open. */
  async open(profileId) {
    const open = this.sessions.get(profileId);
    if (open) return this.bringForward(open);

    const profile = this.model.profile(profileId);
    if (!profile) return undefined;

    const session = { id: profileId, name: profile.name, harness: profile.harness, slot: this.freeSlot(), state: 'starting' };
    this.sessions.set(profileId, session);

    try {
      await this.present(session);
      await this.begin(session);
    } catch (error) {
      this.couldNotStart(session, error);
    }
    return session;
  }

  role(session) { return `tool:sign-in-${session.slot}`; }

  freeSlot() {
    const taken = new Set([...this.sessions.values()].map(session => session.slot));
    const free = [...SLOTS].find(slot => !taken.has(slot));
    if (!free) throw new Error('Finish one of the open sign-ins first.');
    return free;
  }

  bringForward(session) {
    return this.windows.request('focus', { role: this.role(session) }).catch(() => session.panel?.reveal(session.panel.viewColumn, false));
  }

  /** The window and its page. */
  async present(session) {
    const title = signInTitle(session, Plain.harness(session.harness));
    const tool = `sign-in-${session.slot}`;
    await this.windows.openTool(tool, title, column => this.makePage(session, tool, title, column), { size: SIZE });

    // The window's group is its own whatever it holds, so the prompt in it is never taken for a stray.
    const group = vscode.window.tabGroups.all.find(candidate => candidate.viewColumn === session.panel?.viewColumn);
    if (group) this.windows.ownGroup(group);
  }

  makePage(session, tool, title, column) {
    const roots = localRoots(this.context.extensionUri);
    const panel = vscode.window.createWebviewPanel('overseer.signIn', title, { viewColumn: column, preserveFocus: false }, { enableScripts: true, localResourceRoots: roots, retainContextWhenHidden: true });
    const owner = require('./standalone').standalonePresentationOwner(this.context);

    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    panel.webview.html = page(panel.webview, this.context.extensionUri, { title, css: ['sign-in.css'], js: ['sign-in-text.js', 'sign-in.js'],
      bodyAttrs: `data-tool='${tool}'${owner ? ` data-standalone-owner='${owner}'` : ''}`,
      body: '<main id="sign-in" aria-live="polite"><h1 id="sign-in-title"></h1><div id="sign-in-lines"></div><form id="sign-in-code" hidden></form><div id="sign-in-actions"></div></main>' });

    panel.webview.onDidReceiveMessage(message => this.handle(session, message).catch(error => this.couldNotStart(session, error)));
    panel.onDidDispose(() => this.closed(session));
    session.panel = panel;
    return panel;
  }

  /** Each choice launches the tool's own login with the selected account folder. */
  async begin(session, { device, console: useConsole } = {}) {
    this.signingIn(session, true);
    if (session.harness === 'codex' && device === undefined) return this.show(session, 'choose');

    const claude = session.harness === 'claude';
    if (claude && useConsole === undefined) return this.show(session, 'choose');

    session.state = 'starting';
    const choice = claude ? { console: !!useConsole } : { device: !!device };
    const command = await this.client.request('profile.login_command', { id: session.id, ...choice });
    if (!this.live(session)) return undefined;
    if (command.sign_in === false) { this.signingIn(session, false); return this.show(session, 'none'); }

    if (session.harness === 'antigravity') return this.beginAntigravity(session, command);
    return this.prompt(session, command, { device: !!device });
  }

  /** The tool's own sign-in command: a real terminal in the sign-in window's one group, under a heading it writes first. */
  async prompt(session, command, { device }) {
    session.device = device;
    this.show(session, 'waiting');

    const before = await this.client.request('profile.status', { id: session.id }).catch(() => ({}));
    if (!this.live(session)) return;

    session.wasSignedIn = before.logged_in === true;
    // VS Code merges terminal overrides into the host environment. Remove ambient Claude credentials.
    const env = { ...command.env };
    if (session.harness === 'claude') {
      env.ANTHROPIC_API_KEY = null;
      env.ANTHROPIC_AUTH_TOKEN = null;
      env.ANTHROPIC_BASE_URL = null;
      env.CLAUDE_CODE_OAUTH_TOKEN = null;
      env.CLAUDE_CONFIG_DIR ??= null;
    }
    session.terminal = vscode.window.createTerminal({ name: session.panel.title, shellPath: command.program, shellArgs: command.args, env,
      message: this.heading(session), isTransient: true, location: { viewColumn: session.panel.viewColumn, preserveFocus: false } });
    this.watch(session);
  }

  /** The heading above the tool's prompt: bold title, plain lines, a dim rule. Terminal attributes only, no colours. */
  heading(session) {
    const [title, ...lines] = promptHeading({ ...session, tool: Plain.harness(session.harness) });
    const rows = lines.flatMap(line => wrapped(line, HEADING_COLUMNS));
    return [`\x1b[1m${title}\x1b[0m`, ...rows, `\x1b[2m${'─'.repeat(40)}\x1b[0m`, ''].join('\r\n');
  }

  /** The account's own status, read until it says signed in. */
  watch(session) {
    session.poll = setInterval(async () => {
      if (session.reading) return;
      session.reading = true;
      const signedIn = await this.refreshStatus(session.id);
      session.reading = false;

      // An account signed in before this sign-in began says nothing new: its command's exit does.
      if (signedIn && !session.wasSignedIn && session.state === 'waiting' && this.live(session)) await this.signedIn(session);
    }, this.pollMs);
  }

  /** The terminal closed: the sign-in command ended, or the owner closed the prompt. */
  promptClosed(terminal) {
    const session = [...this.sessions.values()].find(open => open.terminal === terminal);
    if (!session) return undefined;

    session.terminal = undefined;
    clearInterval(session.poll);
    if (session.ending) return undefined;

    // A terminal in an editor gives one reason whether its command ended or its tab was closed: only a command that ended has an exit code.
    const code = terminal.exitStatus?.code;
    if (typeof code !== 'number') return this.close(session);
    return this.commandEnded(session, code);
  }

  async commandEnded(session, code) {
    const signedIn = await this.refreshStatus(session.id, session.harness === 'claude');
    if (!this.live(session)) return;

    if (signedIn && (code === 0 || !session.wasSignedIn)) { await this.signedIn(session); return; }
    this.failed(session);
  }

  /** Antigravity: its own sign-in gives the Google page to open and takes the code Google shows. */
  async beginAntigravity(session, command) {
    const now = await this.client.request('profile.status', { id: session.id }).catch(() => ({}));
    if (!this.live(session)) return;

    session.command = command;
    if (now.logged_in === true && !now.deferred) { this.signingIn(session, false); this.show(session, 'already'); return; }
    this.antigravitySignIn(session);
  }

  /** Runs on while the owner signs in: the window shows each step. */
  antigravitySignIn(session) {
    this.signingIn(session, true);
    this.show(session, 'opening');

    const signIn = this.antigravity.signIn(session.command, {
      open: link => { session.link = link; return this.antigravity.openPage(link); },
      askCode: ended => this.askCode(session, ended),
    });
    signIn.then(outcome => this.antigravityEnded(session, outcome)).catch(error => this.couldNotStart(session, error));
  }

  async antigravityEnded(session, outcome) {
    session.answer = undefined;
    if (!this.live(session)) return;

    if (outcome === 'signed-in') await this.signedIn(session);
    else this.failed(session);
  }

  /** The code the owner pastes into the page: handed to the tool once, kept and logged nowhere. */
  askCode(session, ended) {
    if (!this.live(session)) return Promise.resolve(undefined);
    this.show(session, 'code');

    return new Promise(resolve => {
      session.answer = resolve;
      ended.then(() => resolve(undefined));
    });
  }

  async handle(session, message = {}) {
    if (!this.live(session)) return;

    if (message.type === 'ready') this.post(session);
    else if (message.type === 'close') this.close(session);
    else if (message.type === 'choose' && session.state === 'choose') {
      await this.begin(session, { device: message.device === true, console: message.console === true });
    } else if (message.type === 'again' && session.state === 'failed') await this.begin(session);
    else if (message.type === 'switch' && session.state === 'already') this.antigravitySignIn(session);
    else if (message.type === 'openPage' && session.link) await this.antigravity.openPage(session.link);
    else if (message.type === 'code' && session.state === 'code' && session.answer) {
      const answer = session.answer;
      session.answer = undefined;
      this.show(session, 'checking');
      answer(String(message.code || ''));
    }
  }

  show(session, state, detail) {
    session.state = state;
    session.detail = detail;
    this.post(session);
  }

  post(session) {
    const view = signInView({ ...session, tool: Plain.harness(session.harness), canOpenPage: !!session.link });
    try { session.panel?.webview.postMessage({ type: 'signIn', view }).then(undefined, () => {}); } catch {}
  }

  /** The row says "Signing in…" while its sign-in is under way. */
  signingIn(session, on) {
    if (on) this.model.signingIn.add(session.id); else this.model.signingIn.delete(session.id);
    this.accounts.refresh();
  }

  live(session) { return this.sessions.get(session.id) === session && !session.ending; }

  /** The account's status says signed in: the command ends if it still waits, and the window closes. */
  async signedIn(session) {
    this.forgetModels(session.id);
    this.end(session);
    await this.refreshAccounts();
  }

  failed(session, detail) {
    clearInterval(session.poll);
    this.signingIn(session, false);
    this.show(session, 'failed', detail);
  }

  couldNotStart(session, error) {
    this.log?.(`sign-in window: ${error.message}`);
    if (!this.live(session)) return;
    if (!session.panel) { this.end(session); throw error; }
    this.failed(session, Plain.plain(error.message, 200));
  }

  /** Close, from the page or with the prompt. */
  close(session) {
    if (!this.live(session)) return;
    this.end(session);
    this.refreshAccounts().catch(error => this.log?.(`sign-in window: ${error.message}`));
  }

  /** The owner closed the window. */
  closed(session) {
    session.panel = undefined;
    this.close(session);
  }

  /** Everything of one sign-in ends: its command, its code field, its window and its row's "Signing in…". */
  end(session) {
    session.ending = true;
    clearInterval(session.poll);
    session.answer?.(undefined);
    session.answer = undefined;

    const { terminal, panel } = session;
    session.terminal = undefined;
    session.panel = undefined;
    try { terminal?.dispose(); } catch {}
    try { panel?.dispose(); } catch {}

    if (this.sessions.get(session.id) === session) this.sessions.delete(session.id);
    this.signingIn(session, false);
  }

  dispose() { for (const session of [...this.sessions.values()]) this.end(session); }
}

module.exports = { SignInWindows, SIZE, POLL_MS };
