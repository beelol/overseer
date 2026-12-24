// Synthetic local agent and Swarm proposals, reviewed and declined before launch.
const assert = require('node:assert/strict');
const path = require('node:path');
const { localScenario } = require('./local-fixture');
const { until } = require('./harness');

localScenario('local-proposal', async (s, cdp, result) => {
  const model = 'ollama/qwen3.5:4b';
  const choice = { account: 'local-ollama', harness: 'opencode-serve', model };
  const { path: folder } = s.ctl('repo.add', { path: path.join(s.root, 'pipeline') });
  s.ctl('permission.task_mode', { mode: 'manual' });
  s.ctl('overseer.level', { level: 'ask_first' });
  s.ctl('client.preferences.set', { manual: choice, agent_manual: choice });
  const session = () => s.ctl('overseer.session');
  s.ctl('overseer.send', { text: 'Prepare a pipeline check; say Ready;', surface: 'ctl' });
  assert.equal((await until(session, row => row?.run_status === 'completed', 30000)).run_status, 'completed');

  const prompt = 'Add the won deals.\nCheck that 100 and 75 total 175.';
  const action = { action: 'start', title: 'Check totals', repo: 'pipeline', prompt };
  const proposed = s.ctl('overseer.propose', { source: 'ctl', actions: [action] });
  assert.equal(proposed.state, 'open');
  await cdp.command('Overseer: Open Overseer View');
  const card = '.proposal:not(.answered)';
  const home = await s.editorView("!!document.querySelector('.proposal:not(.answered)')?.offsetWidth");
  const click = async selector => {
    const point = await s.webviewPoint(home, selector, { hit: 8000 });
    await cdp.click(point.x, point.y);
  };
  // Only the collapsed card and the task text are safe to capture. The folder is private.
  const capture = async (selector, name) => {
    const point = await s.webviewPoint(home, selector, { hit: 8000 });
    const box = await home.eval(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { dx: Math.min(r.width / 2, 40), dy: Math.min(r.height / 2, 12), width: r.width, height: r.height };
    })()`);
    await s.screenshot(name, { x: point.x - box.dx, y: point.y - box.dy, width: box.width, height: box.height });
  };

  const visible = await home.eval(`document.querySelector('${card}').innerText`);
  assert(visible.includes('Check totals') && visible.includes('pipeline') && visible.includes('Separate worktree'));
  assert(visible.includes('Qwen 3.5 4B · On this Mac · Ask first'));
  assert(!visible.includes(folder) && !visible.includes('Add the won deals'));
  await capture(card, 'local-proposal');
  result.checks.push({ name: 'Local proposal shows project, worktree, model and permissions', ok: true });

  await click(card + ' summary');
  await home.waitFor(`!!document.querySelector('${card} details[open] pre')?.offsetWidth`, 5000);
  const review = await home.eval(`(() => {
    const node = document.querySelector('${card} details');
    return { prompt: node.querySelector('pre').textContent, route: [...node.querySelectorAll('code')].map(el => el.textContent) };
  })()`);
  assert.equal(review.prompt, prompt);
  assert(review.route[0] === folder && review.route[1] === model);
  assert.equal(session().proposals[0].state, 'open');
  await capture(card + ' pre', 'local-proposal-task');
  result.checks.push({ name: 'Full task and exact destination are available before approval', ok: true });

  await click(card + ' summary');
  await click(card + ' [data-proposal=no]');
  const declined = await until(session, row => row.cards?.some(item => item.id === proposed.proposal), 10000);
  assert.equal(declined.cards.find(item => item.id === proposed.proposal).state, 'no');
  assert.equal(s.ctl('state').runs.length, 0);
  result.checks.push({ name: 'Declining starts no worker', ok: true });

  s.ctl('agents.limit.set', { max_active: 2 });
  const swarm = s.ctl('overseer.propose', { source: 'ctl', actions: [{
    action: 'swarm', op: 'start', category: 'Totals', objective: prompt,
    repositories: ['pipeline'], source_change_permission: 'isolated',
  }] });
  assert.equal(swarm.state, 'open');
  const preview = '.proposal[data-id="' + swarm.proposal + '"]';
  await home.waitFor(`!!document.querySelector('${preview} summary')?.offsetWidth`, 15000);
  const description = await home.eval(`document.querySelector('${preview}').innerText`);
  assert(description.includes('Start local Swarm') && description.includes('pipeline') && !description.includes(folder));
  assert(description.includes('Qwen 3.5 4B') && description.includes('one worker at a time'));
  assert(description.includes('shares one Ollama model'));
  assert(description.includes('Automatic edits and checks in isolated worktrees. No cloud fallback.'));
  await capture(preview, 'local-swarm');
  await click(preview + ' summary');
  await home.waitFor(`!!document.querySelector('${preview} details[open] pre')?.offsetWidth`, 5000);
  const full = await home.eval(`(() => {
    const node = document.querySelector('${preview} details');
    return { prompt: node.querySelector('pre').textContent, route: [...node.querySelectorAll('code')].map(el => el.textContent) };
  })()`);
  assert.equal(full.prompt, prompt);
  assert(full.route[0] === folder && full.route[1] === model && /^[0-9a-f]{40,64}$/.test(full.route[2]));
  await capture(preview + ' pre', 'local-swarm-task');
  result.checks.push({ name: 'Swarm confirms local model, isolated edits, worker limit, objective and exact source before launch', ok: true });
  await click(preview + ' summary');
  await click(preview + ' [data-proposal=no]');
  const noSwarm = await until(session, row => row.cards?.some(item => item.id === swarm.proposal), 10000);
  assert.equal(noSwarm.cards.find(item => item.id === swarm.proposal).state, 'no');
  assert.equal(s.ctl('swarm.list').runs.length, 0);
  result.checks.push({ name: 'Declining the Swarm starts no run', ok: true });
});
