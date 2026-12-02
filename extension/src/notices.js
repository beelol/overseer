// You hear about it outside VS Code (AC-240). The daemon posts a Mac notification when an agent
// needs the owner, finishes or fails while no VS Code window has the OS focus. This window tells it
// whether it has the focus (`ui.window`) and which kinds the owner wants (`notices.set`, from the
// overseer.notifications.* settings), once per connection and on every change.
const vscode = require('vscode');

/** The settings, as the daemon's kinds (Needs you covers a permission and a question). */
function kindsFrom(config) {
  const on = key => config.get(`notifications.${key}`, true) !== false;
  return [...(on('needsYou') ? ['permission', 'question'] : []), ...(on('failed') ? ['failure'] : []), ...(on('finished') ? ['finished'] : [])];
}

class Notices {
  constructor(context, client, { say = () => {} } = {}) {
    this.client = client; this.say = say;
    this.sentFocus = undefined; this.sentKinds = undefined;
    context.subscriptions.push(
      vscode.window.onDidChangeWindowState(() => this.focus()),
      vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('overseer.notifications')) this.kinds(); }));
    // The daemon remembers the focus per connection: say both again on a new one.
    client.on('connected', () => { this.sentFocus = undefined; this.sentKinds = undefined; this.focus(); this.kinds(); });
  }

  focus() {
    if (!this.client.connected) return;
    const focused = !!vscode.window.state.focused;
    if (this.sentFocus === focused) return;
    this.sentFocus = focused;
    this.client.request('ui.window', { focused, ...(vscode.env?.uriScheme ? { uri_scheme: vscode.env.uriScheme } : {}) }).catch(error => { this.sentFocus = undefined; this.say(`ui.window: ${error.message}`); });
  }

  kinds() {
    if (!this.client.connected) return;
    const kinds = kindsFrom(vscode.workspace.getConfiguration('overseer'));
    const key = kinds.join(',');
    if (this.sentKinds === key) return;
    this.sentKinds = key;
    this.client.request('notices.set', { kinds }).catch(error => { this.sentKinds = undefined; this.say(`notices.set: ${error.message}`); });
  }
}

/** The agent a notification's click opens: vscode://beelol.overseer/open-agent?run=<id>. */
function agentFromUri(uri) {
  if (uri.path !== '/open-agent') return undefined;
  const run = new URLSearchParams(uri.query || '').get('run');
  return run && /^[A-Za-z0-9_-]{1,80}$/.test(run) ? run : undefined;
}

/**
 * What a vscode://beelol.overseer/... link asks for: a notification's click (AC-52, AC-240) or the
 * Mac's menu-bar item (AC-262). open-center[?filter=needs|review&repo=<name>], open-agent?run=<id>,
 * open-workspace (the AC-250 layout), talk (Talk to Overseer). Anything else: undefined.
 */
function uriAction(uri) {
  const q = new URLSearchParams(uri.query || '');
  switch (uri.path) {
    case '/open-agent': { const run = agentFromUri(uri); return run ? { kind: 'agent', run } : undefined; }
    case '/open-center': {
      const filter = ['needs', 'review', 'working'].includes(q.get('filter')) ? q.get('filter') : undefined;
      const repo = (q.get('repo') || '').slice(0, 200) || undefined;
      return { kind: 'center', filter, repo };
    }
    case '/rollback-update': {
      const token = q.get('action');
      return [...q.keys()].length === 1 && /^[a-f0-9]{64}$/.test(token || '') ? { kind: 'rollback', token } : undefined;
    }
    case '/open-workspace': return { kind: 'workspace' };
    case '/talk': return { kind: 'talk' };
    default: return undefined;
  }
}

module.exports = { Notices, kindsFrom, agentFromUri, uriAction };
