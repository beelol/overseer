// Plain, shared words for durable agent and Overseer goals (AC-224/225).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.OverseerGoalText = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LABEL = {
    working: 'Working', done: 'Done', stuck: 'Stuck', waiting_on_you: 'Waiting on you',
    cleared: 'Cleared', paused: 'Paused', partial: 'Partly done',
  };
  const ICON = {
    working: 'target', done: 'pass', stuck: 'warning', waiting_on_you: 'bell-dot',
    cleared: 'circle-slash', paused: 'debug-pause', partial: 'warning',
  };
  function state(goal) { return LABEL[goal && goal.state] || 'Goal'; }
  function icon(goal) { return ICON[goal && goal.state] || 'target'; }
  function reason(goal) { return String(goal && goal.reason || '').trim(); }
  function summary(goal) {
    if (!goal) return '';
    return [state(goal), String(goal.condition || '').trim(), reason(goal)].filter(Boolean).join(' · ');
  }
  function when(ms) {
    if (!Number.isSafeInteger(ms) || ms <= 0) return '';
    const elapsed = Math.max(0, Date.now() - ms);
    if (elapsed < 60_000) return 'just now';
    const minutes = Math.floor(elapsed / 60_000);
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? '' : 's'} ago`;
  }
  return { LABEL, ICON, state, icon, reason, summary, when };
});
