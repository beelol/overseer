// Standalone: the selected Agent's Chat in its own window. The same renderer
// as the Agent view's Chat tab, with Send back in the chat's head in place of Pop out.
(function () {
  const vscode = acquireVsCodeApi();
  window.OverseerUI?.ownerInput?.(m => vscode.postMessage(m));
  const runId = document.body.dataset.runId;
  // The view's identity first (the native window coordinator's, and the chat's channel to the Agent),
  // so the chat's own ready, sent as it is created, finds its channel.
  vscode.postMessage({ type: 'ready', runId });
  const chat = window.OverseerAgentChat.create(document.getElementById('app'), { vscode, runId,
    restored: JSON.parse(document.body.dataset.agentChatState || '{}'),
    window: { out: true, shown: true, id: 'ov-window', click: () => vscode.postMessage({ type: 'overseerWindow', out: true }) } });
  window.addEventListener('message', event => {
    const m = event.data;
    if (m?.type === 'agentChatData' && m.runId === runId) chat.receive(m.message);
  });
  window.addEventListener('pagehide', () => chat.persist());
})();
