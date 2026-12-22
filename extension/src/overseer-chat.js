// Talk to Overseer (AC-107), docked in the panel under the editor area. Since Gate S (AC-181) the
// conversation lives in the daemon: `overseer.session` holds it, `overseer.send` carries the owner's
// words into a turn of Overseer's own run (hidden from every agents list), and a proposal is a
// card the daemon emits; its Yes or No goes back through `overseer.answer`, once. This view only
// shows the run's feed and relays what is typed; it keeps no state of its own.
const vscode = require('vscode');
const { page, localRoots } = require('./webview-html');
const Plain = require('../media/plain-words.js');
const { resolveOverseerAccount, chatDestination, chatRoute } = require('./overseer-account');

class OverseerChat {
  constructor({ context, client, model, outputs, setPinned, log }) {
    Object.assign(this, { context, client, model, outputs, setPinned, log });
    this.session = undefined;
    // The panel hooks: what is typed in Overseer's chat goes to the daemon's session, and a
    // proposal answered in it goes back as that proposal's one answer.
    outputs.onMessage = (runId, message, reply) => this.intercept(runId, message, reply);
    client.on('event', event => this.onEvent(event));
    client.on('connected', () => this.load().catch(() => {}));
  }

  get harness() { return this.model.clientPreferences?.manual?.harness || vscode.workspace.getConfiguration('overseer').get('chat.harness', 'claude'); }
  get destination() {
    return chatDestination(this.model.clientPreferences?.manual, this.account, vscode.workspace.getConfiguration('overseer'));
  }
  get account() {
    const cfg = vscode.workspace.getConfiguration('overseer');
    const manual = this.model.clientPreferences?.manual;
    if (manual === null) return undefined;
    if (manual) return (this.model.accounts || []).find(a => a.id === manual.account);
    return resolveOverseerAccount(this.model.accounts || [], cfg.get('chat.account', ''), this.harness);
  }

  /** The daemon's current session; its task is hidden from the agents list. */
  async load() {
    this.session = await this.client.request('overseer.session');
    if (this.session?.task_id) this.model.hide(this.session.task_id);
    return this.session;
  }

  /** The WebviewView in the panel ("Talk to Overseer"). */
  resolveWebviewView(view) {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: localRoots(this.context.extensionUri) };
    view.onDidDispose(() => { if (this.view === view) this.view = undefined; });
    // Opening Talk to Overseer is a visit: what happened while the owner was away leads (AC-253).
    this.client.request('overseer.visit', { surface: 'vscode' }).catch(() => undefined).then(() => this.load()).catch(() => undefined).then(async () => {
      if (this.session?.run_id && !this.model.run(this.session.run_id)) await this.model.refresh();
      if (this.session?.run_id && this.model.run(this.session.run_id)) await this.outputs.attach(this.session.run_id, view);
      else this.intro(view);
    });
  }

  /** Before the first message: a composer that starts the conversation. */
  intro(view) {
    let destination = this.destination;
    view.webview.html = page(view.webview, this.context.extensionUri, { title: 'Talk to Overseer', css: ['run-panel.css'],
      body: `<main class="talk-intro"><h2>Talk to Overseer</h2><p class="note">Ask what your agents are doing, or tell one of them what to do next. Overseer says what it will do and waits for your yes.</p>
<form id="first"><textarea id="prompt" rows="2" aria-label="Message to Overseer" placeholder="What is everyone doing?"></textarea><button class="btn primary" id="send" type="submit">Send</button></form><p class="note" id="why"></p></main>`,
      script: `const api = acquireVsCodeApi(); document.getElementById('first').addEventListener('submit', e => { e.preventDefault(); const t = document.getElementById('prompt').value.trim(); if (t) { document.getElementById('send').disabled = true; api.postMessage({ type: 'first', text: t }); } });
document.getElementById('prompt').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); document.getElementById('first').requestSubmit(); } });
window.addEventListener('message', e => { if (e.data.type === 'notice') { document.getElementById('why').textContent = e.data.message; document.getElementById('send').disabled = false; } });` });
    view.webview.onDidReceiveMessage(m => {
      if (m?.type === 'first') this.start(String(m.text || ''), destination).catch(error => {
        destination = this.destination;
        view.webview.postMessage({ type: 'notice', message: Plain.failure(error, 'Overseer did not get that. Send it again.') });
      });
    });
  }

  /** The first message: the daemon starts Overseer's run; this view then shows its feed. */
  async start(text, expected = this.destination) {
    if (!text) return;
    await this.model.refresh();
    if (this.model.clientPreferences?.manual === null) throw new Error('Choose an available account before sending to Overseer.');
    await this.client.request('overseer.send', { text, surface: 'vscode', ...chatRoute(this.destination, expected) });
    await this.load();
    await this.model.refresh();
    if (this.view && this.session?.run_id) await this.outputs.attach(this.session.run_id, this.view);
  }

  /** Messages from Overseer's own chat: typed words go through the session, Yes and No through the answer. */
  async intercept(runId, message, reply) {
    const current = runId === this.session?.run_id;
    if (!current && this.model.state?.oversight?.[runId]?.role !== 'overseer') return false;
    if (message?.type === 'followUp' || message?.type === 'steer') {
      const text = String(message.text || '').trim();
      const images = message.options?.images;
      let ok = false;
      try {
        const destination = this.destination;
        const profile = this.model.run?.(runId)?.profile_id;
        if (!current || (profile && profile !== destination.account)) throw new Error('The destination changed. Reopen Overseer before sending again.');
        if (this.model.clientPreferences?.manual === null) throw new Error('Choose an available account before sending to Overseer.');
        const steer = message.type === 'steer' && (message.how || 'steer') === 'steer';
        const result = await this.client.request('overseer.send', { text, surface: 'vscode', ...chatRoute(destination),
          ...(images?.length ? { images } : {}), ...(steer ? { steer: true } : {}) });
        if (result?.refused) throw new Error(result.refused.message || 'Overseer could not accept the message.');
        ok = true;
      } finally {
        if (Number.isSafeInteger(message.sendId)) reply?.({ type: 'sendResult', runId, sendId: message.sendId, ok });
        this.model.scheduleRefresh();
      }
      return true;
    }
    if (!current) return false;
    if (message?.type === 'overseerAnswer') {
      try {
        const r = await this.client.request('overseer.answer', { id: String(message.id || ''), yes: !!message.yes, surface: 'vscode', by: 'owner' });
        this.log('overseer chat: ' + r.result);
      } catch (error) {
        this.view?.webview.postMessage({ type: 'proposalStatus', id: message.id, text: Plain.failure(error) });
        this.log('overseer chat: ' + error.message);
      }
      this.model.scheduleRefresh();
      return true;
    }
    if (message?.type === 'answerQuestion') {
      try { await this.client.request('overseer.answer_question', { run_id: String(message.runId || ''), request_key: String(message.requestKey || ''), text: String(message.text || ''), surface: 'vscode' }); }
      catch (error) { this.log('overseer question: ' + error.message); }
      this.model.scheduleRefresh();
      return true;
    }
    if (message?.type === 'conflictAction') {
      try {
        await this.client.request('conflict.resolve', { id: String(message.id || ''), how: String(message.how || ''), ...(message.keeper ? { keeper: String(message.keeper) } : {}), by: 'owner' });
      } catch (error) {
        this.log('overseer conflict: ' + error.message);
      }
      this.model.scheduleRefresh();
      return true;
    }
    return false;
  }

  /** Actions the daemon carried out that the UI performs: pinning an agent to the grid, and
   *  opening a pull request the owner said yes to (Open PR's own flow: it shows what it will do,
   *  then the daemon pushes and opens it with the owner's Git sign-in and GitHub CLI). */
  onEvent(event) {
    if (event?.kind === 'overseer_action' && event.payload?.action === 'pin' && event.run_id) this.setPinned(event.run_id, true);
    if (event?.kind === 'overseer_action' && event.payload?.action === 'pull_request' && event.run_id) vscode.commands.executeCommand('overseer.openPullRequest', event.run_id).then(undefined, () => {});
  }
}

module.exports = { OverseerChat, FROM: 'From Overseer: ', OPEN: '<overseer-state>', CLOSE: '</overseer-state>' };
