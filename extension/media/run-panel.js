// Run panel webview: one chat filling the tab. State (run, view, scroll, draft) survives reloads.
(function () {
  const vscode = acquireVsCodeApi();
  window.OverseerUI?.ownerInput?.(m => vscode.postMessage(m));
  const runId = document.body.dataset.runId;
  const saved = vscode.getState() || {};
  const same = saved.runId === runId;
  const app = document.getElementById('app');
  let chat;
  const persist = () => chat && vscode.setState({ runId, ...chat.state() });
  chat = new window.OverseerChat(app, { post: m => vscode.postMessage(m), mode: 'panel', restored: saved, onState: persist });
  if (document.body.dataset.folderDeleted) chat.folderDeleted();
  chat.reset(runId);
  if (same && saved.view === 'log') chat.show('log');
  persist();
  window.addEventListener('message', e => {
    const m = e.data;
    if (m.type === 'run') chat.setRun(m);
    else if (m.type === 'history') chat.history(m.events, m.truncated, same ? saved : undefined);
    else if (m.type === 'events') chat.events(m.items);
    else if (m.type === 'nativeAnswerStatus' || m.type === 'nativeRequestRefresh' || m.type === 'nativeRefreshFailed') chat.conversation?.nativeStatus(m);
    else if (m.type === 'notice') chat.notice(m.message, m.info);
    else if (m.type === 'focusNative') chat.conversation?.nativeRequests?.focus(m.requestKey);
    else if (m.type === 'raw') chat.raw(m.raw);
    else if (m.type === 'changes') chat.changes(m.changes);
    else if (m.type === 'documentText') window.OverseerDocuments.receive(m);
    else if (m.type === 'appPreviewResult') chat.preview?.receive(m);
    else if (m.type === 'mentionFiles') chat.mentionFiles(m);
    else if (m.type === 'slashCommands') chat.slashCommands(m);
    else if (m.type === 'queueEditResult') window.OverseerUI.queueEditResult(m);
    else if (m.type === 'sendResult') chat.sendResult(m);
    else if (m.type === 'chatModel') chat.chatModel(m);
    else if (m.type === 'runMode') chat.runMode(m);
    else if (m.type === 'accountAllowed') chat.accountAllowed(m);
    else if (m.type === 'proposalStatus') chat.proposalStatus(m.id, m.text);
  });
  vscode.postMessage({ type: 'ready' });
})();
