// A fresh standalone Home with workspace trust enabled and only explicitly added projects.
const assert = require('node:assert/strict');
const path = require('node:path');
const { localScenario } = require('./local-fixture');
const { makeRepo } = require('./harness');

localScenario('swarm-empty', async (s, cdp, result) => {
  const choice = { account: 'local-ollama', harness: 'opencode-serve', model: 'ollama/qwen3.5:4b' };
  s.ctl('permission.task_mode', { mode: 'manual' });
  s.ctl('client.preferences.set', { manual: choice, agent_manual: choice });
  s.ctl('repo.add', { path: path.join(s.root, 'pipeline') });
  makeRepo(path.join(s.root, 'never-added'));
  await cdp.command('Overseer: Open Overseer View');
  const home = await s.editorView("document.querySelector('#home-model')?.checkVisibility()");
  await home.waitFor("document.querySelector('#home-model')?.textContent.includes('qwen3.5:4b')", 15000);
  await cdp.command('Overseer: New Agent');
  const composer = await s.editorView("document.body.dataset.mode === 'composer' && !!document.querySelector('#task')");
  await composer.waitFor("document.querySelector('[data-chip=target]')?.textContent.includes('qwen3.5:4b') && document.querySelector('[data-chip=repo]')?.textContent.includes('pipeline')", 15000);
  result.checks.push({ name: 'Home and New Agent see the local model and the explicitly added project', ok: true });

  async function start() {
    await cdp.command('Overseer: Start Swarm…');
    await cdp.waitQuickTitle('Start swarm: repository');
    const rows = await cdp.evalWorkbench("document.querySelector('.quick-input-widget').innerText");
    assert(rows.includes('pipeline') && !rows.includes('never-added'));
    return rows;
  }
  await start();
  await cdp.key('Escape');
  await cdp.waitFor("!document.querySelector('.quick-input-widget')?.offsetWidth", 5000, 'destination picker closed');
  assert.equal(s.ctl('swarm.list').runs.length, 0);
  result.checks.push({ name: 'Cancelling the destination leaves no Swarm', ok: true });

  const other = makeRepo(path.join(s.root, 'archive'));
  s.ctl('repo.add', { path: other });
  assert((await start()).includes('archive'));
  await cdp.type('pipeline');
  await cdp.key('Enter');
  for (const [title, value] of [
    ['Start swarm: category', 'Pipeline'],
    ['Start swarm: Pipeline', 'Check the won deals.'],
    ['Optional backlog: Pipeline', ''],
    ['What may this swarm change?', 'Build locally with Ollama'],
    ['Local model and worker limit', 'qwen3.5:4b']
  ]) {
    await cdp.waitQuickTitle(title);
    if (value) await cdp.type(value);
    await cdp.key('Enter');
  }
  await cdp.waitFor("document.querySelector('.monaco-dialog-box')?.innerText.includes('Start swarm')", 15000);
  const readback = await cdp.evalWorkbench(`(() => {
    const box = document.querySelector('.monaco-dialog-box');
    const { x, y, width, height } = box.getBoundingClientRect();
    return { text: box.innerText, clip: { x, y, width, height } };
  })()`);
  assert(readback.text.includes('Local only') && readback.text.includes(choice.model));
  assert(readback.text.includes('· Auto') && readback.text.includes('shares one Ollama model'));
  assert(!readback.text.includes(s.root));
  await s.screenshot('local-confirmation', readback.clip);
  await cdp.key('Escape');
  await cdp.waitFor("!document.querySelector('.monaco-dialog-box')", 5000);
  assert.equal(s.ctl('swarm.list').runs.length, 0);
  assert.equal(s.ctl('state', { include_hidden: true }).runs.length, 0);
  result.checks.push({ name: 'Pick from two registered projects and review one local model without starting it', ok: true });
}, { emptyWindow: true });
