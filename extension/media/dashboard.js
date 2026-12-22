// Primary Overseer/direct conversation and the independent shared Agent grid use separate panels.
(function () {
  const vscode = acquireVsCodeApi();
  window.overseerApi = vscode; // UI tests post messages as the dashboard does
  const ui = window.OverseerUI, el = ui.el;
  const post = m => {
    if (m.type === 'overseerAccount' || m.type === 'overseerModel') composer.choosingOverseer(m);
    vscode.postMessage(m);
  };
  ui.ownerInput?.(post);
  ui.agentDrops?.(post);
  const saved = vscode.getState() || {};
  const gridOnly = document.body.dataset.gridOnly === '1';
  if (!gridOnly) post({ type: 'primaryInitializing' });
  let state = { tasks: [], runs: [], workspaces: [], profiles: [], accounts: [], attention: [], pinned: [], archived: [] };
  let stateLoaded = false;
  let selected = saved.selected;
  // Overseer chat is always Overseer's: an Agent's chat is in that Agent's own view.
  let mode = gridOnly ? 'grid' : 'composer';
  let aside = false;
  const persist = () => { const current = chat && chat.state(); vscode.setState({ ...(vscode.getState() || {}), selected, mode, primaryChatRunId: undefined, chat: current?.runId ? current : (vscode.getState() || {}).chat }); };

  // ---------- Layout ----------
  // Gate K: the agents list lives in VS Code's side bar; this view is the chat, composer or grid.
  const main = el('main', 'main');
  const chatHost = el('section', 'view-chat');
  const composerHost = el('section', 'view-composer'); composerHost.dataset.auditView = 'composer';
  const gridHost = el('section', 'view-grid'); gridHost.dataset.auditView = 'grid'; gridHost.setAttribute('aria-label', 'Agent grid');
  // AC-100: an agent's files live in the review (AC-99); the chat has no Files pane of its own.
  main.append(chatHost, composerHost, gridHost);
  const body = el('div', 'dash'); body.append(main);
  document.body.append(body);

  const chat = new window.OverseerChat(chatHost, { post: m => post({ ...m, runId: m.runId || selected, scope: 'chat' }), mode: 'dashboard', restored: saved.chat, onState: persist });
  if (!gridOnly) {
    // A narrow chat head shows the icon alone (chat.css), so the name is also its label and tooltip.
    const chatGrid = el('button', 'btn sm home-grid'); chatGrid.type = 'button'; chatGrid.id = 'chat-agent-grid';
    chatGrid.title = 'Agent grid'; chatGrid.setAttribute('aria-label', 'Agent grid');
    chatGrid.append(ui.icon('layout', 'sm'), el('span', 'btn-label', 'Agent grid'));
    chatGrid.addEventListener('click', () => post({ type: 'command', command: 'overseer.toggleGrid' }));
    const chatMods = el('button', 'btn sm icon-only'); chatMods.type = 'button'; chatMods.id = 'chat-mods';
    chatMods.title = 'Mods'; chatMods.setAttribute('aria-label', 'Mods'); chatMods.append(ui.icon('extensions', 'sm'));
    chatMods.addEventListener('click', () => post({ type: 'command', command: 'overseer.mods' }));
    chatHost.querySelector('.chat-actions').append(chatGrid, chatMods);
  }


  /** The owner picked an Agent here: the host shows it in its own Agent view. */
  function selectRun(runId) {
    if (runId) post({ type: 'select', runId });
  }

  // Native layout changes can complete their command before keyboard focus returns.
  // Keep a restore request event-driven, bound to this reply, and subordinate to
  // a native picker or a newer user input. Never reveal the panel to satisfy it.
  let replyRestore;
  function restoreReplyFocus() {
    if (!replyRestore) return;
    if (mode !== 'chat' || selected !== replyRestore) { replyRestore = undefined; return; }
    if (!document.hasFocus()) return;
    replyRestore = undefined;
    if (document.getSelection()?.isCollapsed === false) return; // a selection in the chat stays copyable
    if ([document.body, chat.prompt].includes(document.activeElement) && !chat.prompt.disabled) chat.prompt.focus();
  }
  window.addEventListener('focus', () => { if (replyRestore) requestAnimationFrame(restoreReplyFocus); });
  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, () => { replyRestore = undefined; }, true);

  // ---------- Main area ----------
  function setMode(m, opts = {}) {
    if (!gridOnly && m === 'grid') { post({ type: 'command', command: 'overseer.toggleGrid', ...(opts.quiet ? { args: { open: true, restore: true } } : {}) }); return; }
    if (gridOnly) m = 'grid';
    if (m === 'chat') m = 'composer';
    mode = m;
    if (m !== 'chat') replyRestore = undefined;
    if (aside && m !== 'chat') setAside(false, { quiet: true });
    chatHost.hidden = m !== 'chat'; composerHost.hidden = !(m === 'composer' || (aside && m === 'chat')); gridHost.hidden = m !== 'grid';
    document.body.dataset.mode = m;
    if (m === 'composer') { composer.open(opts); }
    if (m === 'grid') { grid.open(); } else grid.close();
    post({ type: 'mode', mode: m, selected });
    persist();
  }

  function setAside(on, { quiet } = {}) {
    aside = !!on;
    document.body.dataset.aside = aside ? '1' : '';
    composerHost.hidden = !(mode === 'composer' || (aside && mode === 'chat'));
    if (!quiet) post({ type: 'asideShown', on: aside });
  }

  // ---------- New-agent composer (AC-59) and home's conversation with Overseer (AC-182) ----------
  const agents = () => state.runs.filter(r => !r.parent_run_id).sort((a, b) => (ACTIVE_STATUS.has(b.status) - ACTIVE_STATUS.has(a.status)) || (b.created_ms - a.created_ms)).map(r => ({ id: r.id, title: r.title, status: r.status, harness: r.harness, created: r.created_ms }));
  const ACTIVE_STATUS = new Set(['queued', 'starting', 'running', 'waiting_for_user', 'waiting_for_connection', 'waiting_for_memory']);
  const composer = window.OverseerComposer.create(composerHost, { post, agents, draft: saved.composerDraft, draftAccount: saved.composerDraftAccount, agentMentions: saved.agentMentions, recovery: saved.composerRecovery, targetState: saved.composerTarget, onTarget: target => vscode.setState({ ...(vscode.getState() || {}), composerTarget: target }), onDraft: (draft, agentMentions, composerDraftAccount, composerRecovery) => vscode.setState({ ...(vscode.getState() || {}), composerDraft: draft, composerDraftAccount, agentMentions, composerRecovery }) });
  const layers = (() => { try { return JSON.parse(document.body.dataset.layers || 'null'); } catch { return null; } })();
  const home = window.OverseerHome.create(composerHost, { post: m => { if (m.type === 'aside' && !m.on) setAside(false); post(m); }, getState: () => state, layers });

  // ---------- Grid (AC-58) ----------
  const grid = window.OverseerAgentGrid.create(gridHost, { post, open: runId => gridOnly ? post({ type: 'openAgent', runId }) : selectRun(runId, { focusChat: true }), getState: () => stateLoaded ? state : undefined,
    loadQuery: () => saved.gridQuery, saveQuery: query => vscode.setState({ ...(vscode.getState() || {}), gridQuery: query }),
    loadStates: () => saved.agentStates, saveStates: states => vscode.setState({ ...(vscode.getState() || {}), agentStates: states }),
    loadLayout: () => saved.gridLayout, saveLayout: layout => vscode.setState({ ...(vscode.getState() || {}), gridLayout: layout }) });

  // ---------- Pop out / Send back (standalone app only) ----------
  // Standalone: this window's identity, re-stamped by the host (also on the grid's Agent tiles).
  function stampOwner(owner) {
    if (typeof owner !== 'string' || !/^[a-f0-9]{24}$/.test(owner)) return;
    if (document.body.dataset.standaloneOwner !== undefined) document.body.dataset.standaloneOwner = owner;
    for (const frame of document.querySelectorAll('iframe.agent-surface')) {
      try { const body = frame.contentDocument?.body; if (body && body.dataset.standaloneOwner !== undefined) body.dataset.standaloneOwner = owner; } catch {}
    }
  }
  function windowButton(out) {
    let b = document.getElementById('ov-window');
    if (!b) {
      b = ui.iconButton(out ? 'screen-normal' : 'link-external', out ? 'Send back' : 'Pop out', { cls: 'sm ov-window' }); b.id = 'ov-window';
      b.addEventListener('click', () => post({ type: 'command', command: b.dataset.out === '1' ? 'overseer.windows.sendBack' : 'overseer.windows.popOut', args: gridOnly ? 'grid' : 'overseer' }));
    }
    b.dataset.out = out ? '1' : '';
    const label = out ? 'Send back' : 'Pop out';
    b.title = out ? (gridOnly ? 'Send the Agent grid back to the main window' : 'Send the chat back to the main window') : (gridOnly ? 'Pop the Agent grid out into its own window' : 'Pop the chat out into its own window');
    b.setAttribute('aria-label', label);
    const icon = b.querySelector('.codicon'); if (icon) icon.className = 'codicon codicon-' + (out ? 'screen-normal' : 'link-external');
    const anchor = gridOnly ? document.querySelector('.agent-grid-head') : document.getElementById('home-needs');
    if (anchor && b.parentElement !== (gridOnly ? anchor : anchor.parentElement)) { if (gridOnly) anchor.append(b); else anchor.before(b); }
    if (!anchor) setTimeout(() => windowButton(b.dataset.out === '1'), 300);
    if (gridOnly && anchor) {
      // The grid closes from its own header while it is in the main window; Agent grid opens it again.
      let close = document.getElementById('grid-close');
      if (!close) {
        close = ui.iconButton('close', 'Close the Agent grid', { cls: 'sm grid-close' }); close.id = 'grid-close';
        close.title = 'Close the Agent grid (Agent grid opens it again)';
        close.addEventListener('click', () => post({ type: 'command', command: 'overseer.toggleGrid', args: { close: true } }));
      }
      if (close.previousElementSibling !== b) b.after(close);
      close.hidden = !!out;
    }
  }

  // ---------- Messages ----------
  window.addEventListener('message', e => {
    const m = e.data;
    switch (m.type) {
      case 'state':
        state = m.state; stateLoaded = state.loaded !== false; if (m.selected && m.selected !== selected && mode !== 'composer') selected = m.selected;
        grid.onState(state); composer.onState(state); home.state();
        // The exact instant home first became ready, for startup measurement (STANDALONE-AC-10).
        if (document.body.dataset.ready !== '1') { try { performance.mark('overseer/homeReady'); } catch { /* timing only */ } }
        document.body.dataset.ready = '1';
        break;
      case 'mode': setMode(m.mode, m); break;
      case 'agentSurfaceResources': grid.resource?.(m.value); break;
      case 'agentSurfaceHTML': case 'agentSurfaceData': case 'agentSurfaceError': grid.surface?.(m); break;
      case 'gridVisibility': if (gridOnly) { if (m.visible) grid.open(); else grid.close(); } break;
      case 'gridPlace': grid.place(m.runId, m.edge); break;
      case 'gridReset': grid.reset(); break;
      // Standalone: the piece's one Pop out button, or Send back in its own window.
      case 'overseerWindow': stampOwner(m.owner); windowButton(!!m.out); break;
      case 'tracked': grid.setTracked(m.runId); break;
      case 'run': if (m.channel === 'grid') grid.run(m); else if (m.run.id === selected) chat.setRun(m); break;
      case 'history': if (m.channel === 'grid') grid.history(m); else if (m.root === selected) chat.history(m.events, m.truncated, saved.chat && saved.chat.runId === selected ? saved.chat : undefined); break;
      case 'events': if (m.channel === 'grid') grid.events(m.items); else chat.events(m.items.filter(x => x.root === selected)); break;
      case 'nativeAnswerStatus': case 'nativeRequestRefresh': case 'nativeRefreshFailed':
        grid.nativeStatus(m); if (m.run_id === selected) chat.conversation?.nativeStatus(m); break;
      case 'notice': if (m.scope === 'composer') composer.notice(m); else chat.notice(m.message, m.info); break;
      case 'raw': chat.raw(m.raw); break;
      case 'changes': if (m.runId === selected) chat.changes(m.changes); break;
      case 'appPreviewResult': chat.preview?.receive(m); break;
      case 'composerData': composer.data(m.data); break;
      case 'taskMode': composer.setTaskMode(m.mode); break;
      case 'followOverseerAgents': composer.setFollowOverseerAgents(m.on); break;
      case 'overseer': home.session(m.session); break;
      case 'swarmReview': home.swarmReview(m); break;
      case 'notices': home.notices(m.notices); break;
      case 'noticeStatus': home.noticeStatus(m.noticeId, m.message); break;
      case 'overseerPartial': home.partial(m.partial); break;
      case 'voice': home.voice(m.voice); grid.voiceTargets(m.targets || []); break;
      case 'voiceView': home.voiceView(m.m); break;
      case 'activity': home.activity(m.runs); break;
      case 'headAgent': home.headAgent(m.agent); break;
      case 'aside': setAside(false); if (m.on && m.runId) selectRun(m.runId); break;
      case 'overseerNotice': if (m.id) home.proposalStatus(m.id, m.message); else composer.notice(m); break;
      case 'composerTarget': setMode('composer'); composer.setTarget(m.target); post({ type: 'composerTargetSeen' }); break;
      case 'askOverseer': setMode('composer'); composer.askOverseer(m.text || '', { focus: !(m.focusBy < Date.now()) }); post({ type: 'askOverseerSeen' }); break;
      case 'documentText': window.OverseerDocuments.receive(m); break;
      case 'mentionFiles': if (m.scope === 'composer') composer.mentionFiles(m); else chat.mentionFiles(m); break;
      case 'slashCommands': if (m.scope === 'composer') composer.slashCommands(m); else chat.slashCommands(m); break;
      case 'queueEditResult': ui.queueEditResult(m); break;
      case 'sendResult': chat.sendResult(m); break;
      case 'chatModel': chat.chatModel(m); break;
      case 'runMode': chat.runMode(m); break;
      case 'accountAllowed': chat.accountAllowed(m); break;
      case 'measure': post({ type: 'measured', id: m.id, w: window.innerWidth, h: window.innerHeight }); break;
      case 'dashboard': document.body.dataset.dashboard = m.on ? '1' : ''; break;
      case 'focus': if (m.target === 'composer') { setMode('composer'); composer.focus?.(); } else if (m.target === 'chat') { if (m.restoreOnly) { replyRestore = selected; requestAnimationFrame(restoreReplyFocus); } else { replyRestore = undefined; chat.prompt.focus(); } } else if (m.target === 'native') chat.conversation?.nativeRequests?.focus(m.requestKey); break;
    }
  });

  // Keyboard: ⌘. stops, Escape leaves the grid; arrows handled per region.
  document.addEventListener('keydown', e => {
    // Escape while tracking returns to the grid alone (AC-105); otherwise it leaves the grid.
    if (e.key === 'Escape' && mode === 'grid' && !e.target.closest('input, textarea')) { if (grid.tracked()) post({ type: 'untrack' }); else if (gridOnly) post({ type: 'command', command: 'overseer.openCenter' }); else setMode('composer'); e.preventDefault(); }
  });

  // Read-only view of the dashboard's state for UI tests.
  window.__overseer = { state: () => state, mode: () => mode, selected: () => selected, home: () => home.current, aside: () => aside, gridResources: () => grid.resources?.() };
  setMode(mode, { quiet: true });
  post({ type: 'ready', ...(!gridOnly ? { primaryState: { mode, primaryChatRunId: null } } : {}) });
  // AC-305: the real window width (outerWidth is the window's, not this frame's), so the host can
  // hide the side bar when the window cannot hold it beside two editor groups.
  if (!gridOnly) {
    let reportedWidth = 0, widthTimer;
    const reportWidth = () => { const width = window.outerWidth || 0; if (width && Math.abs(width - reportedWidth) >= 8) { reportedWidth = width; post({ type: 'windowWidth', width }); } };
    window.addEventListener('resize', () => { clearTimeout(widthTimer); widthTimer = setTimeout(reportWidth, 150); });
    reportWidth();
  }
})();
