// AC-107's LIVE Talk to Overseer checks, proven with fixture data and no paid turn: the finished
// check finds Overseer's own run (hidden from the agents list) through its session, and the answer
// check fails on the failure texts a live turn has produced.
const assert = require('assert');
const { overseerRun, judgeAnswer, judgeRun } = require('../ui/talk-live-checks');

// A daemon that, like `state_for`, leaves the role-overseer run out unless include_hidden is set.
const overseer = { id: 'r-f268819a751d', title: 'Talk to Overseer', harness: 'claude', model: 'haiku', status: 'completed' };
const worker = { id: 'r-2401a6f9c8cf', title: 'Billing migration', harness: 'generic', status: 'running' };
const calls = [];
const ctl = (method, params = {}) => {
  calls.push([method, params]);
  if (method === 'overseer.session') return { run_id: overseer.id };
  if (method === 'state') return { runs: params.include_hidden ? [worker, overseer] : [worker] };
  throw Error(method);
};
assert.equal(ctl('state').runs.find(r => r.title === 'Talk to Overseer'), undefined, 'the old lookup by title finds nothing');
assert.deepEqual(overseerRun(ctl), overseer, 'the run is found through overseer.session and include_hidden');
assert(calls.some(([m, p]) => m === 'state' && p.include_hidden === true));
assert.equal(overseerRun(m => (m === 'overseer.session' ? {} : { runs: [overseer] })), undefined, 'no session run, no run');
assert.equal(overseerRun(m => (m === 'overseer.session' ? { run_id: 'r-other' } : { runs: [overseer] })), undefined, 'another session\'s run is not this one');

assert(judgeRun(overseer, 'claude').ok);
assert(!judgeRun(undefined, 'claude').ok);
assert(!judgeRun({ ...overseer, status: 'failed' }, 'claude').ok);
assert(!judgeRun({ ...overseer, harness: 'codex' }, 'claude').ok);

const question = 'What is everyone doing? One short sentence per agent.';
const started = { source: 'card', text: 'Started Billing migration (generic) in talk-live-repo', card: { kind: 'started' } };
const asked = { source: 'owner', surface: 'vscode', text: question };
const judge = (after, replies) => judgeAnswer({ messages: [started, asked, ...after], replies, question, agent: 'Billing migration' });

// The answer, as stored and as the view shows it.
const good = 'Billing migration (r-2401a6f9c8cf, running): no files changed and no messages yet, so I can\'t tell what it\'s doing beyond its title.';
assert(judge([{ source: 'overseer', text: good }], [good]).ok, 'the real live answer passes');
assert(judge([{ source: 'overseer', text: '**Billing migration** is running the migration.' }], ['Billing migration is running the migration.']).ok, 'Markdown in the reply is fine');

// The first attempt: the view showed the failure, and the old check passed on the card
// that names the agent. Every failure shape must fail.
const oauth = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const failures = {
  'a failure reply': [[{ source: 'overseer', text: oauth }], [oauth]],
  'a failure reply that names the agent': [[{ source: 'overseer', text: `Billing migration is running. ${oauth}` }], [`Billing migration is running. ${oauth}`]],
  'an API error': [[{ source: 'overseer', text: 'API Error: 529 Overloaded. Billing migration running.' }], ['API Error: 529 Overloaded. Billing migration running.']],
  'not logged in': [[{ source: 'overseer', text: 'Invalid API key · Please run /login' }], ['Invalid API key · Please run /login']],
  'a cannot-answer card': [[{ source: 'system', text: `Overseer cannot answer right now: ${oauth}.`, card: { kind: 'cannot_answer', reason: oauth } }], []],
  'a proposal that could not be made': [[{ source: 'overseer', text: '(The proposal could not be made: no agent r-x)' }], ['I couldn\'t do that: no agent r-x']],
  'no reply at all': [[], []],
  'a reply the view never showed': [[{ source: 'overseer', text: good }], []],
  'a reply that does not name the agent': [[{ source: 'overseer', text: 'One agent is running a task.' }], ['One agent is running a task.']],
  'a reply that does not say what it does': [[{ source: 'overseer', text: 'Billing migration exists.' }], ['Billing migration exists.']],
};
for (const [name, [after, replies]] of Object.entries(failures)) {
  const verdict = judge(after, replies);
  assert(!verdict.ok, `${name} must fail: ${JSON.stringify(verdict)}`);
}
// The card that names the agent is never an answer, even when nothing else came.
assert(!judgeAnswer({ messages: [asked, started], replies: [], question, agent: 'Billing migration' }).ok);
// The question must be in the conversation.
assert(!judgeAnswer({ messages: [{ source: 'overseer', text: good }], replies: [good], question, agent: 'Billing migration' }).ok);

console.log('Talk-live finds the hidden Overseer run and fails on failure text PASS');
