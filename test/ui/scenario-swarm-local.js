// Hidden, isolated window. Real Swarm read-back against a synthetic Ollama
// catalog. A cancellation here must create no run or start any agent.
const assert = require('node:assert/strict');
const { localScenario } = require('./local-fixture');

localScenario('swarm-local', async (s, cdp, result) => {
  s.ctl('agents.limit.set', { max_active: 4 });
  await cdp.command('Overseer: Start Swarm…');
  for (const [title, value] of [
    ['Start swarm: category', 'Pipeline'],
    ['Start swarm: Pipeline', 'Total the won deals and verify the result.'],
    ['Optional backlog: Pipeline', ''],
    ['What may this swarm change?', 'Build locally with Ollama'],
    ['Local model for director and worker', 'qwen3.5:4b']
  ]) {
    await cdp.waitQuickTitle(title);
    if (value) await cdp.type(value);
    await cdp.key('Enter');
  }
  await cdp.waitFor("document.querySelector('.monaco-dialog-box')?.innerText.includes('Start swarm')", 20000, 'local read-back');
  const text = await cdp.evalWorkbench("document.querySelector('.monaco-dialog-box').innerText");
  assert.match(text, /Local only/);
  assert.match(text, /No cloud fallback/);
  assert.match(text, /ollama\/qwen3\.5:4b/);
  assert.match(text, /1 worker /);
  assert.doesNotMatch(text, /%|usage unknown/);
  result.checks.push({ name: 'One local model and worker with memory checks', ok: true });
  await s.screenshot('local-swarm-readback');
  await cdp.key('Escape');
  await cdp.waitFor("!document.querySelector('.monaco-dialog-box')", 5000, 'read-back dismissed');
  assert.equal(s.ctl('swarm.list').runs.length, 0);
  assert.equal(s.ctl('state').runs.length, 0);
  result.checks.push({ name: 'Cancelled before launch', ok: true });
});
