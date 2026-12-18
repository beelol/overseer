// The File window and the guard (AC-142's main window: nothing but its three pieces), in the
// standalone app with fixture agents only (no paid turns):
// 1. Every route from the design's table "How plain editors get in today" is fired. A plain click
//    keeps a file in the Agent view, as does Overseer chat's `open_file`; ⌘-click, ⌘Enter, Open
//    beside, Find File's Open beside and Overseer's own documents open in the File window, its tabs
//    named by agent; ⌘N opens untitled text as a File window tab; ⌘P is Overseer's Find File.
// 2. Where VSCodium or an extension chooses the place (default placement, a named slot), the guard
//    moves the editor out at once: a file, untitled text or a VSCodium page, as a tab of the File window.
// 3. In the File window, TypeScript's language server works without a workspace file: an error is
//    underlined, a hover shows the type, and jump to definition stays in the File window.
// 4. All along, a non-piece is never left in a main group, and the pieces keep their order and width.
// 5. After a restart, no old Overseer chat look action is carried out again.
// 6. Only the File window shows VSCodium's tab strip (patchset file-window-tabs), each tab named by
//    its agent; its close button and a middle-click close a tab. The main window and an Agent chat
//    pop-out keep no tab row, the guard opens no window but the File window, and the pieces gain no empty strip.
const fs = require('fs'), path = require('path');
const { Session, latestVsix, until, git } = require('./harness');

const MAX_OUT_MS = 300;
// What a workbench document shows of VSCodium's tabs: its marker, the tabs and tab rows on screen, and
// each editor group's strip (the group's height less its editor's: a tab row, shown or left empty).
const TABS = `(() => {
  const vis = e => !!e && e.getClientRects().length > 0 && e.getBoundingClientRect().height > 0 && e.getBoundingClientRect().width > 0;
  const tabs = [...document.querySelectorAll('.part.editor .tab')].filter(vis);
  const groups = [...document.querySelectorAll('.part.editor .editor-group-container')].filter(vis).map(g => {
    const r = g.getBoundingClientRect(), c = g.querySelector(':scope > .editor-container')?.getBoundingClientRect();
    return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height), strip: c ? Math.round(r.height - c.height) : null };
  }).sort((a, b) => a.x - b.x);
  return { title: document.title, marked: document.documentElement.getAttribute('data-overseer-tabs'), editor: !!document.querySelector('.part.editor'),
    labels: tabs.map(t => t.getAttribute('aria-label') || t.textContent.trim()), rows: [...document.querySelectorAll('.part.editor .tabs-and-actions-container, .part.editor .editor-group-container > .title')].filter(vis).length,
    closeButtons: tabs.filter(t => vis(t.querySelector('.tab-actions .action-label'))).length, groups };
})()`;
const named = (labels, label) => labels.some(text => text === label || text.startsWith(label + ','));
const TYPES = 'export interface User {\n  name: string;\n  age: number;\n}\n';
const MAIN = "import { User } from './user';\n\nexport function label(user: User): number {\n  return user.name;\n}\n";

/** A TypeScript repository: two files and a strict tsconfig, so a type error needs the project. */
function repository(dir) {
  const files = { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'es2022', noEmit: true }, include: ['src'] }, null, 2) + '\n', 'src/user.ts': TYPES, 'src/main.ts': MAIN, 'Makefile': 'all:\n\techo ok\n', 'README.md': '# shop\n' };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test'); git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'files');
  return dir;
}

(async () => {
  const s = new Session('standalone-file-window'), result = { checks: [], routes: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp, watching;
  try {
    const shop = repository(path.join(s.root, 'shop'));
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'window.restoreWindows': 'all' });
    s.install(latestVsix());
    s.enableHostProbe();
    const env = { OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_EDITOR_ROUTES: '1', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' };
    s.launch(shop, env);
    cdp = await s.connect();
    let home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);

    const start = async (title, script) => {
      const id = s.ctl('task.create', { repo: shop, harness: 'generic', program: '/bin/sh', args: ['-c', script], title, prompt: '' }).run.id;
      await until(() => s.ctl('state').runs.find(run => run.id === id)?.status, status => status === 'completed', 20000, 150);
      return id;
    };
    const signIn = await start('Fix sign-in', 'echo "// fixed" >> src/user.ts');
    const search = await start('Add order search', 'echo "// search" >> src/main.ts');
    const worktree = id => { const st = s.ctl('state'); const run = st.runs.find(r => r.id === id); const task = st.tasks.find(t => t.id === run.task_id); return st.workspaces.find(w => w.id === task.workspace_id).path; };

    // ---------- What is where: the main window's groups come first in the editor columns.
    const host = s.hostProbe;
    const isPiece = tab => /overseer\./.test(tab.viewType || '') || /^overseer-inspection:/.test(tab.uri || '');
    const mainCount = () => cdp.evalWorkbench(`document.querySelectorAll('.part.editor .editor-group-container').length`);
    // The group count is read before and after the tabs: a reading taken while a group comes or goes is read again.
    const where = async () => {
      for (;;) {
        const before = await mainCount(), tabs = await host.tabs(), count = await mainCount();
        if (before === count) return { tabs, count, main: tabs.filter(tab => tab.column <= count), elsewhere: tabs.filter(tab => tab.column > count) };
      }
    };
    const pieces = async () => {
      const { main } = await where();
      const widths = await cdp.evalWorkbench(`[...document.querySelectorAll('.part.editor .editor-group-container')].map(e => Math.round(e.getBoundingClientRect().width))`);
      const order = [...new Set(main.map(tab => tab.column))].sort((a, b) => a - b).map(column => [...new Set(main.filter(tab => tab.column === column && isPiece(tab)).map(tab => (tab.viewType || 'overseer.inspection').replace(/^.*(?=overseer\.)/, '')))].join('+'));
      return { order, widths };
    };
    const strayInMain = async () => (await where()).main.filter(tab => !isPiece(tab));
    const inFileWindow = async label => (await where()).elsewhere.find(tab => tab.label === label);

    // The watcher: every 40 ms, any non-piece in a main group, and since when.
    const seen = new Map();
    let watchingOn = true;
    watching = (async () => {
      while (watchingOn) {
        const strays = await strayInMain().catch(() => []);
        const now = Date.now();
        for (const tab of strays) { const key = tab.label + '|' + tab.column; if (!seen.has(key)) seen.set(key, { first: now, last: now }); else seen.get(key).last = now; }
        await new Promise(resolve => setTimeout(resolve, 40));
      }
    })();
    const strayTimes = () => [...seen.entries()].map(([key, at]) => ({ key, ms: at.last - at.first + 40 }));

    const layout = await (async () => { await s.selectRun(signIn); return until(pieces, shown => shown.order.length >= 2, 20000, 200); })();
    s.note('pieces at the start', layout);
    const tabsAtStart = await cdp.evalWorkbench(TABS);
    s.note('main window tab rows at the start', tabsAtStart);
    const route = async (name, expected, act, verify) => {
      const before = seen.size;
      let ok = false, detail;
      try { await act(); detail = await verify(); ok = !!detail?.ok; } catch (error) { detail = { error: error.message }; }
      const after = await pieces();
      const same = after.order.join() === layout.order.join() && after.widths.every((w, i) => Math.abs(w - layout.widths[i]) <= 2) && after.widths.length === layout.widths.length;
      const flashes = strayTimes().slice(before);
      result.routes.push({ route: name, expected, ok, same, flashes, detail });
      check(`${name} → ${expected}`, ok, detail);
      check(`${name}: the pieces keep their order and width`, same, { layout, after });
      return detail;
    };
    const tabNamed = (label, ms = 10000) => until(() => inFileWindow(label), Boolean, ms, 100);

    // ---------- 1. The Agent view: click, ⌘-click, ⌘Enter, Open beside.
    const code = await s.agentView(signIn, { view: 'follow' });
    await code.waitFor(`document.querySelectorAll('#tree .file, #tree > details').length >= 2`, 20000);
    const reveal = async folder => { await code.eval(`(() => { const d = [...document.querySelectorAll('#tree summary')].find(e => e.title === ${JSON.stringify(folder)}); if (d && !d.parentElement.open) d.click(); })()`); };
    await reveal('src/');
    await code.waitFor(`!!document.querySelector('#tree .file[data-path="src/main.ts"]')`, 10000);
    const clickRow = (file, meta) => code.eval(`document.querySelector('#tree .file[data-path=${JSON.stringify(file)}]').dispatchEvent(new MouseEvent('click', { bubbles: true, metaKey: ${meta} }))`);

    await route('a plain click on a file', 'the Agent view', () => clickRow('src/user.ts', false), async () => {
      const shown = await code.waitFor(`document.body.dataset.followPath === 'src/user.ts'`, 10000).catch(() => false);
      return { ok: shown && !(await where()).elsewhere.length, elsewhere: (await where()).elsewhere };
    });
    await route('⌘-click on a file', 'the File window, named by its agent', () => clickRow('src/main.ts', true), async () => {
      const tab = await tabNamed('main.ts · Fix sign-in');
      return { ok: !!tab && (await code.eval(`document.body.dataset.followPath`)) === 'src/user.ts', tab };
    });
    await route('⌘Enter in the file filter', 'the File window', async () => {
      const point = await s.webviewPoint(code, '#filter'); await cdp.click(point.x, point.y);
      await cdp.key('a', { meta: true }); await cdp.type('Makefile');
      await code.waitFor(`!!document.querySelector('#tree .cursor')`, 10000);
      await code.eval(`document.getElementById('filter').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))`);
    }, async () => {
      const tab = await tabNamed('Makefile · Fix sign-in');
      return { ok: !!tab, tab, all: (await where()).elsewhere.map(t => t.label) };
    });
    await code.eval(`document.getElementById('filter').value = ''; document.getElementById('filter').dispatchEvent(new Event('input'))`);

    // The other agent's copy of the same file: one more tab, named by that agent.
    const other = await (async () => { await s.selectRun(search); return s.agentView(search, { view: 'follow' }); })();
    await other.waitFor(`document.querySelectorAll('#tree .file, #tree > details').length >= 2`, 20000);
    await other.eval(`(() => { const d = [...document.querySelectorAll('#tree summary')].find(e => e.title === 'src/'); if (d && !d.parentElement.open) d.click(); })()`);
    await other.waitFor(`!!document.querySelector('#tree .file[data-path="src/main.ts"]')`, 10000);
    await route('Open beside on an open file', 'the File window, a second agent\'s tab', async () => {
      await other.eval(`document.querySelector('#tree .file[data-path="src/main.ts"]').click()`);
      await other.waitFor(`document.body.dataset.followPath === 'src/main.ts'`, 10000);
      await other.eval(`document.getElementById('follow-beside').click()`);
    }, async () => {
      const tab = await tabNamed('main.ts · Add order search');
      return { ok: !!tab && !!(await inFileWindow('main.ts · Fix sign-in')), tab };
    });

    // ---------- Find File (⌘P is Overseer's) and its Open beside button.
    await route('⌘P', 'Overseer\'s Find File, never a plain editor', async () => {
      await cdp.command('Overseer: Talk to Overseer');
      await cdp.key('p', { meta: true });
      await cdp.waitQuickTitle('Find a file');
      await cdp.type('README');
      await until(() => cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].some(r => /README/.test(r.textContent))`), Boolean, 15000, 150);
      await cdp.evalWorkbench(`[...document.querySelectorAll('.quick-input-widget .monaco-list-row')].find(r => /README/.test(r.textContent)).querySelector('[aria-label^="Open beside"], [title^="Open beside"]').click()`);
    }, async () => {
      const tab = await until(async () => (await where()).elsewhere.find(t => /^README\.md · /.test(t.label)), Boolean, 10000, 100);
      return { ok: !!tab, tab };
    });

    // ---------- Overseer chat's look actions.
    const look = action => {
      const proposal = s.ctl('overseer.propose', { source: 'test', actions: [action] });
      if (proposal.proposal && proposal.state === 'open') s.ctl('overseer.answer', { id: proposal.proposal, yes: true, surface: 'vscode', by: 'owner' });
      return proposal;
    };
    await route('open_file inside a worktree', 'the Agent view', () => look({ action: 'open_file', agent: signIn, path: path.join(worktree(signIn), 'src/user.ts'), why: 'show it' }), async () => {
      const view = await s.agentView(signIn);
      const shown = await view.waitFor(`document.body.dataset.fileOpen === '1' && document.body.dataset.filePath === 'src/user.ts'`, 15000).catch(() => false);
      await view.eval(`document.getElementById('file-back')?.click()`);
      return { ok: shown };
    });
    // An `open_file` outside every worktree cannot come from the daemon: it refuses a path outside the agent's worktree.
    // The extension still sends one to the File window (a worktree whose path the daemon spells differently).

    // ---------- Overseer's own documents.
    await route('Show Daemon Log', 'the File window', () => host.command('overseer.showLog'), async () => {
      const tab = await until(async () => (await where()).elsewhere.find(t => /\.log$/.test(t.label)), Boolean, 10000, 100);
      return { ok: !!tab, tab };
    });
    await route('Harness capabilities', 'the File window', () => host.command('overseer.showCapabilities'), async () => {
      const tab = await until(async () => (await where()).elsewhere.find(t => /^Untitled/.test(t.label) || /capabilit/i.test(t.label)), Boolean, 10000, 100);
      return { ok: !!tab, tab };
    });

    // ---------- ⌘N, and what VSCodium or an extension places itself.
    const untitled = async () => (await where()).elsewhere.filter(t => /^untitled:/.test(t.uri || '') && /^Untitled-/.test(t.label)).length;
    let untitledBefore = await untitled();
    await route('⌘N', 'a File window tab', async () => {
      await cdp.command('Overseer: Talk to Overseer');
      await cdp.key('n', { meta: true });
    }, async () => {
      const count = await until(untitled, n => n > untitledBefore, 10000, 100);
      const tab = await inFileWindow((await where()).elsewhere.filter(t => /^Untitled-/.test(t.label)).at(-1)?.label || 'Untitled-');
      return { ok: count > untitledBefore && !!tab, count, strays: await strayInMain() };
    });
    untitledBefore = await untitled();
    await route('New Untitled Text File (the workbench command)', 'a File window tab', async () => {
      await cdp.command('Overseer: Talk to Overseer');
      await host.command('workbench.action.files.newUntitledFile');
    }, async () => {
      const count = await until(untitled, n => n > untitledBefore, 10000, 100);
      return { ok: count > untitledBefore && !(await strayInMain()).length, count, strays: await strayInMain() };
    });
    await route('default placement (Finder, Dock, the overseer command line, a file link)', 'moved to the File window', async () => {
      await cdp.command('Overseer: Talk to Overseer');
      await host.command('overseer.test.openInSlot', [path.join(worktree(search), 'src/user.ts'), -1]);
    }, async () => {
      const tab = await tabNamed('user.ts · Add order search');
      return { ok: !!tab && !(await strayInMain()).length, tab };
    });
    await s.screenshot('main-before-forced-editor');
    await route('an extension naming a slot', 'moved to the File window', () => host.command('overseer.test.openInSlot', [path.join(worktree(search), 'tsconfig.json'), 2]), async () => {
      const tab = await tabNamed('tsconfig.json · Add order search');
      await s.screenshot('main-after-forced-editor');
      return { ok: !!tab && !(await strayInMain()).length, tab };
    });
    await route('Settings', 'a File window tab, never a slot', () => host.command('overseer.openSettings', ['overseer']), async () => {
      const tab = await until(() => inFileWindow('Settings'), Boolean, 10000, 100);
      return { ok: !!tab && !(await strayInMain()).length, strays: await strayInMain() };
    });
    await route('Reset Overseer Layout', 'the pieces as they were, the File window kept', () => cdp.command('Overseer: Reset Overseer Layout'), async () => {
      await new Promise(resolve => setTimeout(resolve, 1500));
      return { ok: !(await strayInMain()).length && !!(await inFileWindow('main.ts · Fix sign-in')) };
    });

    // ---------- 3. The language server in the File window.
    const fileTarget = async () => {
      const { targetInfos } = await cdp.call('Target.getTargets');
      return targetInfos.find(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && / · Fix sign-in| · Add order search|main\.ts/.test(t.title || ''));
    };
    const inFiles = async fn => {
      const target = await until(fileTarget, Boolean, 10000, 200);
      if (!target) throw new Error('no File window page');
      return s.inToolWindow(new RegExp(target.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), fn);
    };
    await host.command('overseer.files.openBeside', [{ runId: signIn, path: 'src/main.ts', line: 1 }]);
    const lint = await inFiles(async page => {
      const underlined = await until(() => page.evalWorkbench(`document.querySelectorAll('.monaco-editor .squiggly-error').length`), n => n > 0, 60000, 500);
      // A restored editor may still be under the window overlay when diagnostics arrive.
      // Hover a visible token in the active editor and follow it if the layout moves.
      const token = `(() => {
        const spans = document.querySelectorAll('.monaco-editor .view-line span');
        for (const span of spans) {
          if (span.textContent.trim() !== 'User') continue;
          const rect = span.getBoundingClientRect();
          const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          if (rect.width && span.contains(document.elementFromPoint(x, y))) return { x, y };
        }
      })()`;
      let point;
      await page.move(1, 1);
      const hover = await until(async () => {
        const next = await page.evalWorkbench(token);
        if (next && (point?.x !== next.x || point?.y !== next.y)) {
          point = next;
          await page.move(point.x, point.y);
        }
        return page.evalWorkbench(`[...document.querySelectorAll('.monaco-hover-content, .monaco-hover .hover-contents')].map(e => e.textContent).join(' ')`);
      }, text => /interface User/.test(text || ''), 15000, 300);
      const shot = await page.screenshot(path.join(s.evidence, 'file-window-typescript.png'));
      return { underlined, hover, shot, point };
    });
    check('TypeScript underlines the type error in the File window (strict tsconfig found without a workspace file)', lint.underlined > 0, lint);
    check('a hover shows the imported type from the project', /interface User/.test(lint.hover || ''), lint);
    // ⌘-click on the imported name: go to definition (a hidden window takes the pointer, not keys).
    const jump = await inFiles(async page => {
      const { x, y } = lint.point;
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await page.call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1, modifiers: 4 }, page.workbench);
      }
      // The editor can move between columns as the definition opens. Verify the
      // target and the absence of strays in the same reading. The watcher above
      // continues to measure how long any file stays in the main window.
      return until(async () => {
        const { main, elsewhere } = await where();
        return {
          jumped: elsewhere.find(t => t.active && t.label === 'user.ts · Fix sign-in'),
          strays: main.filter(tab => !isPiece(tab)),
        };
      }, state => !!state.jumped && !state.strays.length, 15000, 200);
    });
    check('jump to definition opens the target in the File window, not a slot', !!jump.jumped && !jump.strays.length, jump);

    // Pictures: the File window showing a second agent's file; the main window untouched.
    await host.command('overseer.files.openBeside', [{ runId: search, path: 'src/main.ts', line: 1 }]);
    await until(async () => (await where()).elsewhere.find(t => t.active && t.label === 'main.ts · Add order search'), Boolean, 10000, 200);
    await inFiles(page => page.screenshot(path.join(s.evidence, 'file-window-second-agent.png')));
    await s.screenshot('main-window-after-every-route');

    // ---------- 6. Tabs in the File window only.
    const sessions = new Map();
    const evalIn = async (session, expression) => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, session)).result?.value;
    // Every other workbench window of the app: what it shows of tabs, by its own CDP session.
    const auxPages = async () => {
      const { targetInfos } = await cdp.call('Target.getTargets');
      const out = [];
      for (const t of targetInfos.filter(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && t.targetId !== cdp.workbenchTargetId && !/workbench\.html|^devtools|vscode-webview/.test(t.url))) {
        if (!sessions.has(t.targetId)) {
          const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: t.targetId, flatten: true });
          await cdp.call('Runtime.enable', {}, sessionId).catch(() => {});
          sessions.set(t.targetId, sessionId);
        }
        const shown = await evalIn(sessions.get(t.targetId), TABS).catch(() => null);
        if (shown?.editor) out.push({ targetId: t.targetId, session: sessions.get(t.targetId), ...shown });
      }
      return out;
    };
    const fileWindow = async () => (await auxPages()).find(page => page.marked === 'multiple');
    const shotPage = async (session, name) => {
      const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, session);
      const file = path.join(s.evidence, name + '.png'); fs.writeFileSync(file, Buffer.from(data, 'base64')); s.note('screenshot ' + file);
      return file;
    };
    // A click by the pointer (a hidden window takes the pointer, not keys): over the point, then press and release.
    const mouse = async (session, point, button) => {
      await cdp.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none' }, session);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp.call('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button, clickCount: 1 }, session);
    };

    const files = await until(fileWindow, page => !!page && page.labels.length >= 2, 15000, 200);
    const marked = (await auxPages()).filter(page => page.marked);
    check('the File window shows VSCodium\'s tab strip, each tab named by its agent', !!files && files.rows > 0 && named(files.labels, 'main.ts · Fix sign-in') && named(files.labels, 'main.ts · Add order search') && files.closeButtons > 0, files);
    check('only the File window is marked to show tabs', marked.length === 1 && marked[0].targetId === files?.targetId, marked.map(page => [page.title, page.marked]));
    const mainTabs = await cdp.evalWorkbench(TABS);
    const sameGroups = mainTabs.groups.length === tabsAtStart.groups.length && mainTabs.groups.every((g, i) => Math.abs(g.w - tabsAtStart.groups[i].w) <= 2 && Math.abs(g.h - tabsAtStart.groups[i].h) <= 2 && g.strip === tabsAtStart.groups[i].strip);
    check('the main window still shows no tabs or tab row', !mainTabs.marked && !mainTabs.labels.length && !mainTabs.rows, mainTabs);
    check('the main window\'s pieces are unchanged, with no empty strip above or below them', sameGroups && mainTabs.groups.every(g => g.strip !== null && g.strip <= 1), { start: tabsAtStart.groups, now: mainTabs.groups });
    const others = (await auxPages()).filter(page => page.targetId !== files?.targetId);
    check('the guard opened no window but the File window (untitled text and Settings are its tabs)', !others.length && named(files.labels, 'Settings') && files.labels.some(label => /^Untitled-/.test(label)), { others: others.map(({ session, ...page }) => page), files: files?.labels });

    // An Agent chat pop-out: its own window, with no tab row; then it goes back.
    const before = new Set((await auxPages()).map(page => page.targetId));
    await s.selectRun(signIn);
    const chatTab = await s.agentView(signIn, { view: 'chat' });
    await chatTab.waitFor(`(() => { const b = document.getElementById('agent-chat-window'); return !!b && !b.hidden && !!b.getClientRects().length; })()`, 20000);
    await chatTab.eval(`document.getElementById('agent-chat-window').click()`);
    const popped = await until(async () => (await auxPages()).find(page => !before.has(page.targetId)), Boolean, 30000, 200);
    if (popped) await shotPage(popped.session, 'agent-chat-pop-out-no-tabs');
    check('an Agent chat pop-out shows no tabs or tab row', !!popped && !popped.marked && !popped.labels.length && !popped.rows, popped && { ...popped, session: undefined });
    const chatOut = await cdp.webview(`document.body.dataset.agentChatWindow === '1' && document.body.dataset.runId === ${JSON.stringify(signIn)}`, 20000).catch(() => null);
    await chatOut?.eval(`document.getElementById('ov-window').click()`);
    const chatBack = await until(async () => !(await auxPages()).some(page => page.targetId === popped?.targetId), Boolean, 20000, 200);
    check('the Agent chat goes back to its Agent view', !!chatBack);
    await s.agentView(signIn, { view: 'follow' });

    // Closing tabs in the File window: its close button, then a middle-click, as stock.
    // Untitled-1 stays too: after the restart below, untitled text comes back with the File window.
    const keep = ['main.ts · Fix sign-in', 'main.ts · Add order search', 'user.ts · Fix sign-in', 'Untitled-1'];
    const closings = [];
    for (let round = 0; round < 12; round++) {
      const page = await fileWindow();
      const target = page && await evalIn(page.session, `(() => {
        const keep = ${JSON.stringify(keep)};
        const tab = [...document.querySelectorAll('.part.editor .tab')].find(t => { const r = t.getBoundingClientRect(), label = t.getAttribute('aria-label') || ''; return r.width > 0 && r.left >= 0 && r.right <= innerWidth && !keep.some(k => label === k || label.startsWith(k + ',')); });
        if (!tab) return null;
        const at = e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
        return { label: tab.getAttribute('aria-label'), tab: at(tab), close: tab.querySelector('.tab-actions .action-label') ? at(tab.querySelector('.tab-actions .action-label')) : null };
      })()`);
      if (!target) break;
      const how = closings.length || !target.close ? 'middle-click' : 'close button';
      if (how === 'close button') await mouse(page.session, target.close, 'left');
      else await mouse(page.session, target.tab, 'middle');
      const label = target.label.split(',')[0];
      const gone = await until(async () => !(await fileWindow())?.labels.some(text => text.split(',')[0] === label), Boolean, 5000, 100);
      closings.push({ how, label, gone });
      if (!gone) break;
    }
    const left = await fileWindow();
    check('the close button on a File window tab closes that file', closings.some(c => c.how === 'close button' && c.gone), closings);
    check('a middle-click on a File window tab closes that file', closings.some(c => c.how === 'middle-click' && c.gone), closings);
    check('the File window keeps its other tabs, and nothing it closed lands in a slot', !!left && keep.every(k => named(left.labels, k)) && !(await strayInMain()).length, { left: left?.labels, closings });

    // Pictures: the File window with its three tabs and the main window, in Overseer Dark and Overseer Light.
    const pictures = [];
    for (const [theme, cls] of [['Overseer Dark', 'vs-dark'], ['Overseer Light', 'vs']]) {
      await s.colorTheme(cdp, theme, `document.querySelector('.monaco-workbench')?.classList.contains(${JSON.stringify(cls)})`);
      const name = theme.toLowerCase().replace(/\s+/g, '-');
      const page = await until(fileWindow, p => !!p && p.labels.length === keep.length, 10000, 200);
      await evalIn(page.session, `new Promise(resolve => { const go = () => document.querySelector('.monaco-workbench')?.classList.contains(${JSON.stringify(cls)}) ? setTimeout(resolve, 400) : setTimeout(go, 100); go(); })`);
      pictures.push(await shotPage(page.session, `file-window-tabs-${name}`));
      await new Promise(resolve => setTimeout(resolve, 400));
      pictures.push(await s.screenshot(`main-window-no-tabs-${name}`));
    }
    await s.colorTheme(cdp, 'Overseer Dark', `document.querySelector('.monaco-workbench')?.classList.contains('vs-dark')`);
    result.pictures = pictures;

    // ---------- 4. Never a non-piece in a main group for long.
    const flashes = strayTimes();
    const placed = new Set(['default placement (Finder, Dock, the overseer command line, a file link)', 'an extension naming a slot', 'New Untitled Text File (the workbench command)', 'Settings']);
    const longest = Math.max(0, ...flashes.map(f => f.ms));
    check(`where VSCodium or an extension placed an editor in a slot, it was out within ${MAX_OUT_MS} ms`, longest <= MAX_OUT_MS, flashes);
    check('Overseer\'s own routes never put a non-piece in a main group', result.routes.filter(r => !placed.has(r.route)).every(r => !r.flashes.length), result.routes.map(r => [r.route, r.flashes]));

    // ---------- 5. A restart: the File window comes back with its untitled text, and old look actions do not replay.
    look({ action: 'open_worktree', agent: search, path: worktree(search), why: 'look' });
    await until(() => cdp.evalWorkbench(`!!document.querySelector('.quick-input-widget') && document.querySelector('.quick-input-widget').style.display !== 'none'`), Boolean, 10000, 200);
    await cdp.key('Escape');
    look({ action: 'focus', agent: search, why: 'look' });
    await new Promise(resolve => setTimeout(resolve, 1500));
    await s.selectRun(signIn);
    watchingOn = false; await watching;
    const logs = () => { const found = []; const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.name === 'Overseer.log') found.push(p); } }; walk(path.join(s.profile, 'logs')); return found; };
    const lookLines = () => logs().flatMap(file => fs.readFileSync(file, 'utf8').split('\n')).filter(line => /overseer: (focus|open_review|open_file|open_worktree|show_work) /.test(line));
    const beforeRestart = lookLines().length;
    await s.quit(); s.launch(shop, env); cdp = await s.connect();
    await s.waitOnline();
    home = await s.editorView(`document.body.dataset.gridOnly === ''`, 60000);
    await new Promise(resolve => setTimeout(resolve, 8000));
    const afterRestart = lookLines().length;
    const quickOpen = await cdp.evalWorkbench(`(() => { const w = document.querySelector('.quick-input-widget'); return !!w && w.style.display !== 'none' && !!w.offsetParent; })()`);
    check('after a restart, old look actions are not carried out again (no file search, no agent selected by itself)', afterRestart === beforeRestart && !quickOpen, { beforeRestart, afterRestart, quickOpen });
    const back = await where();
    const newest = logs().map(file => [file, fs.statSync(file).mtimeMs]).sort((a, b) => b[1] - a[1])[0]?.[0];
    const relaunch = newest ? fs.readFileSync(newest, 'utf8').split('\n').filter(line => /file window: back|slots: /.test(line)) : [];
    check('after a restart, the File window is recognised, nothing is moved again', relaunch.some(line => /file window: back/.test(line)) && !relaunch.some(line => /slots: /.test(line)), relaunch);
    check('after a restart, nothing but the pieces is in the main window', !back.main.filter(tab => !isPiece(tab)).length, back);
    check('after a restart, the File window\'s files and the untitled text are still open outside the main window', back.elsewhere.some(t => t.label === 'main.ts · Fix sign-in') && back.elsewhere.some(t => /^Untitled/.test(t.label)), back.elsewhere.map(t => t.label));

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
