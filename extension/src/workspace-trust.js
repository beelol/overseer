'use strict';
// Overseer's trusted-workspace commands (New Agent, Stop, the phone commands, …) are enabled by
// `isWorkspaceTrusted || overseer.workspaceTrusted`, never by the workbench's key alone.
//
// The workbench sets isWorkspaceTrusted from a contribution it creates only after it has restored
// the window's editors, in idle time; until then the key is unset. A window that restores
// Overseer's own editors (after a reload or a restart) activates Overseer during that restore, so
// Overseer was ready, with its status bar showing, while the palette still left out New Agent and
// every other trusted command (the palette reads a command's enablement once, when the title is
// typed). The extension host knows the window's trust from its start: Overseer states it as its
// own key as soon as it activates, and again when the owner grants trust.
const TRUSTED = 'isWorkspaceTrusted || overseer.workspaceTrusted';
const UNTRUSTED = '!isWorkspaceTrusted && !overseer.workspaceTrusted';

function trackWorkspaceTrust(vscode, context) {
  const state = () => vscode.commands.executeCommand('setContext', 'overseer.workspaceTrusted', vscode.workspace.isTrusted === true);
  const first = state();
  context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(state));
  return first;
}

module.exports = { TRUSTED, UNTRUSTED, trackWorkspaceTrust };
