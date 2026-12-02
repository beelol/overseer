// A message handed back to the owner's reply box (Rewind and Fork, standalone audit G4): the
// rewound message in the same agent's chat, or the forked-from message in the new agent's chat.
// Each draft has its own id, so a chat fills it in once, whichever surface shows that agent first
// (its own tab, the Agent view or the dashboard), and drafts nobody opened expire.
const KEEP_MS = 10 * 60 * 1000;
const drafts = new Map(); // run id -> { id, text, at }
let next = 0;

function put(runId, text, now = Date.now()) {
  if (!runId || typeof text !== 'string' || !text.trim()) return undefined;
  const draft = { id: `${now}-${++next}`, text, at: now };
  drafts.set(runId, draft);
  return draft;
}

function get(runId, now = Date.now()) {
  const draft = drafts.get(runId);
  if (draft && now - draft.at > KEEP_MS) { drafts.delete(runId); return undefined; }
  return draft ? { id: draft.id, text: draft.text } : undefined;
}

/** The owner sent a message: a draft handed back earlier is done with. */
function drop(runId) { drafts.delete(runId); }

module.exports = { put, get, drop, KEEP_MS };
