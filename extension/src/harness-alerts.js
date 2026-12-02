// Pinned agent tools (daemon/harness-pins.json, AC-346) install and repair themselves in the
// background, through the app's own notifications, never the agent picker:
// - while the daemon installs them (first start, or a new pin), one progress notification,
//   "Installing Codex, Claude Code and OpenCode", that closes when they are done;
// - when one could not be installed after its bounded attempts, one error notification,
//   "Codex needs installing", with a Retry. The same failure is not shown again; a Retry that
//   fails again is a new one.
'use strict';

const list = names => names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

class HarnessAlerts {
  constructor(client, { vscode = require('vscode'), say = () => {} } = {}) {
    this.client = client; this.vscode = vscode; this.say = say;
    this.alerted = new Set(); // tools whose current failure was already shown
    this.progress = null; // { done } while the progress notification is open
    client.on('connected', () => this.check());
    client.on('event', event => { if (event.kind === 'harness_install' && !event.run_id) this.check(); });
  }

  async check() {
    let pins;
    try { pins = await this.client.request('harness.pins'); } catch (error) { this.say('harness.pins: ' + error.message); return; }
    const tools = pins.tools || [];
    const installing = tools.filter(t => t.state === 'installing' || t.state === 'missing');
    if (installing.length && !this.progress) this.showProgress(installing.map(t => t.name));
    if (!installing.length && this.progress) { this.progress.done(); this.progress = null; }
    for (const t of tools) {
      if (t.state === 'installed') this.alerted.delete(t.tool);
      else if (t.state === 'failed' && !this.alerted.has(t.tool)) { this.alerted.add(t.tool); this.alert(t); }
    }
  }

  showProgress(names) {
    const { window, ProgressLocation } = this.vscode;
    let done;
    const finished = new Promise(resolve => { done = resolve; });
    this.progress = { done };
    window.withProgress({ location: ProgressLocation.Notification, title: `Installing ${list(names)}`, cancellable: false }, () => finished)
      .then(undefined, error => this.say('harness progress: ' + error.message));
  }

  async alert(t) {
    const choice = await this.vscode.window.showErrorMessage(`${t.name} needs installing`, 'Retry');
    if (choice !== 'Retry') return;
    this.alerted.delete(t.tool);
    try { await this.client.request('harness.install', { tool: t.tool }); } catch (error) { this.say('harness.install: ' + error.message); }
    this.check();
  }
}

module.exports = { HarnessAlerts, list };
