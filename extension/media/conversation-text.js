// The conversation's words and tables (AC-43, AC-55), with no DOM: the titles of errors, what was
// done from a phone, the events a chat keeps quiet, the card icons, and reading a tool's input.
// conversation.js draws with them; the phone's model and its parity tests load the same file.
// (UMD: `require` in Node, `window.OverseerConversationText` in a webview, before conversation.js.)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OverseerConversationText = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Error classes that mean the account's usage limit or a provider's rate limit (B5).
  const LIMIT = new Set(['rate_limit', 'quota']);
  const ERROR_TITLES = { auth: 'Signed out', rate_limit: 'Rate limited', quota: 'Usage limit reached', network: 'Connection problem' };
  const SPAWN_TOOLS = /^(Agent|Task|task|collab:spawn_agent|spawn_agent)$/;
  // `push` is the daemon's record of what it told the phones: it stays in the event log.
  const QUIET = new Set(['mods_applied', 'mods_changed', 'session', 'task_created', 'reattached', 'interrupt_requested', 'workspace_removed', 'background_notice', 'daemon_stopping', 'status', 'usage', 'overseer_tool_call', 'overseer_action', 'repo_added', 'outside_area', 'going_in_circles', 'check_in_started', 'watch_wake', 'watcher_started', 'watch_capped', 'watch_copy_removed', 'oversight_moved', 'dispatch', 'area', 'conflict', 'conflict_closed', 'push', 'trouble', 'native_request_diagnostic', 'harness_commands', 'context', 'auto_quota', 'local_idle',
    // Bookkeeping drawn elsewhere or nowhere (review of every kind the daemon emits):
    // Auto's account and budget records, the run's own housekeeping, Swarm and review records,
    // goals (the goal card), and daemon-wide events (devices, gateway, pairing, settings).
    'auto_account_timeout', 'auto_account_unknown', 'auto_execution_budget_exhausted', 'handoff_created', 'turn_replaced', 'quota',
    'managed_child_created', 'managed_child_interrupt_failed', 'managed_child_result_available', 'account_groups',
    'goal_check', 'goal_cleared', 'goal_set', 'goal_state', 'review_mark', 'review_reject', 'review_seen', 'task_archived', 'task_mode',
    'swarm_attention', 'swarm_audit_source_changed', 'swarm_completed', 'swarm_route_decision', 'swarm_tool_call', 'client_preferences', 'daemon_started',
    'device_paired', 'device_revoked', 'device_scope', 'gateway_address_request', 'gateway_sessions', 'gateway_state', 'mlx_install', 'mlx_server',
    'overseer_chat_tools', 'overseer_level', 'overseer_queue_changed', 'overseer_session', 'overseer_turn_processed', 'pairing_closed', 'pairing_opened', 'pairing_request', 'power', 'profile', 'voice_settings']);
  // What was done from a phone, in the owner's words (the event names the phone as its source).
  const FROM_PHONE = { 'run.follow_up': 'Message', 'run.permission': 'Answered', 'run.interrupt': 'Stopped', 'task.create': 'Started' };
  // What Overseer and the daemon do to an agent, as one quiet line each in its chat (AC-199).
  const CARD_ICON = { started: 'rocket', report: 'note', ask: 'question', answer: 'comment', claim: 'symbol-folder', done: 'check', finding: 'eye', watch: 'eye', watch_ended: 'eye-closed', withdrawn: 'discard', cannot_answer: 'warning', conflict: 'warning', needs: 'warning' };

  function parseInput(v) {
    if (v && typeof v === 'object') return v;
    const s = String(v || '');
    try { const j = JSON.parse(s); if (j && typeof j === 'object') return j; } catch { /* truncated or not JSON */ }
    const out = {};
    for (const k of ['file_path', 'path', 'command', 'pattern', 'description', 'url', 'query', 'prompt', 'notebook_path']) {
      const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`).exec(s);
      if (m) out[k] = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"');
    }
    return out;
  }
  const lines = t => (t ? String(t).split('\n').length - (String(t).endsWith('\n') ? 1 : 0) : 0);
  const host = u => { try { return new URL(u).host; } catch { return u; } };

  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** "3:00 PM", "tomorrow 3:00 PM" or "Mon, Dec 14 3:00 PM": the daemon writes the same (handoff.rs reset_clock). */
  function resetClock(ms, now = Date.now()) {
    const d = new Date(ms), today = new Date(now);
    const time = `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
    if (d.toDateString() === today.toDateString()) return time;

    const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;

    return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()} ${time}`;
  }

  return { LIMIT, ERROR_TITLES, SPAWN_TOOLS, QUIET, FROM_PHONE, CARD_ICON, parseInput, lines, host, resetClock };
});
