// Packaged-UI scenario for AC-232 (the review says what it shows) and AC-243 (merge from the agent,
// and it reads merged afterwards), with generic fixture agents in a disposable repository (no paid turns).
// 1. An agent commits a new file (data/features.js) and leaves an untracked .env, then a second
//    turn changes nothing (the owner's "0 files" case): its review counts both files, the new one
//    all added; "Save your edits" waits until you type; each change offers Accept or Reject (AC-263).
// 2. The repository has no remote: the chat offers Merge into main and Publish to GitHub, not
//    Open PR; Open PR from the palette offers the local merge in the window, never a dialog.
// 3. Merge from the chat's button: one confirmation (beside the agent's view, which stays alive and
//    does not reload when it closes) listing the files, the .env apart, with the
//    commit message in an editable field and Squash / Merge commit / Rebase (G6). The owner edits
//    the message and picks Squash: main gets exactly one commit with exactly that message; the
//    repository's pre-commit hook runs; afterwards the chat, its conversation, the side bar, the
//    grid and the review read "Merged into main (commit)", and the chat offers Clean up.
// 3b. A Claude Code fixture agent ends with a summary: the proposed message comes from it in the
//    repository's Conventional Commits style, never the prompt; "Ask Claude Code to write it" fills
//    in its one-turn reply; the owner picks Merge commit: a merge commit with that message.
// 4. A second agent's merge opens on Merge commit (remembered for the repository) and stops on
//    conflicts: the chat says so and offers Cancel merge; a GitHub remote's Open PR is refused
//    while the worktree is mid-merge; Cancel restores the worktree.
// 5. Diffs of an agent that deleted a file and renamed two: the deleted file is only removed lines;
//    a renamed file reads "old name → new name" with only the lines that changed, and one plain
//    line when none did. An agent with no changes says so, naming no view that does not exist.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, git, repoRoot } = require('./harness');

(async () => {
  const s = new Session('review-merge');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fingerprint = dir => JSON.stringify({ status: git(dir, 'status', '--porcelain=v1', '--untracked-files=all'), head: git(dir, 'rev-parse', 'HEAD'), index: git(dir, 'diff', '--cached'), a: fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), notes: fs.existsSync(path.join(dir, 'notes.txt')) && fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8') });
  try {
    const repo = makeRepo(path.join(s.root, 'shop'), { dirty: false });
    // A pre-commit hook that logs each run (the worktrees share it).
    const hooks = path.join(s.root, 'hooks'), hookLog = path.join(s.root, 'hook.log');
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(path.join(hooks, 'pre-commit'), `#!/bin/sh\necho "pre-commit $(git rev-parse --abbrev-ref HEAD)" >> '${hookLog}'\nexit 0\n`, { mode: 0o755 });
    git(repo, 'config', 'core.hooksPath', hooks);
    // The repository writes Conventional Commits with scopes; proposals follow it (G6).
    for (const [file, msg] of [['cart.txt', 'feat(shop): add the cart'], ['price.txt', 'fix(shop): round prices to cents']]) { fs.writeFileSync(path.join(repo, file), msg + '\n'); git(repo, 'add', file); git(repo, 'commit', '-qm', msg); }
    const modeFile = path.join(s.root, 'claude-mode'); fs.writeFileSync(modeFile, 'summary');
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const runState = id => s.ctl('state').runs.find(r => r.id === id);
    const waitDone = async id => { for (let i = 0; i < 80 && !['completed', 'failed', 'interrupted'].includes(runState(id).status); i++) await delay(250); return runState(id); };
    const agent = (title, script) => s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: '', title, workspace_mode: 'worktree' });
    const chatOf = runId => s.agentView(runId, { view: 'chat', ms: 30000 });
    // G6: the merge confirmation is its own page: the files, how it lands and the commit message.
    const mergePage = () => cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 30000);
    // The merge page opens beside the agent's view, at the window's right where toasts appear: a toast
    // from the last merge would cover its buttons, so it is closed first, as the owner would close it.
    const closeToasts = () => cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast .codicon-notifications-clear')].map(b => (b.closest('.action-label') || b).click()).length`);
    const readMerge = page => page.eval(`({ title: document.querySelector('h1').textContent, files: [...document.querySelectorAll('#merge-files li')].map(l => l.dataset.path), untracked: document.getElementById('merge-untracked')?.innerText || '', strategy: document.querySelector('.merge-tile.selected')?.dataset.strategy, strategies: [...document.querySelectorAll('.merge-tile .merge-tile-title')].map(e => e.textContent), message: document.getElementById('merge-message').value, source: document.getElementById('merge-source').textContent, ask: !!document.getElementById('merge-ask'), text: document.body.innerText })`);
    const pickStrategy = async (page, id) => { await click(page, `.merge-tile[data-strategy="${id}"]`); return page.waitFor(`document.querySelector('.merge-tile.selected')?.dataset.strategy === ${JSON.stringify(id)}`, 5000).then(() => true, () => false); };
    const typeMessage = (page, text) => page.eval(`(() => { const f = document.getElementById('merge-message'); f.focus(); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event('input')); return f.value; })()`);
    const parents = rev => git(repo, 'rev-list', '--parents', '-n', '1', rev).trim().split(/\s+/).length - 1;
    // The merge page opens beside the agent's view, often in a narrow column: what is clicked is
    // scrolled into the middle of the view first (clear of its sticky buttons), as the owner would scroll to it.
    const click = async (frame, selector) => { await closeToasts(); await frame.eval(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: 'center' })`); const p = await s.webviewPoint(frame, selector, { hit: 5000 }); await cdp.click(p.x, p.y); await delay(600); };
    const hookRuns = () => (fs.existsSync(hookLog) ? fs.readFileSync(hookLog, 'utf8').trim().split('\n').filter(Boolean).length : 0);

    // ---- 1. The review of an agent that committed a new file, then had a turn that changed nothing.
    const features = agent('Add the features list', "mkdir -p data && printf 'export const features = [];\\nexport default features;\\n' > data/features.js && git add data && git -c user.name=Agent -c user.email=agent@example.invalid commit -qm 'add features' || true; printf 'TOKEN=fixture-not-a-secret\\n' > .env");
    await waitDone(features.run.id);
    s.ctl('run.follow_up', { run_id: features.run.id, prompt: '' });
    await delay(500); await waitDone(features.run.id);
    const ws = features.workspace.path;
    check('fixture: the agent committed data/features.js on its branch and left .env untracked', git(ws, 'log', '-1', '--format=%s') === 'add features' && git(ws, 'status', '--porcelain') === '?? .env', { log: git(ws, 'log', '--oneline', '-2'), status: git(ws, 'status', '--porcelain') });
    await s.selectAgent('Add the features list', { settle: 2000 });
    let review = await s.agentView(features.run.id, { view: 'diffs', ms: 60000 });
    // Accept and Reject show only with Diffs' Hide accepted on; turned on after
    // the file counts are read (with it on, the total reads what is left to review).
    const hideAccepted = frame => frame.eval(`document.body.dataset.hideAccepted === '1' || document.getElementById('hide-accepted').click()`);
    const shown = await review.waitFor(`(() => { if (document.body.dataset.checking !== 'false') return null; const rows = [...document.querySelectorAll('.diff-file')].map(e => ({ path: e.querySelector('.file-path').textContent, status: e.querySelector('.status').textContent, browsed: e.classList.contains('browsed'), added: e.dataset.additions, removed: e.dataset.deletions })); const f = rows.find(r => r.path === 'data/features.js'); if (!f || f.added === undefined) return null; return { total: document.getElementById('total').textContent, count: document.getElementById('total').dataset.count, base: document.getElementById('compare').dataset.label, rows }; })()`, 30000).catch(() => null);
    await s.screenshot('review-committed-new-file');
    const row = shown && shown.rows.find(r => r.path === 'data/features.js');
    check('the review counts the committed new file (never "0 files") and shows it added, every line', shown && shown.count === '2' && /^2 files/.test(shown.total) && row.status === 'A' && !row.browsed && row.added === '2' && row.removed === '0' && shown.rows.some(r => r.path === '.env' && r.status === 'A'), shown);
    await hideAccepted(review);
    const words = await review.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'data/features.js'); const s = e && e.querySelector('.save-file'); const hunk = e && e.querySelector('.hunk-actions'); if (!s || !hunk) return null; return { save: s.textContent, saveHidden: s.hidden, saveTitle: s.title, keep: hunk.querySelector('.hunk-accept').textContent, undo: hunk.querySelector('.hunk-reject').textContent, keepTitle: hunk.querySelector('.hunk-accept').title, undoTitle: hunk.querySelector('.hunk-reject').title }; })()`, 20000).catch(() => null);
    check('Save says what it does ("Save your edits") and shows only once you have typed', words && words.save === 'Save your edits' && words.saveHidden && /does not accept or reject/.test(words.saveTitle), words);
    const newFile = await review.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'data/features.js'); return { deleted: e.querySelectorAll('.line-delete, .inline-deleted-margin-view-zone').length, inserted: e.querySelectorAll('.line-insert').length, hunks: e.dataset.hunks, lines: [...e.querySelectorAll('.editor.modified .view-lines .view-line')].map(l => l.textContent) }; })()`);
    check('the new file is all added lines: no removed line above them, one hunk', newFile.deleted === 0 && newFile.inserted >= 2 && newFile.hunks === '1', newFile);
    check("each change is a clear choice: Accept (the agent's change stays) or Reject (put back what was there)", words && words.keep === 'Accept' && words.undo === 'Reject' && /change stays/.test(words.keepTitle) && /put back/.test(words.undoTitle), words);

    // ---- 2. No remote: Merge into main and Publish to GitHub, never Open PR or a dialog.
    // Native Agent Chat owns a prefixed land bar; the sibling Diffs toolbar has
    // its own unprefixed controls. Inspect each while that view is visible.
    let chat = await chatOf(features.run.id);
    const land = () => chat.eval(`(() => { const b = document.querySelector('#agent-chat-view #agent-chat-land'); return { hidden: b.hidden, state: b.dataset.state, text: document.querySelector('#agent-chat-view #agent-chat-land-text')?.textContent, buttons: [...b.querySelectorAll('button')].map(x => x.id + ':' + x.textContent.trim()) }; })()`);
    const ready = await chat.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land').dataset.state === 'ready'`, 20000).then(land, () => land());
    await s.screenshot('chat-no-remote');
    check('no remote: the chat offers Merge into main and Publish to GitHub, not Open PR', ready.buttons.includes('merge-now:Merge into main') && ready.buttons.includes('publish:Publish to GitHub…') && !ready.buttons.some(b => b.startsWith('open-pr')), ready);
    await s.agentView(features.run.id, { view: 'diffs' });
    const reviewLand = await review.waitFor(`(() => { const l = document.getElementById('land'); return l && l.checkVisibility() && !document.getElementById('land-merge').hidden && { merge: document.getElementById('land-merge').getAttribute('aria-label'), pr: !document.getElementById('land-pr').hidden }; })()`, 20000).catch(() => null);
    check("the review has the same Merge button (no Open PR without a GitHub remote)", reviewLand && reviewLand.merge === 'Merge into main' && !reviewLand.pr, reviewLand);
    await chatOf(features.run.id);
    await cdp.command('Overseer: Open Pull Request…');
    const offered = await cdp.waitQuickTitle('no GitHub remote', 15000).then(() => cdp.quickInputState(), () => null);
    const alert = await cdp.evalWorkbench(`!!document.querySelector('.monaco-dialog-box')`);
    await s.screenshot('open-pr-no-remote');
    check('Open PR with no remote offers the local merge (or Publish to GitHub) in the window, never a dialog', offered && offered.rows.some(r => /Merge into main/.test(r)) && offered.rows.some(r => /Publish to GitHub/.test(r)) && !alert, { offered, alert });
    await cdp.key('Escape'); await delay(400);

    // ---- 3. Merge from the chat's button.
    const hooksBefore = hookRuns();
    const mainBefore = git(repo, 'rev-parse', 'main').trim();
    // The agent's view stays alive under the merge page (it opens beside, not in its place).
    await chat.eval(`window.__overseerKeptAlive = 'before the merge page'`);
    await click(chat, '#agent-chat-view #merge-now');
    let page = await mergePage();
    const first = await readMerge(page);
    check('one confirmation lists the files that land, and the untracked .env apart', first.files.includes('data/features.js') && first.files.includes('.env') && /Not tracked by Git yet[\s\S]*\.env/.test(first.untracked) && /Git's hooks run/.test(first.text), first);
    check('G6: it offers Squash, Merge commit and Rebase, on Squash at first, and a proposed message in the repository\'s style', first.strategies.join('|') === 'Squash|Merge commit|Rebase' && first.strategy === 'squash' && /^feat(\(\w+\))?: add 2 files/.test(first.message) && !/^Overseer/.test(first.message), first);
    const squashed = 'feat(data): start the features list\n\nAn empty list the feature flags fill in later.';
    await typeMessage(page, squashed);
    check('G6: Squash can be picked', await pickStrategy(page, 'squash'));
    await s.screenshot('merge-dialog-squash-edited');
    await click(page, '#merge-confirm');
    // Squash stages the files before it commits: wait for main itself to move.
    const commit = await (async () => { for (let i = 0; i < 40; i++) { const head = git(repo, 'rev-parse', 'main').trim(); if (head !== mainBefore && fs.existsSync(path.join(repo, 'data/features.js'))) return head; await delay(250); } return null; })();
    check('G6: Squash lands exactly one commit with exactly the edited message', !!commit && git(repo, 'log', '-1', '--format=%B', 'main').trim() === squashed && git(repo, 'rev-list', '--count', `${mainBefore}..main`).trim() === '1' && parents('main') === 1, { log: git(repo, 'log', '--format=%h %p %s', '-3', 'main'), body: git(repo, 'log', '-1', '--format=%B', 'main') });
    const short = (commit || '').slice(0, 7);
    check('merged: main has the agent\'s file, and the pre-commit hook ran for the commit of .env', !!commit && fs.existsSync(path.join(repo, '.env')) && hookRuns() > hooksBefore, { log: git(repo, 'log', '--oneline', '-3'), hooks: fs.existsSync(hookLog) && fs.readFileSync(hookLog, 'utf8') });
    const merged = `Merged into main (${short})`;
    chat = await chatOf(features.run.id);
    const kept = await chat.eval(`window.__overseerKeptAlive || null`);
    check("the agent's view did not reload when the merge page closed (the page opened beside it)", kept === 'before the merge page', kept);
    const after = await chat.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land-text')?.textContent === ${JSON.stringify(merged)}`, 20000).then(land, () => land());
    const line = await chat.waitFor(`[...document.querySelectorAll('#agent-chat-view #conv .sys')].map(e => e.textContent.trim()).find(t => t === ${JSON.stringify(merged)}) || null`, 10000).catch(() => null);
    await s.screenshot('chat-merged');
    check('the chat reads "Merged into main (commit)" and offers Clean up', after.state === 'merged' && after.text === merged && after.buttons.includes('cleanup-now:Clean up'), after);
    check('its conversation says it once, with the commit (no raw "merge back" lines)', line === merged && !(await chat.eval(`[...document.querySelectorAll('#agent-chat-view #conv .sys')].some(e => /^merge back$/i.test(e.textContent.trim()))`)), line);
    const rows = await (async () => { for (let i = 0; i < 40; i++) { const r = (await s.agentRows()).filter(r => r.label === 'Add the features list').pop(); if (r && r.description.includes(merged)) return r; await delay(250); } return (await s.agentRows()).filter(r => r.label === 'Add the features list').pop(); })();
    check('the side bar reads "Merged into main (commit)"', rows && rows.description.includes(merged), rows);
    review = await s.agentView(features.run.id, { view: 'diffs' });
    await hideAccepted(review);
    const reviewMerged = await review.waitFor(`document.getElementById('land').checkVisibility() && document.getElementById('land-text')?.textContent === ${JSON.stringify(merged)} && !document.getElementById('land-cleanup').hidden && document.getElementById('land-merge').hidden`, 20000).then(() => true, () => false);
    check('the review reads "Merged into main (commit)" and offers Clean up, no Merge', reviewMerged, await review.eval(`document.getElementById('land')?.innerText`));
    // The independent grid reuses the actual Agent surface. Pin its real tile
    // and inspect that actor's visible native merged label inside its iframe.
    await cdp.command('Overseer: Toggle Agent Grid');
    const tileDeadline = Date.now() + 20000;
    const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`, 20000);
    const gridWait = expression => { const remaining = tileDeadline - Date.now(); if (remaining <= 0) throw Error('Merged grid tile exceeded its 20-second budget'); return grid.waitFor(expression, remaining); };
    const tileSelector = `.agent-grid-tile[data-run="${features.run.id}"]`;
    await gridWait(`!!document.querySelector(${JSON.stringify(tileSelector)})?.querySelector('iframe.agent-surface')`);
    const pin = await s.webviewPoint(grid, `${tileSelector} .agent-grid-pin`); await cdp.click(pin.x, pin.y);
    await gridWait(`document.querySelector(${JSON.stringify(tileSelector)}).querySelector('.agent-grid-pin').getAttribute('aria-pressed') === 'true'`);
    const tile = await gridWait(`(() => {
      const frame = document.querySelector(${JSON.stringify(tileSelector)})?.querySelector('iframe.agent-surface'), doc = frame?.contentDocument;
      const label = doc?.getElementById('land-text');
      return frame?.checkVisibility() && !frame.hidden && doc?.body.dataset.rendererState === 'ready' && doc.body.dataset.runId === ${JSON.stringify(features.run.id)} && doc.body.dataset.embedded === 'true' && doc.body.dataset.view !== 'chat' && label?.checkVisibility() && label.textContent === ${JSON.stringify(merged)} ? label.textContent : null;
    })()`).catch(() => null);
    await s.screenshot('grid-merged');
    check('the grid tile reads "Merged into main (commit)"', tile === merged, tile);
    await cdp.command('Overseer: Toggle Agent Grid'); await delay(800);

    // ---- 3b. A Claude Code agent's summary proposes the message; Ask writes it; Merge commit.
    const prompt = 'Add a /health route file:src/health.js';
    const claude = s.ctl('task.create', { repo, harness: 'claude', prompt, title: 'Add the health route', workspace_mode: 'worktree' });
    await waitDone(claude.run.id);
    await s.selectAgent('Add the health route', { settle: 2000 });
    const chat3 = await chatOf(claude.run.id);
    await chat3.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land').dataset.state === 'ready'`, 20000);
    await click(chat3, '#agent-chat-view #merge-now');
    page = await mergePage();
    const proposed = await readMerge(page);
    check('G6: a second merge opens on the remembered Squash', proposed.strategy === 'squash', proposed.strategy);
    check("G6: the message is proposed from the agent's own summary in the repository's style, never the prompt", proposed.message.split('\n')[0] === 'feat(health): add a /health route in src/health.js that returns 200 ok' && /load balancers/.test(proposed.message) && !proposed.message.includes(prompt) && /own summary/.test(proposed.source) && proposed.ask, proposed);
    await click(page, '#merge-ask');
    const written = await page.waitFor(`document.getElementById('merge-message').value.startsWith('feat(health): add the health route') ? document.getElementById('merge-message').value : null`, 30000).catch(() => null);
    check('G6: "Ask Claude Code to write it" fills in the agent\'s one-turn reply', !!written && /Written by Claude Code/.test(await page.eval(`document.getElementById('merge-source').textContent`)), written);
    check('G6: Merge commit can be picked', await pickStrategy(page, 'merge'));
    await s.screenshot('merge-dialog-merge-commit-agent-message');
    const mainBefore3 = git(repo, 'rev-parse', 'main').trim();
    await click(page, '#merge-confirm');
    const merged3 = await (async () => { for (let i = 0; i < 40; i++) { if (git(repo, 'rev-parse', 'main').trim() !== mainBefore3) return true; await delay(250); } return false; })();
    check('G6: Merge commit lands a merge commit with that message', merged3 && parents('main') === 2 && git(repo, 'log', '-1', '--format=%B', 'main').trim() === written.trim() && fs.existsSync(path.join(repo, 'src/health.js')), { log: git(repo, 'log', '--format=%h %p %s', '-4', 'main') });

    // ---- 4. A merge that stops on conflicts, cancelled from the chat.
    const conflict = agent('Change line five', "sed -i '' 's/^L5: original$/L5: from agent/' a.txt; printf 'agent notes\\n' > notes.txt");
    await waitDone(conflict.run.id);
    fs.writeFileSync(path.join(repo, 'a.txt'), fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace('L5: original', 'L5: from main'));
    git(repo, 'commit', '-qam', 'main changes L5');
    const cws = conflict.workspace.path;
    const before = fingerprint(cws);
    await s.selectAgent('Change line five', { settle: 2000 });
    let chat2 = await chatOf(conflict.run.id);
    await chat2.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land').dataset.state === 'ready'`, 20000);
    await click(chat2, '#agent-chat-view #merge-now');
    page = await mergePage();
    const remembered = await readMerge(page);
    check('G6: the next merge in this repository opens on Merge commit (remembered per repository)', remembered.strategy === 'merge', remembered.strategy);
    await click(page, '#merge-confirm');
    chat2 = await chatOf(conflict.run.id);
    const stopped = await chat2.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land').dataset.state === 'conflicts'`, 20000).then(() => chat2.eval(`(() => { const b = document.querySelector('#agent-chat-view #agent-chat-land'); return { text: document.querySelector('#agent-chat-view #agent-chat-land-text').textContent, buttons: [...b.querySelectorAll('button')].map(x => x.id + ':' + x.textContent.trim()) }; })()`), () => null);
    await s.screenshot('chat-merge-stopped');
    check('a merge stopped on conflicts says so in the chat, with Finish merge and Cancel merge', stopped && stopped.text === 'Merge stopped: conflicts in a.txt' && stopped.buttons.includes('cancel-merge:Cancel merge') && stopped.buttons.includes('merge-now:Finish merge'), stopped);
    check('main is untouched while the merge is stopped', !/from agent/.test(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')), git(repo, 'log', '--oneline', '-2'));
    git(repo, 'remote', 'add', 'origin', 'https://github.com/test-owner/shop.git');
    const pr = s.ctl('workspace.pr_plan', { workspace_id: conflict.workspace.id });
    check('Open PR refuses the worktree in the middle of the merge', pr.ok === false && /unfinished|in progress/.test(pr.reason), pr);
    await click(chat2, '#agent-chat-view #cancel-merge');
    const back = await chat2.waitFor(`document.querySelector('#agent-chat-view #agent-chat-land').dataset.state === 'ready'`, 20000).then(() => true, () => false);
    await s.screenshot('chat-merge-cancelled');
    const restored = fingerprint(cws);
    check('Cancel merge restores the worktree as it was before the merge (the work uncommitted again)', back && restored === before && !git(cws, 'status', '--porcelain').includes('UU'), { before: JSON.parse(before).status, after: JSON.parse(restored).status });
    const cancelLine = await chat2.eval(`[...document.querySelectorAll('#agent-chat-view #conv .sys')].map(e => e.textContent.trim()).filter(t => /^Merge (stopped|cancelled)/.test(t))`);
    check('the conversation says the merge stopped and was cancelled', cancelLine.some(t => t === 'Merge stopped: conflicts in a.txt') && cancelLine.some(t => /^Merge cancelled/.test(t)), cancelLine);

    // ---- 5. Deleted and renamed files in Diffs, and an agent with nothing changed.
    const tidy = agent('Tidy the shop files', "git rm -q c.txt && git mv cart.txt basket.txt && git mv b.txt stock.txt && printf 'L301: counted\\n' >> stock.txt && git add stock.txt && git -c user.name=Agent -c user.email=agent@example.invalid commit -qm 'chore(shop): tidy the files'");
    await waitDone(tidy.run.id);
    await s.selectAgent('Tidy the shop files', { settle: 2000 });
    const tidied = await s.agentView(tidy.run.id, { view: 'diffs', ms: 60000 });
    const fileRow = title => `[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(title)})`;
    const drawn = async title => {
      await tidied.waitFor(`!!${fileRow(title)}`, 30000);
      await tidied.eval(`${fileRow(title)}.scrollIntoView({ block: 'center' })`);
      await tidied.waitFor(`(() => { const e = ${fileRow(title)}; return e.dataset.loadState === 'rendered' && (!!e.querySelector('.file-note') || Number(e.dataset.hunks) > 0); })()`, 20000);
      await delay(800);
      return tidied.eval(`(() => { const e = ${fileRow(title)}; return { status: e.querySelector('.status').textContent, deleted: e.querySelectorAll('.line-delete, .inline-deleted-margin-view-zone').length, inserted: e.querySelectorAll('.line-insert').length, hunks: e.dataset.hunks, note: e.querySelector('.file-note')?.textContent || '', lines: e.querySelectorAll('.view-line').length }; })()`);
    };
    const gone = await drawn('c.txt').catch(error => ({ error: error.message }));
    check('a deleted file shows only its removed lines: no added line, one hunk', gone.status === 'D' && gone.deleted >= 1 && gone.inserted === 0 && gone.hunks === '1', gone);
    await s.screenshot('review-deleted-file');
    const moved = await drawn('cart.txt → basket.txt').catch(error => ({ error: error.message }));
    check('a renamed file reads "old name → new name", and one plain line when its lines did not change', moved.status === 'R' && moved.note === 'Renamed. Its lines did not change.' && moved.lines === 0 && moved.hunks === '0', moved);
    const edited = await drawn('b.txt → stock.txt').catch(error => ({ error: error.message }));
    check('a renamed file that also changed shows the changed lines only', edited.status === 'R' && edited.inserted >= 1 && edited.inserted <= 2 && !edited.note && edited.hunks === '1', edited);
    await s.screenshot('review-renamed-files');

    const idle = agent('Look around the shop', 'true');
    await waitDone(idle.run.id);
    await s.selectAgent('Look around the shop', { settle: 2000 });
    const nothing = await s.agentView(idle.run.id, { view: 'diffs', ms: 60000 });
    const emptyText = await nothing.waitFor(`(() => { const e = document.querySelector('.empty'); return document.body.dataset.checking === 'false' && e && !/Checking/.test(e.textContent) ? e.textContent : null; })()`, 30000).catch(() => null);
    check('an agent with no changes says so in plain words, naming no view', emptyText === 'This agent has no changes in this comparison yet.', emptyText);
    await s.screenshot('review-no-changes');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { s.note('toasts', await s.cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item')].map(t => t.innerText)`)); } catch {}
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
