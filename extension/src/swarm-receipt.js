// Keep chat and the Agents tree on the same daemon decision. Raw errors and
// tool arguments stay in Agent view, outside the summary and notifications.
function directorRoute(director) {
  const harness = { opencode: 'OpenCode', 'opencode-serve': 'OpenCode', codex: 'Codex',
    'codex-app': 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' }[director?.harness];
  return [harness, director?.model].filter(Boolean).join(' · ');
}

function planning(benefit) {
  if (!benefit?.decision) return '';
  const parts = [benefit.decision];
  const why = { local_deadline_exceeded: 'estimate exceeds time left', local_claims_required: 'file scope missing',
    resource_conflict: 'overlapping edits', beneficial: 'expected to save time' }[benefit.reason];
  parts.push(why || (benefit.reason || 'reason unknown').replaceAll('_', ' '));
  if (Number.isSafeInteger(benefit.estimated_ms) && Number.isSafeInteger(benefit.remaining_ms)) {
    const seconds = ms => (ms / 1000).toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' s';
    parts.push(seconds(benefit.estimated_ms) + ' estimated', seconds(benefit.remaining_ms) + ' left at planning');
  }
  if (benefit.timing_source === 'worker_wait_budget') parts.push('using worker wait budget');
  if (benefit.timing_source === 'recent_local_workers') parts.push('using recent worker times');
  return parts.join(' · ');
}

function summary(run) {
  const lines = [];
  const route = directorRoute(run.director);
  if (route) lines.push('Director · ' + route);
  if (run.benefit?.decision) lines.push('Plan · ' + planning(run.benefit));
  const stopped = ['failed', 'stalled', 'waiting', 'blocked'].includes(run.status);
  if (stopped && run.benefit?.decision !== 'blocked') {
    const admission = run.capacity?.last_admission;
    const lastBlock = admission?.status === 'blocked' && admission.reason;
    const reason = lastBlock || run.waiting_reason || run.stall_reason || run.stop_reason;
    if (reason) lines.push(reason === 'director_termination_unknown'
      ? 'Director stopped without a confirmed outcome' : String(reason).replaceAll('_', ' '));
  }
  if (Number.isSafeInteger(run.active_worker_processes)) {
    const count = run.active_worker_processes;
    lines.push(count + ' active ' + (count === 1 ? 'worker' : 'workers') +
      (Number.isSafeInteger(run.job_counts?.total) ? ' · ' + (run.job_counts.by_status?.accepted || 0) + ' of ' + run.job_counts.total + ' jobs accepted' : ''));
  }
  return lines.join('\n');
}

module.exports = { directorRoute, planning, summary };
