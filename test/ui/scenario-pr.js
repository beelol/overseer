// Packaged-UI scenario for AC-50 with a SYNTHETIC GitHub CLI (a script standing in for `gh` through
// OVERSEER_GH, answering as `gh pr create` does) and a local bare repository standing in for
// github.com (git insteadOf); no real GitHub, no tokens. Open PR goes through the daemon's
// `workspace.pr_open`, with the owner's own Git and GitHub CLI sign-in, as on the phone and in the
// TUI. Covers: Open PR explained when there is no remote and when the remote is not GitHub; the
// GitHub CLI signed out (what to do, nothing pushed); then the branch is committed and pushed, a pull
// request is created with a generated description, re-opening finds the existing one, and nothing is
// merged. The live PR is owner-confirmed.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, git, repoRoot } = require('./harness');

(async () => {
  // OVERSEER_LAYOUT_THEME picks the theme of its pictures ("Overseer Dark" by default).
  const theme = process.env.OVERSEER_LAYOUT_THEME || 'Overseer Dark';
  const s = new Session(/Light/.test(theme) ? 'pr-light' : 'pr');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  // The GitHub CLI stand-in: not installed while `gh-missing` exists (it runs nothing, as a missing
  // binary does: exit 127); signed out while `gh-signed-out` exists (gh's own words), else `pr create`
  // records its arguments and answers with the new pull request's address, or, the second time, with
  // gh's "already exists" answer naming it.
  const ghLog = path.join(s.root, 'gh.log'), ghOut = path.join(s.root, 'gh-signed-out'), ghGone = path.join(s.root, 'gh-missing'), gh = path.join(s.root, 'gh');
  fs.writeFileSync(gh, `#!/usr/bin/env node
const fs = require('fs'), args = process.argv.slice(2);
if (fs.existsSync(${JSON.stringify(ghGone)})) { process.stderr.write('gh: command not found\\n'); process.exit(127); }
if (args[0] === '--version') { process.stdout.write('gh version 2.83.1 (2025-11-13)\\n'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  if (fs.existsSync(${JSON.stringify(ghOut)})) { process.stderr.write('You are not logged into any GitHub hosts. To log in, run: gh auth login\\n'); process.exit(1); }
  process.stdout.write('github.com\\n  ✓ Logged in to github.com account test-owner (keyring)\\n'); process.exit(0);
}
const made = fs.existsSync(${JSON.stringify(ghLog)});
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + '\\n');
const head = args[args.indexOf('--head') + 1];
if (made) { process.stderr.write('a pull request for branch "' + head + '" into branch "main" already exists:\\nhttps://github.com/test-owner/pr-demo/pull/42\\n'); process.exit(1); }
process.stdout.write('https://github.com/test-owner/pr-demo/pull/42\\n');
`, { mode: 0o755 });
  fs.writeFileSync(ghOut, ''); fs.writeFileSync(ghGone, '');
  try {
    const repo = makeRepo(path.join(s.root, 'pr-demo'), { dirty: false });
    const bare = path.join(s.root, 'github-standin.git');
    git(s.root, 'init', '-q', '--bare', bare);
    s.settings({ 'window.dialogStyle': 'custom', 'workbench.colorTheme': theme });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_GH: gh });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const t = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', `sed -i '' 's/^L4: original$/L4: agent change for the PR/' a.txt; printf 'notes\\n' > NOTES.md`], prompt: 'Change L4 and add NOTES.md', title: 'PR demo change' });
    for (let i = 0; i < 40 && s.ctl('state').runs.find(r => r.id === t.run.id).status !== 'completed'; i++) await delay(300);
    const mainBefore = git(repo, 'rev-parse', 'main');
    // Select the managed agent, then open Chat for its action menu.
    await s.selectAgent('PR demo change', { settle: 2000 });
    let panel = await s.agentView(t.run.id, { view: 'chat' });
    await panel.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('#agent-chat-view #more')`, 15000);
    // Open pull request lives in the chat's … menu.
    // The menu offers Open pull request only with a GitHub remote (AC-232); opening it checks the remote again.
    const menuItems = async () => {
      if (!(await panel.eval(`!!document.getElementById('merge')`))) { const m = await s.webviewPoint(panel, '#more'); await cdp.click(m.x, m.y); await delay(300); }
      return panel.eval(`[...document.querySelectorAll('.menu .menu-item')].map(b => b.id).filter(Boolean)`);
    };
    const closeMenu = async () => { if (await panel.eval(`!!document.getElementById('merge')`)) { await panel.eval(`document.getElementById('more').click()`); await delay(300); } };
    const menuUntil = async (want, tries = 20) => {
      let ids = [];
      for (let i = 0; i < tries; i++) { ids = await menuItems(); if (want(ids)) return ids; await closeMenu(); await delay(500); }
      return ids;
    };
    const clickPr = async () => {
      await menuUntil(ids => ids.includes('pr'));
      for (let i = 0; i < 20 && await panel.eval(`document.getElementById('pr')?.disabled !== false`); i++) { await closeMenu(); await delay(500); await menuItems(); }
      const p = await s.webviewPoint(panel, '#pr'); await cdp.click(p.x, p.y); await delay(1200);
    };
    // Open PR answers with dialogs, not toasts (VS Code's Do Not Disturb hides toasts). Read one, then close it.
    const dialogText = pattern => cdp.waitFor(`(() => { const d = document.querySelector('.monaco-dialog-box'); return d && ${pattern}.test(d.innerText) ? d.innerText : null; })()`, 20000).catch(() => null);
    const closeDialog = async () => {
      const b = await cdp.evalWorkbench(`(() => { const d = document.querySelector('.monaco-dialog-box'); const b = d && [...d.querySelectorAll('.monaco-button')].find(b => /^(Cancel|OK)$/.test(b.textContent.trim())); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      if (b) await cdp.click(b.x, b.y); await delay(500);
    };
    const toast = async pattern => { const t = await dialogText(pattern); return t; };
    // Open PR's own progress in the status bar ("Opening a pull request on …"): gone once an answer shows.
    const opening = () => cdp.evalWorkbench(`[...document.querySelectorAll('.statusbar-item')].some(e => /Opening a pull request/.test(e.textContent))`);
    const progressGone = async () => { const end = Date.now() + 2000; while (Date.now() < end) { if (!(await opening())) return true; await delay(100); } return !(await opening()); };
    const clear = closeDialog;

    // Like the owner's VS Code: Do Not Disturb on, which hides info and warning toasts.
    await cdp.command('Notifications: Toggle Do Not Disturb Mode'); await delay(500);
    // No remote (AC-232): no Open pull request; Merge into main and Publish to GitHub instead, and the
    // palette's Open PR offers them in the window, never a dialog.
    const noRemote = await menuUntil(ids => ids.includes('publish-menu'));
    await closeMenu();
    await cdp.command('Overseer: Open Pull Request…');
    const offered = await cdp.waitQuickTitle('no GitHub remote', 15000).then(() => cdp.quickInputState(), () => null);
    const alert = await cdp.evalWorkbench(`!!document.querySelector('.monaco-dialog-box')`);
    check('no remote: the menu offers Publish to GitHub instead of Open pull request; Open PR offers the local merge, never a dialog',
      noRemote.includes('publish-menu') && noRemote.includes('merge') && !noRemote.includes('pr') && offered && offered.rows.some(r => /Merge into main/.test(r)) && !alert, { noRemote, offered, alert });
    await cdp.key('Escape'); await delay(400);
    // A non-GitHub remote: no Open pull request either; the palette's Open PR says why and offers the local merge.
    git(repo, 'remote', 'add', 'origin', 'https://gitlab.example.invalid/team/pr-demo.git');
    const notGitHubMenu = await menuUntil(ids => !ids.includes('publish-menu') && !ids.includes('pr'));
    await closeMenu();
    await cdp.command('Overseer: Open Pull Request…');
    const notGitHub = await cdp.waitQuickTitle('not on GitHub', 15000).then(() => cdp.quickInputState(), () => null);
    check('a non-GitHub remote: no Open pull request in the menu; Open PR explains it and offers the local merge', !notGitHubMenu.includes('pr') && notGitHub && notGitHub.rows.some(r => /Merge into main/.test(r)), { notGitHubMenu, notGitHub });
    await cdp.key('Escape'); await delay(400);
    // A GitHub remote, but the GitHub CLI on this Mac is signed out: it says what to do, and nothing
    // is committed, pushed or created.
    git(repo, 'remote', 'set-url', 'origin', 'https://github.com/test-owner/pr-demo.git');
    git(repo, 'config', `url.${bare}.insteadOf`, 'https://github.com/test-owner/pr-demo.git');
    await clickPr();
    const outPage = await cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 20000);
    const outNote = await outPage.eval(`document.body.innerText`);
    check('the confirmation says it uses your Git sign-in and your GitHub CLI, never an editor sign-in', /your Git sign-in and opens the pull request with your GitHub CLI \(gh\)/.test(outNote) && !/VS Code/.test(outNote), outNote.slice(0, 600));
    const outGo = await s.webviewPoint(outPage, '#merge-confirm'); await cdp.click(outGo.x, outGo.y);
    // Not installed: one plain sentence and the command that installs it, no raw
    // error, and nothing committed, pushed or created.
    const missing = await toast('/Install the GitHub CLI/');
    const goneCleared = await progressGone();
    const untouched = () => !fs.existsSync(ghLog) && !git(bare, 'branch', '--list').includes('pr-demo') && git(t.workspace.path, 'status', '--porcelain') !== '';
    check('the GitHub CLI not installed: one sentence, the install command, and nothing committed, pushed or created',
      /Install the GitHub CLI \(gh\) to open pull requests from Overseer\./.test(missing || '') && /brew install gh/.test(missing || '') && !/ENOENT|No such file|os error|exit|127|command not found/.test(missing || '') && untouched(), { missing, untouched: untouched() });
    check('the status bar no longer says it is opening the pull request once that dialog shows', goneCleared, { goneCleared });
    await s.screenshot('gh-missing');
    await clear();
    fs.rmSync(ghGone);
    // Installed, but signed out: the same flow says to sign in, and still nothing happens.
    panel = await s.agentView(t.run.id, { view: 'chat' });
    await clickPr();
    const outPage2 = await cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 20000);
    const outGo2 = await s.webviewPoint(outPage2, '#merge-confirm'); await cdp.click(outGo2.x, outGo2.y);
    const signedOut = await toast("/isn't signed in on this Mac/");
    const outCleared = await progressGone();
    const nothingYet = !fs.existsSync(ghLog) && !git(bare, 'branch', '--list').includes('pr-demo') && git(t.workspace.path, 'status', '--porcelain') !== '';
    check('the GitHub CLI signed out: Open PR says to run gh auth login, in a dialog, and commits, pushes and creates nothing', /GitHub CLI isn't signed in on this Mac\. Run gh auth login in Terminal, then try again\./.test(signedOut || '') && !/VS Code/.test(signedOut || '') && nothingYet, { signedOut, nothingYet });
    check('the status bar no longer says it is opening the pull request once the dialog shows', outCleared, { outCleared });
    await s.screenshot('signed-out');
    await clear();
    fs.rmSync(ghOut);
    // The confirmation page covered the agent's view while it was open; read the view anew.
    panel = await s.agentView(t.run.id, { view: 'chat' });
    await clickPr();
    // G6: the confirmation is a page with the commit message Open PR makes, proposed and editable.
    const prPage = await cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 20000);
    const dialog = await prPage.eval(`({ text: document.body.innerText, message: document.getElementById('merge-message').value, shown: !document.querySelector('.merge-message').hidden, strategies: !!document.querySelector('.merge-tile'), files: Object.fromEntries([...document.querySelectorAll('#merge-files li')].map(li => [li.dataset.path, li.querySelector('.merge-status')?.textContent])) })`);
    check('each file shows its real status from git: the new NOTES.md is A, the changed a.txt is M', dialog.files['NOTES.md'] === 'A' && dialog.files['a.txt'] === 'M' && Object.keys(dialog.files).length === 2, dialog.files);
    check('the confirmation counts the files it commits in words: "Commits 2 uncommitted files"', /Commits 2 uncommitted files to overseer\/pr-demo-change first:/.test(dialog.text) && !/\(s\)/.test(dialog.text), dialog.text.slice(0, 300));
    check('G6: Open PR proposes the commit message (never the prompt or "Overseer: …") in an editable field, with no merge strategy',
      dialog.shown && !dialog.strategies && !!dialog.message.trim() && !dialog.message.startsWith('Overseer') && dialog.message.split('\n')[0] !== 'Change L4 and add NOTES.md', dialog);
    const prMessage = 'Change L4 for the pull request\n\nNOTES.md says what changed.';
    await prPage.eval(`(() => { const f = document.getElementById('merge-message'); f.value = ${JSON.stringify(prMessage)}; f.dispatchEvent(new Event('input')); })()`);
    await s.screenshot('confirm-open-pr');
    const go = await s.webviewPoint(prPage, '#merge-confirm'); await cdp.click(go.x, go.y);
    const opened = await toast('/Pull request #42 is open/');
    const openCleared = await progressGone();
    const calls = fs.readFileSync(ghLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const arg = (a, k) => a[a.indexOf(k) + 1];
    const create = calls[0] && { head: arg(calls[0], '--head'), base: arg(calls[0], '--base'), title: arg(calls[0], '--title'), body: arg(calls[0], '--body'), repo: arg(calls[0], '--repo') };
    const branch = t.workspace.branch;
    const pushed = git(bare, 'rev-parse', `refs/heads/${branch}`);
    const worktreeHead = git(t.workspace.path, 'rev-parse', 'HEAD');
    check('Open PR commits the worktree, pushes the branch and creates the pull request with a generated description and no attribution',
      !!opened && /test-owner\/pr-demo: overseer\/pr-demo-change → main/.test(dialog.text) && calls[0][0] === 'pr' && calls[0][1] === 'create' && create.repo === 'test-owner/pr-demo' && create.head === branch && create.base === 'main' && create.title === 'Change L4 for the pull request' && /NOTES\.md says what changed/.test(create.body) &&
      git(t.workspace.path, 'log', '-1', '--format=%B').trim() === prMessage &&
      !/Overseer|never merges/.test(create.body) && /Change L4 and add NOTES\.md/.test(create.body) && /`M` a\.txt/.test(create.body) && /`A` NOTES\.md/.test(create.body) && pushed === worktreeHead,
      { opened, dialog: dialog.text, create: create && { ...create, body: create.body.slice(0, 400) }, pushed, worktreeHead });
    check('the status bar no longer says it is opening the pull request once it is open', openCleared, { openCleared });
    await s.screenshot('pr-opened');
    const recorded = s.ctl('events.list', { run_id: t.run.id, limit: 5000 }).events.find(e => e.kind === 'pull_request');
    check('the pull request is recorded on the run (URL and number only)', recorded?.payload.number === 42 && /\/pull\/42$/.test(recorded.payload.url), recorded?.payload);
    await clear();
    // The confirmation page covered the agent's view while it was open; read the view anew.
    panel = await s.agentView(t.run.id, { view: 'chat' });
    // Opening again finds the existing pull request instead of failing.
    await clickPr();
    const againPage = await cdp.webview(`document.body.dataset.ready === 'true' && !!document.getElementById('merge-confirm')`, 20000);
    const again = await s.webviewPoint(againPage, '#merge-confirm');
    await cdp.click(again.x, again.y);
    const existing = await toast('/Pull request #42 is open/');
    if (!existing) { await s.screenshot('open-again'); s.note('toasts', await cdp.evalWorkbench(`[...document.querySelectorAll('.notification-toast, .notifications-center .notification-list-item, .monaco-dialog-box')].map(t => t.innerText)`)); }
    check('opening again reuses the existing pull request', !!existing, existing);
    // Overseer handles no GitHub token at all: nothing put in git's config for the push.
    const extraHeader = git(repo, 'config', '--list').includes('extraheader') || git(t.workspace.path, 'config', '--list').includes('extraheader');
    check('no automatic merge, and no token put in git config', git(repo, 'rev-parse', 'main') === mainBefore && !extraHeader, { mainBefore, extraHeader });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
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
