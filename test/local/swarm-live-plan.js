'use strict';

const REQUIRED_SAMPLES = 5;

function stopAcknowledged(status) {
  return status === 'stopping' || status === 'stopped';
}

function daemonOwned(childPid, daemonPid, childExitCode) {
  return Number.isSafeInteger(childPid) && childPid === daemonPid && childExitCode === null;
}

function targetObjective(recovery) {
  const recoveryContract = recovery ? [
    'Each worker brief must include the exact instruction: Before creating your evidence file, run `sleep 120` exactly once so recovery and cancellation can be observed.',
    'If either dispatch is refused: Do not use swarm_work_here or perform either job in the director; report the refusal and end the turn.',
  ] : [];
  return [
    'Plan exactly two independent jobs and dispatch both concurrently. Do not perform either job in the director.',
    'Job alpha reads the first heading from README.md and creates ALPHA.md containing exactly that heading.',
    'Job beta reads the Marker value from README.md and creates BETA.md containing exactly that value.',
    ...recoveryContract,
    'Each worker must verify its own file and report evidence. Accept both results, integrate both files, verify them, and complete.',
  ].join(' ');
}

function attributionCheck({ before, after, run, runs, settle_ms }) {
  if (!before || !after || !run || !Number.isSafeInteger(run.created_ms)
      || !Number.isSafeInteger(run.ended_ms)) {
    return { passed: false, reason: 'reading_missing' };
  }
  if (before.observed_ms > run.created_ms) return { passed: false, reason: 'before_reading_not_prior' };
  if (after.observed_ms < run.ended_ms + settle_ms) {
    return { passed: false, reason: 'reporting_not_settled' };
  }
  const others = (runs || []).filter(other => other.id !== run.id
    && other.created_ms <= after.observed_ms
    && (other.ended_ms === null || other.ended_ms === undefined || other.ended_ms >= before.observed_ms));
  if (others.length) return { passed: false, reason: 'overlapping_work' };
  if (!Array.isArray(before.windows) || !before.windows.length
      || before.windows.length !== after.windows?.length) {
    return { passed: false, reason: 'window_scope_changed' };
  }
  const movement_milli = [];
  const scope = value => [value.bucket_id, value.window, value.model || null,
    value.model_family || null, value.plan_type, value.duration_mins, value.reset_ms];
  for (let index = 0; index < before.windows.length; index++) {
    const earlier = before.windows[index];
    const later = after.windows[index];
    if (JSON.stringify(scope(earlier)) !== JSON.stringify(scope(later))
        || !Number.isFinite(earlier.used_percent) || !Number.isFinite(later.used_percent)
        || earlier.reset_ms <= after.observed_ms) {
      return { passed: false, reason: 'window_scope_changed' };
    }
    const movement = later.used_percent - earlier.used_percent;
    if (movement < 0) return { passed: false, reason: 'meter_decreased' };
    movement_milli.push(Math.ceil(Math.round(movement * 1_000_000) / 1000));
  }
  return { passed: true, movement_milli };
}

function passedOrdinals(rows, stage) {
  const passed = new Set();
  for (const row of rows || []) {
    if (!Number.isSafeInteger(row.ordinal) || row.ordinal < 1) {
      throw new Error(`${stage} evidence has an invalid ordinal`);
    }
    if (row.passed === true && passed.has(row.ordinal)) {
      throw new Error(`duplicate ${stage} ordinal ${row.ordinal}`);
    }
    if (row.passed === true) passed.add(row.ordinal);
  }
  return passed;
}

function nextAttempt(rows, ordinal, scenario = null) {
  return (rows || []).filter(row => row.ordinal === ordinal
    && (scenario === null || row.scenario === scenario)).length + 1;
}

function firstMissing(passed) {
  for (let ordinal = 1; ordinal <= REQUIRED_SAMPLES; ordinal++) {
    if (!passed.has(ordinal)) return ordinal;
  }
  return null;
}

function nextStep(evidence) {
  const agent = firstMissing(passedOrdinals(evidence.agent, 'agent'));
  if (agent !== null) return { stage: 'agent', ordinal: agent,
    attempt: nextAttempt(evidence.agent, agent), paid_attempts: 1 };
  const director = firstMissing(passedOrdinals(evidence.director, 'director'));
  if (director !== null) return { stage: 'director', ordinal: director,
    attempt: nextAttempt(evidence.director, director), paid_attempts: 1 };
  const targets = evidence.target || [];
  passedOrdinals(targets, 'target');
  const scenarios = new Set(targets.filter(row => row.passed === true).map(row => row.scenario));
  if (!scenarios.has('two-worker')) {
    return { stage: 'target', scenario: 'two-worker', ordinal: 1,
      attempt: nextAttempt(targets, 1, 'two-worker'), paid_attempts: 1 };
  }
  if (!scenarios.has('recovery-cancel')) {
    return { stage: 'target', scenario: 'recovery-cancel', ordinal: 2,
      attempt: nextAttempt(targets, 2, 'recovery-cancel'), paid_attempts: 1 };
  }
  return { stage: 'done', ordinal: null, paid_attempts: 0 };
}

module.exports = { REQUIRED_SAMPLES, nextStep, attributionCheck, stopAcknowledged, daemonOwned,
  targetObjective };
