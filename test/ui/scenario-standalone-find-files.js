// Finding a file (AC-351), in the standalone app with fixture agents only (no paid turns):
// 1. All files' filter finds a file in folders never opened, shows only the folders that hold a match,
//    and gives back the open folders, the scroll and the selection when it is cleared.
// 2. Command-T in the Agent view's Code or Diffs searches that agent's worktree and opens the file there.
// 3. Command-T anywhere else searches every agent, one row per file however many agents have it, and
//    opens the chosen agent's file in its Code.
// No plain editor opens, and the three slots stay where they were.
const fs = require('fs'), path = require('path');
const { Session, latestVsix, until, git } = require('./harness');

const FILES = ['src/api/user.ts', 'src/api/v1/user-list.ts', 'src/api/orders.ts', 'src/ui/button.ts', 'src/ui/forms/field.ts', 'src/main.ts', 'docs/user-guide.md', 'docs/setup.md', 'README.md',
  ...Array.from({ length: 60 }, (_, i) => `assets/icons/icon-${String(i).padStart(2, '0')}.svg`)];

/** A repository with `files`, and generated/ and vendor/ ignored by Git. */
function repository(dir, files) {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), `// ${file}\nexport const name = '${file}';\n`);
  }
  fs.writeFileSync(path.join(dir, '.gitignore'), 'generated/\nvendor/\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'files');
  return dir;
}

(async () => {
  const s = new Session('standalone-find-files'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp;
  try {
    const shop = repository(path.join(s.root, 'shop'), FILES), blog = repository(path.join(s.root, 'blog'), ['src/user.ts', 'posts/first.md']);
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(shop, { OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    cdp = await s.connect();
    const home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);

    const start = async (repo, title, script) => {
      const id = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], title, prompt: '' }).run.id;
      await until(() => s.ctl('state').runs.find(run => run.id === id)?.status, status => status === 'completed', 20000, 150);
      return id;
    };
    await start(blog, 'Write the launch post', 'echo more >> posts/first.md');
    const searcher = await start(shop, 'Add order search', 'echo "// search" >> src/api/orders.ts; echo found > src/api/user-search.ts');
    const signIn = await start(shop, 'Fix sign-in', 'echo "// fixed" >> src/api/user.ts; mkdir -p generated/client vendor/kit; echo made > generated/client/user-client.ts; for i in $(seq 1 600); do echo x > vendor/kit/part-$i.ts; done');

    const host = s.hostProbe;
    const strays = async () => (await host.tabs()).filter(tab => !/overseer\./.test(tab.viewType || '') && !/^overseer-inspection:/.test(tab.uri || ''));
    const slots = async () => (await host.tabs()).map(tab => [tab.column, (tab.viewType || tab.label).replace(/^.*(?=overseer\.)/, '')].join(' ')).sort();
    const press = (key, times = 1) => Array.from({ length: times }).reduce(done => done.then(() => cdp.key(key)), Promise.resolve());

    // ---------- 1. The filter.
    await s.selectRun(signIn);
    const code = await s.agentView(signIn, { view: 'follow' });
    await code.waitFor(`document.body.dataset.followPath === 'src/api/user.ts' && document.querySelectorAll('#tree > details').length >= 4`, 20000);
    const rows = () => code.eval(`({ folders: [...document.querySelectorAll('#tree summary')].filter(e => e.offsetParent).map(e => e.title), files: [...document.querySelectorAll('#tree .file')].filter(e => e.offsetParent).map(e => e.dataset.path),
      marks: [...document.querySelectorAll('#tree .match')].map(e => e.textContent), cursor: document.querySelector('#tree .cursor')?.dataset.path || '', active: document.querySelector('#tree .file.active')?.dataset.path || '', notes: [...document.querySelectorAll('#tree .tree-note, #tree .tree-more')].map(e => e.textContent), scroll: document.getElementById('navigator').scrollTop, focus: document.activeElement.id })`);
    const typeFilter = async (text, ready) => {
      const point = await s.webviewPoint(code, '#filter');
      await cdp.click(point.x, point.y);
      await cdp.key('a', { meta: true }); await cdp.type(text);
      await code.waitFor(`document.getElementById('filter').value === ${JSON.stringify(text)} && (${ready})`, 10000);
    };
    await code.eval(`[...document.querySelectorAll('#tree summary')].find(e => e.title === 'assets/').click()`);
    await code.waitFor(`[...document.querySelectorAll('#tree summary')].some(e => e.title === 'assets/icons/')`, 10000);
    await code.eval(`[...document.querySelectorAll('#tree summary')].find(e => e.title === 'assets/icons/').click()`);
    await code.waitFor(`document.querySelectorAll('#tree .file').length > 60`, 10000);
    await code.eval(`document.getElementById('navigator').scrollTop = 420`);
    const before = await rows();

    await typeFilter('user', `!!document.querySelector('#tree .match')`);
    const named = await rows();
    check('the filter lists matching files from folders never opened, ignored generated code too, in no other folder',
      named.files.join() === 'docs/user-guide.md,generated/client/user-client.ts,src/api/v1/user-list.ts,src/api/user.ts' && named.folders.join() === 'docs/,generated/,generated/client/,src/,src/api/,src/api/v1/' && named.marks.every(mark => mark === 'user'), named);
    check('the best match is the one Enter opens', named.cursor === 'src/api/user.ts' && named.focus === 'filter', named);
    await s.screenshot('filter-by-name');

    await typeFilter('api/us', `document.querySelectorAll('#tree .match').length === 2`);
    const fragment = await rows();
    check('a path fragment finds the file', fragment.files.join() === 'src/api/user.ts' && fragment.marks.join() === 'api,us', fragment);
    await typeFilter('zebra', `/No file matches/.test(document.getElementById('tree').textContent)`);
    const none = await rows();
    check('no match is said plainly', none.notes.join() === 'No file matches “zebra”.' && !none.folders.length, none);
    await typeFilter('vendor', `/Look inside vendor/.test(document.getElementById('tree').textContent)`);
    await typeFilter('vendor/kit/part-59', `document.querySelectorAll('#tree .file').length === 11`);
    check('a large ignored folder is searched once the filter names it', (await rows()).folders.join() === 'vendor/,vendor/kit/', await rows());

    await press('Escape');
    await code.waitFor(`document.getElementById('filter').value === '' && document.querySelectorAll('#tree .file').length > 60`, 5000);
    const after = await rows();
    check('Escape gives back the open folders, the scroll and the selection', JSON.stringify([after.folders, after.files, after.scroll, after.active]) === JSON.stringify([before.folders, before.files, before.scroll, before.active]), { before, after });

    await typeFilter('user', `!!document.querySelector('#tree .cursor')`);
    await press('ArrowUp');
    await press('Enter');
    const picked = await code.waitFor(`document.body.dataset.followPath === 'src/api/v1/user-list.ts' && document.body.dataset.followSource === 'user' && document.activeElement.id`, 10000);
    check('arrows and Enter open a file and leave the keyboard in the filter', picked === 'filter' && (await rows()).active === 'src/api/v1/user-list.ts', await rows());
    await press('Escape');

    // ---------- 2. Command-T in Code, then in Diffs.
    const picker = () => cdp.evalWorkbench(`(() => { const w = document.querySelector('.quick-input-widget'); if (!w || w.style.display === 'none') return null; const text = e => e?.textContent.trim() || '';
      return { title: text(w.querySelector('.quick-input-title')), rows: [...w.querySelectorAll('.monaco-list-row')].map(row => ({ name: text(row.querySelector('.label-name')), where: text(row.querySelector('.label-description')), whose: text(row.querySelector('.quick-input-list-label-meta')) })) }; })()`);
    const find = async (title, text, ready) => {
      await cdp.key('t', { meta: true });
      await cdp.waitQuickTitle(title);
      await cdp.type(text);
      return until(picker, shown => shown && ready(shown.rows), 15000, 150);
    };
    const clickIn = async (frame, selector) => { const point = await s.webviewPoint(frame, selector); await cdp.click(point.x, point.y); };
    const opened = (frame, file, from) => frame.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === ${JSON.stringify(file)} && document.body.dataset.fileFrom === '${from}' && document.body.dataset.view === '${from}' && document.querySelector('#file-editor .view-lines')?.textContent.includes(${JSON.stringify(file)})`, 15000).catch(() => false);

    await clickIn(code, '#follow-path');
    const inCode = await find('Find a file in Fix sign-in', 'field', found => found.some(row => row.name === 'field.ts'));
    check('Command-T in Code searches that agent\'s worktree', inCode.rows[0].name === 'field.ts' && inCode.rows[0].where === 'src/ui/forms' && !inCode.rows[0].whose, inCode);
    await s.screenshot('find-in-code');
    await press('Enter');
    check('Enter shows the file in the same Code', await opened(code, 'src/ui/forms/field.ts', 'follow'), await code.eval('({ ...document.body.dataset })'));
    check('the file is marked in All files', (await until(rows, shown => shown.active === 'src/ui/forms/field.ts', 5000, 100))?.active === 'src/ui/forms/field.ts', await rows());
    await code.eval(`document.getElementById('file-back').click()`);

    await s.agentView(signIn, { view: 'diffs' });
    await clickIn(code, '#list-title');
    await find('Find a file in Fix sign-in', 'setup', found => found.some(row => row.name === 'setup.md'));
    await press('Enter');
    check('from Diffs the file opens over Diffs', await opened(code, 'docs/setup.md', 'diffs'), await code.eval('({ ...document.body.dataset })'));
    await code.eval(`document.getElementById('file-back').click()`);

    // ---------- 3. Command-T elsewhere: Overseer's chat, then the agents list. All three slots are in use.
    await s.showGridFrom(home);
    const slotsBefore = await until(slots, shown => shown.length === 3, 15000, 200);
    // The app learns that a page has the keyboard from document.hasFocus(), which a hidden window's
    // pages always report, so a click in the chat is not enough here: its own command is.
    await cdp.command('Overseer: Talk to Overseer');
    await until(() => s.focusedEditor(), label => label && !/^Agent:/.test(label), 10000, 100);
    const everywhere = await find('Find a file in every agent', 'user', found => found.some(row => /blog/.test(row.whose)) && found.some(row => row.name === 'user-search.ts'));
    const shared = everywhere.rows.filter(row => row.name === 'user.ts' && row.where === 'src/api');
    check('the same file in two agents is one row: the agent being viewed first, and how many others have it', everywhere.rows[0] === shared[0] && shared.length === 1 && shared[0].whose === 'shop · Fix sign-in (open now) and 1 other agent', everywhere);
    check('a file of another repository says whose it is', everywhere.rows.some(row => row.name === 'user.ts' && row.where === 'src' && row.whose === 'blog · Write the launch post'), everywhere);
    await s.screenshot('find-everywhere');

    await cdp.key('Enter', { meta: true });
    await cdp.waitQuickTitle('src/api/user.ts: which agent?');
    const agents = await picker();
    check('Command-Enter lists the agents that have it', agents.rows.map(row => row.name).join() === 'Fix sign-in,Add order search', agents);
    await s.screenshot('find-choose-agent');
    await press('ArrowDown'); await press('Enter');
    const other = await s.agentView(searcher);
    check('the chosen agent opens with the file in its Code', await opened(other, 'src/api/user.ts', 'follow'), await other.eval('({ ...document.body.dataset })'));
    await other.waitFor(`document.fonts.status === 'loaded'`, 10000);
    await s.screenshot('opened-from-everywhere');

    await s.clickAgentRow('Add order search');
    await find('Find a file in every agent', 'first.md', found => found.some(row => row.name === 'first.md'));
    await press('Enter');
    const blogRun = s.ctl('state').runs.find(run => run.title === 'Write the launch post').id;
    const blogView = await s.agentView(blogRun);
    check('from the agents list too, in another repository', await opened(blogView, 'posts/first.md', 'follow'), await blogView.eval('({ ...document.body.dataset })'));

    // The new editor can finish opening before the old review tab has closed.
    // Keep checking for stray editors while the three original slots settle.
    const slotsAfter = await until(slots, shown => shown.join() === slotsBefore.join()
      || shown.some(slot => !slot.includes('overseer.')), 15000, 200);
    check('no plain editor opened and the three slots are as they were', (await strays()).length === 0 && slotsBefore.length === 3 && slotsAfter.join() === slotsBefore.join(), { slotsBefore, slotsAfter, strays: await strays() });
    const activations = await s.quiet.activations();
    check('hidden test windows never took the owner\'s focus', !activations.some(event => ['app became active', 'window focused'].includes(event.what)), activations);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
