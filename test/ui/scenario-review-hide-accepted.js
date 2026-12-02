// Packaged-UI scenario for Diffs' Hide accepted, generic fixture runs only (no
// paid turns). Diffs stay one view; the toggle at the right end of the Diffs bar only filters it:
//   off (the default)  every change since the task started, read only: no Accept / Reject anywhere;
//   on                 accepted hunks are hidden and Accept / Reject show; accepting a hunk hides it
//                      and lowers "N left to review"; accepting a whole file drops it out of the list;
//                      Reject still reverts the change on disk; nothing is staged or committed;
//   off again          everything since the task started shows again, with no buttons;
//   remembered         per workspace across a window reload, and the same in the popped-out Agent view.
// Also: the file-list toggle is a pressed toggle, and a non-UTF-8 text file renders (with a note).
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, git } = require('./harness');

const EDIT = `sed -i '' -e 's/^L10: original$/L10: agent edit/' -e 's/^L100: original$/L100: agent edit/' -e 's/^L200: original$/L200: agent edit/' a.txt
sed -i '' -e 's/^L50: original$/L50: agent edit/' -e 's/^L250: original$/L250: agent edit/' b.txt
printf 'caf\\351 cr\\350me\\n' > latin.txt
echo done`;

(async () => {
  const s = new Session('review-hide-accepted');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const line = (file, n) => fs.readFileSync(file, 'utf8').split('\n')[n - 1];
  try {
    const repo = makeRepo(path.join(s.root, 'hide-demo'), { dirty: false });
    s.settings({ 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const t = s.ctl('task.create', { repo, workspace_mode: 'worktree', harness: 'generic', program: '/bin/sh', args: ['-c', EDIT], prompt: '', title: 'hide accepted' });
    const W = t.workspace.path, runId = t.run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === runId)?.status, st => st === 'completed', 30000, 200);
    const indexBefore = git(W, 'diff', '--cached');
    await s.selectRun(runId);
    let r = await s.agentView(runId, { view: 'diffs' });

    const fileState = (frame, file) => frame.eval(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); if (!e) return null;
      const shown = x => !!x && x.getClientRects().length > 0 && getComputedStyle(x).display !== 'none';
      return { hidden: e.hidden, load: e.dataset.loadState, hunks: Number(e.dataset.hunks || 0), bars: [...e.querySelectorAll('.hunk-actions')].filter(shown).length,
        acceptFile: shown(e.querySelector('.file-accept')), rejectFile: shown(e.querySelector('.file-reject')), inTree: !!document.querySelector('#tree button[data-path=' + JSON.stringify(${JSON.stringify(file)}) + ']'),
        encoding: e.querySelector('.file-encoding')?.textContent || '', problem: e.querySelector('.file-problem')?.textContent || '' }; })()`);
    const waitFile = (frame, file, pred, ms = 20000) => frame.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); if (!e) return false; const hunks = Number(e.dataset.hunks || 0); const bars = e.querySelectorAll('.hunk-actions').length; return (${pred}); })()`, ms);
    const anyButtons = frame => frame.eval(`(() => { const shown = x => x.getClientRects().length > 0 && getComputedStyle(x).display !== 'none';
      return [...document.querySelectorAll('.hunk-actions, .hunk-accept, .hunk-reject, .file-accept, .file-reject')].filter(shown).length; })()`);
    const bar = frame => frame.eval(`(() => { const b = document.getElementById('hide-accepted'), tb = document.getElementById('file-toolbar'), nav = document.getElementById('toggle-navigator');
      const br = b.getBoundingClientRect(), tr = tb.getBoundingClientRect();
      return { pressed: b.getAttribute('aria-pressed'), text: b.textContent.trim(), rightGap: Math.round(tr.right - br.right), sameRow: br.top >= tr.top && br.bottom <= tr.bottom,
        left: document.getElementById('total').dataset.left, pending: document.getElementById('total').dataset.pending, total: document.getElementById('total').textContent,
        navPressed: nav.getAttribute('aria-pressed'), navIcon: nav.querySelector('.codicon').className, navBg: getComputedStyle(nav).backgroundColor, navColor: getComputedStyle(nav).color }; })()`);
    const press = async (frame, selector) => { const p = await s.webviewPoint(frame, selector); await cdp.click(p.x, p.y); await delay(300); };
    // A hunk's button, the hunk chosen by the text of its first working line.
    const hunkButton = async (frame, file, text, which) => {
      const fileSelector = '#tree button[data-path=' + JSON.stringify(file) + ']';
      await frame.waitFor(`!!document.querySelector(${JSON.stringify(fileSelector)})`, 15000);
      await frame.eval(`document.querySelector(${JSON.stringify(fileSelector)}).click()`);
      await frame.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === ${JSON.stringify(file)}); if (!e || e.dataset.loadState !== 'rendered') return false;
        const lines = [...e.querySelectorAll('.editor.modified .view-line')];
        const target = lines.find(l => l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)})); if (!target) return false;
        const top = target.getBoundingClientRect().top;
        const bars = [...e.querySelectorAll('.hunk-actions')].sort((a, b) => Math.abs(a.getBoundingClientRect().top - top) - Math.abs(b.getBoundingClientRect().top - top));
        const bar = bars[0]; if (!bar) return false; document.querySelectorAll('#hunk-btn').forEach(b => b.removeAttribute('id'));
        bar.querySelector('.hunk-${which}').id = 'hunk-btn'; document.getElementById('diffs').scrollTop += bar.getBoundingClientRect().top - 200; return true; })()`, 20000);
      await press(frame, '#hunk-btn');
    };

    // ---------- Off (the default): the plain view, no buttons anywhere.
    await waitFile(r, 'a.txt', `e.dataset.loadState === 'rendered' && hunks === 3`);
    let b = await bar(r);
    check('Hide accepted is off by default, labelled, at the far right of the Diffs bar', b.pressed === 'false' && b.text === 'Hide accepted' && b.rightGap <= 16 && b.sameRow, b);
    check('off: no Accept / Reject on hunks or file headers', await anyButtons(r) === 0, { a: await fileState(r, 'a.txt') });
    check('off: the header counts the changed files', /^\d+ files?$/.test(b.total), b.total);
    check('the file-list toggle is pressed (accent) while the list shows, with a sidebar icon', b.navPressed === 'true' && /layout-sidebar-left/.test(b.navIcon), b);
    await s.screenshot('off-plain-view');
    await press(r, '#toggle-navigator');
    const navOff = await bar(r);
    check('the file-list toggle is unpressed while the list is hidden, with another look', navOff.navPressed === 'false' && navOff.navBg !== b.navBg, navOff);
    await s.screenshot('file-list-hidden');
    await press(r, '#toggle-navigator');

    // ---------- A non-UTF-8 text file renders (Windows-1252), with a note, never a decoder error.
    await r.eval(`document.querySelector('#tree button[data-path="latin.txt"]').click()`);
    await waitFile(r, 'latin.txt', `['rendered', 'unsupported'].includes(e.dataset.loadState)`);
    const latin = await fileState(r, 'latin.txt');
    const latinText = await r.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'latin.txt').querySelector('.editor.modified .view-lines')?.textContent.replace(/\\u00a0/g, ' ') || ''`);
    check('a non-UTF-8 text file renders with its encoding noted', latin.load === 'rendered' && /1252/.test(latin.encoding) && /café crème/.test(latinText) && !/not valid/.test(latin.problem), { latin, latinText });

    // ---------- On: the buttons show; accepted hunks hide; the count is what is left.
    await press(r, '#hide-accepted');
    await r.waitFor(`document.body.dataset.hideAccepted === '1' && document.getElementById('total').dataset.pending === 'false'`, 30000);
    await waitFile(r, 'a.txt', `e.dataset.loadState === 'rendered' && bars === 3`);
    b = await bar(r);
    const leftStart = Number(b.left);
    check('on: Accept / Reject show on hunks and file headers', (await fileState(r, 'a.txt')).bars === 3 && (await fileState(r, 'a.txt')).acceptFile && (await anyButtons(r)) > 0, await fileState(r, 'a.txt'));
    check('on: the header says how many changes are left to review', b.pressed === 'true' && leftStart === 6 && b.total === '6 left to review', b);
    await s.screenshot('on-with-buttons');

    const aBefore = fs.readFileSync(path.join(W, 'a.txt'), 'utf8');
    await hunkButton(r, 'a.txt', 'L10: agent edit', 'accept');
    await waitFile(r, 'a.txt', `hunks === 2 && bars === 2`);
    const afterOne = await bar(r);
    const aLines = await r.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'a.txt').querySelector('.editor.modified .view-lines')?.textContent || ''`);
    check('accepting a hunk hides it and lowers the count by one', Number(afterOne.left) === leftStart - 1 && afterOne.total === `${leftStart - 1} left to review`, { afterOne, shows10AsChange: /L10: agent edit/.test(aLines) });
    check('accepting writes nothing and stages nothing', fs.readFileSync(path.join(W, 'a.txt'), 'utf8') === aBefore && git(W, 'diff', '--cached') === indexBefore);

    await r.eval(`document.querySelector('#tree button[data-path="b.txt"]').click()`);
    await waitFile(r, 'b.txt', `e.dataset.loadState === 'rendered' && bars === 2`);
    await r.eval(`[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'b.txt').querySelector('.file-accept').id = 'accept-b'`);
    await press(r, '#accept-b');
    await r.waitFor(`(() => { const e = [...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path').textContent === 'b.txt'); return !!e && e.hidden && !document.querySelector('#tree button[data-path="b.txt"]'); })()`, 20000);
    const afterFile = await bar(r);
    check('accepting all of a file\'s hunks removes the file from the list and the diffs', Number(afterFile.left) === leftStart - 3, { afterFile, b: await fileState(r, 'b.txt') });
    await s.screenshot('on-after-accepts');

    await hunkButton(r, 'a.txt', 'L100: agent edit', 'reject');
    await waitFile(r, 'a.txt', `hunks === 1`);
    await until(() => line(path.join(W, 'a.txt'), 100), v => v === 'L100: original', 10000, 200).catch(() => {});
    check('Reject still reverts that change on disk (and only it)', line(path.join(W, 'a.txt'), 100) === 'L100: original' && line(path.join(W, 'a.txt'), 10) === 'L10: agent edit' && line(path.join(W, 'a.txt'), 200) === 'L200: agent edit' && git(W, 'diff', '--cached') === indexBefore,
      { l10: line(path.join(W, 'a.txt'), 10), l100: line(path.join(W, 'a.txt'), 100), l200: line(path.join(W, 'a.txt'), 200) });

    // ---------- Off again: everything since the task started, no buttons.
    await press(r, '#hide-accepted');
    await r.waitFor(`document.body.dataset.hideAccepted === ''`, 10000);
    await waitFile(r, 'a.txt', `e.dataset.loadState === 'rendered' && hunks === 2`);
    await r.eval(`document.querySelector('#tree button[data-path="b.txt"]')?.click()`);
    await waitFile(r, 'b.txt', `!e.hidden && e.dataset.loadState === 'rendered' && hunks === 2`).catch(() => {});
    const offAgain = { a: await fileState(r, 'a.txt'), b: await fileState(r, 'b.txt'), buttons: await anyButtons(r), bar: await bar(r) };
    check('turning it off shows every change since the task started again, with no buttons', offAgain.a.hunks === 2 && !offAgain.b.hidden && offAgain.b.inTree && offAgain.b.hunks === 2 && offAgain.buttons === 0 && /files?$/.test(offAgain.bar.total), offAgain);
    await s.screenshot('off-again-everything');

    // ---------- Remembered per workspace: across a window reload.
    await press(r, '#hide-accepted');
    await r.waitFor(`document.body.dataset.hideAccepted === '1'`, 10000);
    cdp = await s.reload();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'after reload');
    await s.selectRun(runId);
    r = await s.agentView(runId, { view: 'diffs' });
    await r.waitFor(`document.body.dataset.hideAccepted === '1' && document.getElementById('hide-accepted').getAttribute('aria-pressed') === 'true'`, 20000).catch(() => {});
    await r.waitFor(`document.getElementById('total').dataset.pending === 'false'`, 30000).catch(() => {});
    const restored = await bar(r);
    check('the toggle is remembered across a window reload, with the same count', restored.pressed === 'true' && restored.total === `${leftStart - 4} left to review` && !(await fileState(r, 'b.txt'))?.inTree, restored);

    // ---------- The popped-out Agent view: the same toggle, the same state.
    if (s.standalone && await r.eval(`!!document.getElementById('ov-window') && !document.getElementById('ov-window').hidden`)) {
      await press(r, '#ov-window');
      await delay(1500);
      const out = await s.agentView(runId, { view: 'diffs' });
      await out.waitFor(`document.getElementById('ov-window')?.dataset.out === '1'`, 20000).catch(() => {});
      await out.waitFor(`document.getElementById('total').dataset.pending === 'false'`, 30000).catch(() => {});
      const popped = { ...await bar(out), out: await out.eval(`document.getElementById('ov-window').dataset.out`) };
      check('the popped-out Agent view shows the same Hide accepted state and count', popped.pressed === 'true' && popped.total === restored.total, popped);
      // This frame is in the other window: its own click, not the main window's pointer.
      await out.eval(`document.getElementById('hide-accepted').click()`);
      await out.waitFor(`document.body.dataset.hideAccepted === ''`, 10000).catch(() => {});
      check('turning it off in the popped-out window gives the plain view there', await out.eval(`document.body.dataset.hideAccepted === ''`) && await anyButtons(out) === 0);
      await out.eval(`document.getElementById('ov-window').click()`); await delay(1500);
    } else s.note('no Pop out button here (not the standalone app): pop-out check skipped');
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
