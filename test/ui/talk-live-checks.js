// The checks of the LIVE Talk to Overseer scenario (AC-107), kept apart so a unit test can prove
// them with fixture data and no paid turn (test/unit/talk-live-checks.js).
//
// Overseer's own conversation is a run with role `overseer` (Gate S, AC-181). `state` leaves it out
// of every agents list, so the run is found through `overseer.session`'s run_id and read from
// `state` with `include_hidden`, never by its title in the plain agents list.
function overseerRun(ctl) {
  const id = ctl('overseer.session').run_id;
  if (!id) return undefined;
  return (ctl('state', { include_hidden: true }).runs || []).find(r => r.id === id);
}

// Words that mean the harness or the account failed rather than answered: an expired login, an
// API error, a quota, a refused start. An answer that carries any of them is not an answer.
const FAILURE = /\b(?:failed|failure|error|unauthori[sz]ed|authenticat\w*|oauth|not (?:logged|signed) in|(?:log|sign) ?in again|expired|rate.?limit\w*|quota|could ?n[o']t (?:answer|start|run)|could not be (?:made|read)|cannot (?:answer|start|run)|overloaded|timed? ?out|permission denied|invalid api key|credit balance)\b/i;

// Is Overseer's reply to `question` a real answer that names `agent` and what it is doing?
// `messages` are the daemon's conversation (`overseer.session().messages`); `replies` are the reply
// texts the view shows (`.home-msg.from-overseer .home-text`). Both must agree: a reply in the
// daemon that the view never showed is not an answer the owner saw.
function judgeAnswer({ messages = [], replies = [], question, agent }) {
  const asked = messages.findIndex(m => m.source === 'owner' && String(m.text || '').includes(question));
  if (asked < 0) return { ok: false, reason: 'the question never reached the conversation' };
  const after = messages.slice(asked + 1);
  const cannot = after.find(m => (m.card && m.card.kind === 'cannot_answer') || (m.source === 'system' && /cannot answer/i.test(m.text || '')));
  if (cannot) return { ok: false, reason: 'Overseer could not answer', text: cannot.text };
  const reply = after.filter(m => m.source === 'overseer' && !m.card).map(m => String(m.text || '').trim()).filter(Boolean).pop();
  if (!reply) return { ok: false, reason: 'no reply from Overseer' };
  const failure = FAILURE.exec(reply);
  if (failure) return { ok: false, reason: `the reply is a failure ("${failure[0]}")`, text: reply };
  // The view renders Markdown, so compare letters and digits only.
  const bare = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const head = bare(reply).slice(0, 32);
  const shown = replies.some(t => head && bare(t).includes(head));
  if (!shown) return { ok: false, reason: 'the view does not show the reply', text: reply };
  const named = reply.toLowerCase().includes(agent.toLowerCase());
  // What it is doing, said beyond the agent's own name ("Billing migration" alone says nothing).
  const doing = /running|working|migrat/i.test(reply.split(new RegExp(agent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')).join(' '));
  if (!named || !doing) return { ok: false, reason: named ? 'the reply does not say what the agent is doing' : 'the reply does not name the agent', text: reply };
  return { ok: true, text: reply };
}

// Did the one live turn finish on the chosen harness? The run's status can lag the reply.
function judgeRun(run, harness) {
  if (!run) return { ok: false, reason: 'no Overseer run in state' };
  if (run.harness !== harness) return { ok: false, reason: `ran on ${run.harness}, not ${harness}` };
  if (run.status !== 'completed') return { ok: false, reason: `run is ${run.status}` };
  return { ok: true };
}

module.exports = { overseerRun, judgeAnswer, judgeRun, FAILURE };
