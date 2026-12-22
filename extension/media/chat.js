// Chat view (AC-55): one agent's conversation with a quiet header, the conversation column, a
// needs-you bar, a changes bar and the composer. Shared by the Overseer dashboard and run panels.
// Everything rare (merge back, pull request, raw output, event log, details, cleanup) lives in the
// … menu. IDs used by tests are stable: #title #status #prompt #send #interrupt #review #more
// #merge #pr #raw #tab-conv #tab-log #perm #changes #conv #log #rawout.
// A finished agent's work (AC-243) has its own bar above the composer, #land: what it became
// (#land-text, "Merged into main (1a2b3c4)") and #merge-now, #open-pr, #publish, #cancel-merge, #cleanup-now.
// G4: the … menu has Rewind last step (#rewind-last) and Fork (#fork); each of your messages has
// Rewind to here and Fork from here (.msg-actions [data-action]).
(function () {
  const ui = window.OverseerUI;
  const el = ui.el;

  class Chat {
    /** opts: { post(msg), mode: 'panel' | 'dashboard', onState?(state) } */
    constructor(root, opts) {
      this.root = root; this.opts = opts; this.post = opts.post;
      this.elementId = name => (opts.idPrefix || '') + name;
      this.runId = undefined; this.msg = undefined; this.view = 'conv'; this.stick = true; this.drafts = new Map(); this.draftsSeen = new Set();
      // Restore once when the agent opens, independently of history and reconnect events.
      if (opts.restored?.runId && opts.restored.draft) this.drafts.set(opts.restored.runId,
        { text: opts.restored.draft, profile: opts.restored.draftProfile, draftFor: opts.restored.draftFor });
      // A reply from a previous page must not settle this page's first send.
      this.sending = new Map(); this.sendSeq = Date.now() * 1000;
      this.latestSend = new Map(); this.unsent = new Map();
      const saved = opts.restored;
      if (saved?.runId && Array.isArray(saved.recovery)) {
        for (const draft of saved.recovery) {
          if (draft?.runId !== saved.runId || typeof draft.text !== 'string' || !draft.text.trim()) continue;
          const { runId, text, profile, draftFor } = draft;
          this.keepDraft(runId, { runId, text, profile, draftFor, uncertain: true });
        }
      }
      root.classList.add('chat'); root.dataset.auditView = 'chat';
      this.build();
    }

    build() {
      const head = el('header', 'chat-head');
      this.statusEl = el('span', 'status'); this.statusEl.id = 'status';
      const titles = el('div', 'chat-titles');
      this.titleEl = el('h1', null, ''); this.titleEl.id = 'title';
      this.metaEl = el('div', 'chat-meta'); this.metaEl.id = 'meta';
      titles.append(this.titleEl, this.metaEl);
      const actions = el('div', 'chat-actions');
      this.reviewBtn = ui.iconButton('diff-multiple', 'Review changes', { action: 'review' }); this.reviewBtn.id = this.elementId('review');
      this.stopBtn = ui.iconButton('debug-stop', 'Stop', { action: 'interrupt', shortcut: '⌘.' }); this.stopBtn.id = 'interrupt';
      this.moreBtn = ui.iconButton('ellipsis', 'More actions', { action: 'more' }); this.moreBtn.id = 'more'; this.moreBtn.setAttribute('aria-haspopup', 'menu');
      // No "Where am I" pin (AC-66): Overseer › Jump To and ⌥⌘M go to each piece.
      actions.append(this.stopBtn, this.reviewBtn, this.moreBtn); this.actionsEl = actions;
      // AC-264: the Overseer view shows an agent's chat in place of home; back returns to Overseer.
      this.backBtn = ui.iconButton('arrow-left', 'Back to Overseer', { action: 'back', shortcut: '⌥⌘U' }); this.backBtn.id = 'back-to-overseer';
      if (this.opts.mode !== 'dashboard') this.backBtn.hidden = true;
      head.append(this.backBtn, this.statusEl, titles, actions);

      this.scroll = el('div', 'chat-scroll'); this.scroll.id = 'scroll';
      const col = el('div', 'chat-column');
      this.goalBar = el('section', 'goal-bar'); this.goalBar.id = 'goal'; this.goalBar.hidden = true; this.goalBar.setAttribute('aria-label', 'Agent goal');
      this.details = el('div', 'details-panel'); this.details.hidden = true; this.details.id = 'details';
      this.convEl = el('div'); this.convEl.id = 'conv'; this.convEl.setAttribute('role', 'log'); this.convEl.setAttribute('aria-live', 'polite'); this.convEl.setAttribute('aria-label', 'Conversation');
      this.logEl = el('div'); this.logEl.id = 'log'; this.logEl.hidden = true; this.logEl.setAttribute('role', 'log'); this.logEl.setAttribute('aria-label', 'Event log');
      this.rawEl = el('pre', 'code raw-out'); this.rawEl.id = 'rawout'; this.rawEl.hidden = true;
      col.append(this.goalBar, this.details, this.convEl, this.logEl, this.rawEl);
      this.scroll.append(col);
      this.jump = el('button', 'jump'); this.jump.type = 'button'; this.jump.hidden = true; this.jump.id = 'jump'; this.jump.append(ui.icon('arrow-down', 'sm'), el('span', null, 'Latest'));
      this.jump.setAttribute('aria-label', 'Jump to the latest message');

      const bottom = el('div', 'chat-bottom'); const inner = el('div', 'chat-bottom-inner');
      this.permBar = el('div', 'needs-bar'); this.permBar.id = 'perm'; this.permBar.hidden = true; this.permBar.setAttribute('role', 'alert');
      this.noticeEl = el('div', 'composer-note'); this.noticeEl.id = this.elementId('notice'); this.noticeEl.setAttribute('role', 'status');
      const composer = el('div', 'composer inline');
      this.prompt = el('textarea'); this.prompt.id = 'prompt'; ui.guardFocus(this.prompt); this.prompt.rows = 1; this.prompt.setAttribute('aria-label', 'Message to this agent');
      const row = el('div', 'composer-row'); this.chips = el('div', 'chips');
      this.sendBtn = ui.iconButton('arrow-up', 'Send', { cls: 'primary send', shortcut: 'Enter' }); this.sendBtn.id = 'send';
      const tools = el('div', 'composer-tools'); this.tray = el('div', 'composer-tray'); this.tray.hidden = true;
      row.append(this.chips, this.sendBtn);
      composer.append(tools, this.prompt, row);
      this.queuedEl = el('div', 'queued'); this.queuedEl.hidden = true; this.queuedEl.id = 'queued';
      this.landBar = el('div', 'land-bar'); this.landBar.id = this.elementId('land'); this.landBar.hidden = true; this.landBar.setAttribute('role', 'group'); this.landBar.setAttribute('aria-label', "The agent's work");
      this.tools = window.OverseerPromptTools.create(this.prompt, tools, this.tray, { post: m => this.post(m), liveMode: true, idPrefix: this.opts.idPrefix || '', harness: () => this.msg?.run.harness, target: () => this.msg?.workspace ? { workspace_id: this.msg.workspace.id } : null, catalog: () => this.msg?.modelCatalog, runModel: () => this.msg?.run.model,
        documentTarget: () => {
          const run = this.msg?.run || {};
          const model = this.tools?.state.model ?? run.model;
          return { key: JSON.stringify([run.id, run.profile_id, run.harness, model]),
            label: [run.title || 'Agent', model || run.harness].filter(Boolean).join(' · ') };
        },
        runEffort: () => this.msg?.run.effort, agentPickers: () => this.canSend && !this.asking,
        notice: t => this.notice(t), onChange: () => this.renderSend() });
      // G3: "/" lists the harness's commands and skills; the head shows how full its context is.
      this.slash = window.OverseerSlash.create(this.prompt, { idPrefix: this.opts.idPrefix || '', harness: () => this.msg?.run.harness, runId: () => this.runId, post: m => this.post(m) });
      this.contextEl = el('span', 'meta-item context-meter'); this.contextEl.id = this.elementId('context-meter'); this.contextEl.hidden = true;
      this.restoreBtn = el('button', 'link', 'Restore unsent draft');
      this.restoreBtn.id = this.elementId('restore-chat-draft'); this.restoreBtn.type = 'button'; this.restoreBtn.hidden = true;
      this.restoreBtn.addEventListener('click', () => {
        const drafts = this.unsent.get(this.runId);
        if (!drafts?.length || !this.canSend || !this.emptyDraft()) return;
        const draft = drafts.shift();
        if (!drafts.length) this.unsent.delete(this.runId);
        this.restoreDraft(draft);
        if (draft.uncertain) this.notice('Only the text was recovered. Check the chat before sending again.', true);
        this.prompt.focus();
      });
      this.draftGuard = el('div', 'composer-note warn'); this.draftGuard.hidden = true;
      this.draftGuard.setAttribute('role', 'status');
      this.draftHint = el('span');
      this.repurpose = el('button', 'link'); this.repurpose.type = 'button';
      this.repurpose.addEventListener('click', () => {
        // Deliberately separate changing the draft's purpose from sending it.
        if (this.draftProfile && this.draftProfile !== this.msg.run.profile_id) this.draftProfile = this.msg.run.profile_id;
        else this.draftFor = this.replyTo;
        this.renderSend();
        this.opts.onState?.();
        this.prompt.focus();
      });
      this.draftGuard.append(this.draftHint, ' ', this.repurpose);
      // Plan view: the agent's own live checklist sits just above the composer.
      this.planSlot = el('div', 'plan-slot'); this.planSlot.id = this.elementId('plan');
      inner.append(this.permBar, this.landBar, this.queuedEl, this.planSlot, this.noticeEl, this.draftGuard, this.tray, composer, this.restoreBtn); this.bottomInner = inner;
      // The jump sits on top of the bottom area, whatever it holds (a permission, the land bar, a
      // queue), so it never covers their buttons.
      bottom.append(this.jump, inner);
      this.root.replaceChildren(head, this.scroll, bottom);
      this.preview = window.OverseerAppPreview?.create(this);

      this.stopBtn.addEventListener('click', () => this.post({ type: 'interrupt' }));
      this.backBtn.addEventListener('click', () => this.post({ type: 'command', command: 'overseer.backToOverseer' }));
      this.reviewBtn.addEventListener('click', () => this.post({ type: 'openReview' }));
      this.moreBtn.addEventListener('click', () => this.menu());
      // While the agent works and nothing is typed, Send is Stop (as in Claude Code and Codex).
      this.sendBtn.addEventListener('click', e => { if (this.sendBtn.dataset.mode === 'stop') this.post({ type: 'interrupt' }); else this.send(Chat.sendHow(e)); });
      this.jump.addEventListener('click', () => { this.stick = true; this.toBottom(); });
      this.prompt.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.send(Chat.sendHow(e)); }
        else if (e.key === '.' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!this.stopBtn.hidden) this.post({ type: 'interrupt' }); }
        // Up in an empty reply box brings back this agent's earlier messages, newest first, and Down
        // goes back towards an empty box; Shift+Tab moves to the next permission mode. As in Claude
        // Code. An open "/" or @ list takes the arrows first.
        else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && !e.defaultPrevented && this.recall(e.key === 'ArrowUp' ? 1 : -1)) e.preventDefault();
        else if (e.key === 'Tab' && e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !e.defaultPrevented && this.tools.cycleMode && this.tools.cycleMode()) e.preventDefault();
        // Esc stops the working agent and keeps the draft, as in Claude Code and Codex. An open
        // "/" or @ list takes Esc first (their handlers stop it before it gets here).
        else if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && !this.stopBtn.hidden) { e.preventDefault(); this.post({ type: 'interrupt' }); }
      });
      this.prompt.addEventListener('input', () => {
        if (!this.prompt.value) this.draftFor = undefined;
        else this.draftFor ??= this.replyTo;
        this.grow(); this.renderSend(); this.opts.onState?.();
      });
      this.scroll.addEventListener('scroll', () => this.scrolled());
      this.watchSize(col);
    }

    /** Whether the chat still follows the newest message after a scroll: the end pins it, only scrolling up lets go. */
    static follows(was, at) {
      const atEnd = at.top + at.height >= at.full - 40;
      if (atEnd) return true;

      return was && at.top >= at.lastTop;
    }

    scrolled() {
      const top = this.scroll.scrollTop;
      const at = { top, lastTop: this.lastTop || 0, height: this.scroll.clientHeight, full: this.scroll.scrollHeight };

      this.stick = Chat.follows(this.stick, at);
      this.lastTop = top;
      this.jump.hidden = this.stick || !this.runId;
      this.opts.onState && this.opts.onState();
    }

    /** The messages or the bottom bar changed size: a chat at the end stays at the end. */
    resized() {
      if (this.stick) this.toBottom();
      this.lastTop = this.scroll.scrollTop;
    }

    watchSize(column) {
      if (!window.ResizeObserver) return;

      let width;
      const sizes = new window.ResizeObserver(entries => {
        const field = entries.find(entry => entry.target === this.prompt);
        if (field && width !== field.contentRect.width) {
          width = field.contentRect.width;
          // A narrower tile rewraps the draft without firing an input event.
          if (width && this.prompt.value) requestAnimationFrame(() => this.grow());
        }
        this.resized();
      });
      sizes.observe(this.scroll);
      sizes.observe(column);
      sizes.observe(this.prompt);
    }

    grow() { this.prompt.style.height = 'auto'; this.prompt.style.height = Math.min(240, this.prompt.scrollHeight) + 'px'; }
    toBottom() { this.scroll.scrollTop = this.scroll.scrollHeight; this.lastTop = this.scroll.scrollTop; this.jump.hidden = true; }
    scheduleBottom() { if (!this.stick || this.queued) return; this.queued = true; requestAnimationFrame(() => { this.queued = false; if (this.stick) this.toBottom(); }); }

    /** Its folder was deleted: its history only, and one line with Remove agent in place of the reply box. */
    folderDeleted() {
      const words = window.OverseerPlain.FOLDER_DELETED;
      this.deleted = true; this.root.classList.add('folder-deleted');
      this.removeBtn = el('button', 'btn sm remove-agent', words.remove); this.removeBtn.type = 'button'; this.removeBtn.id = 'remove-agent';
      this.removeBtn.addEventListener('click', () => this.post({ type: 'removeAgent' }));
      const bar = el('div', 'folder-deleted-bar'); bar.id = 'folder-deleted'; bar.setAttribute('role', 'status');
      bar.append(el('span', null, words.line), this.removeBtn);
      this.bottomInner.replaceChildren(bar);
      this.actionsEl.replaceChildren();
    }

    /** Starts showing a run (clears the previous one). */
    reset(runId) {
      if (this.runId === runId) return;
      this.preview?.update();
      if (this.runId) {
        const { images, document: attachment, mentions, model, effort, mode } = this.tools.state;
        const selection = [this.prompt.selectionStart, this.prompt.selectionEnd, this.prompt.selectionDirection];
        this.drafts.set(this.runId, { text: this.prompt.value, selection, draftFor: this.draftFor, profile: this.draftProfile, harness: this.settingsHarness, tools: { images, document: attachment, mentions, model, effort, mode } });
      }
      const draft = this.drafts.get(runId);
      this.settingsHarness = draft?.harness;
      this.drafts.delete(runId);
      this.tools.reset();
      if (draft) Object.assign(this.tools.state, draft.tools);
      this.permissionView?.dispose();
      this.conversation?.dispose();
      this.runId = runId; this.all = []; this.labels = new Map(); this.logBuilt = false; this.stick = true; this.restored = false; this.recallAt = undefined;
      this.slash.reset(); this.contextSeq = 0; this.commandsSeq = 0; window.OverseerContextMeter.render(this.contextEl, undefined);
      this.conversation = new window.OverseerConversation(this.convEl, { post: m => this.post(m), readOnly: () => !!this.deleted });
      this.planSlot.replaceChildren(this.conversation.planEl);
      this.logEl.replaceChildren(); this.rawEl.hidden = true; this.details.hidden = true;
      this.prompt.value = draft?.text || '';
      this.draftProfile = draft?.profile;
      this.draftFor = this.prompt.value ? draft.draftFor || '' : undefined;
      if (draft?.selection) this.prompt.setSelectionRange(...draft.selection);
      this.grow();
      this.permBar.hidden = true; this.noticeEl.textContent = '';
      this.renderQueued();
      this.show('conv');
    }

    setRun(msg) {
      if (msg.run.id !== this.runId) this.reset(msg.run.id);
      // Continuity can change the harness in place. A draft keeps its words and attachments.
      if ((this.settingsHarness && this.settingsHarness !== msg.run.harness) ||
          (this.draftProfile && this.draftProfile !== msg.run.profile_id)) {
        Object.assign(this.tools.state, { model: undefined, effort: undefined, mode: '' });
      }
      if (this.settingsHarness !== msg.run.harness || this.msg?.run.id !== msg.run.id) {
        this.tools.setLive('');
        this.post({ type: 'runMode' });
      }
      this.settingsHarness = msg.run.harness;
      this.msg = msg;
      const run = msg.run, child = !!run.parent_run_id;
      this.conversation.setRun(msg);
      this.titleEl.textContent = run.title || ui.firstLine(msg.prompt) || 'Agent';
      this.titleEl.title = run.title || '';
      this.statusEl.replaceWith(this.statusEl = Object.assign(ui.status(run.status, run.attention?.kind), { id: 'status' }));
      this.statusEl.dataset.text = run.status;
      // One quiet meta line: account (with logo) · model · branch. Everything else is in Details.
      // The account always says which one (AC-235): provider and plan, the shortened email, and
      // the account's own name; this computer's sign-in says so in the tooltip.
      const items = [];
      // The account it runs on, its group as a prefix once there is more than Personal (AC-318):
      // "Work · ChatGPT A". A click opens the agent's account picker (AC-315).
      const menu = msg.accountMenu;
      const acct = el(menu ? 'button' : 'span', 'meta-item meta-account'); acct.dataset.account = msg.profile || '';
      if (menu) { acct.type = 'button'; acct.id = this.elementId('meta-account'); acct.setAttribute('aria-haspopup', 'menu'); acct.setAttribute('aria-expanded', 'false'); acct.addEventListener('click', () => this.accountMenu(acct)); }
      const shownName = msg.profile || ui.HARNESS[run.harness] || run.harness;
      acct.append(ui.harnessMark(run.harness), el('span', 'ellipsis', menu && menu.group ? `${menu.group} · ${shownName}` : shownName));
      acct.title = `${ui.HARNESS[run.harness] || run.harness}${run.harness_version ? ' ' + run.harness_version : ''}${msg.profile ? '\nAccount: ' + (menu && menu.group ? `${menu.group} · ` : '') + msg.profile : ''}${msg.profileTip ? ` (${msg.profileTip.replace(/^./, c => c.toLowerCase())})` : ''}${menu && menu.startedOn ? '\n' + menu.startedOn : ''}`;
      // Its open picker follows what changed: a tick, a sign-in, the account it runs on.
      window.OverseerAccountTree?.taskMenuUpdate(menu, { owner: this, run: run.id, anchor: acct });
      items.push(acct);
      if (run.model) {
        const local = msg.modelCatalog?.local && window.OverseerPromptTools.modelEntry(msg.modelCatalog, run.model);
        const model = el('span', 'meta-item', local?.label || run.model);
        model.title = 'Model: ' + run.model;
        items.push(model);
      }
      if (msg.workspace) {
        const w = el('span', 'meta-item');
        w.append(ui.icon(msg.workspace.kind === 'worktree' ? 'git-branch' : 'repo', 'xs'), el('span', 'ellipsis', msg.workspace.kind === 'worktree' ? ui.basename(msg.workspace.branch) : 'Local'));
        w.title = `${msg.workspace.kind === 'worktree' ? 'Worktree: ' + msg.workspace.branch : 'Local: works in your checkout'}\n${msg.workspace.path}`;
        items.push(w);
      }
      // The mods that reach this agent next turn, your own harness settings included; opens the Applied view.
      // Rules too long to send are a warning instead, with a button to the Mods list.
      if (msg.mods?.warning) {
        const mods = el('span', 'meta-item meta-mods-warning'); mods.id = this.elementId('meta-mods'); mods.title = msg.mods.title;
        const open = el('button', 'meta-mods-open', 'Open Mods'); open.type = 'button';
        open.addEventListener('click', () => this.post({ type: 'openMods' }));
        mods.append(ui.icon('warning', 'xs'), el('span', 'ellipsis', msg.mods.label), open);
        items.push(mods);
      } else if (msg.mods?.label) {
        const mods = el('button', 'meta-item meta-mods'); mods.type = 'button'; mods.id = this.elementId('meta-mods');
        mods.append(ui.icon('extensions', 'xs'), el('span', 'ellipsis', msg.mods.label));
        mods.title = msg.mods.title || ''; mods.setAttribute('aria-label', `Mods: ${msg.mods.label}. Open the Applied view`);
        mods.addEventListener('click', () => this.post({ type: 'openAppliedMods' }));
        items.push(mods);
      }
      this.metaEl.replaceChildren(...items.flatMap((x, i) => (i ? [el('span', 'sep', '·'), x] : [x])), this.contextEl);
      if ((run.plain_reason || run.exit_reason) && /failed|interrupted|disconnected/.test(run.status)) this.metaEl.title = run.plain_reason || (window.OverseerPlain ? window.OverseerPlain.plain(run.exit_reason, 400) : run.exit_reason); else this.metaEl.removeAttribute('title');

      if (this.removeBtn) this.removeBtn.hidden = !!msg.archived;
      this.canStop = !child && !!msg.active && !!msg.interruptSupported && !!msg.trusted;
      this.stopBtn.hidden = !this.canStop;
      const worktree = msg.workspace && msg.workspace.kind === 'worktree';
      this.reviewBtn.hidden = child;
      const busy = msg.active && run.harness !== 'generic';
      this.busy = busy;
      this.steers = Chat.steers(msg);
      // A permission waits (AC-241): the reply denies it, with the reply as the reason the agent reads.
      this.asking = !child && run.attention && run.attention.kind === 'permission' && !run.attention.typed_native ? run.attention : undefined;
      // Existing text belongs to the message or request it was written for, even after a switch.
      const question = run.pending_requests?.find(p => p.family === 'questions' && p.lifecycle === 'pending');
      this.questionPending = !!question;
      this.replyTo = this.asking ? 'permission:' + this.asking.request_id : question?.key ? `question:${question.key}:${question.revision}` : '';
      const canSend = !child && (msg.followUpSupported || !!this.asking) && msg.trusted;
      this.sendBtn.disabled = !canSend; this.prompt.disabled = !canSend;
      this.replyPlaceholder = child ? 'Sub-agents are steered through their parent'
        : !msg.trusted ? 'Trust this workspace to talk to agents'
        : !canSend ? `${ui.HARNESS[run.harness] || run.harness} does not take follow-ups` : '';
      this.canSend = canSend;
      this.renderSend();
      this.tools.refresh();
      this.renderQueued(msg.queued);
      this.worktree = worktree; this.child = child;
      this.conversation.turnActions = !!msg.rewindable && !child && msg.trusted !== false;
      // G4: a rewound message (or the message a fork starts from) comes back to be edited, once.
      if (msg.draft && msg.draft.id && !this.draftsSeen.has(msg.draft.id) && canSend) {
        this.draftsSeen.add(msg.draft.id);
        const text = window.OverseerPlain ? window.OverseerPlain.turnPrompt(msg.draft.text) : msg.draft.text;
        if (this.emptyDraft()) {
          this.prompt.value = text; this.draftFor = ''; this.grow();
          if (document.activeElement === document.body) this.prompt.focus();
          this.prompt.setSelectionRange(text.length, text.length);
          this.renderSend();
        } else if (this.prompt.value !== text) {
          this.keepDraft(this.runId, { text, rewind: true });
        }
      }
      this.renderDetails();
      this.renderGoal();
      this.renderPermBar();
      this.syncPermissionActions();
      this.renderLand();
      this.preview?.update(msg);
      this.opts.onState && this.opts.onState();
    }

    /** The agent's account picker: the accounts this agent may use, ticked in the Accounts tree. */
    accountMenu(anchor) {
      const menu = this.msg && this.msg.accountMenu; if (!menu) return;
      const style = document.body.dataset.accountsTree === 'full' ? 'full' : 'short';
      window.OverseerAccountTree.taskMenu(anchor, menu, a => {
        if (a.action === 'allow') this.post({ type: 'agentAccounts', kind: a.kind, id: a.id, allowed: a.allowed });
      }, { style, idPrefix: this.elementId('account'), owner: this, run: this.runId });
    }

    /** A refused tick: the open picker says why. */
    accountAllowed(msg) {
      const tree = window.OverseerAccountTree;
      if (tree.taskMenuOpen(this, msg.runId || this.runId)) tree.taskMenuResult(msg);
    }

    renderGoal() {
      const goal = this.msg && this.msg.run && this.msg.run.goal, bar = this.goalBar;
      if (!goal) { bar.hidden = true; bar.replaceChildren(); return; }
      const words = window.OverseerGoalText;
      const copy = el('div', 'goal-copy');
      copy.append(el('div', 'goal-title', `Goal · ${words.state(goal)}`), el('div', 'goal-condition', goal.condition || ''));
      const reason = words.reason(goal);
      if (reason) copy.append(el('div', 'goal-reason', reason));
      const actions = el('div', 'goal-actions');
      const action = (label, type, answer) => { const b = el('button', 'link', label); b.type = 'button'; b.addEventListener('click', () => this.post({ type, ...(answer ? { answer } : {}) })); return b; };
      if (goal.state === 'waiting_on_you' && goal.owner_check) actions.append(action('Holds', 'goalAnswer', 'holds'), action('Not yet', 'goalAnswer', 'not_yet'));
      if (goal.state !== 'cleared') actions.append(action('Clear', 'goalClear'));
      bar.replaceChildren(ui.icon(words.icon(goal), 'sm'), copy, actions);
      bar.dataset.state = goal.state || '';
      bar.title = words.summary(goal);
      bar.hidden = false;
    }

    /**
     * AC-243: a finished agent's work, one line above the composer: Merge into main (and Open PR
     * with a GitHub remote, or Publish to GitHub without any remote, AC-232); Finish or Cancel a
     * merge that stopped on conflicts; "Merged into main (1a2b3c4)" and Clean up afterwards.
     */
    renderLand() {
      const m = this.msg, land = m && m.land, bar = this.landBar;
      // Redrawn only when it changes: a button replaced between mouse down and up never gets its click.
      const sig = JSON.stringify([land, this.child, m && m.trusted]);
      if (sig === this.landSig) return;
      this.landSig = sig;
      const hide = () => { bar.hidden = true; bar.replaceChildren(); delete bar.dataset.state; };
      if (!land || this.child || !land.worktree || land.active || !m.trusted) return hide();
      const button = (id, label, icon, type, primary) => {
        const b = el('button', 'btn sm' + (primary ? ' primary' : '')); b.type = 'button'; b.id = id;
        if (icon) b.append(ui.icon(icon, 'xs'));
        b.append(el('span', null, label));
        b.addEventListener('click', () => this.post({ type }));
        return b;
      };
      const items = []; let icon, text, state;
      if (land.conflicts) {
        state = 'conflicts'; icon = 'warning';
        text = land.conflicts.length ? `Merge stopped: conflicts in ${land.conflicts.join(', ')}` : 'Merge stopped: conflicts';
        items.push(button('merge-now', 'Finish merge', 'git-merge', 'mergeBack', true), button('cancel-merge', 'Cancel merge', 'discard', 'cancelMerge'));
      } else if (land.merged) {
        state = 'merged'; icon = 'git-merge'; text = land.text;
        if (!land.removed) items.push(button('cleanup-now', 'Clean up', 'trash', 'cleanup'));
      } else if (land.canMerge) {
        state = 'ready'; icon = land.landing && land.landing.state === 'pr' ? 'git-pull-request' : 'git-branch';
        text = land.landing && land.landing.state === 'pr' ? land.text : `${land.files} file${land.files === 1 ? '' : 's'} to land`;
        items.push(button('merge-now', `Merge into ${land.target}`, 'git-merge', 'mergeBack', true));
        // Open PR only for a workstream with changes to propose: files that land.
        if (land.github && land.files > 0) items.push(button('open-pr', 'Open PR', 'git-pull-request', 'openPullRequest'));
        else if (land.remote === null) items.push(button('publish', 'Publish to GitHub…', 'github', 'publishToGitHub'));
      } else if (land.text) {
        state = land.landing.state; icon = 'git-pull-request'; text = land.text;
      } else return hide();
      const words = el('span', 'land-text', text); words.id = this.elementId('land-text'); words.title = land.why || text;
      bar.replaceChildren(ui.icon(icon, 'sm'), words, ...items);
      bar.dataset.state = state; bar.hidden = false;
    }

    renderPermBar() {
      const run = this.msg && this.msg.run;
      const att = run && run.attention && run.attention.kind === 'permission' && !run.attention.typed_native ? run.attention : undefined;
      this.permBar.hidden = !att;
      // A status refresh must not take focus away from an answer button.
      const signature = att && JSON.stringify([run.id, att]);
      if (this.permissionSignature === signature) return;
      this.permissionSignature = signature;
      if (!att) { this.permBar.replaceChildren(); return; }
      const d = window.OverseerConversation.describe(att.tool, att.input);
      const text = el('span', 'needs-text', `Allow ${d.pending || d.verb} ${d.target || ''}?`.replace(/\s+\?$/, '?'));
      text.title = d.full || att.tool;
      const answers = el('span', 'needs-actions');
      answers.append(...window.OverseerConversation.permissionButtons(att.always, m => this.post({ type: 'permission', request_id: att.request_id, ...m })));
      this.permBar.replaceChildren(ui.icon('shield', 'sm'), text, answers);
    }

    // The pinned alert is always available. Keep the request and its preview in the
    // transcript, but avoid a second set of identical answers while both fit.
    syncPermissionActions() {
      const att = this.asking;
      const card = att?.request_id && this.conversation.perms.get(att.request_id);
      const same = card && !card.answer && card.run === this.runId && card.tool === att.tool
        && card.always?.label === att.always?.label;
      const row = same && card.el.querySelector('.perm-actions');
      if (row && row === this.permissionView?.row) return;
      this.permissionView?.dispose();
      if (!row || !window.IntersectionObserver) return;
      let fullCard = false, fullBar = false;
      const update = () => {
        if (this.permissionView?.observer !== observer) return;
        row.hidden = fullCard && fullBar && !row.contains(document.activeElement) && !row.matches(':hover');
      };
      const observer = new window.IntersectionObserver(entries => {
        for (const e of entries) {
          const { width, height } = e.boundingClientRect;
          const full = e.isIntersecting && e.intersectionRatio === 1 && width > 0 && height > 0;
          if (e.target === card.el) fullCard = full;
          if (e.target === this.permBar) fullBar = full;
        }
        update();
      }, { threshold: 1 });
      // Tab may be moving between two buttons in the same row.
      const leave = e => {
        if (e.type !== 'focusout' || !row.contains(e.relatedTarget)) queueMicrotask(update);
      };
      this.permissionView = {
        row, observer,
        dispose: () => {
          this.permissionView = undefined;
          observer.disconnect();
          row.removeEventListener('focusout', leave);
          row.removeEventListener('pointerleave', leave);
          row.hidden = false;
        },
      };
      row.addEventListener('focusout', leave);
      row.addEventListener('pointerleave', leave);
      observer.observe(card.el);
      observer.observe(this.permBar);
    }

    renderDetails() {
      const run = this.msg.run, ws = this.msg.workspace;
      const dl = el('dl');
      const row = (k, v, wrap) => { if (!v) return; const dd = el('dd', wrap ? 'wrap' : null, v); dd.title = v; dl.append(el('dt', null, k), dd); };
      row('Status', ui.statusText(run.status) + ((run.plain_reason || run.exit_reason) ? ` (${run.plain_reason || (window.OverseerPlain ? window.OverseerPlain.plain(run.exit_reason, 400) : run.exit_reason)})` : ''), true);
      row('Harness', `${ui.HARNESS[run.harness] || run.harness} ${run.harness_version || ''}`.trim());
      row('Account', this.msg.profile);
      row('Model', run.model);
      row('Branch', ws && ws.branch);
      row('Worktree', ws && ws.path);
      row('Run', run.id);
      row('Session', run.native_id);
      if (run.goal) row('Goal', window.OverseerGoalText.summary(run.goal), true);
      const caps = Object.entries(run.capabilities || {}).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v).split(/[;(]/)[0].trim()}`).join('\n');
      row('Capabilities', caps, true);
      this.details.replaceChildren(dl);
    }

    menu() {
      const m = this.msg; if (!m) return;
      const blocked = m.active ? 'Wait for the agent to finish or stop it first' : !m.trusted ? 'Requires a trusted workspace' : !this.worktree ? 'This agent works in the current checkout' : '';
      const items = [];
      // Narrow (beside a diff): the header's Review and Files buttons are in this menu instead.
      if (window.innerWidth <= 480) {
        items.push({ id: 'review-menu', label: 'Review changes', icon: 'diff-multiple', run: () => this.post({ type: 'openReview' }) });
        items.push('sep');
      }
      if (!this.child) {
        if (this.preview && m.workspace?.id && m.trusted && !m.archived) {
          const label = this.root.classList.contains('in-preview') ? 'Close preview' : 'Preview app…';
          items.push({ id: 'preview-app-menu', label, icon: 'browser', run: this.preview.toggle });
        }
        items.push({ id: 'set-goal', label: m.run.goal ? 'Replace goal…' : 'Set goal…', icon: 'target', disabled: !m.trusted, why: m.trusted ? '' : 'Requires a trusted workspace', run: () => this.post({ type: 'setGoal' }) });
        if (m.run.goal && m.run.goal.state !== 'cleared') items.push({ id: 'clear-goal', label: 'Clear goal', icon: 'circle-slash', disabled: !m.trusted, why: m.trusted ? '' : 'Requires a trusted workspace', run: () => this.post({ type: 'goalClear' }) });
        items.push('sep');
        // AC-232, AC-243: Merge into the target; Publish to GitHub when there is no remote at all;
        // Open pull request only with a GitHub remote and only when the agent's workstream has
        // changes (its uncommitted files or commits its target does not have, the
        // merge plan this row already reads). No changes, or not known yet: no Open pull request.
        const land = m.land || {};
        this.post({ type: 'refreshLanding' });
        // G4: undo the agent's last step (files and conversation), or try again beside it.
        if (m.rewindable !== false) {
          items.push({ id: 'rewind-last', label: 'Rewind last step…', icon: 'discard', disabled: !m.trusted, why: m.trusted ? '' : 'Requires a trusted workspace', run: () => this.post({ type: 'rewind' }) });
          items.push({ id: 'fork', label: 'Fork into a new agent', icon: 'repo-forked', disabled: !m.trusted || m.active, why: !m.trusted ? 'Requires a trusted workspace' : m.active ? 'Wait for it to finish, or fork from one of your messages' : '', run: () => this.post({ type: 'fork' }) });
          items.push('sep');
        }
        items.push({ id: 'merge', label: land.conflicts ? 'Finish merge…' : `Merge into ${land.target || 'main'}…`, icon: 'git-merge', disabled: !!blocked, why: blocked, run: () => this.post({ type: 'mergeBack' }) });
        if (land.conflicts) items.push({ id: 'cancel-merge-menu', label: 'Cancel merge', icon: 'discard', disabled: !!blocked, why: blocked, run: () => this.post({ type: 'cancelMerge' }) });
        if (land.remote === null) items.push({ id: 'publish-menu', label: 'Publish to GitHub…', logo: window.OverseerLogos && window.OverseerLogos.github(), disabled: !!blocked, why: blocked, run: () => this.post({ type: 'publishToGitHub' }) });
        else if (land.github && land.canMerge && land.files > 0) items.push({ id: 'pr', label: 'Open pull request…', logo: window.OverseerLogos && window.OverseerLogos.github(), disabled: !!blocked, why: blocked, run: () => this.post({ type: 'openPullRequest' }) });
        items.push('sep');
      }
      items.push({ id: this.view === 'log' ? 'tab-conv' : 'tab-log', label: this.view === 'log' ? 'Show conversation' : 'Show event log', icon: this.view === 'log' ? 'comment-discussion' : 'list-flat', run: () => this.show(this.view === 'log' ? 'conv' : 'log') });
      items.push({ id: 'raw', label: 'Raw output', icon: 'output', run: () => this.post({ type: 'raw' }) });
      items.push({ id: 'details-toggle', label: this.details.hidden ? 'Details' : 'Hide details', icon: 'info', run: () => { this.details.hidden = !this.details.hidden; if (!this.details.hidden) this.scroll.scrollTop = 0; } });
      items.push({ label: 'Copy agent ID', icon: 'copy', run: () => ui.copy(this.post, m.run.id) });
      if (!this.child && !m.active && m.taskId) items.push({ id: 'archive', label: m.archived ? 'Restore from archive' : 'Archive', icon: m.archived ? 'discard' : 'archive', run: () => this.post({ type: 'archive', taskId: m.taskId, archived: !m.archived }) });
      if (this.opts.mode === 'dashboard') items.push({ label: 'Open in its own tab', icon: 'link-external', run: () => this.post({ type: 'openPanel' }) });
      if (!this.child && this.worktree) { items.push('sep'); items.push({ id: 'cleanup', label: 'Remove worktree…', icon: 'trash', danger: true, disabled: m.active, why: m.active ? 'Stop the agent first' : '', run: () => this.post({ type: 'cleanup' }) }); }
      ui.menu(this.moreBtn, items, { align: 'end', label: 'More actions' });
    }

    /** Keep the reply hint and send action in sync, including during a stop or reconnect. */
    replyAction() {
      const { run, queued } = this.msg;
      if (!this.canSend) return { placeholder: this.replyPlaceholder, title: this.replyPlaceholder, label: 'Send' };
      if (this.asking) return {
        label: 'Deny with this note', title: 'Deny and send this note (Enter)',
        placeholder: 'Deny with a note: tell it why, or what to do instead',
      };
      if (this.questionPending && !this.tools.state.images.length && !this.tools.state.document) return {
        label: 'Answer question', title: 'Answer its question (Enter)',
        placeholder: "Answer its question: an option's number or your own words",
      };
      if (queued?.paused && (this.busy || (queued.messages || queued.queued || []).length)) return {
        label: 'Queue message', queued: true, title: 'Add to the paused queue (Enter)',
        placeholder: 'Queue paused · add a message or Send queued',
      };
      if (!this.busy) return { label: 'Send', title: 'Send (Enter)', placeholder: 'Reply…  (@ to mention a file)' };
      if (window.OverseerContinuityText?.isWaiting(run.status)) return {
        label: 'Queue message', queued: true, title: 'Send when it continues (Enter)', placeholder: 'Message for when it continues',
      };
      if (this.steers && this.tools.needsNextTurn?.()) return {
        label: 'Queue message', queued: true, title: 'Send with these settings after this turn (Enter) · stop and send now (⌥Enter)',
        placeholder: 'Send with these settings after this turn · ⌥⏎ stops and sends',
      };
      return Chat.busyWords(this.steers);
    }

    /** The button under the reply box: Send, Queue while the agent works, or Stop while it works
     * and nothing is typed (the header's Stop stays for ⌘. and the tests). */
    renderSend() {
      if (!this.msg) return;
      const busy = this.busy, canSend = this.canSend;
      const waiting = this.unsent.get(this.runId)?.[0];
      this.restoreBtn.hidden = !waiting;
      if (waiting) {
        this.restoreBtn.disabled = !canSend || !this.emptyDraft();
        this.restoreBtn.textContent = waiting.uncertain ? 'Review unconfirmed text' : waiting.rewind ? 'Restore rewound message' : 'Restore unsent draft';
        this.restoreBtn.title = this.restoreBtn.disabled ? 'Finish the current draft before restoring another.' : this.restoreBtn.textContent;
      }
      if (this.emptyDraft()) this.draftProfile = undefined;
      else if (this.runId === this.msg.run.id) this.draftProfile ??= this.msg.run.profile_id;
      const moved = this.draftProfile && this.draftProfile !== this.msg.run.profile_id;
      // Reviewed documents travel as text and could otherwise answer a pending question.
      const documentHeld = !!this.tools.state.document && !!(this.asking || this.questionPending);
      const changed = documentHeld || moved || (!!this.prompt.value && (this.draftFor || '') !== this.replyTo);
      this.draftGuard.hidden = !changed;
      this.repurpose.hidden = documentHeld;
      if (documentHeld) {
        this.draftHint.textContent = this.asking ? 'Grant or deny permission above, or remove the document to reply here.'
          : 'Answer the question above, or remove the document to reply here.';
      } else if (moved) {
        this.draftHint.textContent = 'The account changed. Your draft is still here.';
        this.repurpose.textContent = 'Use ' + (this.msg.account?.label || 'this account');
      } else if (changed) {
        this.draftHint.textContent = this.asking ? 'Your draft stays here. Grant or deny permission above.'
          : this.replyTo ? 'Your draft stays here. Answer the question above.' : 'The request closed. Your draft was kept.';
        this.repurpose.textContent = this.asking ? 'Use as denial note' : this.replyTo ? 'Use as answer' : 'Use as message';
      }
      const stop = !changed && !!this.canStop && busy && !this.asking && !this.prompt.value.trim() && !this.tools.state.images.length && !this.tools.state.document;
      this.sendBtn.dataset.mode = stop ? 'stop' : 'send';
      this.sendBtn.classList.toggle('stop', stop);
      this.sendBtn.disabled = changed || (!stop && !canSend);
      const words = this.replyAction();
      this.prompt.placeholder = documentHeld ? 'Your draft stays here.' : words.placeholder;
      this.sendBtn.replaceChildren(ui.icon(stop ? 'debug-stop' : words.queued ? 'history' : 'arrow-up'));
      this.sendBtn.title = changed ? this.draftHint.textContent : stop ? 'Stop the agent (⌘.)' : words.title;
      this.sendBtn.setAttribute('aria-label', changed ? 'Draft held' : stop ? 'Stop' : words.label);
    }

    /** What Enter does while the agent works: steer (into the running turn), queue (Ctrl+Enter,
     * ⌘Enter on a Mac: for when the turn ends) or interrupt (⌥Enter: stop the turn, then send). */
    static sendHow(e) { return e.altKey ? 'interrupt' : e.ctrlKey || e.metaKey ? 'queue' : 'steer'; }
    /** Whether this agent takes a message mid-turn (the daemon's `steer` capability; a run from
     * before it was reported: Claude Code and Codex do). */
    static steers(msg) {
      const said = msg && msg.run && msg.run.capabilities && msg.run.capabilities.steer;
      return said ? String(said).startsWith('supported') : !!msg && !!msg.run && ['claude', 'codex-app'].includes(msg.run.harness);
    }
    /** The Send button and reply box while the agent works, naming all three ways to send. */
    static busyWords(steers, mac) {
      const isMac = mac ?? /Mac|iPhone|iPad/.test((typeof navigator !== 'undefined' && navigator.platform) || '');
      const queueKey = isMac ? '⌃Enter or ⌘Enter' : 'Ctrl+Enter', queueGlyph = isMac ? '⌘⏎' : 'Ctrl+⏎';
      return steers
        ? { title: `Steer it now, without stopping it (Enter) · send after this turn (${queueKey}) · stop and send now (⌥Enter)`, label: 'Steer message',
          placeholder: `Steer it now ⏎ · after this turn ${queueGlyph} · stop and send ⌥⏎` }
        : { title: `Send after this turn (Enter or ${queueKey}): this agent can't take messages mid-turn · stop and send now (⌥Enter)`, label: 'Queue message', queued: true,
          placeholder: `Message for when it finishes (it can't take messages mid-turn) · ⌥⏎ stops and sends` };
    }

    send(how) {
      const text = this.prompt.value.trim();
      const { images, document: attachment, mentions } = this.tools.state;
      if (this.sendBtn.disabled || (!text && !images.length)) return;
      if (this.tools.checkDocument?.() === false) return;
      if (this.asking && images.length) {
        this.notice('Answer the permission request before sending images.');
        return;
      }
      const { prompt, options } = this.tools.take();
      // A reviewed excerpt becomes text in transit. Keep its purpose through the queue.
      if (attachment) options.has_document = true;
      const sendId = ++this.sendSeq;
      this.latestSend.set(this.runId, sendId);
      const selection = [this.prompt.selectionStart, this.prompt.selectionEnd, this.prompt.selectionDirection];
      this.sending.set(sendId, { runId: this.runId, text: this.prompt.value, selection, images, document: attachment, mentions, draftFor: this.draftFor, profile: this.draftProfile, request: this.asking?.request_id });
      let request;
      if (this.asking) request = { type: 'permission', request_id: this.asking.request_id, allow: false, message: prompt, sendId };
      else {
        const message = prompt || '[Attached image]';
        // Compare the destination we saw, separately from a requested model change.
        const run = this.msg?.run;
        if (run?.profile_id && run.harness) {
          options.expected_route = { account: run.profile_id, harness: run.harness, model: run.model || '' };
        }
        request = this.busy ? { type: 'steer', text: message, options, how, sendId }
          : { type: 'followUp', text: message, options, sendId };
      }
      // For Up's recall: what the owner sent from this box, before it shows in the agent's events.
      if (!this.sentHere) this.sentHere = new Map();
      this.sentHere.set(this.runId, [...(this.sentHere.get(this.runId) || []), text].slice(-50));
      this.recallAt = undefined;
      this.prompt.value = ''; this.draftFor = undefined; this.grow(); this.stick = true;
      this.renderSend();
      this.opts.onState?.();
      this.post(request);
    }

    emptyDraft() {
      return !this.prompt.value && !this.tools.state.images.length && !this.tools.state.document && !this.tools.state.mentions.size;
    }

    keepDraft(runId, draft) {
      const drafts = this.unsent.get(runId) || [];
      drafts.push(draft);
      this.unsent.set(runId, drafts);
      if (runId === this.runId) this.renderSend();
    }

    restoreDraft(draft) {
      this.draftProfile = draft.profile;
      this.prompt.value = draft.text;
      if (draft.selection) this.prompt.setSelectionRange(...draft.selection);
      this.draftFor = draft.text ? draft.draftFor || '' : undefined;
      if (draft.images) this.tools.state.images = draft.images;
      this.tools.state.document = draft.document;
      if (draft.mentions) this.tools.state.mentions = draft.mentions;
      this.tools.refresh();
      this.grow();
      this.renderSend();
      this.opts.onState?.();
    }

    /** Restore a rejected send only in its own empty editor, never over later work. */
    sendResult({ runId, sendId, ok }) {
      const sent = this.sending.get(sendId);
      if (!sent || sent.runId !== runId) return;
      this.sending.delete(sendId);
      const latest = sendId === this.latestSend.get(runId);
      if (latest) this.latestSend.delete(runId);
      if (ok) { this.opts.onState?.(); return; }

      if (latest && this.runId === runId && this.emptyDraft() && sent.request === this.asking?.request_id) {
        this.restoreDraft(sent);
        return;
      }
      const other = this.drafts.get(runId);
      if (latest && !sent.request && other?.tools && !other.text && !other.tools.images.length && !other.tools.document && !other.tools.mentions.size) {
        other.text = sent.text;
        other.draftFor = sent.draftFor;
        other.profile = sent.profile;
        other.selection = sent.selection;
        other.tools.images = sent.images;
        other.tools.document = sent.document;
        other.tools.mentions = sent.mentions;
        return;
      }
      this.keepDraft(runId, sent);
    }

    /** The owner's earlier messages to this agent, oldest first: its turns' prompts (never one Overseer
     *  sent or its briefing), the messages steered into a turn, then any just sent from this box. */
    sentMessages() {
      const own = [];
      for (const ev of this.all) {
        if (ev.run_id && ev.run_id !== this.runId) continue;
        const p = ev.payload || {};
        let text = '';
        if (ev.kind === 'turn_started' && p.turn && p.turn.prompt) text = window.OverseerPlain ? window.OverseerPlain.turnPrompt(p.turn.prompt) : p.turn.prompt;
        else if (ev.kind === 'steered' && ev.source !== 'overseer') text = p.text || '';
        text = String(text).trim();
        if (text && !text.startsWith('From Overseer: ') && !text.startsWith('<overseer-state>') && own[own.length - 1] !== text) own.push(text);
      }
      for (const text of (this.sentHere && this.sentHere.get(this.runId)) || []) if (!own.includes(text)) own.push(text);
      return own;
    }

    /** Up (step 1) and Down (step -1) through the earlier messages, from an empty box or while
     *  showing one unchanged. True when it took the key. */
    recall(step) {
      const sent = this.sentMessages();
      const browsing = this.recallAt !== undefined && this.prompt.value === this.recallText;
      if (!browsing) {
        if (this.prompt.value !== '' || step < 0 || !sent.length) return false;
        this.recallAt = sent.length;
      }
      const at = this.recallAt - step;
      if (at < 0) return true;
      if (at >= sent.length) { this.recallAt = undefined; this.recallText = undefined; this.prompt.value = ''; }
      else { this.recallAt = at; this.recallText = this.prompt.value = sent[at]; }
      this.draftFor = '';
      const end = this.prompt.value.length; this.prompt.setSelectionRange(end, end);
      this.prompt.dispatchEvent(new Event('input'));
      return true;
    }

    renderQueued(q) { Chat.renderQueue(this.queuedEl, q, this.post); }

    // Chat and grid show the same complete queue, with explicit owner controls (AC-265).
    static renderQueue(target, q, post) {
      const messages = q?.messages || q?.queued || (q?.text ? [q] : []);
      const signature = JSON.stringify([!!q?.paused, messages]);
      if (target.dataset.queueSignature === signature) return;
      target.dataset.queueSignature = signature;
      // An empty paused queue has nothing to show: the owner's next message is sent (after Stop, as in Claude Code).
      target.hidden = !messages.length;
      if (target.hidden) { target.replaceChildren(); return; }
      target.dataset.paused = String(!!q?.paused);
      const button = (label, how, id) => {
        const b = el('button', 'link', label); b.type = 'button';
        b.dataset.queueAction = how; if (id != null) b.dataset.queueId = String(id);
        b.addEventListener('click', () => post({ type: 'steer', how, ...(id != null ? { id } : {}) })); return b;
      };
      const head = el('div', 'queued-head');
      head.append(ui.icon(q?.paused ? 'debug-pause' : 'history', 'sm'), el('span', 'muted', q?.paused ? 'Queue paused' : 'Queued'), el('span', 'spacer'));
      if (q?.paused) head.append(button('Send queued', 'resume'));
      const clear = button('Clear', 'clear'); clear.disabled = !messages.length; head.append(clear);
      const rows = messages.map((m, i) => {
        const row = el('div', 'queued-row'); row.dataset.queueId = String(m.id);
        const said = window.OverseerPlain ? window.OverseerPlain.queued(m) : { text: m.text.replace(/^From Overseer: /, ''), title: m.text };
        const text = el('span', 'queued-text', `${i + 1}. ${said.text}`); text.title = said.title;
        // A steer the agent could not take mid-turn says so, and why (`run.steer`).
        const state = el('span', 'muted', q?.paused ? 'Paused' : m.redirect || m.how === 'interrupt' ? 'Stopping, then sending' : m.why ? 'Queued · will be sent after this turn' : 'Queued');
        if (m.why && !q?.paused) { state.title = `Will be sent after this turn: ${m.why}`; row.dataset.why = m.why; }
        row.append(state, text);
        if (m.source === 'owner' && Number.isSafeInteger(m.id)) {
          const edit = el('button', 'link', 'Edit'); edit.type = 'button';
          edit.dataset.queueAction = 'edit'; edit.dataset.queueId = String(m.id);
          edit.onclick = () => ui.editQueued(m.text, change => post({ type: 'queueEdit', id: m.id, ...change }));
          row.append(edit);
        }
        row.append(button('Remove', 'cancel', m.id)); return row;
      });
      const list = el('div', 'queued-items');
      list.tabIndex = 0;
      list.setAttribute('role', 'region');
      list.setAttribute('aria-label', 'Queued messages');
      list.append(...rows);
      Chat.replaceQueue(target, head, list);
    }

    static replaceQueue(target, head, list) {
      const top = target.querySelector('.queued-items')?.scrollTop || 0;
      const active = target.ownerDocument.activeElement;
      const focused = target.contains(active);

      target.replaceChildren(head, list);
      if (top) list.scrollTop = top;
      if (!focused) return;

      // Follow the same action by message ID, never the next Remove at that position.
      const { queueAction, queueId } = active.dataset;
      const buttons = target.querySelectorAll('button[data-queue-action]');
      const match = [...buttons].find(button => button.dataset.queueAction === queueAction && button.dataset.queueId === queueId);
      (match || list).focus();
    }
    mentionFiles(m) { this.tools.files(m); }
    slashCommands(m) { if (!m.runId || m.runId === this.runId) this.slash.setDescribed(m); }
    chatModel(m) { if (!m.runId || m.runId === this.runId) this.tools.setModel(m.model); }
    /** The agent's permission mode, as the daemon has it (asked for when the chat shows a run). */
    runMode(m) { if (!m.runId || m.runId === this.runId) this.tools.setLive(m.mode); }

    show(v) {
      this.preview?.hide();
      this.view = v; const conv = v === 'conv';
      this.convEl.hidden = !conv; this.logEl.hidden = conv;
      if (!conv) this.buildLog();
      this.opts.onState && this.opts.onState();
    }

    add(ev, label) {
      if (this.labels.has(ev.seq)) return;
      this.labels.set(ev.seq, label || '');
      this.all.push(ev); if (this.all.length > 20000) this.all.splice(0, this.all.length - 20000);
      try { this.conversation.add(ev); } catch (error) { console.error('overseer: event not shown', ev && ev.kind, error); }
      if (ev.kind === 'permission' || ev.kind === 'permission_answered') this.syncPermissionActions();
      // The agent's own latest reports (not a sub-agent's): its commands and its context use.
      if (ev.run_id === this.runId && ev.kind === 'harness_commands' && (ev.seq || 0) >= this.commandsSeq) { this.commandsSeq = ev.seq || 0; this.slash.setReported(ev.payload); }
      if (ev.run_id === this.runId && ev.kind === 'context' && (ev.seq || 0) >= this.contextSeq) { this.contextSeq = ev.seq || 0; window.OverseerContextMeter.render(this.contextEl, ev.payload); }
      if (this.logBuilt) this.logLine(ev);
      if (this.restored) this.scheduleBottom();
    }
    history(events, truncated, restore) {
      const t0 = performance.now();
      for (const x of events) this.add(x.event, x.label);
      if (truncated) this.conversation.truncated('Older history was trimmed. Raw output keeps everything.');
      this.root.dataset.historyMs = String(Math.round(performance.now() - t0)); this.root.dataset.historyEvents = String(events.length);
      document.body.dataset.historyMs = this.root.dataset.historyMs; document.body.dataset.historyEvents = this.root.dataset.historyEvents;
      if (this.restored) return;
      this.restored = true;
      if (restore && restore.stick === false && typeof restore.scrollTop === 'number') { this.stick = false; this.scroll.scrollTop = restore.scrollTop; this.lastTop = this.scroll.scrollTop; this.jump.hidden = false; }
      else this.toBottom();
    }

    /** A proposal's answer could not be given (already answered elsewhere, or refused): say so on its card. */
    proposalStatus(id, text) {
      const card = this.conversation.proposals && this.conversation.proposals.get(id);
      if (card) this.conversation.settleProposal(card, text);
    }
    events(items) { for (const x of items) this.add(x.event, x.label); }
    notice(text, info) { this.noticeEl.textContent = text || ''; this.noticeEl.classList.toggle('error', !!text && !info); }
    raw(raw) { this.stick = false; this.rawEl.hidden = false; this.rawEl.textContent = (raw.truncated ? `[${raw.note}]\n` : '') + raw.lines.map(l => `[${l.s}] ${l.d}`).join('\n'); this.rawEl.scrollIntoView({ block: 'start' }); }
    // AC-100: the changed files are listed in the review only; the Review button says how many.
    changes(c) {
      const n = c && c.files || 0;
      this.reviewBtn.dataset.count = String(n);
      this.reviewBtn.title = n ? `Review changes (${n} file${n === 1 ? '' : 's'})` : 'Review changes';
    }

    buildLog() {
      if (this.logBuilt) return; this.logBuilt = true; this.logEl.replaceChildren();
      for (const ev of this.all.slice(-4000)) this.logLine(ev);
    }
    logLine(ev) {
      const d = el('div', 'ev kind-' + ev.kind); d.dataset.seq = ev.seq;
      d.append(el('span', 'who', ev.kind), document.createTextNode(logText(ev)));
      let after = null; for (const x of this.logEl.children) { if (Number(x.dataset.seq) > ev.seq) { after = x; break; } }
      this.logEl.insertBefore(d, after);
      while (this.logEl.children.length > 4000) this.logEl.firstChild.remove();
    }
    state() {
      // Keep the original field only until receipt. Never persist the packed prompt,
      // attachment bytes, document contents or delivery options with the draft.
      const recovery = [...(this.unsent.get(this.runId) || []), ...this.sending.values()]
        .filter(d => d.runId === this.runId && d.text?.trim())
        .map(({ runId, text, profile, draftFor }) => ({ runId, text, profile, draftFor }));
      return { runId: this.runId, view: this.view, stick: this.stick, scrollTop: this.scroll.scrollTop, draft: this.prompt.value,
        ...(recovery.length ? { recovery } : {}),
        ...(this.prompt.value && this.draftFor ? { draftFor: this.draftFor } : {}),
        ...(this.prompt.value && this.draftProfile ? { draftProfile: this.draftProfile } : {}) };
    }
  }

  function logText(ev) {
    const p = ev.payload || {};
    switch (ev.kind) {
      case 'output': return (p.role && p.role !== 'assistant' ? `[${p.role}] ` : '') + (p.text || '');
      case 'tool': return `${p.name}: ${p.summary || ''}`;
      case 'tool_result': return `${p.id || ''}${p.status ? ' [' + p.status + ']' : ''}${p.output ? ': ' + String(p.output).slice(0, 300) : ''}`;
      case 'file_activity': return `${(p.paths || []).join(', ')} (${p.kind})`;
      case 'error': return `[${p.class}] ${p.message}`;
      case 'status': return `${p.status}${p.reason ? ': ' + p.reason : ''}`;
      case 'turn_started': return `turn ${p.turn && p.turn.n}: ${(p.turn && p.turn.prompt) || ''}`;
      case 'turn_done': return `turn ${p.ok ? 'completed' : 'failed'}${p.summary ? ': ' + p.summary : ''}`;
      case 'harness_commands': return `${(p.slash_commands || []).length} commands, ${(p.skills || []).length} skills reported`;
      case 'context': { const r = window.OverseerContextMeter.reading(p); return r ? r.tip.replace(/\n/g, ' ') : JSON.stringify(p); }
      default: return JSON.stringify(p);
    }
  }

  window.OverseerChat = Chat;
})();
