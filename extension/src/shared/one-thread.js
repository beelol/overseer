// A move between a cloud account and a local model reads like an account switch: one agent in the side bar and one chat, with only the Continuity card "Switched
// this agent to <harness> · <account>" between the runs. The daemon still starts a successor run
// (the model changes, daemon/src/handoff.rs `one_thread`); these say which runs are one thread.
// The Audit lists each run. The phone model has the same rule (phone/model/src/store.ts).
// Nothing required: test/unit/shared-modules.js.
'use strict';

/** A run on a local model (daemon/src/continuity.rs `is_local`). */
function isLocal(run) {
  return !!run && (run.harness === 'opencode-serve'
    || (run.harness === 'opencode' && run.profile_id === 'local-ollama')
    || (run.harness === 'codex' && run.profile_id === 'local-ollama-codex'));
}

/** The run a handoff started this one from (its `relation_source`), or undefined. */
function predecessorId(run) {
  const m = /^handoff from (\S+) \(/.exec((run && run.relation_source) || '');
  return m ? m[1] : undefined;
}

/** Whether the move from `before` to `after` is one thread: one side of it is a local model. */
function oneThread(before, after) {
  return !!before && !!after && (isLocal(before) || isLocal(after));
}

/** The earlier runs of the thread `runId` ends, oldest first (none for a run that started it). */
function earlierRuns(runOf, runId) {
  const out = [], seen = new Set([runId]);
  for (let run = runOf(runId); run;) {
    const id = predecessorId(run);
    const before = id && !seen.has(id) ? runOf(id) : undefined;
    if (!oneThread(before, run)) break;
    seen.add(id); out.unshift(before); run = before;
  }
  return out;
}

/** The prompt Overseer builds for a successor's first turn (daemon/src/handoff.rs `handoff_prompt`). */
const HANDOFF_PROMPT = /^You are continuing a task another agent started; /;

module.exports = { isLocal, predecessorId, oneThread, earlierRuns, HANDOFF_PROMPT };
