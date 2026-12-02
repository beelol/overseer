// AC-280: the Overseer conversation explains an owner-only dependency and exposes one Retry.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require(process.env.OVERSEER_JSDOM_PATH || '../../phone/node_modules/jsdom');

const root = path.resolve(__dirname, '../..');
const dom = new JSDOM('<main id="host"></main>', { runScripts: 'outside-only' });
try {
  const { window } = dom;
  window.eval(fs.readFileSync(path.join(root, 'extension/media/ui.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(root, 'extension/media/conversation-text.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(root, 'extension/media/conversation.js'), 'utf8'));
  const posted = [];
  const conversation = new window.OverseerConversation(
    window.document.getElementById('host'), { post: message => posted.push(message) },
  );
  conversation.setRun({ run: { id: 'overseer-run', status: 'completed', pending_requests: [] }, children: [] });
  conversation.add({
    seq: 1, run_id: 'overseer-run', kind: 'overseer_message',
    payload: { message: { source: 'overseer', text: 'This agent cannot continue until fixture-sdk is available.', card: {
      kind: 'needs', need: 'dependency', state: 'asked', goal_target: 'agent',
      goal_run_id: 'agent-a', goal_revision: 7, part_id: 'sdk',
      cause: 'fixture-sdk is not available.', action: 'Provide fixture-sdk, then Retry.',
    } } },
  });
  const text = window.document.getElementById('host').textContent;
  assert.match(text, /fixture-sdk is not available\. Provide fixture-sdk, then Retry\./);
  const retry = [...window.document.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  assert(retry, 'the actionable dependency card has Retry');
  retry.click();
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{
    type: 'goalNeedAnswer', runId: 'agent-a', revision: 7, partId: 'sdk',
  }]);
  console.log('dependency Needs card explains and retries the exact frozen part PASS');
} finally {
  dom.window.close();
}
