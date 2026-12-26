// Hidden, isolated window. Real Swarm read-back against a synthetic Ollama
// catalog. A cancellation here must create no run or start any agent.
const assert = require('node:assert/strict');
const { localScenario } = require('./local-fixture');

localScenario('swarm-local', async (s, cdp, result) => {
  s.ctl('agents.limit.set', { max_active: 4 });
  const readBox = selector => cdp.evalWorkbench(`(() => {
    const box = document.querySelector(${JSON.stringify(selector)});
    const { x, y, width, height } = box.getBoundingClientRect();
    return { text: box.innerText, clip: { x, y, width, height } };
  })()`);
  await cdp.command('Overseer: Open Overseer View');
  await s.editorView("document.querySelector('#home-model')?.checkVisibility()");
  await cdp.command('Overseer: Start Swarm…');
  for (const [title, value] of [
    ['Start swarm: category', 'Pipeline'],
    ['Start swarm: Pipeline', 'Total the won deals and verify the result.'],
    ['Optional backlog: Pipeline', ''],
    ['What may this swarm change?', 'Build locally with Ollama']
  ]) {
    await cdp.waitQuickTitle(title);
    if (value) await cdp.type(value);
    await cdp.key('Enter');
  }
  await cdp.waitQuickTitle('Local model and worker limit');
  await cdp.waitFor("document.querySelector('.quick-input-widget')?.innerText.includes('qwen3.5:4b · Up to 2 workers')",
    10000, 'local model and worker limits');
  const picker = await readBox('.quick-input-widget');
  assert(picker.text.includes('qwen3.5:4b · Auto') && picker.text.includes('qwen3.5:4b · 1 worker'));
  assert(!picker.text.includes('Up to 4 workers') && !picker.text.includes(s.root));
  await s.screenshot('local-swarm-picker', picker.clip);
  result.checks.push({ name: 'Picker reserves one agent for the director', ok: true });
  await cdp.type('2 workers');
  await cdp.waitFor("document.querySelector('.quick-input-widget .monaco-list-row.focused')?.textContent.includes('qwen3.5:4b · Up to 2 workers')",
    5000, 'two-worker choice selected');
  await cdp.key('Enter');
  await cdp.waitFor("document.querySelector('.monaco-dialog-box')?.innerText.includes('Start swarm')", 20000, 'local read-back');
  const { text, clip } = await readBox('.monaco-dialog-box');
  assert(!text.includes(s.root));
  assert.match(text, /Local only · the Swarm shares one Ollama model/);
  assert.match(text, /No cloud fallback/);
  assert.match(text, /ollama\/qwen3\.5:4b/);
  assert.match(text, /up to 2 workers \(of 4 agents\)/);
  assert.doesNotMatch(text, /%|usage unknown/);
  result.checks.push({ name: 'Two workers can share the selected local model', ok: true });
  await s.screenshot('local-swarm-readback', clip);
  await cdp.key('Escape');
  await cdp.waitFor("!document.querySelector('.monaco-dialog-box')", 5000, 'read-back dismissed');
  assert.equal(s.ctl('swarm.list').runs.length, 0);
  assert.equal(s.ctl('state', { include_hidden: true }).runs.length, 0);
  result.checks.push({ name: 'Cancelled before launch', ok: true });
});
