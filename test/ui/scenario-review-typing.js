// The owner's report: in the Agent view, Diffs (and Code's Manual Edit) could not be
// typed into. The app's window opens no folder, so the extension has no workspace storage, and the
// Diffs editor refused every edit for want of a place for its recovery copy. Other review scenarios
// open a folder and type with Input.insertText, so they never saw it. This one runs as the owner's
// app does (no folder) and types as a keyboard does (each character a keyDown carrying its text,
// through the workbench and the webview): into the Diffs editor, then ⌘Z, Reject and ⌘Z, Accept;
// into Manual Edit (⌥⌘E) of the file Code shows, then ⌘S, which must land on disk. Then the same
// after a relaunch, on the restored Agent view. Fixture agent only, no paid turns.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, delay } = require('./harness');

(async () => {
  const s = new Session('review-typing'), result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp; const runs = [];
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.install(latestVsix());
    s.launch(); // no folder, as the Overseer app opens
    cdp = await s.connect();
    await s.waitOnline();
    const keyboard = async text => {
      if (cdp.focusWorkbenchWindow) await cdp.focusWorkbenchWindow();
      for (const ch of text) {
        const letter = /[a-z]/i.test(ch), digit = /[0-9]/.test(ch);
        const base = { key: ch, code: letter ? 'Key' + ch.toUpperCase() : digit ? 'Digit' + ch : ch === ' ' ? 'Space' : 'Minus',
          windowsVirtualKeyCode: letter ? ch.toUpperCase().charCodeAt(0) : digit ? ch.charCodeAt(0) : ch === ' ' ? 32 : 189, modifiers: /[A-Z]/.test(ch) ? 8 : 0 };
        await cdp.call('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: ch, unmodifiedText: ch.toLowerCase() }, cdp.workbench);
        await cdp.call('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, cdp.workbench);
      }
      await cdp.renderedInput();
    };
    // The agent edits two lines of a.txt and keeps running, as an agent the owner watches does.
    const id = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', `sed -i '' -e 's/^L10: original$/L10: agent edit/' -e 's/^L200: original$/L200: agent edit/' a.txt; echo done; sleep 600`], prompt: '', title: 'Typing check' }).run.id;
    runs.push(id);
    const ws = await until(() => { const st = s.ctl('state'); const run = st.runs.find(r => r.id === id); const task = run && st.tasks.find(t => t.id === run.task_id); return task && st.workspaces.find(w => w.id === task.workspace_id)?.path; }, Boolean, 20000, 200);
    const line = n => fs.readFileSync(path.join(ws, 'a.txt'), 'utf8').split('\n')[n - 1];
    await until(() => line(200), l => l === 'L200: agent edit', 30000, 200);

    const pass = async (tag, when) => {
      await s.selectRun(id);
      // ---------- Diffs: typing, ⌘Z; Reject and ⌘Z; Accept.
      const diffs = await s.agentView(id, { view: 'diffs' });
      const row = `[...document.querySelectorAll('.diff-file')].find(e => e.querySelector('.file-path')?.textContent === 'a.txt')`;
      const settled = () => diffs.waitFor(`(() => { const e = ${row}; return !!e && e.dataset.loadState === 'rendered' && e.getAttribute('aria-busy') === 'false' && e.dataset.editState === 'ready' && e.querySelectorAll('.editor.modified .view-line').length > 0; })()`, 30000);
      const lineOf = text => `[...${row}.querySelectorAll('.editor.modified .view-lines .view-line')].find(l => l.textContent.replace(/\\u00a0/g, ' ').includes(${JSON.stringify(text)}))`;
      // Puts the caret at the end of the agent's L10 line with a real click.
      const caret = async () => {
        await settled(); await delay(600); // Monaco's first diff folds the unchanged lines: aim once it settled
        await diffs.eval(`(() => { document.querySelectorAll('#type-target').forEach(e => e.removeAttribute('id')); const l = ${lineOf('L10: agent edit')}; l.scrollIntoView({ block: 'center' }); l.id = 'type-target'; return true; })()`);
        const p = await s.webviewPoint(diffs, '#type-target');
        await cdp.click(p.x + 40, p.y);
        await cdp.key('End');
      };
      const typedText = ` TYPED-IN-DIFFS-${tag}`;
      const state = () => diffs.eval(`(() => { const e = ${row}; return { editable: e.dataset.editable, edit: e.dataset.editState, status: e.querySelector('.edit-status').textContent,
        notice: document.getElementById('notice')?.textContent || '', line: (${lineOf('L10: agent')})?.textContent.replace(/\\u00a0/g, ' ') }; })()`);
      await caret();
      await keyboard(typedText);
      const typed = await until(state, v => v.line?.endsWith(typedText) && v.edit === 'ready' && v.editable === 'true', 8000, 100) || await state();
      check(when + 'Diffs: keys typed into the agent\'s change appear and the editor stays editable', typed.line?.endsWith(typedText) && typed.editable === 'true' && typed.edit === 'ready', typed);
      await s.screenshot(tag + '-diffs-typed');
      await cdp.key('z', { meta: true });
      const undone = await until(state, v => v.line === 'L10: agent edit', 8000, 100) || await state();
      check(when + 'Diffs: ⌘Z takes the typing back', undone.line === 'L10: agent edit' && undone.editable === 'true', undone);
      if (tag !== 'a') return;

      // Accept and Reject show with Hide accepted on.
      await diffs.eval(`document.body.dataset.hideAccepted === '1' || document.getElementById('hide-accepted').click()`);
      const hunk = async which => {
        await settled();
        await diffs.waitFor(`(() => { document.querySelectorAll('#hunk-btn').forEach(b => b.removeAttribute('id')); const l = ${lineOf('L10:')}; if (!l) return false; const top = l.getBoundingClientRect().top;
          const bar = [...${row}.querySelectorAll('.hunk-actions')].sort((a, b) => Math.abs(a.getBoundingClientRect().top - top) - Math.abs(b.getBoundingClientRect().top - top))[0];
          const b = bar?.querySelector('.hunk-${which}'); if (!b || b.disabled) return false; b.id = 'hunk-btn'; return true; })()`, 15000);
        await diffs.eval(`document.getElementById('hunk-btn').click()`);
      };
      await hunk('reject');
      const rejected = await until(() => line(10), l => l === 'L10: original', 10000, 150);
      await settled();
      // ⌘Z in the editor: the caret goes back into it with a click first.
      await diffs.eval(`(() => { const l = [...${row}.querySelectorAll('.editor.modified .view-lines .view-line')].find(l => /L1[01]: original/.test(l.textContent.replace(/\\u00a0/g, ' '))); l.scrollIntoView({ block: 'center' }); l.id = 'undo-target'; return true; })()`);
      const u = await s.webviewPoint(diffs, '#undo-target');
      await cdp.click(u.x + 40, u.y);
      await cdp.key('z', { meta: true });
      const back = await until(() => line(10), l => l === 'L10: agent edit', 10000, 150);
      check(when + 'Diffs: Reject writes the file and ⌘Z brings the agent\'s change back', rejected === 'L10: original' && back === 'L10: agent edit', { rejected, back });
      const reviewed = () => diffs.eval(`(() => { const e = ${row}; return e ? Number(e.dataset.reviewed || 0) + (e.hidden ? 100 : 0) : -1; })()`);
      await hunk('accept');
      const accepted = await until(reviewed, n => n >= 1, 10000, 150);
      check(when + 'Diffs: Accept marks the hunk without writing the file', accepted >= 1 && line(10) === 'L10: agent edit', { accepted, line: line(10) });
      await s.screenshot(tag + '-diffs-accepted');
      await diffs.eval(`document.body.dataset.hideAccepted === '1' && document.getElementById('hide-accepted').click()`);
    };

    // ---------- Code: read-only, then Manual Edit (⌥⌘E) takes typing and ⌘S saves it.
    const manual = async (tag, when) => {
      const code = await s.agentView(id, { view: 'follow' });
      const head = await s.webviewPoint(code, '#view-mode [data-view="follow"]');
      await cdp.click(head.x, head.y); // focus in the Agent view, where the owner presses ⌥⌘E
      await cdp.key('e', { meta: true, alt: true });
      await code.waitFor(`document.body.dataset.fileOpen === '1' && !!document.querySelector('#file-editor .view-line')`, 15000);
      const rel = await code.eval(`document.body.dataset.filePath`);
      const before = fs.readFileSync(path.join(ws, rel), 'utf8');
      await code.eval(`(() => { const l = [...document.querySelectorAll('#file-editor .view-line')].find(l => l.textContent.trim()); l.id = 'code-target'; return true; })()`);
      const c = await s.webviewPoint(code, '#code-target');
      await cdp.click(c.x + 40, c.y);
      await cdp.key('End');
      const typedText = ` TYPED-IN-CODE-${tag}`;
      await keyboard(typedText);
      const edited = await until(() => code.eval(`document.getElementById('file-state').textContent`), t => t === 'Edited', 8000, 100);
      await s.screenshot(tag + '-code-manual-edit');
      await cdp.key('s', { meta: true });
      const saved = await until(() => fs.readFileSync(path.join(ws, rel), 'utf8'), t => t.includes(typedText), 10000, 150);
      check(when + 'Code: Manual Edit (⌥⌘E) takes typing and ⌘S saves it to the agent\'s worktree', edited === 'Edited' && !!saved && saved.length === before.length + typedText.length, { rel, edited });
      await code.eval(`document.getElementById('file-back').click()`);
    };

    await pass('a', ''); await manual('a', '');
    // The owner's app restores its Agent view after a relaunch: the same again on the restored view.
    await s.quit(); s.launch(); cdp = await s.connect(); await s.waitOnline();
    await pass('b', 'after a relaunch: '); await manual('b', 'after a relaunch: ');
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    for (const id of runs) { try { if (s.ctl('run.active', {}, { wait: false }).some(r => r.id === id)) s.ctl('run.interrupt', { run_id: id }, { wait: false }); } catch {} }
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
