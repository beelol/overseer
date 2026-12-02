// The children of a run as the Agent view's message carries them (run-feed.js `runMessage`),
// shared with the phone's conversation parity helper. Nothing required: test/unit/shared-modules.js.
'use strict';

/** A run's descendants, each with only what the conversation draws. */
function runChildren(descendants) {
  return descendants.map(c => ({ id: c.id, title: c.title, status: c.status, parent: c.parent_run_id, evidence: c.relation_source }));
}

module.exports = { runChildren };
