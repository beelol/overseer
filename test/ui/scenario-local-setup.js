// Select a synthetic local model from a first-run profile without starting it.
const assert = require('node:assert/strict');
const { localScenario } = require('./local-fixture');
const { until } = require('./harness');

localScenario('local-setup', async (s, cdp, result) => {
  const expected = { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/qwen3.5:4b' };
  const initial = s.ctl('client.preferences.get');
  await cdp.command('Overseer: Set Up Local Models…');
  await cdp.waitQuickTitle('Set up local models');
  await cdp.waitFor("document.querySelector('.quick-input-widget')?.textContent.includes('qwen3.5:4b')", 10000, 'local model available');
  await s.screenshot('local-setup-choice');
  await cdp.type('qwen3.5:4b');
  await cdp.key('Enter');
  await cdp.waitQuickTitle('Use qwen3.5:4b locally?');
  assert.deepEqual(s.ctl('client.preferences.get'), initial);
  result.checks.push({ name: 'Setup made no changes before confirmation', ok: true });
  await s.screenshot('local-setup-confirm');
  await cdp.type('Use and open New Agent');
  await cdp.key('Enter');
  const prefs = await until(() => s.ctl('client.preferences.get'), p => p.manual?.account === expected.account, 20000);
  assert.deepEqual(prefs.manual, expected);
  assert.deepEqual(prefs.agent_manual, expected);
  const composer = await s.editorView("document.body.dataset.mode==='composer' && !!document.querySelector('#task')");
  await composer.waitFor("document.querySelector('[data-chip=target]')?.dataset.target==='agent' && document.querySelector('[data-chip=target]')?.textContent.includes('qwen3.5:4b')", 20000, 'composer uses local model');
  assert.equal(s.ctl('state').runs.length, 0);
  result.checks.push({ name: 'Both defaults and New Agent are local, no agent started', ok: true });
  await s.screenshot('local-setup-agent');
});
