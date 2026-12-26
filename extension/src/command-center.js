// Overseer editor view (AC-55, AC-58, AC-59; Gate K): one webview with the selected agent's chat,
// the new-agent composer or the agent grid, plus the files panel. The agents list is the side bar;
// arrangement.js places this view alone or beside the review. Not tied to the folder open in the
// window. Restored after reloads by a webview serializer.
const vscode = require('vscode');
const SwarmReceipt = require('./swarm-receipt');
const { RunFeed, runMessage } = require('./run-feed');
const { handleRunMessage, changesFetcher, removeAgent } = require('./run-actions');
const { page, localRoots } = require('./webview-html');
const { ACTIVE, accountLabel, accountShort } = require('./views');
const LocalChat = require('./local-chat');
const { resolveOverseerAccount, chatDestination, chatRoute } = require('./overseer-account');
const Plain = require('../media/plain-words.js');
const settingsWrites = require('./settings-writes');
const { PrimaryEditor } = require('./primary-editor');
const { webviewCommand } = require('./webview-commands');
const { center: noticeCenter } = require('./notice-center');

// Messages that change state: refused on the host while the workspace is restricted (AC-333),
// whatever the webview shows. Routes that already check trust themselves (start, the composer's
// Auto settings, run control in run-actions.js) are not repeated here.
const NEEDS_TRUST = new Set([
  'overseerSend', 'overseerQueue', 'overseerAccount', 'overseerModel', 'overseerEffort', 'overseerAnswer', 'answerQuestion', 'goalNeedAnswer', 'conflictAction',
  'overseerStop', 'overseerPermission', 'overseerRetry', 'overseerSignIn', 'overseerLevel', 'overseerChatTools', 'overseerFresh',
  'overseerUndoStart', 'composerSendTo', 'composerDefaults', 'composerAddRepo', 'pin', 'archive', 'removeAgent',
  'cleanupArchived', 'voiceMute', 'voiceToggle', 'voiceTarget', 'voiceCancel', 'voiceAnswer', 'voiceSet', 'voicePreview',
]);
const restricted = () => vscode.workspace?.isTrusted === false;
const primaryHarness = h => ({ 'codex-app': 'codex', 'opencode-serve': 'opencode' })[h] || h;


// A successful RPC can still mean the account refused the turn or that the message is waiting.
function deliveryReceipt(result) {
  if (result?.refused) return { ok: false, delivery: 'refused', message: Plain.plain(result.refused.message, 300) };
  if (result?.moved_to) return { ok: true, delivery: 'moved', message: 'Overseer switched to ' + Plain.plain(result.moved_to, 120) };
  if (result?.queued) {
    const why = result.retrying || result.why;
    const message = why ? 'Queued · ' + Plain.plain(why, 180) : 'Queued for the next turn';
    return { ok: true, delivery: 'queued', message };
  }
  if (result?.steered) return { ok: true, delivery: 'steered', message: 'Added to the current turn' };
  return { ok: true, delivery: result?.handled ? 'handled' : 'started' };
}

class CommandCenter {
  constructor(context, model, handlers) {
    this.context = context; this.model = model; this.handlers = handlers; this.client = handlers.client;
    this.changes = changesFetcher(this.client);
    this.gridOnly = handlers.gridOnly === true;
    this.viewType = this.gridOnly ? 'overseer.grid' : 'overseer.center';
    if (!this.gridOnly) this.primaryEditor = new PrimaryEditor(this);
    this.mode = this.gridOnly ? 'grid' : 'chat';
    this.activity = {}; // root run id -> { text, at }: what each agent is doing now (AC-228)
    model.onDidChange(() => this.push({ changed: true }));
    this.client.on('event', event => {
      this.noteActivity(event);
      if (event.kind === 'task_mode' && event.payload?.mode) {
        this.pendingTaskMode = undefined;
        this.taskMode = String(event.payload.mode);
      }
      if (!this.panel) return;
      // A pinned tool was installed (or could not be): the composer's agents follow.
      if (event.kind === 'harness_install') {
        if (event.payload && (event.payload.installing || event.payload.installed || event.payload.failed)) this.pushComposerData({ changed: true }).catch(error => this.handlers.log?.('home: ' + error.message));
        return;
      }
      // The permission mode is one, saved in the daemon (AC-328): a change made in any composer
      // (or on the phone) shows in every other one at once.
      if (event.kind === 'task_mode' && event.payload?.mode) this.panel.webview.postMessage({ type: 'taskMode', mode: this.taskMode });
      if (['file_activity', 'turn_done', 'status'].includes(event.kind) && this.chatRun && this.chatFeed?.roots.get(this.chatRun)?.has(event.run_id)) this.pushChanges();
      // Home's conversation (AC-182): what the daemon's session gained.
      if (['overseer_message', 'overseer_queue_changed', 'proposal', 'proposal_answered', 'overseer_level', 'overseer_chat_tools', 'overseer_session', 'client_preferences'].includes(event.kind)) this.pushOverseer();
      // A card's rows advance on its agents' turns, and a request's stage on their status (AC-228).
      // A trouble card's offers are made again when the accounts change (`trouble`).
      else if (['turn_started', 'turn_done', 'queued', 'status', 'permission', 'permission_answered', 'task_created', 'pending_request', 'pending_request_changed', 'trouble'].includes(event.kind)) this.pushOverseerSoon();
    });
    // Overseer's reply while it is written (three dots, then the words as they come).
    this.client.on('overseer_partial', partial => this.panel?.webview.postMessage({ type: 'overseerPartial', partial }));
    this.client.on('connected', () => {
      // Overseer's one mode is the daemon's (AC-328): a change made while this window was not
      // connected (on the phone, say) is read again, never the mode heard before.
      this.taskMode = undefined;
      this.readTaskMode();
      this.pushOverseer();
      if (this.composerWaitingPanel && this.composerWaitingPanel === this.panel) {
        const panel = this.panel;
        this.pushComposerData().catch(error => {
          this.handlers.log?.('home: ' + error.message);
          if (this.panel === panel) panel.webview.postMessage({ type: 'notice', scope: 'composer', kind: 'error', message: Plain.failure(error) });
        });
      }
    });
    const trust = vscode.workspace.onDidGrantWorkspaceTrust?.(() => {
      this.pushComposerData({ changed: true }).catch(error => this.handlers.log?.('home: ' + error.message));
    });
    if (trust) context.subscriptions?.push(trust);
  }

  // A restored panel can ask before hello finishes. Defer that read to the
  // connection event; never queue task starts or repeatedly probe model catalogs.
  /** The daemon's one permission mode, read and shown in every composer of this panel. */
  async readTaskMode() {
    if (typeof this.client.request !== 'function') return;
    const pending = this.pendingTaskMode = {};
    let reply;
    try { reply = await this.client.request('permission.task_mode', {}); } catch { /* Ask first until confirmed. */ }
    if (this.pendingTaskMode !== pending) return; // A change or a newer connection won.
    this.pendingTaskMode = undefined;
    // A temporary fallback must not override a later successful composer refresh.
    this.taskMode = ['auto', 'acceptEdits', 'manual'].includes(reply?.mode) ? reply.mode : undefined;
    this.panel?.webview.postMessage({ type: 'taskMode', mode: this.taskMode || 'manual' });
  }

  /** "Follow Overseer's agents" changed (here or in another window): the eye shows it. */
  followOverseerAgents(on) {
    this.panel?.webview.postMessage({ type: 'followOverseerAgents', on: on === true });
  }

  /** `changed`: the daemon's state changed, so a read already under way may be older; read again after it. */
  pushComposerData({ changed = false } = {}) {
    const panel = this.panel;
    if (!panel) { this.composerWaitingPanel = undefined; return Promise.resolve(); }
    if (!this.client.connected) { this.composerWaitingPanel = panel; return Promise.resolve(); }
    const current = this.composerLoading;
    if (current?.panel === panel) {
      if (!changed) return current.promise;
      current.again ||= current.promise.catch(() => {}).then(() => this.pushComposerData());
      return current.again;
    }
    this.composerWaitingPanel = undefined;
    const loading = { panel };
    this.composerLoading = loading;
    loading.promise = Promise.resolve().then(() => this.handlers.launcher.data()).then(data => {
      // The mode saved since the data was read wins: a composer never shows an older one.
      if (this.panel === panel) panel.webview.postMessage({ type: 'composerData', data: { ...data, ...(this.taskMode ? { taskMode: this.taskMode } : {}),
        followOverseerAgents: this.handlers.overseerAgentFollow?.on() === true,
        sendTo: vscode.workspace.getConfiguration('overseer').get('home.sendTo', 'overseer') === 'agent' ? 'agent' : 'overseer' } });
      // The header reads state, while asynchronous catalog discovery feeds composerData.
      if (this.panel === panel && data.accounts?.some(a => a.modelCatalog)) return this.push({ changed: true });
    }).catch(error => {
      if (!this.client.connected && this.panel === panel) { this.composerWaitingPanel = panel; return; }
      throw error;
    }).finally(() => { if (this.composerLoading === loading) this.composerLoading = undefined; });
    return loading.promise;
  }

  get active() { return !!this.panel; }

  /** A Settings edit must affect the existing orchestration chat too, not only its next install.
   * Debounce because choosing an account updates harness and account as one user action. */
  scheduleOverseerRouteChange() {
    clearTimeout(this.overseerRouteTimer);
    this.overseerRouteTimer = setTimeout(() => this.reconcileOverseerRoute().catch(error => this.handlers.log?.('overseer route: ' + error.message)), 150);
  }

  async reconcileOverseerRoute() {
    const cfg = vscode.workspace.getConfiguration('overseer');
    const configured = cfg.get('chat.account', '');
    if (this.model.clientPreferences?.supported && configured) {
      const { efforts } = this.model.clientPreferences.manual || {};
      await this.model.clientPreferences.choose({ account: configured, harness: cfg.get('chat.harness', 'claude'), model: cfg.get('chat.model', ''), ...(efforts ? { efforts } : {}) });
    }
    const session = await this.client.request('overseer.session');
    const account = this.overseerAccount();
    const run = session?.run_id && this.model.run(session.run_id);
    const harness = this.model.clientPreferences?.manual?.harness || vscode.workspace.getConfiguration('overseer').get('chat.harness', 'claude');
    if (!this.model.clientPreferences?.supported && run && (primaryHarness(run.harness) !== harness || (account?.id && run.profile_id !== account.id))) await this.client.request('overseer.fresh', {});
    await this.model.refresh(); await this.push(); await this.pushOverseer();
  }

  /** Opens (or moves) the view into an editor column; the arrangement decides which (Gate K). */
  async open({ column = vscode.ViewColumn.One, preserveFocus = false, reveal = true } = {}) {
    if (this.primaryEditor?.registered) return this.primaryEditor.open({ column, preserveFocus, reveal });
    // VS Code restores a webview tab lazily: until the tab is shown there is no panel yet. Show the
    // restored tab (it then comes back through deserializeWebviewPanel) rather than open a copy.
    if (!this.panel) await this.showRestoredTab();
    if (this.panel) {
      if (reveal && (this.panel.viewColumn !== column || !this.panel.visible || !this.panel.active)) this.panel.reveal(column, preserveFocus);
      return this.panel;
    }
    const panel = vscode.window.createWebviewPanel(this.viewType, this.gridOnly ? 'Agent grid' : 'Overseer', { viewColumn: column, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: localRoots(this.context.extensionUri) });
    this.attach(panel);
    return panel;
  }

  hydratePrimary() { return this.primaryEditor?.registered ? this.primaryEditor.hydrate() : Promise.resolve(); }

  isPrimaryTab(tab) { return this.primaryEditor?.registered ? this.primaryEditor.isPrimaryTab(tab) : !!tab?.input?.viewType?.endsWith(this.viewType); }

  reveal(column, preserveFocus = false) {
    if (this.primaryEditor?.owns(this.panel)) return this.primaryEditor.open({ column, preserveFocus });
    return this.panel?.reveal(column, preserveFocus);
  }

  rememberPrimaryIntent(value, { restored = false } = {}) {
    if (!restored) this.primaryIntentRevision = (this.primaryIntentRevision || 0) + 1;
    this.primaryChatIntent = value;
    if (!this.gridOnly) this.context?.workspaceState?.update('overseer.primaryChatIntent', value);
  }

  attach(panel) {
    this.panel = panel;
    this.primaryEditor?.attached(panel);
    panel.title = this.gridOnly ? 'Agent grid' : 'Overseer';
    this.identityReady = false;
    panel.webview.options = { enableScripts: true, localResourceRoots: [...localRoots(this.context.extensionUri), ...(this.gridOnly ? [vscode.Uri.joinPath(this.context.extensionUri, 'branch-diff', 'dist')] : [])] };
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'overseer-logo.png');
    // The mark's layers for Voice Mode's stage (AC-227: the voice view is this view).
    const layer = name => panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'media', 'voice', name)).toString();
    const layers = JSON.stringify({ core: layer('overseer-logo-core.png'), swooshes: layer('overseer-logo-swooshes.png'), star: layer('overseer-logo-star.png'), flat: layer('overseer-logo-flat.png') }).replace(/'/g, '&#39;');
    panel.webview.html = page(panel.webview, this.context.extensionUri, { title: this.gridOnly ? 'Agent grid' : 'Overseer', agentFrames: this.gridOnly, chat: true, css: ['dashboard.css', 'voice.css'], js: ['composer.js', 'voice-mark.js', 'voice.js', 'rollup.js', 'home.js', 'agent-grid-state.js', 'agent-grid.js', 'dashboard.js'], bodyAttrs: `data-standalone-owner='${require('./standalone').standalonePresentationOwner(this.context)}' data-layers='${layers}' data-grid-only='${this.gridOnly ? '1' : ''}'` });
    const post = m => panel.webview.postMessage(m);
    this.chatFeed = new RunFeed(this.client, this.model, m => post({ ...m, channel: 'chat' }), { thread: true });
    this.gridFeed = new RunFeed(this.client, this.model, m => post({ ...m, channel: 'grid' }), { thread: true });
    // Notices that bubble into Overseer's chat (notice-center.js): the same cards, in home.
    const bubbled = list => post({ type: 'notices', notices: list });
    const answerer = (runId, message) => handleRunMessage(this.handlers, runId, message, post);
    if (!this.gridOnly) noticeCenter.answerer = answerer;
    noticeCenter.on('bubbled', bubbled);
    const line = () => this.showLine();
    noticeCenter.on('line', line);
    // Remembered for the next start (AC-80): was the Overseer editor open when VS Code closed?
    if (!this.gridOnly) this.context.workspaceState.update('overseer.editorOpen', true);
    panel.onDidDispose(() => {
      this.chatFeed.dispose(); this.gridFeed.dispose(); noticeCenter.off('bubbled', bubbled); noticeCenter.off('line', line); if (noticeCenter.answerer === answerer) noticeCenter.answerer = undefined; if (this.gridOnly) this.handlers.surfaces?.hide();
      // Closing the window also disposes panels; only a user's close (window still running) counts.
      setTimeout(() => { if (!this.gridOnly && !this.shuttingDown && !this.panel) this.context.workspaceState.update('overseer.editorOpen', false); }, 1500);
      if (this.panel === panel) { this.panel = undefined; this.chatRun = undefined; }
      if (!this.gridOnly) vscode.commands.executeCommand('setContext', 'overseer.dashboardOpen', false);
    });
    if (this.gridOnly) panel.onDidChangeViewState(e => {
      const visible = e.webviewPanel.visible;
      if (!visible) { this.gridFeed.set([]).catch(error => this.handlers.log?.(error.message)); this.handlers.surfaces?.hide(); }
      panel.webview.postMessage({ type: 'gridVisibility', visible });
    });
    if (!this.gridOnly) panel.onDidChangeViewState(e => { vscode.commands.executeCommand('setContext', 'overseer.dashboardFocus', e.webviewPanel.active); this.showLine(); });
    if (!this.gridOnly) vscode.commands.executeCommand('setContext', 'overseer.dashboardOpen', true);
    panel.webview.onDidReceiveMessage(message => this.receive(message).catch(error => {
      if (message?.type === 'overseerSend') post({ type: 'overseerNotice', kind: 'overseerDelivery', sendId: message.sendId, ok: false, message: Plain.failure(error) });
      else if (['start', 'composerData', 'composerAutoRouting', 'composerAutoAccount'].includes(message?.type)) post({ type: 'notice', scope: 'composer', message: Plain.failure(error), ...(message.type === 'start' ? { kind: 'startFailed', sendId: message.sendId } : {}), ...(message.type === 'composerAutoAccount' ? { id: message.id } : {}) });
      else post({ type: 'notice', message: Plain.failure(error) });
    }));
  }

  async receive(m) {
    if (m?.type === 'primaryInitializing') { this.primaryEditor?.beginDocument(); return; }
    if (m?.type === 'ready') { this.primaryEditor?.acceptReady(m); this.identityReady = true; this.onNativeIdentityReady?.(); }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'agentDrop') return this.handlers.agentDrop?.(m.key);
    if (m.type === 'ownerInput') { this.handlers.ownerInput?.(m.at); return; }
    const post = x => this.panel?.webview.postMessage(x);
    if (NEEDS_TRUST.has(m.type) && restricted()) {
      if (m.type === 'overseerSend') post({ type: 'overseerNotice', kind: 'overseerDelivery', sendId: m.sendId, ok: false, message: 'Trust this workspace to send messages.' });
      if (m.type === 'overseerQueue' && m.editId) post({ type: 'queueEditResult', editId: m.editId, ok: false, message: 'Trust this workspace to edit queued messages.' });
      throw new Error('Trust this workspace to control Overseer and its agents.');
    }
    if (this.gridOnly) {
      // Moving a native webview to another window creates a fresh document on the same panel.
      // Its old embedded frames are gone even though the host panel identity has not changed.
      if (m.type === 'ready') { this.handlers.surfaces?.hide(); await this.push(); this.pushVoice(); post({ type: 'mode', mode: 'grid' }); return; }
      if (m.type === 'mode') { this.mode = 'grid'; return; }
      if (['select', 'track'].includes(m.type)) { if (typeof m.runId === 'string' && m.runId) await this.handlers.openAgent?.(m.runId); return; }
      if (m.type === 'focusComposer') { await this.handlers.openComposer?.(); return; }
      if (m.type === 'gridEmpty') return;
      if (m.type === 'agentSurfaces') { await this.handlers.surfaces?.show(this.panel, m.runIds, m.states, m.mounts); return; }
      if (m.type === 'agentSurfaceRetry') { await this.handlers.surfaces?.retry(m); return; }
      if (m.type === 'agentSurfaceAction') { await this.handlers.surfaces?.receive(m); return; }
    }
    // A trouble card's "Turn on" in Overseer chat (an agent's own chat names its run): the Accounts view's switch.
    if (m.type === 'accountEnabled' && !m.runId) {
      if (restricted()) throw new Error('Trust this workspace to change accounts.');
      await this.client.request(m.kind === 'group' ? 'account_group.set_enabled' : 'account.set_enabled', { id: String(m.id || ''), enabled: m.enabled === true });
      await this.model.refresh(); await this.pushOverseer(); return;
    }
    switch (m.type) {
      // Opening home is a visit: what happened while the owner was away leads (AC-253).
      case 'ready': this.showLine(); if (this.pendingTarget) post({ type: 'composerTarget', target: this.pendingTarget }); if (this.pendingRepo) { post({ type: 'notice', scope: 'composer', kind: 'repo', repo: this.pendingRepo }); this.pendingRepo = undefined; } await this.push(); await this.pushComposerData(); await this.client.request('overseer.visit', { surface: 'vscode' }).catch(() => undefined); await this.pushOverseer(); this.pushVoice(); this.voiceSource?.refresh(); this.pushActivity(); if (this.inDashboard) post({ type: 'dashboard', on: true }); if (this.aside) post({ type: 'aside', on: true }); if (this.head) post({ type: 'headAgent', agent: this.head }); return;
      // The same current state as ready, without recording a visit: a renderer (or the release
      // audit's presentation capture) asks again without changing what home shows.
      case 'windowWidth': this.handlers.windowWidth?.(m.width); return;
      case 'resync': await this.push(); await this.pushComposerData(); await this.pushOverseer(); this.pushVoice(); this.pushActivity(); if (this.inDashboard) post({ type: 'dashboard', on: true }); if (this.aside) post({ type: 'aside', on: true }); if (this.head) post({ type: 'headAgent', agent: this.head }); return;
      // Voice Mode's controls in the view (AC-227).
      case 'voiceMute': await vscode.commands.executeCommand('overseer.voice.mute'); return;
      case 'voiceToggle': await vscode.commands.executeCommand('overseer.voice.toggle'); return;
      case 'voiceTarget': await vscode.commands.executeCommand('overseer.voice.talkTo'); return;
      case 'voiceCancel': await this.client.request('voice.cancel', { id: String(m.id || '') }); return;
      case 'voiceAnswer': await this.voiceSource?.answer(!!m.yes); return;
      // Voice settings in the view (AC-218, AC-222, AC-223): only these three, each checked by the daemon.
      case 'voiceSettings': {
        const list = await this.client.request('voice.voices').catch(error => ({ error: Plain.failure(error, 'Try again in a moment.') }));
        this.postVoice({ type: 'voices', list: list && !list.error ? list : null });
        if (list && list.error) this.postVoice({ type: 'voiceNote', text: `The voices could not be listed: ${list.error}` });
        return;
      }
      case 'voiceSet': {
        const want = m.settings && typeof m.settings === 'object' ? m.settings : {};
        const settings = {};
        if (typeof want.voice === 'string') settings.voice = want.voice;
        if (typeof want.filter_noise === 'boolean') settings.filter_noise = want.filter_noise;
        if (typeof want.lower_others === 'boolean') settings.lower_others = want.lower_others;
        if (!Object.keys(settings).length) return;
        try { await this.client.request('voice.set', settings); }
        catch (error) { this.postVoice({ type: 'voiceNote', text: Plain.failure(error, 'That voice setting was not saved. Try again.') }); }
        await this.voiceSource?.refresh();
        return;
      }
      case 'voicePreview': {
        try {
          const r = await this.client.request('voice.preview', typeof m.voice === 'string' && m.voice ? { voice: m.voice } : {});
          this.postVoice({ type: 'voiceNote', text: r.voice ? `Playing a line in ${r.voice}.` : 'Playing a line in the Mac\'s default voice.' });
        } catch (error) { this.postVoice({ type: 'voiceNote', text: Plain.failure(error, 'The line could not be played. Try again.') }); }
        return;
      }
      // A card, a stage or a Needs-you item opens its agent or its work (AC-226, AC-227).
      case 'swarmReview': {
        const { id, commit } = m;
        const target = this.panel;
        const reply = result => {
          if (target === this.panel) post({ type: 'swarmReview', id, commit, ...result });
        };
        if (restricted()) return reply({ error: 'Trust the workspace to review changes.' });
        try {
          const result = await require('./swarm-review').review(this.client, id, commit);
          if (!restricted()) return reply(result);
        } catch {
          // Never forward raw Git errors or local paths to the conversation.
        }
        return reply({ error: 'Could not read the checked changes. Check the Swarm status and project folder.' });
      }
      case 'openAgent': if (typeof m.runId === 'string' && m.runId) await this.handlers.openAgent?.(m.runId, { work: !!m.work, from: m.from }); return;
      // A bubbled notice's answer (Allow once, an option): the agent's own card's path (notice-center.js answer).
      case 'noticeAction': {
        try { await noticeCenter.answer(String(m.noticeId || ''), String(m.action || '')); }
        catch (error) { post({ type: 'noticeStatus', noticeId: m.noticeId, message: Plain.failure(error) }); this.handlers.log?.('notice: ' + error.message); }
        return;
      }
      // AC-257: the conversation's way back to the agent shown beside it.
      case 'backToAgent': await this.handlers.backToAgent?.(typeof m.runId === 'string' ? m.runId : undefined); return;
      case 'aside': this.aside = !!m.on; if (!m.on) post({ type: 'aside', on: false }); return;
      case 'asideShown': this.aside = !!m.on; return;
      // Home (AC-182): the one conversation with Overseer, from the daemon.
      case 'overseerQueue': {
        const { sessionId, id, original, action, text, editId } = m;
        try {
          await this.client.request('overseer.queue_change', { session_id: sessionId, message_id: id, original, action, text });
          if (editId) post({ type: 'queueEditResult', editId, ok: true });
        } catch (error) {
          const message = Plain.failure(error);
          if (editId) post({ type: 'queueEditResult', editId, ok: false, message });
          else post({ type: 'overseerNotice', kind: 'error', message });
        }
        await this.pushOverseer();
        return;
      }
      case 'overseerSend': {
        const text = String(m.text || '').trim(); if (!text && !m.images?.length) return;
        try {
          if (this.overseerChoiceSaving) await this.overseerChoiceSaving;
          const cfg = vscode.workspace.getConfiguration('overseer');
          const account = this.overseerAccount();
          const manual = this.model.clientPreferences?.manual;
          if (m.reviewed) {
            const id = this.model.state.overseer?.run_id;
            const model = this.overseerModel(account, id && this.model.run(id)).id;
            if (!account || m.reviewed.account !== account.id || m.reviewed.model !== model) {
              throw new Error('The destination changed. Review the document again before sending.');
            }
          }
          if (manual === null || (manual && !account)) throw new Error('Choose an available account before sending to Overseer.');
          const route = chatRoute(chatDestination(manual, account, cfg), m.expectedRoute);
          if (manual === undefined && account) await this.model.clientPreferences?.choose(route.expected_route);
          // Enter while Overseer answers goes into that answer (steer); Ctrl+Enter waits for its end.
          const result = await this.client.request('overseer.send', { text, ...(m.images?.length ? { images: m.images } : {}), surface: 'vscode', ...route, ...(m.how === 'queue' ? {} : { steer: true }) });
          if (m.sendId) post({ type: 'overseerNotice', kind: 'overseerDelivery', sendId: m.sendId, ...deliveryReceipt(result) });
        } catch (error) {
          post({ type: 'overseerNotice', kind: 'overseerDelivery', sendId: m.sendId, ok: false, message: Plain.plain(error.message, 300) });
        }
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      // The groups checked under Overseer's composer (AC-321), kept by the daemon.
      case 'overseerUseGroups': {
        await this.client.request('account_group.overseer_use.set', { groups: (m.groups || []).map(String), ...(Array.isArray(m.accounts) ? { accounts: m.accounts.map(String) } : {}) });
        await this.model.refresh(); return;
      }
      case 'overseerAccount':
      case 'overseerModel':
      case 'overseerEffort': {
        // Keep consecutive choices in click order, including a Send immediately after a pick.
        const saving = Promise.resolve(this.overseerChoiceSaving).then(() => this.saveOverseerChoice(m));
        this.overseerChoiceSaving = saving;
        try { await saving; }
        catch (error) { post({ type: 'overseerNotice', kind: 'overseerChoiceFailed', message: Plain.plain(error.message, 300) }); }
        finally { if (this.overseerChoiceSaving === saving) this.overseerChoiceSaving = undefined; }
        await this.model.refresh(); await this.push(); await this.pushOverseer(); return;
      }
      case 'overseerAnswer': {
        try { await this.client.request('overseer.answer', { id: String(m.id || ''), yes: !!m.yes, surface: 'vscode', by: 'owner' }); }
        catch (error) { post({ type: 'overseerNotice', id: m.id, message: Plain.plain(error.message, 300) }); }
        await this.pushOverseer(); return;
      }
      // An option on an agent's relayed question: the owner's answer, through the harness's own answer path.
      case 'answerQuestion': {
        try { await this.client.request('overseer.answer_question', { run_id: String(m.runId || ''), request_key: String(m.requestKey || ''), text: String(m.text || ''), surface: 'vscode' }); }
        catch (error) { post({ type: 'overseerNotice', message: Plain.plain(error.message, 300) }); }
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      case 'goalNeedAnswer': {
        const runId = String(m.runId || '');
        const partId = String(m.partId || '');
        const revision = Number(m.revision);
        if (!runId || !partId || !Number.isSafeInteger(revision) || revision < 1) throw new Error('That dependency need is no longer valid.');
        await this.client.request('goal.need.answer', { run_id: runId, revision, part_id: partId, answer: 'resume' });
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      case 'conflictAction': {
        await this.client.request('conflict.resolve', { id: String(m.id || ''), how: String(m.how || ''), ...(m.keeper ? { keeper: String(m.keeper) } : {}), by: 'owner' });
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      // Stop in place of Send while Overseer answers: interrupts Overseer's own turn.
      case 'overseerStop': {
        const session = await this.client.request('overseer.session', {});
        try { if (session?.run_id) await this.client.request('run.interrupt', { run_id: session.run_id }); }
        catch (error) { post({ type: 'overseerNotice', message: Plain.plain(error.message, 300) }); }
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      // What Overseer's own run asks (its permission card): the agents' own answer path.
      case 'overseerPermission': {
        const runId = String(m.runId || '');
        try {
          if (typeof m.requestKey === 'string' && m.requestKey) {
            const revision = Number(m.revision);
            if (!Number.isSafeInteger(revision) || revision < 1) throw new Error('That request changed. Look at it again.');
            await this.client.request('run.request.answer', { run_id: runId, request_key: m.requestKey, revision, answer: { kind: 'choice', choice_key: String(m.choiceKey || '') } });
          } else {
            await this.client.request('run.permission', { run_id: runId, request_id: String(m.requestId || ''), allow: !!m.allow || !!m.always, ...(m.always ? { always: true } : {}) });
          }
        } catch (error) { post({ type: 'overseerNotice', message: Plain.plain(error.message, 300) }); }
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      // Retry on a request Overseer could not answer: the daemon sends the same words once. When
      // Overseer isn't responding, its stalled turn is stopped first, then the words go again.
      case 'overseerRetry': {
        try {
          if (m.stalled) {
            const session = await this.client.request('overseer.session', {});
            if (session?.run_id) {
              try { await this.client.request('run.interrupt', { run_id: session.run_id }); } catch { /* already stopped */ }
              for (let i = 0; i < 40; i++) {
                const now = await this.client.request('overseer.session', {});
                if (!['queued', 'starting', 'running', 'waiting_for_user'].includes(now?.run_status)) break;
                await new Promise(r => setTimeout(r, 250));
              }
            }
          }
          await this.client.request('overseer.retry', { message_id: String(m.id || ''), ...(m.stalled ? { after_stop: true } : {}) });
        }
        catch (error) { post({ type: 'overseerNotice', message: Plain.plain(error.message, 300) }); }
        await this.model.refresh(); await this.pushOverseer(); return;
      }
      // Overseer's account needs a new sign-in: the same sign-in an agent's card opens.
      case 'overseerSignIn': {
        // The account a notice names (Overseer's chat could not be served on it), else Overseer's own.
        const named = typeof m.profileId === 'string' && m.profileId ? this.model.profile(m.profileId) : undefined;
        const session = named ? undefined : await this.client.request('overseer.session', {});
        const run = session?.run_id && this.model.run(session.run_id);
        const profile = named || (run?.profile_id && this.model.profile(run.profile_id)) || (this.overseerAccount()?.id && this.model.profile(this.overseerAccount().id));
        if (!profile) { await vscode.commands.executeCommand('overseer.accounts.focus').then(undefined, () => {}); return; }
        await vscode.commands.executeCommand('overseer.signIn', { profile });
        return;
      }
      case 'overseerLevel': await this.client.request('overseer.level', { level: String(m.level || '') }); await this.pushOverseer(); return;
      case 'overseerChatTools': await this.client.request('overseer.chat_tools', { mode: String(m.mode || '') }); await this.pushOverseer(); return;
      case 'overseerFresh': await this.client.request('overseer.fresh', {}); await this.pushOverseer(); return;
      case 'overseerUndoStart': {
        // Meant for Overseer: stop the agent just started, remove its untouched worktree, and put the words back for Overseer.
        const runId = String(m.runId || ''); const run = this.model.run(runId);
        if (run) {
          try { if (ACTIVE.has(run.status)) await this.client.request('run.interrupt', { run_id: runId }); } catch { /* already done */ }
          for (let i = 0; i < 40 && ACTIVE.has(this.model.run(runId)?.status); i++) { await new Promise(r => setTimeout(r, 250)); await this.model.refresh(); }
          try {
            const changes = await this.client.request('workspace.changes', { workspace_id: run.workspace_id });
            if (!changes.files) { await this.client.request('task.archive', { task_id: run.task_id, archived: true }); await this.client.request('workspace.cleanup', { workspace_id: run.workspace_id, discard_dirty: false }); }
          } catch (error) { post({ type: 'overseerNotice', message: `The agent was stopped; its worktree stays: ${Plain.plain(error.message, 300)}` }); }
          await this.model.refresh();
        }
        post({ type: 'askOverseer', text: String(m.text || '') });
        return;
      }
      case 'measured': { const done = this.measuring?.get(m.id); if (done) { this.measuring.delete(m.id); done({ w: Number(m.w), h: Number(m.h) }); } return; }
      case 'select': if (typeof m.runId === 'string') await this.handlers.select(m.runId); return;
      case 'mode': { if (this.primaryEditor?.staleRestore()) return; const was = this.mode; this.mode = m.mode; if (m.mode === 'composer') this.rememberPrimaryIntent(false, { restored: this.primaryEditor?.initialRestore() === true }); if (was !== m.mode) await this.handlers.onMode?.(m.mode, was); return; }
      case 'focusComposer': post({ type: 'mode', mode: 'composer' }); return;
      case 'gridEmpty': if (this.mode === 'grid') await this.handlers.gridEmpty?.(); return;
      case 'track': if (typeof m.runId === 'string') await this.handlers.track?.(m.runId); return;
      case 'untrack': await this.handlers.untrack?.(); return;
      case 'gridSubscribe': {
        const ids = this.gridOnly && this.panel?.visible === false ? [] : (m.runIds || []).filter(id => this.model.run(id));
        // Metadata first: the tile needs its root run id before history arrives.
        for (const id of ids) { const msg = runMessage(this.model, id, this.handlers.steering); if (msg) post({ type: 'run', channel: 'grid', ...msg }); }
        await this.gridFeed.set(ids, { limit: 400 });
        return;
      }
      // Home talks to Overseer first (AC-236); "Start directly" is remembered for the owner.
      case 'composerData': await this.pushComposerData(); return;
      case 'composerAutoRouting': {
        await this.handlers.launcher.setAutoRouting(m.enabled);
        post({ type: 'notice', scope: 'composer', kind: 'autoRouting', enabled: m.enabled });
        post({ type: 'composerData', data: { ...await this.handlers.launcher.data(), ...(this.taskMode ? { taskMode: this.taskMode } : {}), followOverseerAgents: this.handlers.overseerAgentFollow?.on() === true, sendTo: vscode.workspace.getConfiguration('overseer').get('home.sendTo', 'overseer') === 'agent' ? 'agent' : 'overseer' } }); return;
      }
      case 'composerAutoAccount': {
        await this.handlers.launcher.setAutoAccount(m.id, m.allowed); return;
      }
      case 'composerTargetSeen': this.pendingTarget = undefined; return;
      case 'askOverseerSeen': this.askOverseerSeen?.(); return;
      case 'composerSendTo': await settingsWrites.serial(() => vscode.workspace.getConfiguration('overseer').update('home.sendTo', m.target === 'agent' ? 'agent' : 'overseer', vscode.ConfigurationTarget.Global)); return;
      case 'composerDefaults': await this.handlers.launcher.saveDefaults(m.defaults || {}); return;
      case 'composerBrowse': { const repo = await this.handlers.launcher.browse(); if (repo) post({ type: 'notice', scope: 'composer', kind: 'repo', repo }); return; }
      // The repository chip's own picker (AC-260): a typed path, and its Tab completions; no dialog.
      case 'composerAddRepo': {
        try { post({ type: 'notice', scope: 'composer', kind: 'repo', repo: await this.handlers.launcher.addRepo(m.path) }); }
        catch (error) { post({ type: 'notice', scope: 'composer', kind: 'repoError', path: m.path, message: Plain.failure(error, 'That folder could not be added.') }); }
        return;
      }
      case 'composerPathHints': post({ type: 'notice', scope: 'composer', kind: 'pathHints', input: m.input, hints: await this.handlers.launcher.pathHints(m.input) }); return;
      // The permission mode tasks start in (AC-328), the select in Overseer's chat.
      case 'taskMode': if (vscode.workspace.isTrusted) await this.handlers.launcher.client.request('permission.task_mode', { mode: String(m.mode || '') }); return;
      case 'followOverseerAgents': await this.handlers.overseerAgentFollow?.set(m.on === true); return;
      case 'composerBranches': post({ type: 'notice', scope: 'composer', kind: 'branches', branches: await this.handlers.launcher.branches(m.repo) }); return;
      case 'composerModel': {
        const model = await vscode.window.showInputBox({ title: 'Model', prompt: 'Any model name this harness accepts. Leave empty for the default.', value: m.current || '' });
        if (model !== undefined) post({ type: 'notice', scope: 'composer', kind: 'model', model: model.trim() });
        return;
      }
      case 'start': {
        const runId = await this.handlers.launcher.start(m.form || {});
        if (!runId) { post({ type: 'notice', scope: 'composer', kind: 'startFailed', sendId: m.sendId, message: 'Not started.' }); return; }
        post({ type: 'notice', scope: 'composer', kind: 'started', sendId: m.sendId, runId });
        // The owner started it: its own Agent view opens, and Overseer chat stays Overseer's.
        await this.handlers.select(runId, { follow: vscode.workspace.getConfiguration('overseer').get('followNewRuns', true) });
        return;
      }
      case 'extractDocument': await handleRunMessage(this.handlers, this.chatRun, m, post); return;
      case 'mentionFiles': await handleRunMessage(this.handlers, this.chatRun, { ...m, scope: m.scope || 'composer' }, x => post(x)); return;
      // G3: the New Agent composer's "/" menu, for the chosen account in the chosen repository.
      case 'slashCommands': {
        if (m.scope !== 'composer') { const runId = typeof m.runId === 'string' ? m.runId : this.chatRun; if (runId) await handleRunMessage(this.handlers, runId, m, x => post(x)); return; }
        const repo = typeof m.repo === 'string' && require('path').isAbsolute(m.repo) ? m.repo : undefined;
        const found = repo && m.harness === 'claude' && this.model.harnessCommands ? await this.model.harnessCommands({ profileId: String(m.profile_id || 'system-claude'), harness: 'claude', cwd: repo }).catch(() => undefined) : undefined;
        post({ type: 'slashCommands', scope: 'composer', seq: m.seq, commands: found?.commands || [], unavailable: !found || !!found.unavailable });
        return;
      }
      case 'pin': await this.handlers.setPinned(m.runId, !!m.on); await this.push(); return;
      case 'archive': await this.client.request('task.archive', { task_id: String(m.taskId), archived: m.archived !== false }); await this.model.refresh(); return;
      case 'removeAgent': await removeAgent(this.model, String(m.runId || '')); return;
      case 'search': post({ type: 'searchHits', q: m.q, taskIds: await this.handlers.search(String(m.q || '')) }); return;
      // Only named actions with checked arguments (AC-333), never an arbitrary command id.
      case 'command': { const { command, args } = webviewCommand(m, { trusted: !restricted() }); await vscode.commands.executeCommand(command, ...args); return; }
      case 'openExternal': { const url = String(m.url || ''); if (/^https?:\/\//i.test(url)) await vscode.env.openExternal(vscode.Uri.parse(url)); return; }
      case 'cleanupArchived': await vscode.commands.executeCommand('overseer.cleanupArchived'); return;
      // A drawn view's Edit opens its JSON in the view editor.
      case 'genuiEdit': await vscode.commands.executeCommand('overseer.genuiEditor', String(m.json || '')); return;
      default: {
        const runId = typeof m.runId === 'string' ? m.runId : this.chatRun;
        if (!runId) return;
        await handleRunMessage(this.handlers, runId, m, x => post(x));
      }
    }
  }

  /** Voice Mode (Gate R): home's voice strip and the voice mark on the grid's tiles. */
  pushVoice() {
    if (!this.panel || !this.voiceSource) return;
    this.panel.webview.postMessage({ type: 'voice', voice: this.voiceSource.summary(), targets: [...this.voiceSource.targeted] });
  }

  /** Voice Mode's stage in the view (the mark, the words, the spoken requests' states). */
  postVoice(m) { this.panel?.webview.postMessage({ type: 'voiceView', m }); }

  /** The agent whose head is shown (AC-257): the conversation offers one click back to it. */
  headAgent(agent) { this.head = agent || undefined; this.panel?.webview.postMessage({ type: 'headAgent', agent: this.head }); }

  /** Beside the agent a request started (AC-226): its chat on the left, the view slid right. */
  setAside(on, runId) { this.aside = !!on; this.panel?.webview.postMessage({ type: 'aside', on: !!on, runId }); }

  /** What an agent is doing now: its last tool, file or words (AC-228's live activity). */
  noteActivity(event) {
    if (!event || !event.run_id || !['tool', 'file_activity', 'output'].includes(event.kind)) return;
    const p = event.payload || {};
    let text = '';
    if (event.kind === 'tool') {
      // A tool's summary may be its raw input: say what it touches in plain words (AC-228).
      let what = p.summary || '';
      if (/^\s*\{/.test(what)) { try { const x = JSON.parse(what); what = x.command || x.file_path || x.path || x.pattern || x.description || x.query || ''; } catch { const m = /"(?:file_path|path|command)"\s*:\s*"([^"]*)/.exec(what); what = m ? m[1] : ''; } }
      if (/^\//.test(what) || /\/[^\s]+$/.test(what)) what = String(what).split('/').pop();
      text = [p.name, what].filter(Boolean).join(': ');
    }
    else if (event.kind === 'file_activity') text = `Editing ${(p.paths || []).map(x => String(x).split('/').pop()).slice(0, 2).join(', ')}`;
    else if (p.role === 'assistant' && p.text) text = String(p.text).split('\n').find(l => l.trim()) || '';
    if (!text) return;
    const run = this.model.run(event.run_id);
    const root = (run && this.model.rootRun(run)?.id) || event.run_id;
    if (this.gridOnly && root !== event.run_id) this.activity[event.run_id] = { at: event.ts || Date.now() };
    this.activity[root] = { text: text.length > 70 ? text.slice(0, 69).trimEnd() + '…' : text, at: event.ts || Date.now() };
    clearTimeout(this.activityTimer);
    this.activityTimer = setTimeout(() => { this.pushActivity(); if (this.gridOnly) this.push(); }, this.gridOnly ? 120 : 400);
  }
  pushActivity() { this.panel?.webview.postMessage({ type: 'activity', runs: this.activity }); }

  pushOverseerSoon() { clearTimeout(this.overseerTimer); this.overseerTimer = setTimeout(() => this.pushOverseer(), 250); }

  /** Home's conversation: the daemon's session, whole (its messages are few and their ids stable). */
  async pushOverseer() {
    if (!this.panel || !this.client.connected) return;
    if (this.pushingOverseer) { this.pushOverseerAgain = true; return; }
    this.pushingOverseer = true;
    try {
      const session = await this.client.request('overseer.session', {});
      this.panel?.webview.postMessage({ type: 'overseer', session });
      noticeCenter.setSession(session);
      if (!this.gridOnly) this.panel?.webview.postMessage({ type: 'notices', notices: noticeCenter.bubbled() });
    } catch (error) { this.handlers.log?.('home: ' + error.message); }
    this.pushingOverseer = false;
    if (this.pushOverseerAgain) { this.pushOverseerAgain = false; await this.pushOverseer(); }
  }

  /** Shows a run's chat in the dashboard: its metadata, history and live events. */
  async showChat(runId) {
    if (!this.panel || !this.model.run(runId)) return;
    this.chatRun = runId;
    const msg = runMessage(this.model, runId, this.handlers.steering);
    this.panel.webview.postMessage({ type: 'run', channel: 'chat', ...msg });
    await this.chatFeed.set([runId]);
    this.pushChanges(true);
  }

  /** The window's line (notice-center.js `say`), under home's composer while home is on screen. */
  showLine() {
    if (this.gridOnly || !this.panel?.visible) return;
    const line = noticeCenter.takeLine();
    if (line) this.panel.webview.postMessage({ type: 'notice', scope: 'composer', kind: 'line', message: line.text, error: line.error });
  }

  /** A line under the dashboard chat, when it shows that agent (AC-243's merge results). */
  notice(runId, text) { if (this.chatRun === runId) this.panel?.webview.postMessage({ type: 'notice', message: text, info: true }); }

  async pushChanges(force) {
    const run = this.chatRun && this.model.run(this.chatRun);
    if (!run || run.parent_run_id) return;
    const changes = await this.changes(run.workspace_id, { force });
    if (changes) this.panel?.webview.postMessage({ type: 'changes', runId: run.id, changes });
  }

  /** `changed`: after a model change, each message goes only when it differs from the last one sent. */
  async push({ changed = false } = {}) {
    if (!this.panel) return;
    // Ordinary sidebar lists hide Swarm members; the grid watches those actual agents too.
    const source = this.gridOnly && this.model.all ? { ...this.model.all,
      tasks: this.model.all.tasks.filter(task => !this.model.hidden?.has(task.id)),
      runs: this.model.all.runs.filter(run => !this.model.hidden?.has(run.task_id)) } : this.model.state;
    const { tasks, runs, workspaces, profiles } = source;
    // Overseer's own run is in no list; its account is named in home's head (AC-235).
    const ovRun = this.model.state.overseer?.run_id && this.model.run(this.model.state.overseer.run_id);
    const ovProfile = ovRun?.profile_id && this.model.profile(ovRun.profile_id);
    const choices = this.overseerAccounts();
    const selected = this.overseerAccount(choices);
    const shown = this.model.clientPreferences?.manual !== undefined ? selected : ovProfile ? { ...ovProfile, label: accountLabel(ovProfile), short: accountShort(ovProfile) } : selected;
    const overseerAccount = shown ? { id: shown.id, harness: shown.harness, harnesses: shown.harnesses, label: shown.label || accountLabel(shown), short: shown.short || accountShort(shown), signedIn: shown.signedIn !== false } : undefined;
    const overseerModel = this.overseerModel(shown, ovRun, choices);
    const overseerEffort = this.overseerEffort(ovRun);
    const state = { loaded: this.model.loaded !== false, tasks, runs: this.gridOnly ? runs.map(run => ({ ...run, last_activity_ms: Math.max(Number(run.updated_ms || run.ended_ms || run.created_ms || 0), Number(this.activity[run.id]?.at || 0)) })) : runs, workspaces, profiles, overseerAccount, overseerModel, overseerEffort, overseerSelectedAccount: selected?.id, overseerAccounts: choices, accountGroups: this.model.state.account_groups || [], oversight: this.model.state.oversight || {}, overseer: this.model.state.overseer || {}, landings: this.model.state.landings || {}, accounts: choices, attention: this.handlers.attention(), rollup: this.handlers.rollup?.(), pinned: this.handlers.pinned(), sharedManual: this.model.clientPreferences?.agentManual,
      // Show what reached the combined worktree independently of the director's prose.
      swarms: (this.model.swarms || []).map(s => s.unavailable ? { id: s.id, status: 'unavailable' }
        : { id: s.id, status: s.status, director: s.director?.overseer_run_id, summary: SwarmReceipt.summary(s),
          integrated: s.completion?.valid ? s.completion.integrated : undefined,
          reviewCommit: s.completion?.valid ? s.completion.review?.commit : undefined }),
      overseerDestination: chatDestination(this.model.clientPreferences?.manual, selected, vscode.workspace.getConfiguration('overseer')),
      archived: this.handlers.archived() };
    const before = this.sent?.panel === this.panel ? this.sent : { messages: new Map() };
    const sent = { panel: this.panel, messages: new Map() };
    this.sent = sent;
    const differs = (key, message) => {
      const text = JSON.stringify(message);
      sent.messages.set(key, text);
      return !changed || before.messages.get(key) !== text;
    };

    const stateMessage = { type: 'state', state, selected: this.handlers.selected() };
    if (differs('state', stateMessage)) await this.panel.webview.postMessage(stateMessage);
    if (this.chatRun) { const msg = runMessage(this.model, this.chatRun, this.handlers.steering); if (msg) { this.chatFeed.refreshDescendants(); if (differs('chat:' + this.chatRun, msg)) this.panel.webview.postMessage({ type: 'run', channel: 'chat', ...msg }); } }
    for (const id of this.gridFeed?.roots.keys() || []) { const msg = runMessage(this.model, id, this.handlers.steering); if (msg && differs('grid:' + id, msg)) this.panel.webview.postMessage({ type: 'run', channel: 'grid', ...msg }); }
  }

  async saveOverseerChoice(m) {
    if (m.type === 'overseerEffort') return this.chooseOverseerEffort(String(m.effort || ''));
    if (m.type === 'overseerModel') return this.chooseOverseerModel(m);

    const account = this.overseerAccounts().find(a => a.id === String(m.id || ''));
    const harness = String(m.harness || '');
    if (!account) throw new Error('That account is no longer available.');
    if (account.id === LocalChat.PROFILE && harness === LocalChat.HARNESS) {
      const model = LocalChat.requireModel(account, m.model);
      return this.chooseOverseerAccount(account, harness, model);
    }
    if (!['claude', 'codex', 'opencode'].includes(harness) || !(account.harness === harness || account.harnesses?.includes(harness))) throw new Error('That account does not support this harness.');
    if (!account.signedIn) throw new Error(`Sign in to ${account.label || account.name} first.`);
    const old = await this.chooseOverseerAccount(account, harness);
    if (!this.model.clientPreferences?.supported && this.model.state.overseer?.run_id && old?.id !== account.id) await this.client.request('overseer.fresh', {});
  }

  /** The first turn can be configured before a shared choice has been written. */
  overseerChoice(run) {
    const prefs = this.model.clientPreferences;
    if (prefs?.manual !== undefined || !prefs?.supported) return prefs?.manual;
    const account = this.overseerAccount();
    if (!account) return undefined;
    const harness = vscode.workspace.getConfiguration('overseer').get('chat.harness', 'claude');
    return { account: account.id, harness, model: this.overseerModel(account, run).id };
  }

  async chooseOverseerModel(m) {
    let model = m.model;
    if (m.other === true) {
      model = await vscode.window.showInputBox({ title: 'Overseer model', prompt: 'Enter a model name this harness accepts. Leave empty for the default.', value: this.overseerChoice()?.model || '' });
      if (model === undefined) return;
      model = model.trim();
    }
    if (typeof model !== 'string' || model.length > 300 || /[\u0000-\u001f\u007f]/.test(model)) throw new Error('Invalid model name.');
    const account = this.overseerAccount();
    if (!account || account.id !== m.account) throw new Error('The account changed. Choose a model for the current account.');
    const prefs = this.model.clientPreferences;
    if (account.id === LocalChat.PROFILE) LocalChat.requireModel(account, model);
    if (prefs?.supported) return prefs.choose({ ...this.overseerChoice(), model });
    const cfg = vscode.workspace.getConfiguration('overseer');
    await settingsWrites.serial(() => cfg.update('chat.model', model, vscode.ConfigurationTarget.Global));
  }

  /** The owner picked Overseer's account (AC-107). With the daemon's shared store, that store is the
   * one authority: the choice is not copied into this host's Settings, because that copy's change
   * event would choose it again (reconcileOverseerRoute) after another client's later choice. Only
   * a daemon without the shared store keeps the choice in Settings. Returns the previous account. */
  async chooseOverseerAccount(account, harness, selectedModel) {
    const cfg = vscode.workspace.getConfiguration('overseer');
    const old = this.overseerAccount();
    const prefs = this.model.clientPreferences;
    // Effort choices are per harness and model (overseerEffort), so they stay with any account.
    const model = selectedModel ?? (old?.id === account.id ? (prefs?.manual?.model ?? cfg.get('chat.model', '')) : '');
    const next = { account: account.id, harness, model, ...(prefs?.manual?.efforts ? { efforts: prefs.manual.efforts } : {}) };
    try {
      await prefs?.choose(next);
    } catch (error) {
      if (error.code !== 'confirm_pending_transfer' || !error.data?.confirmation) throw error;
      const { count, confirmation } = error.data;
      const destination = account.name || account.label || harness;
      const action = 'Move messages and switch';
      const title = `Move ${count} queued message${count === 1 ? '' : 's'} to ${destination}?`;
      const detail = 'The new account will receive the queued text and attachments. Cancel to keep the current account and queue.';
      const answer = await vscode.window.showWarningMessage(title, { modal: true, detail }, action);
      if (answer !== action) throw new Error('Account and queued messages unchanged.');
      if (restricted()) throw new Error('Trust this workspace to change accounts.');
      await prefs.choose(next, confirmation);
    }
    if (prefs?.supported) return old;
    await settingsWrites.serial(async () => {
      await cfg.update('chat.account', account.id, vscode.ConfigurationTarget.Global);
      await cfg.update('chat.harness', harness, vscode.ConfigurationTarget.Global);
      if (old && !(old.harness === harness || old.harnesses?.includes(harness))) await cfg.update('chat.model', '', vscode.ConfigurationTarget.Global);
    });
    return old;
  }

  overseerAccounts() {
    const launcher = this.handlers.launcher;
    return LocalChat.accounts(launcher.accounts(), launcher.continuity?.(), this.model.clientPreferences?.manual?.account);
  }

  /** Resolve and remember an exact account. A removed account cannot remain a dead default. */
  overseerAccount(accounts = this.overseerAccounts()) {
    const cfg = vscode.workspace.getConfiguration('overseer');
    const manual = this.model.clientPreferences?.manual;
    if (manual === null) return undefined;
    if (manual) return accounts.find(a => a.id === manual.account && (a.harness === manual.harness || a.harnesses?.includes(manual.harness)));
    const configured = cfg.get('chat.account', '');
    const account = resolveOverseerAccount(accounts, configured, cfg.get('chat.harness', 'claude'));
    if (!this.model.clientPreferences?.supported && (account?.id || '') !== configured) {
      // Do not hold rendering on VS Code's settings write. The resolved ID is used for this send.
      // Every window resolves this at once: they write in turn (settings-writes).
      settingsWrites.serial(() => cfg.update('chat.account', account?.id || '', vscode.ConfigurationTarget.Global)).catch(error => this.handlers.log?.('overseer account default: ' + error.message));
    }
    return account;
  }

  /** The model Overseer's own turns use, named beside its account in home's head. The same rule
   * the daemon applies to the next turn: the shared choice when there is one (an empty model is the
   * harness's default), else this host's `overseer.chat.model`, else the model its run already has.
   * The label is the account's catalog name when it is known ("Haiku"), else the model's own id. */
  overseerModel(account, run, accounts = []) {
    const manual = this.model.clientPreferences?.manual;
    const configured = vscode.workspace.getConfiguration('overseer').get('chat.model', '');
    const id = manual !== undefined ? (manual?.model || '') : (configured || run?.model || '');
    if (!id) return { id: '', label: 'Default model' };
    const catalog = (account && accounts.find(a => a.id === account.id) || account)?.modelCatalog;
    return { id, label: catalog?.models?.find(m => m.id === id)?.label || id };
  }

  /** The reasoning effort Overseer's next turn runs with, as the daemon picks
   * it (overseer/session.rs `overseer_effort`): kept in the shared choice per harness and model
   * (`manual.efforts`, "<harness>/<model>", the model empty for the default). The account is the
   * one the conversation's run is on now (a Continuity move puts it on another), else the chosen
   * one; the webview lists that model's efforts from the account's own list
   * (OverseerPromptTools.effortsFor). None without the daemon's shared store. */
  overseerEffort(run) {
    const manual = this.overseerChoice(run);
    if (!manual) return undefined;
    const harness = primaryHarness(run?.harness || manual.harness);
    const accountId = run?.profile_id || manual.account;
    const model = manual.model || '';
    const key = `${harness}/${model}`;
    return { accountId, harness, model, key, chosen: manual.efforts?.[key] || '' };
  }

  /** The owner chose Overseer's effort for the harness and model it is on now ('' is the default). */
  async chooseOverseerEffort(effort) {
    const ovRun = this.model.state.overseer?.run_id && this.model.run(this.model.state.overseer.run_id);
    const prefs = this.model.clientPreferences, manual = this.overseerChoice(ovRun);
    const on = this.overseerEffort(ovRun);
    if (!prefs?.supported || !manual || !on) throw new Error("Choose Overseer's account first.");
    if (effort && !/^[a-z0-9_-]{1,32}$/.test(effort)) throw new Error('That is not a reasoning effort.');
    const efforts = { ...(manual.efforts || {}) };
    if (effort) efforts[on.key] = effort; else delete efforts[on.key];
    await prefs.choose({ account: manual.account, harness: manual.harness, model: manual.model || '', efforts });
  }

  selected(runId) { this.panel?.webview.postMessage({ type: 'selected', runId }); }
  setDashboard(on) { this.inDashboard = on; this.panel?.webview.postMessage({ type: 'dashboard', on }); }

  /** The dashboard webview's size (dashboard mode uses it to see which parts were open). */
  measure() {
    if (!this.panel) return Promise.resolve(undefined);
    const id = Math.random().toString(36).slice(2);
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.measuring?.delete(id); resolve(undefined); }, 1500);
      (this.measuring ||= new Map()).set(id, size => { clearTimeout(timer); resolve(size); });
      this.panel.webview.postMessage({ type: 'measure', id });
    });
  }
  setMode(mode, { explicit = true } = {}) { if (!explicit && this.primaryEditor?.owns(this.panel) && !this.identityReady) return; if (mode === 'composer') this.rememberPrimaryIntent(false, { restored: !explicit }); this.panel?.webview.postMessage({ type: 'mode', mode }); }
  focus(target, { restoreOnly = false, automatic = false } = {}) {
    const panel = this.panel;
    if (!panel || (automatic && this.primaryEditor?.owns(panel) && !this.identityReady)) return;
    const message = { type: 'focus', target, ...(restoreOnly ? { restoreOnly: true } : {}) };
    if (!restoreOnly && (target === 'composer' || target === 'chat') && this.primaryEditor?.owns(panel)) {
      // A resource-backed reveal is asynchronous: command completion must include
      // its native focus transfer before the renderer receives the focus request.
      const intent = this.primaryChatIntent;
      const attachment = this.primaryEditor?.attachments?.get(panel);
      return Promise.resolve(this.reveal(panel.viewColumn, false)).then(() => {
        if (this.panel !== panel || this.primaryChatIntent !== intent) return;
        if (this.primaryEditor?.owns(panel) && (!this.identityReady ||
          this.primaryEditor.attachments.get(panel) !== attachment)) return;
        return panel.webview.postMessage(message);
      });
    }
    if (!restoreOnly && (target === 'composer' || target === 'chat')) panel.reveal(panel.viewColumn, false);
    panel.webview.postMessage(message);
  }
  /**
   * Turns the primary to Overseer's composer and waits (bounded) until the renderer has taken it,
   * including its keyboard focus, so a view change queued after Talk is not undone by that focus.
   * A renderer slower than `timeout` (a loaded machine) still turns to the composer but does not
   * take the keyboard: `focusBy` ends before this wait does (by `grace`), so its focus can never
   * land after the next queued view (the Agent grid) took it (AC-79).
   */
  askOverseer(text = '', timeout = 1500, grace = 500) {
    const panel = this.panel;
    if (!panel) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); if (this.askOverseerSeen === done) this.askOverseerSeen = undefined; resolve(); };
      const timer = setTimeout(() => { this.handlers?.log?.('Talk: the composer was slow to answer; a later view keeps the focus'); done(); }, timeout + grace);
      this.askOverseerSeen?.();
      this.askOverseerSeen = done;
      Promise.resolve(panel.webview.postMessage({ type: 'askOverseer', text, focusBy: Date.now() + timeout })).then(sent => { if (!sent) done(); }, done);
    });
  }
  /** Where home's box sends this time (AC-236): kept until the view is ready to hear it. */
  composerTarget(target) { this.pendingTarget = target; this.panel?.webview.postMessage({ type: 'composerTarget', target }); }
  /** The repository the composer starts in (the Hierarchy's "No agents yet" row): kept until the view is ready. */
  composerRepo(repoPath) {
    const repo = { path: repoPath, name: require('path').basename(repoPath), source: 'recent' };
    this.pendingRepo = repo;
    // A view still loading drops this message; its "ready" sends the kept one.
    this.panel?.webview.postMessage({ type: 'notice', scope: 'composer', kind: 'repo', repo });
  }

  async deserializeWebviewPanel(panel, state) {
    // One Overseer view per window: a second restored copy (from an earlier session) is closed.
    if (this.panel && this.panel !== panel) { panel.dispose(); return; }
    this.rememberPrimaryIntent(false);
    this.attach(panel);
  }

  /** Brings a restored-but-not-yet-shown Overseer tab forward and waits for VS Code to hand it over. */
  async showRestoredTab(preferred) {
    for (const group of vscode.window.tabGroups.all) {
      const index = preferred ? group.tabs.indexOf(preferred) : group.tabs.findIndex(t => this.isPrimaryTab(t));
      if (index < 0) continue;
      if (this.primaryEditor?.registered && group.tabs[index].input instanceof vscode.TabInputCustom) {
        this.primaryEditor.requireOwned(group.tabs[index].input.uri);
        await this.primaryEditor.hydrate(); return;
      }
      const name = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Last'][group.viewColumn - 1];
      const focus = name && `workbench.action.focus${name}EditorGroup`;
      if (!focus) return;
      await vscode.commands.executeCommand(focus);
      await vscode.commands.executeCommand('workbench.action.openEditorAtIndex', index);
      for (let i = 0; i < 40 && !this.panel; i++) await new Promise(r => setTimeout(r, 50));
      return;
    }
  }
}

module.exports = { CommandCenter, ACTIVE };
