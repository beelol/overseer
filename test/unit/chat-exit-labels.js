// A command that ran and exited non-zero gave its answer; Overseer can't tell whether that answer is
// bad, so the chat says "exit N" in a quiet colour and the step group says "N exited non-zero".
// Red "failed" stays for what the harness reports as not run: a denial, an error result, or a
// failed/declined step with no exit code. Found: a Codex chat said "5 failed" for
// `cargo test` (exit 101), `gitleaks` (exit 1) and `cargo clippy -D warnings` (exit 101).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const repo = path.join(__dirname, '../..');
const media = name => fs.readFileSync(path.join(repo, 'extension/media', name), 'utf8');

// Recorded daemon events of a real OpenCode run whose write the owner denied (AC-138's live run).
const recorded = fs.readFileSync(path.join(repo, 'fixtures/transcripts/opencode-denied-write.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(l => JSON.parse(l))
  .filter(e => e.scenario === 'deny' && (e.kind === 'tool' || e.kind === 'tool_result') && e.payload.id === 'call_l6lepvmh');
assert.equal(recorded.at(-1).payload.is_error, true, 'the recorded denial ends with an error result');

// What the daemon emits for a Codex `commandExecution` item (Codex 0.162.1 app-server schema:
// status inProgress | completed | failed | declined, exitCode int32 or null); see
// `command_exit_results` in daemon/src/adapters.rs for the item-to-event mapping.
const codex = (id, command, status, exitCode, isError) => [
  { kind: 'tool', payload: { id, name: 'shell', summary: `${command} [${status}${exitCode === null ? '' : `, exit ${exitCode}`}]` } },
  { kind: 'tool_result', payload: { id, input: { command, cwd: '/w' }, output: 'output', status, is_error: isError, exit_code: exitCode } },
];

const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'logos.js', 'plain-words.js', 'markdown.js', 'account-groups-text.js', 'account-tree.js', 'notice-model.js', 'notice-card.js', 'conversation-text.js', 'continuity-text.js', 'continuity.js', 'conversation.js']) window.eval(media(name));
  const render = (events, done = { ok: true }) => {
    const box = window.document.createElement('main');
    const conv = new window.OverseerConversation(box, { post: () => {} });
    conv.setRun({ run: { id: 'r-1', status: 'completed', harness: 'codex', pending_requests: [] }, children: [] });
    let seq = 0;
    conv.add({ seq: ++seq, run_id: 'r-1', kind: 'turn_started', ts: Date.now(), payload: { turn: { n: 1, prompt: 'check' } } });
    for (const e of events) conv.add({ seq: ++seq, run_id: 'r-1', kind: e.kind, ts: Date.now(), payload: e.payload });
    conv.add({ seq: ++seq, run_id: 'r-1', kind: 'turn_done', ts: Date.now(), payload: done });
    const results = [...box.querySelectorAll('.tool-result')].map(r => ({ text: r.textContent.trim(), bad: r.classList.contains('bad'), exited: r.classList.contains('exited') }));
    const head = box.querySelector('.steps-head');
    return { results, retry: !!box.querySelector('.turn-retry'), end: box.querySelector('.turn-foot .done')?.textContent, head: head ? head.textContent : '', failed: box.querySelector('.steps-failed')?.textContent, exited: box.querySelector('.steps-exited')?.textContent };
  };

  // Three commands that ran and answered non-zero, one that passed: no red, a neutral count.
  const ran = render([
    ...codex('c1', 'cargo test --workspace', 'failed', 101, false),
    ...codex('c2', 'gitleaks detect', 'failed', 1, false),
    ...codex('c3', 'cargo clippy -- -D warnings', 'completed', 101, false),
    ...codex('c4', 'git status', 'completed', 0, false),
  ]);
  assert.deepEqual(ran.results.map(r => [r.text, r.bad, r.exited]), [['exit 101', false, true], ['exit 1', false, true], ['exit 101', false, true], ['', false, false]], JSON.stringify(ran.results));
  assert.equal(ran.exited, '3 exited non-zero');
  assert.equal(ran.failed, undefined, ran.head);
  assert.doesNotMatch(ran.head, /failed/);

  // What the harness reports as not run stays red: a declined command, a failed one with no exit
  // code, and the recorded denial.
  const refused = render([
    ...codex('d1', 'rm -rf build', 'declined', null, true),
    ...codex('d2', 'missing-tool --version', 'failed', null, true),
    ...recorded.map(e => ({ kind: e.kind, payload: e.payload })),
    ...codex('d3', 'cargo test', 'failed', 101, false),
  ]);
  assert.deepEqual(refused.results.map(r => [r.text, r.bad]), [['refused', true], ['failed', true], ['failed', true], ['exit 101', false]], JSON.stringify(refused.results));
  assert.equal(refused.failed, '3 failed');
  assert.equal(refused.exited, '1 exited non-zero');

  // A harness that cannot ask refused a command by itself (Antigravity): the step and the turn say
  // so; an ordinary turn still says Done.
  const alone = render([...codex('d4', 'git rev-parse HEAD', 'declined', null, false)], { ok: false, refused: 'Antigravity refused a command', summary: 'Antigravity refused a command' });
  assert.deepEqual(alone.results.map(r => [r.text, r.bad]), [['refused', true]]);
  assert.equal(alone.end, 'Antigravity refused a command');
  assert.equal(alone.retry, false, 'sent again, it would be refused again');
  assert.equal(ran.end, 'Done');

  // The muted colour comes from the design tokens, the red only on real failures.
  const css = media('chat.css');
  assert.match(css, /\.tool-result\.exited \{ color: var\(--ov-muted\); \}/);
  assert.match(css, /\.steps-exited \{ color: var\(--ov-muted\);/);
  console.log('chat exit labels: ok');
} finally {
  dom.window.close();
}
