// Packaged-UI scenario for AC-61 (Needs-you inbox and keyboard control), fixture runs only. Three
// or more concurrent runs need the user (two permission requests, a failure, a finished run with
// changes); the Needs you list and the status bar count them. Then, keyboard only (no clicks):
// next waiting agent (⌥⌘J), allow (⌥⌘Y), deny (⌥⌘⌫), review the rest, switch agents with a
// searchable quick pick (⌥⌘A), stop (⌥⌘.), start a new agent (⌥⌘N) and send a follow-up (Enter).
// Every control in the dashboard has an accessible name.
// EXCLUSIVE: keyboard only by design: it opens the real command palette with ⌘⇧P and drives agents with real shortcuts, which need the keyboard focus only one window on the desktop has.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');

const AUDIT = `(() => { const bad = []; for (const e of document.querySelectorAll('button, [role=radio], [role=treeitem], [role=tab], [role=menuitem], input, select, textarea, a[href]')) {
  if (e.closest('[hidden], [aria-hidden="true"]') || e.offsetParent === null) continue;
  const label = e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.getAttribute('title') || (e.id && document.querySelector('label[for="' + e.id + '"]')?.textContent) || e.closest('label')?.textContent.trim() || e.textContent.trim() || e.getAttribute('placeholder');
  if (!label) bad.push(e.outerHTML.slice(0, 100)); } return { checked: document.querySelectorAll('button, [role=treeitem], input, textarea').length, bad }; })()`;

(async () => {
  const s = new Session('keyboard');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  let focusFrame;
  try {
    const repo = makeRepo(path.join(s.root, 'kb-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark' });
    s.install(latestVsix());
    // Fixture harnesses only: Codex and OpenCode point nowhere so nothing real can start.
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    const palette = async title => {
      await cdp.key('p', { meta: true, shift: true });
      await cdp.waitFor("document.activeElement?.matches('.quick-input-widget input')", 5000, 'keyboard command palette');
      await cdp.type(title);
      await cdp.waitFor(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row.focused')].some(row => (row.getAttribute('aria-label') || row.textContent).includes(${JSON.stringify(title)}))`, 5000, title);
      await cdp.key('Enter');
    };
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const run = id => s.ctl('state').runs.find(r => r.id === id);
    const waitFor = async (id, re, ms = 60000) => { for (let t = 0; t < ms; t += 300) { if (re.test(run(id)?.status || '')) return run(id).status; await delay(300); } return run(id)?.status; };
    const claude = async (title, prompt) => { fs.writeFileSync(modeFile, 'permission'); const t = s.ctl('task.create', { repo, harness: 'claude', prompt, title }); await waitFor(t.run.id, /waiting_for_user/); return t; };
    const permA = await claude('Write file A', 'write perm.txt');
    const permB = await claude('Write file B', 'write perm.txt');
    const failed = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo boom; exit 2'], prompt: '', title: 'Broken build' });
    await waitFor(failed.run.id, /failed/);
    const changed = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', "sed -i '' 's/^L5: original$/L5: reviewed?/' a.txt"], prompt: '', title: 'Small edit' });
    await waitFor(changed.run.id, /completed/);
    const long = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', 'while true; do echo tick; sleep 1; done'], prompt: '', title: 'Long loop' });
    await waitFor(long.run.id, /running/);

    await palette('Overseer: Open Overseer View');
    let dash = await s.editorView();
    await s.openOverseerView(); await delay(800);
    // Gate K: Needs you is the first section of the side bar's agents list.
    const needs = () => cdp.evalWorkbench(`(() => { const rows = [...document.querySelectorAll('.part.sidebar .monaco-list-row')].filter(r => r.offsetParent); const i = rows.findIndex(r => r.querySelector('.label-name')?.textContent.trim() === 'Needs you'); if (i < 0) return [];
      const out = []; for (const r of rows.slice(i + 1)) { if (r.getAttribute('aria-level') === '1') break; out.push({ title: r.querySelector('.label-name')?.textContent.trim(), why: r.querySelector('.label-description')?.textContent.trim() }); } return out; })()`);
    const badge = () => cdp.evalWorkbench(`[...document.querySelectorAll('.part.sidebar .monaco-list-row')].find(r => r.querySelector('.label-name')?.textContent.trim() === 'Needs you')?.querySelector('.label-description')?.textContent.trim()`);
    const status = () => cdp.evalWorkbench(`[...document.querySelectorAll('.statusbar-item')].map(e => e.getAttribute('aria-label') || e.textContent).find(t => /Overseer/.test(t)) || ''`);
    // Needs you is what waits for an answer (AC-246); the failure and the finished run carry the
    // "to review" mark instead (AC-254), counted in the Agents view's header.
    // The Agents view's own description (VS Code shows it beside the title; the standalone app's chrome hides it).
    const header = () => cdp.evalWorkbench(`[...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''))?.querySelector('.pane-header .description')?.textContent.trim() || ''`);
    let list = []; await until(async () => { list = await needs(); return list.length >= 2 && /1 to review · 1 failed/.test(await header()); }, Boolean, 30000, 300);
    const st = await status();
    await s.screenshot('needs-you');
    check('Needs you gathers the permission requests, counted on the view and in the status bar; the failure and the finished run are to review',
      list.length === 2 && list.every(x => x.why === 'Approve') && (await badge()) === '2' && /2/.test(st) && /1 to review · 1 failed/.test(await header()),
      { list, badge: await badge(), status: st, header: await header() });

    const activeAgent = `document.visibilityState === 'visible' && !!document.querySelector('#audit-view') && !!document.body.dataset.runId`;
    const selected = async () => {
      const views = await cdp.webviews(activeAgent);
      return views.length === 1 ? views[0].eval('document.body.dataset.runId') : null;
    };
    const key = async (k, o = {}) => {
      const focus = () => cdp.evalWorkbench(`({ tag: document.activeElement?.tagName, role: document.activeElement?.getAttribute('role') })`);
      let active = await focus();
      for (let i = 0; i < 6 && active.tag === 'IFRAME'; i++) {
        await cdp.key('F6');
        active = await focus();
      }
      for (let i = 0; i < 6 && active.tag === 'BODY'; i++) {
        await cdp.key('Tab', { shift: true });
        active = await focus();
      }
      // The standalone app's F6 and Shift+Tab can leave focus in a webview or on the page body, where
      // the workbench keybindings do not fire: put focus on a workbench element as the palette would.
      if (['IFRAME', 'BODY'].includes(active.tag)) { await cdp.focusWorkbench(); active = await focus(); }
      s.note('shortcut focus', { key: k, ...active });
      await cdp.key(k, o); await delay(900);
    };
    // Approval and review navigation both open Agent Chat.
    const nextAgent = async view => {
      const prev = await selected();
      await key('j', { meta: true, alt: true });
      const agent = await cdp.webview(`${activeAgent} && document.body.dataset.runId !== ${JSON.stringify(prev)} && document.body.dataset.view === ${JSON.stringify(view)}`, 15000);
      return agent.eval('document.body.dataset.runId');
    };
    // Next waiting agent, allow.
    const first = await nextAgent('chat');
    await key('y', { meta: true, alt: true });
    const firstDone = await waitFor(first, /completed/);
    // Next, deny.
    const second = await nextAgent('chat');
    await key('Backspace', { meta: true, alt: true });
    const secondDone = await waitFor(second, /completed/);
    const allowed = s.ctl('events.list', { run_id: first, limit: 500 }).events.some(e => e.kind === 'permission_answered' && e.payload.allow === true);
    const denied = s.ctl('events.list', { run_id: second, limit: 500 }).events.some(e => e.kind === 'permission_answered' && e.payload.allow === false);
    check('⌥⌘J goes to the next agent that needs you; ⌥⌘Y allows and ⌥⌘⌫ denies its request', [permA.run.id, permB.run.id].includes(first) && [permA.run.id, permB.run.id].includes(second) && first !== second && firstDone === 'completed' && secondDone === 'completed' && allowed && denied, { first, second, firstDone, secondDone, allowed, denied });
    // Then the agents to review (the failure, the finished run with changes): ⌥⌘J visits each; visiting clears it.
    const visited = [];
    // Each visit waits for the header to take it off the count before the next ⌥⌘J.
    for (let i = 0; i < 6 && /to review|failed/.test(await header()); i++) { const was = await header(); visited.push(await nextAgent('chat')); await until(header, h => h !== was, 15000, 200); }
    const left = await header();
    check('⌥⌘J goes on to the agents to review (the failure, then the finished run with changes); visiting clears each', visited.includes(failed.run.id) && visited.includes(changed.run.id) && !/to review|failed/.test(left), { visited, left });

    // Switch agents with the searchable quick pick, then stop it.
    await key('a', { meta: true, alt: true });
    await cdp.waitQuickTitle('Switch to agent');
    await cdp.type('Long loop'); await delay(400); await cdp.key('Enter');
    const switched = await until(selected, id => id === long.run.id, 15000, 200);
    const focused = await s.focusedEditor() /* no tab strip in the standalone app: the host probe */;
    check('the switcher leaves the Agent view focused', focused?.startsWith('Agent: Long loop'), { focused });

    await key('.', { meta: true, alt: true });
    const stopped = await waitFor(long.run.id, /interrupted/);
    check('⌥⌘A switches agents from a searchable quick pick and ⌥⌘. stops the selected agent', switched === long.run.id && stopped === 'interrupted', { switched, stopped });

    // New agent, keyboard only: ⌥⌘N focuses the composer; typing and Enter start it.
    fs.writeFileSync(modeFile, 'showcase');
    const focusProbe = `(() => {
      if (window.__keyboardFocusTrace) return;
      window.__keyboardFocusTrace = [];
      const note = (event, detail) => window.__keyboardFocusTrace.push({event,detail,at:performance.now(),mode:document.body.dataset.mode,active:document.activeElement?.id,disabled:document.querySelector('#prompt')?.disabled});
      for (const event of ['focusin','focusout']) document.addEventListener(event, e => note(event,e.target.id), true);
      window.addEventListener('message', e => { if (['focus','selected','run','mode'].includes(e.data?.type)) note('message', {type:e.data.type,target:e.data.target,run:e.data.run?.id,primary:e.data.primaryChat,trusted:e.data.trusted,supported:e.data.followUpSupported}); });
    })()`;
    await dash.eval(focusProbe);
    const composerFrame = dash; focusFrame = dash;
    await key('n', { meta: true, alt: true });
    // Changing the layout can remount the primary webview. Observe the live composer.
    dash = await s.editorView(`document.body.dataset.mode === 'composer'`);
    await dash.waitFor(`document.body.dataset.mode === 'composer' && document.activeElement?.id === 'task'`, 10000);
    const before = s.ctl('state').runs.length;
    await cdp.type('Refresh sessions once'); await delay(300); await cdp.key('Enter');
    const created = await until(() => s.ctl('state').runs.find((r, j) => j >= before && !r.parent_run_id), Boolean, 30000, 300);
    await waitFor(created?.id, /completed/);
    const nowSelected = await until(() => dash.eval('window.__overseer.selected()'), id => !!created && id === created.id, 15000, 200);
    check('⌥⌘N starts a new agent from the composer without the mouse; it becomes the selected agent', created && nowSelected === created.id, { created: created?.id, nowSelected });

    // Open Agent Chat explicitly, then use Enter to send a follow-up.
    fs.writeFileSync(modeFile, 'echo');
    // Direct launch finishes arranging the Agent review and primary conversation after selection.
    const launchedReview = await s.agentView(created.id);
    await launchedReview.waitFor("document.body.dataset.view === 'diffs'", 10000, 'direct launch review settled');
    // Splitting the composer into Agent + reply can remount the primary frame too.
    // Bind the assertion to the live direct conversation, not the retired composer.
    dash = await s.editorView(`window.__overseer.mode() === 'chat' && window.__overseer.selected() === ${JSON.stringify(created.id)}`);
    await dash.waitFor("window.__overseer.mode() === 'chat' && document.activeElement?.id === 'prompt'", 10000, 'direct launch reply focused').catch(async error => {
      s.note('direct reply focus diagnostic', await dash.eval(`({mode:window.__overseer.mode(),selected:window.__overseer.selected(),activeId:document.activeElement?.id,activeTag:document.activeElement?.tagName,focused:document.hasFocus(),visibility:document.visibilityState,promptPresent:!!document.querySelector('#prompt'),disabled:document.querySelector('#prompt')?.disabled,placeholder:document.querySelector('#prompt')?.placeholder,trace:window.__keyboardFocusTrace})`).catch(e => ({error:e.message})));
      s.note('original composer focus trace', await composerFrame.eval('window.__keyboardFocusTrace').catch(e => ({error:e.message})));
      throw error;
    });
    // Leave the reply webview by keyboard before invoking the workbench palette.
    const inWorkbench = () => cdp.evalWorkbench("!!document.activeElement && !['IFRAME', 'BODY'].includes(document.activeElement.tagName)");
    for (let i = 0; i < 30 && !await inWorkbench(); i++) await cdp.key('Tab', { shift: true });
    if (!await inWorkbench()) throw new Error('Keyboard focus did not return to the VS Code workbench');
    await palette('Overseer: Switch Agent');
    await cdp.waitQuickTitle('Switch to agent');
    await cdp.type('Refresh sessions once');
    await cdp.waitFor("[...document.querySelectorAll('.quick-input-widget .monaco-list-row.focused')].some(row => row.textContent.includes('Refresh sessions once'))", 5000, 'new agent is the selected picker result');
    await cdp.key('Enter');
    await cdp.waitFor(`![...document.querySelectorAll('.quick-input-widget')].some(widget => widget.checkVisibility())`,
      10000, 'agent picker accepted the selected result');
    const chat = await cdp.webview(`document.body.dataset.embedded !== 'true' &&
      document.body.dataset.runId === ${JSON.stringify(created.id)} &&
      document.body.dataset.rendererState === 'ready' && document.body.dataset.view === 'chat'`, 20000);
    const tabTo = async (predicate, label, { reverse = false } = {}) => {
      const trail = [];
      for (let i = 0; i < 30; i++) {
        // `tab`: the view's own tab button. The page's body carries data-view too (the open view, Chat
        // since 5b7519330), so the body must not count as the Chat tab.
        const focus = await chat.eval(`({ id: document.activeElement?.id, view: document.activeElement?.dataset.view, tab: !!document.activeElement?.closest('#view-mode'), hasFocus: document.hasFocus() })`);
        if (focus.hasFocus && predicate(focus)) return;
        const workbench = await cdp.evalWorkbench(`({
          tag: document.activeElement?.tagName, role: document.activeElement?.getAttribute('role'),
          group: document.activeElement?.closest('.editor-group-container')?.getAttribute('aria-label'),
        })`);
        trail.push({ focus, workbench });
        await cdp.key('Tab', { shift: reverse });
      }
      throw new Error('Keyboard focus did not reach ' + label + ': ' + JSON.stringify(trail));
    };
    // The picker can leave focus in a different webview. Leave that frame
    // by keyboard before focusing the selected Agent's editor group.
    if (!await chat.eval('document.hasFocus()')) {
      for (let i = 0; i < 30 && !await inWorkbench() && !await chat.eval('document.hasFocus()'); i++) {
        await cdp.key('Tab', { shift: true });
      }
      if (!await chat.eval('document.hasFocus()')) {
        if (!await inWorkbench()) throw new Error('Keyboard focus stayed in the previous editor after switching agents');
        await palette('View: Focus Active Editor Group');
      }
    }
    await tabTo(focus => focus.tab && focus.view === 'chat', 'Agent Chat tab', { reverse: true });
    await cdp.key('Enter');
    await chat.waitFor("document.body.dataset.view === 'chat'", 5000, 'Agent Chat opened by keyboard');
    await tabTo(focus => focus.id === 'prompt', 'Agent Chat composer');
    await cdp.type('And add a test');
    await cdp.key('Enter');
    const turns = async () => s.ctl('run.turns', { run_id: created.id }).length;
    const n = await until(turns, x => x >= 2, 30000, 300);
    check('Enter in the chat composer sends a follow-up', n === 2, { turns: n });
    await s.screenshot('keyboard-done');

    // Gate K (AC-81): the shortcuts also work with keyboard focus in the side bar's Agents list.
    await palette('Focus on Hierarchy View'); // the agents list is named Hierarchy
    const inList = await until(() => cdp.evalWorkbench(`!!document.activeElement?.closest('.part.sidebar')`), Boolean, 10000, 100);
    await cdp.key('a', { meta: true, alt: true }); await delay(700);
    const switcher = await cdp.waitQuickTitle('Switch to agent').then(() => true, () => false);
    await cdp.key('Escape'); await delay(300);
    await palette('Focus on Hierarchy View'); // the agents list is named Hierarchy
    await until(() => cdp.evalWorkbench(`!!document.activeElement?.closest('.part.sidebar')`), Boolean, 10000, 100);
    await cdp.key('n', { meta: true, alt: true }); await delay(900);
    const composer = await dash.waitFor(`document.body.dataset.mode === 'composer'`, 8000).then(() => true, () => false);
    check('the shortcuts also work from the side bar (⌥⌘A opens the agent switcher, ⌥⌘N the composer)', inList && switcher && composer, { inList, switcher, composer });

    const audit = await dash.eval(AUDIT);
    check('every control in the dashboard has a screen-reader label', audit.bad.length === 0 && audit.checked > 10, audit);
  } catch (error) {
    if (focusFrame) result.failureFocus = await focusFrame.eval(`({mode:document.body.dataset.mode,active:document.activeElement?.id,focused:document.hasFocus(),trace:window.__keyboardFocusTrace})`).catch(e=>({error:e.message}));

    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
