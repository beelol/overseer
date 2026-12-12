// Render the shipped native form reader. Optional compound values stay absent and
// string limits use the same Unicode-scalar units as the daemon codec.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const root = path.resolve(__dirname, '../..');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  for (const name of ['ui.js', 'notice-model.js', 'plain-words.js', 'pending-requests.js']) window.eval(fs.readFileSync(path.join(root, 'extension/media', name), 'utf8'));
  const posted = [];
  const requests = new window.OverseerNativeRequests(
    window.document.getElementById('host'),
    (message) => posted.push(message),
    'run-a',
  );
  requests.snapshot([
    {
      key: 'request-a', revision: 1, run_id: 'run-a', process_run_id: 'run-a',
      family: 'form', lifecycle: 'pending', default_to_no: false,
      suppress_always: false, bool_compatible: false, reason_code: 'ready',
      input: { kind: 'form', fields: [
        { key: 'object', label: 'Optional object', type: 'object', required: false,
          fields: [{ key: 'child', label: 'Required only when included', type: 'string', required: true }] },
        { key: 'array', label: 'Optional array', type: 'array', required: false, minItems: 1,
          items: { key: 'item', label: 'Item', type: 'string', required: true } },
        { key: 'emoji', label: 'One character', type: 'string', required: true, maxLength: 1 },
      ] },
      choices: [{ key: 'submit', label: 'Submit', effect: 'submit' }],
    },
  ]);
  const emoji = window.document.querySelector('input[aria-label="One character"]');
  emoji.value = '😀';
  assert.equal(emoji.maxLength, 524288, 'HTML UTF-16 maxlength must not truncate a valid scalar');
  window.document.querySelector('button[data-native-choice="submit"]').click();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{
    type: 'nativeAnswer', request_key: 'request-a', revision: 1,
    answer: { kind: 'choice', choice_key: 'submit', fields: { emoji: '😀' } },
  }]);
  requests.dispose(); posted.length = 0;
  const external = new window.OverseerNativeRequests(
    window.document.getElementById('host'),
    (message) => posted.push(message),
    'run-a',
  );
  external.snapshot([{
    key: 'external-a', revision: 7, run_id: 'run-a', process_run_id: 'run-a',
    family: 'url', lifecycle: 'pending', default_to_no: false,
    suppress_always: false, bool_compatible: false,
    reason_code: 'external_authority_required',
    external_step: { kind: 'url', label: 'Open required step', site: 'site-a.test' },
    choices: [{ key: 'deny', label: 'Decline', effect: 'deny' }],
  }]);
  assert.match(window.document.getElementById('host').textContent, /cannot approve it/i);
  window.document.querySelector('button[data-native-external="external-a"]').click();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{
    type: 'nativeOpenExternal', request_key: 'external-a', revision: 7,
  }]);
  external.dispose();
  posted.length = 0;
  const unsupported = new window.OverseerNativeRequests(
    window.document.getElementById('host'),
    (message) => posted.push(message),
    'run-a',
  );
  unsupported.snapshot([{
    key: 'unsupported-a', revision: 1, run_id: 'run-a', process_run_id: 'run-a',
    family: 'unsupported', lifecycle: 'unsupported', default_to_no: false,
    suppress_always: true, bool_compatible: false,
    reason_code: 'unsupported_native_kind', choices: [],
    capability: { name: 'Unknown harness request' },
    agent: { run_id: 'run-a', harness: 'claude' },
  }]);
  const unsupportedText = window.document.getElementById('host').textContent;
  assert.match(unsupportedText, /cannot be answered in Overseer yet/i);
  assert.match(unsupportedText, /Update Overseer, or answer this step in Claude Code itself/);
  assert.doesNotMatch(unsupportedText, /harness|native/i, 'the tool by its name, no internal words');
  assert.doesNotMatch(unsupportedText, /choose explicitly/i);
  assert.equal(window.document.querySelectorAll('button[data-native-choice]').length, 0);
  assert.deepEqual(posted, []);
  unsupported.dispose();

  // A tool request's preview (daily-use audit): the command it runs with its own
  // description, as text; a plan as Markdown; and a word when it is not the exact text.
  window.eval(fs.readFileSync(path.join(root, 'extension/media/vendor/marked.umd.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(root, 'extension/media/vendor/purify.min.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(root, 'extension/media/markdown.js'), 'utf8'));
  const tool = (key, preview) => ({ key, revision: 1, run_id: 'run-a', process_run_id: 'run-a', family: 'tool', lifecycle: 'pending', reason_code: 'ready',
    capability: { name: 'Bash' }, agent: { run_id: 'run-a', harness: 'claude' }, preview, choices: [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once' }] });
  const cards = new window.OverseerNativeRequests(window.document.getElementById('host'), (message) => posted.push(message), 'run-a');
  cards.snapshot([
    tool('cmd', { kind: 'command', exact: true, text: 'cd web &&\n  npm test <b>x</b>', description: 'Run the cart tests' }),
    tool('plan', { kind: 'plan', exact: true, text: '# Plan\n\n1. One\n2. Two' }),
    tool('odd', { kind: 'command', exact: false, text: 'echo ok' }),
  ]);
  const card = key => window.document.querySelector(`[data-native-request="${key}"]`);
  assert.equal(card('cmd').querySelector('.native-preview pre').textContent, 'cd web &&\n  npm test <b>x</b>', 'the command, as text, line breaks kept');
  assert.equal(card('cmd').querySelector('.native-preview pre b'), null, 'never as HTML');
  assert.equal(card('cmd').querySelector('.native-preview .muted').textContent, 'Run the cart tests');
  assert.equal(card('plan').querySelector('.native-plan h1').textContent, 'Plan');
  assert.equal(card('plan').querySelectorAll('.native-plan ol li').length, 2);
  assert.match(card('odd').textContent, /shortened or with some characters left out/);
  assert.doesNotMatch(card('cmd').textContent, /left out/);
  // What a choice also does is its button's tooltip and accessible description, never a caption.
  const policy = tool('policy', { kind: 'command', exact: true, text: 'npm test' });
  policy.choices = [{ key: 'choice-0', label: 'Allow once', effect: 'allow_once', scope: { lifetime: 'once' } },
    { key: 'choice-1', label: 'Allow for this session', effect: 'policy_amendment', scope: { kind: 'native_tool_policy', updates: [{ operation: 'addRules', behavior: 'allow', destination: 'session', rules: [{ capability: 'Bash', pattern: 'npm test:*' }] }] } }];
  cards.snapshot([policy]);
  const buttons = [...card('policy').querySelectorAll('[data-native-choice]')];
  assert.doesNotMatch(card('policy').textContent, /Scope of this choice/, 'no caption under the buttons');
  assert.equal(card('policy').querySelector('details'), null);
  assert.equal(buttons[0].title, 'Only this request');
  assert.match(buttons[1].title, /Bash\(npm test:\*\)/);
  assert.equal(buttons[1].getAttribute('aria-description'), buttons[1].title);
  cards.dispose();
  console.log('PASS native form optional presence and Unicode scalar limits');
  console.log('PASS a tool request shows its command or plan');
} finally {
  dom.window.close();
}
