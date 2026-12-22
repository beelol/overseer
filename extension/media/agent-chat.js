// Reuses the shipped chat renderer inside an Agent view; no second primary conversation.
(function (global) {
  function create(root, { vscode, runId, restored: hostState, window: windowOptions }) {
    const saved = vscode.getState()?.agentChat;
    const restored = saved?.runId === runId ? saved : hostState?.runId === runId ? hostState : undefined;
    let chat, pendingFocus, initialized = false, historyReady = false;
    let position = { scrollTop: restored?.scrollTop || 0, stick: restored?.stick !== false };
    const visible = () => root.clientHeight > 0 && global.document.visibilityState !== 'hidden';
    const state = () => {
      const value = { runId, ...chat.state() };
      if (visible() && historyReady) position = { scrollTop: value.scrollTop, stick: value.stick };
      return { ...value, ...position };
    };
    const persist = () => { if (chat && initialized) {
      const value = state();
      vscode.setState({ ...(vscode.getState() || {}), agentChat: value });
      vscode.postMessage({ type: 'agentChatState', runId, state: value });
    } };
    const post = message => vscode.postMessage({ type: 'agentChatAction', runId, message });
    chat = new global.OverseerChat(root, { mode: 'panel', restored, idPrefix: 'agent-chat-', post, onState: persist });
    chat.reset(runId);
    if (restored?.view === 'log') chat.show('log');
    if (chat.reviewBtn) chat.reviewBtn.hidden = true; // Diffs is already a sibling tab.
    // Standalone: the chat's one window button, Pop out in the Agent view, Send back in its own window.
    let windowButton;
    if (windowOptions && chat.reviewBtn) {
      windowButton = global.OverseerUI.iconButton(windowOptions.out ? 'screen-normal' : 'link-external', windowOptions.out ? 'Send back' : 'Pop out', { cls: 'agent-chat-window' });
      windowButton.id = windowOptions.id || 'agent-chat-window';
      windowButton.title = windowOptions.out ? 'Send this chat back to the Agent view' : "Pop this Agent's chat out into its own window";
      windowButton.hidden = !windowOptions.shown;
      windowButton.addEventListener('click', () => windowOptions.click());
      chat.reviewBtn.after(windowButton);
    }
    initialized = true;
    const focusRequest = () => {
      if (visible() && pendingFocus && chat.conversation?.nativeRequests?.items?.has(pendingFocus)) {
        chat.conversation.nativeRequests.focus(pendingFocus); pendingFocus = undefined;
      }
    };
    const activate = () => {
      if (visible() && historyReady) {
        chat.stick = position.stick;
        if (position.stick) chat.toBottom(); else chat.scroll.scrollTop = position.scrollTop;
        focusRequest();
      }
    };
    // The first run message restores any earlier draft before we append a review.
    let pendingQuote;
    function comment(id, quote) {
      if (id !== runId) return;
      if (!chat.msg) { pendingQuote = quote; return; }
      if (chat.asking) return chat.notice('Answer the permission request before commenting on a change.');
      if (chat.replyTo) return chat.notice('Answer the pending question before commenting on a change.');
      if (chat.draftGuard?.hidden === false) return chat.notice('Finish or clear the held draft before commenting on a change.');
      if (!chat.canSend || chat.deleted) return chat.notice(chat.replyPlaceholder || 'This agent cannot take a comment.');
      chat.show('conv');
      const prompt = chat.prompt;
      const end = prompt.value.length;
      prompt.setRangeText((end ? '\n\n' : '') + quote + '\n\n', end, end, 'end');
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
      focusComposer();
      prompt.scrollTop = prompt.scrollHeight;
    }
    const receive = message => {
      if (message.type === 'run' && message.run?.id === runId) {
        chat.setRun(message);
        if (pendingQuote) { comment(runId, pendingQuote); pendingQuote = undefined; }
      }
      else if (message.type === 'history' && message.root === runId) {
        historyReady = false;
        chat.history(message.events, message.truncated, position);
        historyReady = true; activate();
      }
      else if (message.type === 'events') chat.events(message.items.filter(item => item.root === runId));
      else if (message.type === 'nativeAnswerStatus' || message.type === 'nativeRequestRefresh' || message.type === 'nativeRefreshFailed') {
        if (!message.run_id || message.run_id === runId) chat.conversation?.nativeStatus(message);
      } else if (message.type === 'focusNative') pendingFocus = message.requestKey;
      else if (message.type === 'notice') chat.notice(message.message, message.info);
      else if (message.type === 'raw') chat.raw(message.raw);
      else if (message.type === 'changes' && message.runId === runId) chat.changes(message.changes);
      else if (message.type === 'documentText') window.OverseerDocuments.receive(message);
      else if (message.type === 'appPreviewResult') chat.preview?.receive(message);
      else if (message.type === 'mentionFiles') chat.mentionFiles(message);
      else if (message.type === 'slashCommands') chat.slashCommands(message);
      else if (message.type === 'queueEditResult') global.OverseerUI.queueEditResult(message);
      else if (message.type === 'sendResult') chat.sendResult(message);
      else if (message.type === 'chatModel') chat.chatModel(message);
      else if (message.type === 'runMode') chat.runMode(message);
      else if (message.type === 'accountAllowed') chat.accountAllowed(message);
      else if (message.type === 'proposalStatus') chat.proposalStatus(message.id, message.text);
      focusRequest();
    };
    post({ type: 'ready' });
    const showWindowButton = shown => { if (windowButton) windowButton.hidden = !shown; };
    /** The keyboard goes to the composer (the open Chat tab activated again), when there is one to type in. */
    const focusComposer = () => {
      const prompt = chat.prompt;
      if (!prompt || prompt.disabled || prompt.hidden || !visible()) return false;
      prompt.focus();
      return true;
    };
    return { receive, state, persist, activate, showWindowButton, focusComposer, comment };
  }
  global.OverseerAgentChat = { create };
})(typeof window === 'object' ? window : globalThis);
