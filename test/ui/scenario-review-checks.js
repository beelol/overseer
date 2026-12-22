// Real hidden app. A deliberately broken contacts file and a local npm test with no dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { Session, makeRepo, latestVsix, until, git } = require('./harness');

(async () => {
  const s = new Session('review-checks');
  const result = { checks: [] };
  function check(name, ok) {
    result.checks.push({ name, ok });
    if (!ok) throw Error(name);
    s.note('PASS ' + name);
  }
  try {
    const repo = makeRepo(path.join(s.root, 'contacts'), { dirty: false });
    fs.writeFileSync(path.join(repo, 'contacts.json'), '[]\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), '.checks\n');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node verify.cjs' } }));
    fs.writeFileSync(path.join(repo, 'verify.cjs'), [
      "const fs = require('node:fs');",
      "fs.appendFileSync('.checks', 'x');",
      "const contacts = JSON.parse(fs.readFileSync('contacts.json', 'utf8'));",
      "if (!contacts[0]?.active) process.exit(1);",
      "if (contacts[0].wait) setTimeout(() => {}, 30000);",
      "console.log('Active contact found');",
    ].join('\n'));
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Add contacts and an offline test');
    s.settings({ 'window.dialogStyle': 'custom', 'workbench.colorTheme': process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { GIT_ALLOW_PROTOCOL: 'file', npm_config_cache: path.join(s.root, 'npm-cache'), npm_config_update_notifier: 'false' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const created = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'worktree', program: '/bin/sh',
      args: ['-c', `printf '[{"active":}]   \\n' > contacts.json`], title: 'Check active contacts', prompt: '' });
    const id = created.run.id;
    await until(() => s.ctl('state').runs.find(run => run.id === id)?.status, value => value === 'completed', 30000);
    const marker = path.join(created.workspace.path, '.checks');
    const attempts = () => fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').length : 0;
    await s.selectRun(id);
    const view = await s.agentView(id, { view: 'diffs' });
    async function click(selector) {
      const point = await s.webviewPoint(view, selector, { hit: 10000 });
      await cdp.click(point.x, point.y);
    }
    async function capture(label) {
      const point = await s.webviewPoint(view, '#checks-panel');
      const size = await view.eval(`(() => { const r = document.querySelector('#checks-panel').getBoundingClientRect(); return { width: r.width, height: r.height }; })()`);
      await s.screenshot(label, { x: point.x - Math.min(size.width / 2, 40), y: point.y - Math.min(size.height / 2, 12), ...size });
    }
    async function tests(choice) {
      await click('#run-project-tests');
      const action = await cdp.waitFor(`(() => {
        const modal = document.querySelector('.monaco-dialog-box');
        if (!modal) return;
        const button = [...modal.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === ${JSON.stringify(choice)});
        if (!button) return;
        const r = button.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: modal.innerText };
      })()`, 20000, 'one-time test approval');
      check('The confirmation names the runner and exact npm script', action.text.includes('npm --offline --ignore-scripts test') && action.text.includes('node verify.cjs'));
      await cdp.click(action.x, action.y);
    }
    const waitFor = text => view.waitFor(`document.querySelector('.test-result').textContent.includes(${JSON.stringify(text)})`, 30000);
    await view.waitFor(`document.querySelector('#review-checks')?.textContent.includes('2 issues')`, 20000);
    await click('#review-checks');
    const text = await view.eval(`document.querySelector('#checks-panel').innerText`);
    check('Automatic checks find invalid JSON and trailing spaces before running any scripts',
      text.includes('contacts.json') && text.includes('Invalid JSON') && text.includes('Trailing whitespace') && !attempts());
    await capture('automatic-checks');
    await tests('Cancel');
    await waitFor('not started');
    check('Cancel runs nothing', !attempts());
    await tests('Run once');
    await waitFor('Tests failed');
    check('The approved script failed on these edits and ran only once', attempts() === 1);
    check('A failed test leaves Diffs visible', await view.eval("document.visibilityState === 'visible' && document.body.dataset.view === 'diffs'"));
    await capture('failed');
    fs.writeFileSync(path.join(created.workspace.path, 'contacts.json'), '[{"active":true}]\n');
    await waitFor('Files changed');
    await view.waitFor(`document.querySelector('#checks-panel strong').textContent.includes('No issues found')`, 20000);
    check('New edits retire the earlier result without repeating the script', attempts() === 1);
    await capture('changed');
    await tests('Run once');
    await waitFor('Tests passed');
    check('A fresh approval runs exactly one check against the corrected file', attempts() === 2);
    await capture('passed');
    await click('#checks-panel summary');
    check('The local output is available on demand', await view.eval("document.querySelector('#checks-panel pre').innerText.includes('Active contact found')"));
    fs.writeFileSync(path.join(created.workspace.path, 'contacts.json'), '[{"active":true,"wait":true}]\n');
    await waitFor('Files changed');
    await tests('Run once');
    await until(attempts, count => count === 3, 15000);
    await view.waitFor("document.querySelector('#run-project-tests').textContent === 'Stop tests'", 15000);
    await click('#run-project-tests');
    await waitFor('Tests stopped');
    check('Stop ends the test without starting another run', attempts() === 3);
    await capture('stopped');
  } catch (error) {
    result.error = error.message;
    s.note('ERROR ' + error.stack);
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit();
    s.stopDaemon();
    console.log(result.error ? 'SCENARIO FAILED' : 'SCENARIO PASSED');
    process.exit(result.error ? 1 : 0);
  }
})();
