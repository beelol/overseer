// A request from an agent's tool, as its card and the Needs you tooltip say it (the page as
// rendered: no app, no daemon):
//   - the heading names the tool and what it wants, in plain words, for every request family;
//   - once answered, the card is one line saying what was decided and by whom, with nothing to
//     press and no internal words;
//   - one the agent no longer needs says so.
// The tools' names, servers and sites come from the recorded request frames
// (fixtures/transcripts/ac274/native-vectors.json), shaped as the daemon's projection.rs shows them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const root = path.resolve(__dirname, '../..');
const vectors = JSON.parse(fs.readFileSync(path.join(root, 'fixtures/transcripts/ac274/native-vectors.json'), 'utf8'));
const frame = name => vectors.find(v => v.name === name);

/** The public card of a recorded request: its capability is the tool's own name, else its family. */
function shown(name, family, extra = {}) {
  const vector = frame(name);
  const params = vector.request.request || vector.request.params;
  const capability = { name: params.tool_name || family };
  if (params.tool_kind) capability.kind = params.tool_kind;
  const server = params.mcp_server || params.serverName || params.mcp_server_name;
  if (server) capability.server = server;
  return { key: name, revision: 1, run_id: 'run-a', process_run_id: 'run-a', family, lifecycle: 'pending', reason_code: 'ready',
    default_to_no: false, suppress_always: false, bool_compatible: ['tool', 'command', 'file'].includes(family),
    capability, agent: { run_id: 'run-a', harness: vector.harness },
    choices: [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once', scope: { lifetime: 'once' } }, { key: 'choice-1', label: 'Decline', effect: 'deny' }], ...extra };
}
const site = new URL(frame('codex_elicitation_url_decline').request.params.url).host;
const turnDown = [{ key: 'choice-0', label: 'Decline', effect: 'deny' }, { key: 'choice-1', label: 'Cancel', effect: 'cancel' }];
const FAMILIES = [
  [shown('claude_allow_once', 'tool', { target: '/fixture/work/a.txt' }), 'Claude Code asks to use Write'],
  [shown('command_command_accept', 'command', { target: 'printf fixture' }), 'Codex asks to run a command'],
  [shown('file_accept', 'file', { target: '/fixture/work' }), 'Codex asks to change files'],
  [shown('permissions_turn', 'permissions'), 'Codex asks for more access'],
  [shown('codex_question_id', 'questions', { choices: [{ key: 'choice-0', label: 'Submit answers', effect: 'submit' }] }), 'Codex has a question'],
  [shown('codex_elicitation_form_decline', 'form', { choices: [{ key: 'choice-0', label: 'Submit form', effect: 'submit' }, ...turnDown] }), 'Codex asks for details for mcp-fixture'],
  [shown('codex_elicitation_openai_form_decline', 'external_form', { reason_code: 'external_authority_unqualified', choices: turnDown }), 'Codex asks for a form for mcp-fixture that Overseer cannot show'],
  [shown('codex_elicitation_url_decline', 'url', { reason_code: 'external_authority_required', external_step: { kind: 'url', label: 'Open required step', site }, choices: turnDown }), 'Codex asks you to open site-a.test for mcp-fixture'],
  [shown('codex_elicitation_openai_userVerification_decline', 'verification', { reason_code: 'external_authority_unqualified', choices: turnDown }), 'Codex asks you to confirm it is you for mcp-fixture'],
  [shown('claude_unknown_dialog_no_cancel', 'unsupported', { lifecycle: 'unsupported', reason_code: 'unsupported_native_kind', choices: [] }), 'Claude Code asks something Overseer cannot answer yet'],
];
const INTERNAL = /\bnative\b|harness|daemon|external_|_request|\b(?:url|tool|form|file|command|permissions|verification) request\b/i;

const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'notice-model.js', 'notice-card.js', 'plain-words.js', 'pending-requests.js']) window.eval(fs.readFileSync(path.join(root, 'extension/media', name), 'utf8'));
  const M = window.OverseerNoticeModel;
  const host = window.document.getElementById('host');
  const posted = [];
  const cards = () => new window.OverseerNativeRequests(host, message => posted.push(JSON.parse(JSON.stringify(message))), 'run-a');
  const card = key => host.querySelector(`[data-native-request="${key}"]`);

  // ---------- The heading, for every family.
  {
    const requests = cards();
    requests.snapshot(FAMILIES.map(([request]) => request));
    for (const [request, heading] of FAMILIES) {
      const el = card(request.key);
      assert.equal(el.querySelector('h3').textContent, heading, `${request.family}: the heading names the tool and what it wants`);
      assert.doesNotMatch(el.textContent, INTERNAL, `${request.family}: no internal words on the card`);
      assert.equal(el.getAttribute('aria-label'), 'Request from the agent');
    }
    assert.match(card('claude_allow_once').textContent, /browser-fixture/, "the tool's server shows where the heading does not say it");
    assert.match(card('codex_elicitation_url_decline').textContent, /Approval stays with site-a\.test/);
    assert.match(card('codex_elicitation_openai_form_decline').textContent, /needs an external approval that Overseer cannot give/);
    assert.match(card('claude_unknown_dialog_no_cancel').textContent, /answer this step in Claude Code itself/);
    requests.dispose();

    // One question with options is the agent asking; its tool name says nothing more.
    const question = cards();
    const field = { key: 'field-0', label: 'Which option?', header: 'Choice', type: 'string', required: true, multiple: false, options: [{ key: 'option-0', label: 'A', description: 'First' }, { key: 'option-1', label: 'B', description: 'Second' }] };
    question.snapshot([shown('claude_question_text', 'questions', { input: { kind: 'questions', fields: [field] }, choices: [{ key: 'choice-0', label: 'Submit answers', effect: 'submit' }] })]);
    assert.equal(card('claude_question_text').querySelector('h3').textContent, 'Claude Code asks');
    assert.doesNotMatch(card('claude_question_text').textContent, /AskUserQuestion/);
    question.dispose();

    // A plan to approve, and a tool of an MCP server, by their plain names.
    assert.equal(M.requestAsks({ family: 'tool', capability: { name: 'ExitPlanMode' }, preview: { kind: 'plan', text: '# Plan' } }), 'asks to start its plan');
    assert.equal(M.requestAsks({ family: 'tool', capability: { name: 'mcp__overseer__propose' } }), 'asks to use propose (Overseer)');
    assert.equal(M.requestAsks({ family: 'url', capability: { name: 'url' } }), 'asks you to open a web page');
    console.log(`PASS heading: the tool and what it wants, in plain words, for ${FAMILIES.length} request families`);
  }

  // ---------- Allow once: the card becomes one line.
  {
    const requests = cards();
    const asked = shown('claude_allow_once', 'tool', { target: '/work/shop-api/CHANGELOG.md' });
    requests.root = '/work/shop-api';
    requests.snapshot([asked]);
    const el = card(asked.key);
    assert.equal(el.querySelectorAll('[data-native-choice]:not(:disabled)').length, 2);
    posted.length = 0;
    el.querySelector('[data-native-choice="choice-0"]').click();
    assert.deepEqual(posted, [{ type: 'nativeAnswer', request_key: asked.key, revision: 1, answer: { kind: 'choice', choice_key: 'choice-0' } }]);
    assert.equal(el.querySelector('.native-status').textContent, 'Sending your answer…');

    const owner = { origin: 'local_owner' }, decided = { effect: 'allow_once', label: 'Allow once' };
    const change = (revision, lifecycle, reason_code, extra = {}) => requests.update({ ...asked, revision, lifecycle, reason_code, actor: owner, decided, ...extra });
    change(2, 'claimed', 'answer_claimed');
    assert.match(el.textContent, /Answer being checked/);

    for (const [revision, lifecycle, reason] of [[3, 'answered_awaiting_native', 'written'], [4, 'native_resolved', 'native_resolved']]) {
      change(revision, lifecycle, reason);
      assert.ok(el.classList.contains('native-settled'), `${lifecycle}: the card collapses`);
      assert.equal(el.children.length, 1, 'to one line');
      assert.equal(el.querySelector('.native-settled-decision').textContent, 'You allowed this once');
      assert.equal(el.querySelector('.native-settled-what').textContent, 'Claude Code asked to use Write: CHANGELOG.md');
      assert.equal(el.querySelectorAll('button, input, select').length, 0, 'no dead buttons');
      assert.doesNotMatch(el.textContent, /native|resolved|written|Allow once|Decline/i, 'no internal words, no choices');
      assert.equal(el.dataset.noticeResolved, lifecycle);
    }
    requests.dispose();

    // A command a tool asks to run stays on the line, squashed to one.
    const command = cards();
    const bash = shown('claude_allow_once', 'tool', { capability: { name: 'Bash' }, preview: { kind: 'command', text: 'cd web &&\n  npm test', exact: true } });
    command.snapshot([{ ...bash, revision: 2, lifecycle: 'native_resolved', reason_code: 'native_resolved', actor: owner, decided }]);
    assert.equal(card(bash.key).textContent, 'You allowed this onceClaude Code asked to use Bash: cd web && npm test');
    command.dispose();
    console.log('PASS allowed: the card is one line, "You allowed this once", with nothing to press');
  }

  // ---------- Who decided what.
  {
    const asked = shown('command_command_accept', 'command', { target: 'printf fixture' });
    const said = (extra, lifecycle = 'native_resolved') => M.settledWords({ ...asked, lifecycle, ...extra });
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'deny', label: 'Decline' } }), 'You denied this');
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'cancel', label: 'Cancel' } }), 'You cancelled this');
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'allow_session', label: 'Allow for this native session' } }), 'You allowed this for the session');
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'policy_amendment', label: "Allow, and don't ask again in this project" } }), 'You chose "Allow, and don\'t ask again in this project"');
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'policy_amendment', label: 'Apply the offered native tool policy' } }), 'You allowed this and set the rule it offered');
    assert.equal(said({ actor: { origin: 'local_owner' }, decided: { effect: 'submit', label: 'Submit answers' } }), 'You answered this');
    const plan = { preview: { kind: 'plan', text: '# Plan', exact: true }, actor: { origin: 'local_owner' } };
    assert.equal(said({ ...plan, decided: { effect: 'allow_once', label: 'Approve the plan' } }), 'You approved the plan');
    assert.equal(said({ ...plan, decided: { effect: 'deny', label: 'Keep planning' } }), 'You chose to keep planning');
    assert.equal(said({ actor: { origin: 'device', device_id: 'd-1' }, decided: { effect: 'deny' } }), 'You denied this from the phone');
    assert.equal(said({ actor: { origin: 'confirmed_voice' }, decided: { effect: 'allow_once' } }), 'You allowed this once by voice');
    assert.equal(said({ actor: { origin: 'confirmed_overseer', proposal: 'p-1' }, decided: { effect: 'allow_once' } }), 'Overseer allowed this once, after your yes');
    assert.equal(said({ actor: { origin: 'local_owner' } }, 'answered_awaiting_native'), 'You answered this', 'an answer in words the daemon does not name');
    // Nobody answered: the agent no longer needs it, cancelled it, or stopped.
    assert.equal(said({}), 'The agent no longer needs this');
    assert.equal(said({ actor: { origin: 'local_owner' } }), 'The agent no longer needs this', 'an answer that was never sent decided nothing');
    assert.equal(said({}, 'cancelled'), 'The agent cancelled this request');
    assert.equal(said({}, 'process_ended'), 'The agent stopped before this was answered');
    assert.equal(said({}, 'process_unknown'), 'The agent may have stopped before this was answered');
    assert.equal(said({}, 'missing'), 'The agent no longer needs this');
    for (const lifecycle of ['pending', 'claimed', 'uncertain', 'unsupported']) assert.equal(said({}, lifecycle), '', `${lifecycle} still waits`);

    const requests = cards();
    requests.snapshot([asked]);
    requests.update({ ...asked, revision: 2, lifecycle: 'cancelled', reason_code: 'cancelled' });
    assert.equal(card(asked.key).textContent, 'The agent cancelled this requestCodex asked to run a command: printf fixture');
    assert.equal(card(asked.key).querySelectorAll('button').length, 0);
    requests.dispose();

    // An answer that could not be sent: the card is open again, and says so.
    const again = cards();
    again.snapshot([{ ...asked, revision: 3, reason_code: 'definitely_unsent', actor: { origin: 'local_owner' } }]);
    assert.match(card(asked.key).textContent, /Your answer was not sent\. Choose again\./);
    assert.equal(card(asked.key).querySelectorAll('[data-native-choice]:not(:disabled)').length, 2);
    assert.doesNotMatch(card(asked.key).textContent, /definitely unsent/);
    again.dispose();
    console.log('PASS settled: what was decided and by whom, or that the agent no longer needs it');
  }

  // ---------- Needs you: the tooltip names the tool, never "Native tool request".
  {
    const waiting = attention => M.fromAttention({ id: 'run-a', status: 'waiting_for_user', created_ms: 1, attention }).title;
    const typed = (family, tool) => ({ kind: 'permission', request_id: 'k', typed_native: true, revision: 1, tool: `Native ${family} request`, input: {}, native_tool: tool });
    assert.equal(waiting(typed('tool', 'Write')), 'Wants to use Write');
    assert.equal(waiting(typed('tool', 'mcp__overseer__propose')), 'Wants to use propose (Overseer)');
    assert.equal(waiting(typed('command', 'command')), 'Wants to run a command');
    assert.equal(waiting(typed('file', 'file')), 'Wants to change files');
    assert.equal(waiting({ kind: 'permission', request_id: 'legacy-7', tool: 'Bash', input: {} }), 'Wants to use Bash', 'a request of the older kind reads as before');
    assert.equal(waiting({ kind: 'native_request', request_id: 'k', typed_native: true, tool: 'Native form request', input: {} }), 'Waiting for your reply');

    const title = request => M.fromEvent({ kind: 'pending_request', run_id: 'run-a', seq: 1, payload: request }, { title: 'Fix login' }).title;
    assert.equal(title(shown('claude_allow_once', 'tool')), 'Fix login asks to use Write');
    assert.equal(title(shown('command_command_accept', 'command')), 'Fix login asks to run a command');
    assert.equal(title(shown('file_accept', 'file')), 'Fix login asks to change files');
    console.log('PASS Needs you: "Wants to use Write", "Wants to run a command", never "Native tool request"');
  }
} finally {
  dom.window.close();
}
