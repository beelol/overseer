// Which daemon events change the `state` summary (the lists every view reads).
'use strict';

// These carry all that changed: the agent's chat, tile and activity line read the event itself.
const OWN_NEWS = new Set(['output', 'tool', 'tool_result', 'context', 'file_activity', 'raw_unparsed']);

/** Whether the lists must be read again after this event. */
function changesState(event) {
  if (!event || OWN_NEWS.has(event.kind)) return false;

  // A request the daemon answered by itself never waited for the owner.
  if (event.kind === 'permission' && event.payload?.auto_allowed) return false;

  return true;
}

module.exports = { changesState, OWN_NEWS };
