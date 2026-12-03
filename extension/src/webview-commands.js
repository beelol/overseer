// What a webview may ask the extension host to do (AC-333). A webview's message is untrusted
// input: it names one of these actions, never an arbitrary command id, and its arguments must
// have the exact shape the action takes. Actions that change state also need a trusted
// workspace, checked here on the host side whatever the webview shows.
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const text = (v, max = 200) => typeof v === 'string' && v.length > 0 && v.length <= max;
/** An object with only these keys, each absent or of the given type. */
const shape = (v, types) => isObject(v)
  && Object.keys(v).every(k => Object.prototype.hasOwnProperty.call(types, k))
  && Object.entries(types).every(([k, t]) => v[k] === undefined || typeof v[k] === t)
  && Object.values(v).every(x => typeof x !== 'string' || x.length <= 200);
const none = a => a === undefined;
const windowName = a => a === 'grid' || a === 'overseer';

const ACTIONS = {
  // Views and windows: no state changes, so they work in a restricted workspace too.
  'overseer.toggleGrid': { args: a => a === undefined || shape(a, { open: 'boolean', restore: 'boolean', close: 'boolean' }) },
  'overseer.openCenter': { args: none },
  'overseer.mods': { args: none },
  'overseer.newTask': { args: none },
  'overseer.backToOverseer': { args: none },
  'overseer.windows.popOut': { args: windowName },
  'overseer.windows.sendBack': { args: windowName },
  'overseer.continuity.localModels': { args: none },
  // The Accounts section, where a group or an account is turned on (AC-316's "Account groups" link).
  'overseer.accounts.focus': { args: none },
  // The way out of a restricted workspace.
  'workbench.trust.manage': { args: none },
  // Accounts, sign-in, phone pairing and Continuity settings change state.
  // New Task's "Add account…" names its provider (AC-309).
  'overseer.addProfile': { args: a => a === undefined || (shape(a, { providerId: 'string' }) && ['openai', 'anthropic', 'local', 'antigravity'].includes(a.providerId)), trusted: true },
  'overseer.phoneAccess': { args: none, trusted: true },
  'overseer.signIn': { trusted: true, args: a => isObject(a) && Object.keys(a).length === 1 && shape(a.profile, { id: 'string', name: 'string' }) && text(a.profile.id) },
  'overseer.continuity.act': { trusted: true, args: a => shape(a, { action: 'string', setting: 'string', on: 'boolean', tag: 'string', allowed: 'boolean' }) && text(a.action, 64) && /^[a-z_]+$/.test(a.action) },
};

class WebviewCommandRefused extends Error {}

/**
 * The command a webview `{ type: 'command', command, args }` message may run, or a thrown
 * WebviewCommandRefused. `allowed` narrows the actions a given view offers; `trusted` is the
 * host's own vscode.workspace.isTrusted.
 */
function webviewCommand(message, { trusted, allowed } = {}) {
  const command = typeof message?.command === 'string' ? message.command : '';
  const action = Object.prototype.hasOwnProperty.call(ACTIONS, command) ? ACTIONS[command] : undefined;
  if (!action || (allowed && !allowed.includes(command))) throw new WebviewCommandRefused('That action is not available here.');
  if (!action.args(message.args)) throw new WebviewCommandRefused('That action was asked with arguments it does not take.');
  if (action.trusted && trusted === false) throw new WebviewCommandRefused('Trust this workspace to change accounts, sign-in, phone access or Continuity.');
  return { command, args: message.args === undefined ? [] : [message.args] };
}

module.exports = { webviewCommand, WebviewCommandRefused, ACTIONS };
