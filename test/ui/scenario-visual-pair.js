// STANDALONE-AC-16 matching visual evidence, fixtures only (no paid turns, no owner data).
// One driver for both hosts: plain run = official VS Code with the given VSIX in an isolated
// profile; OVERSEER_STANDALONE_TEST_BUILD=<root> = the packaged isolated standalone app built from
// that same VSIX. Each state is reached by real interaction (clicks in the side bar and the views,
// the extension host's own commands, a fixture agent's actual edits), asserted from the DOM and the
// daemon, then captured in Overseer Dark, Overseer Light and the bold Overseer theme at a narrow and
// a wide window. The assertion runs again for every capture, so an image never stands in for a check.
// States: fresh workspace, account/model picker, Auto and Continuity controls, Mods, Follow of a real
// edit, Diffs, optional Agent Chat, named Swarm with the exact child's Audit, nine-tile Grid, a
// popped-out Agent, the Agent returned to the main window, and the workspace restored after a client
// restart. Reset Windows is standalone-only and needs the native focus controller, which a private
// runtime refuses: test/standalone/scenario-windows.js covers it hidden, and the visible, physical
// Reset stays with the owner (STANDALONE-AC-11).
// ST16_QUICK=1 captures only Overseer Dark wide (driver development).
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, until, delay, repoRoot } = require('./harness');
const hierarchy = require('./swarm-hierarchy-fixture');

const THEMES = ['Overseer Dark', 'Overseer Light', 'Overseer'];
const WIDTHS = [{ name: 'narrow', width: 800 }, { name: 'wide', width: 1600 }];
const HEIGHT = 900;
const native = !!process.env.OVERSEER_STANDALONE_TEST_BUILD;
const HOST = native ? 'standalone' : 'vscode';
const QUICK = process.env.ST16_QUICK === '1';
const slug = t => t.toLowerCase().replace(/\s+/g, '-');
const DRAFT = 'Keep this primary draft across every state';

(async () => {
  const s = new Session('visual-pair-' + HOST, { privateRuntime: true });
  const result = { host: HOST, themes: THEMES, widths: WIDTHS, height: HEIGHT, checks: [], captures: [], states: {} };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); return !!ok; };
  const pairs = path.join(s.evidence, 'pairs');
  fs.mkdirSync(pairs, { recursive: true });
  const modeFile = path.join(s.root, 'claude-mode');
  const barrier = path.join(s.root, 'edit-barrier');
  fs.mkdirSync(barrier);
  const go = n => fs.writeFileSync(path.join(barrier, `go-${n}`), '');
  let cdp, host, primary, mainId, repo, env;

  const settingsFile = () => path.join(s.profile, 'User/settings.json');
  const readSettings = () => JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  const workbenchWindows = () => s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => ({ id: w.id, url: w.webContents.getURL(), opacity: w.getOpacity(), bounds: w.getContentBounds() }))`);
  const findMain = async () => {
    const all = await until(workbenchWindows, w => Array.isArray(w) && w.some(x => /workbench\.html/.test(x.url)), 20000, 200);
    return all.find(x => /workbench\.html/.test(x.url)).id;
  };
  const rafs = frame => frame.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const primaryProbe = `window.__overseer?.mode() === 'composer' && document.body.dataset.gridOnly !== '1' && !!document.querySelector('#task')`;
  const getPrimary = async () => { primary = await s.editorView(primaryProbe); return primary; };

  // The theme as the owner sets it (the settings file), confirmed by the workbench and the primary view.
  async function setTheme(theme) {
    const cur = readSettings();
    if (cur['workbench.colorTheme'] !== theme) { cur['workbench.colorTheme'] = theme; fs.writeFileSync(settingsFile(), JSON.stringify(cur, null, 2)); }
    await cdp.waitFor(`document.querySelector('.monaco-workbench')?.classList.contains(${JSON.stringify(theme === 'Overseer Light' ? 'vs' : 'vs-dark')})`, 15000, 'workbench theme ' + theme);
    await getPrimary();
    await primary.waitFor(`document.body.dataset.vscodeThemeName === ${JSON.stringify(theme)}`, 15000);
  }
  // The real window's content size (Electron main process), confirmed by the renderer.
  async function setWidth(width, id = mainId, session) {
    await s.quiet.main(`(() => { const w = require('electron').BrowserWindow.fromId(${id}); const b = w.getContentBounds(); w.setContentBounds({ x: b.x, y: b.y, width: ${width}, height: ${HEIGHT} }); return w.getContentBounds(); })()`);
    const probe = `Math.abs(innerWidth - ${width}) <= 2 && Math.abs(innerHeight - ${HEIGHT}) <= 2`;
    if (session) { const ok = await until(() => session.eval(probe), Boolean, 10000, 100); if (!ok) throw Error('auxiliary window did not reach ' + width); }
    else await cdp.waitFor(probe, 10000, 'window width ' + width);
    await delay(700);
  }
  const shot = async name => { const file = path.join(pairs, name + '.png'); await cdp.screenshot(file); await s.checkWords(name); return file; };

  // Every state × theme × width: prepare (reopen what a resize closes), assert, capture.
  async function matrix(state, { prepare, verify, capture = shot, theWidth = setWidth }) {
    const themes = QUICK ? THEMES.slice(0, 1) : THEMES, widths = QUICK ? WIDTHS.slice(1) : WIDTHS;
    for (const theme of themes) {
      await setTheme(theme);
      for (const w of widths) {
        await theWidth(w.width);
        if (prepare) await prepare();
        let v;
        try { v = await verify(); } catch (error) { v = { ok: false, detail: error.message }; }
        const ok = check(`${state} · ${theme} · ${w.name} ${w.width}px: ${v.what || 'state holds'}`, v.ok, v.detail);
        const name = `${state}--${slug(theme)}--${w.name}`;
        const file = await capture(name);
        result.captures.push({ state, theme, width: w.width, size: w.name, file: path.relative(s.evidence, file), ok });
      }
    }
    await setTheme(THEMES[0]); await theWidth(1600);
  }
  // One state: a failure is recorded with a capture and the next state still runs.
  async function state(name, fn) {
    const started = Date.now();
    try { await fn(); result.states[name] = { ok: true, seconds: Math.round((Date.now() - started) / 1000) }; }
    catch (error) {
      result.states[name] = { ok: false, error: error.message, seconds: Math.round((Date.now() - started) / 1000) };
      s.note(`STATE FAILED ${name}: ${error.stack || error.message}`);
      try { await shot(`failure-${name}`); } catch {}
    }
  }
  const draftKept = async () => (await getPrimary()).eval(`document.querySelector('#task').value === ${JSON.stringify(DRAFT)}`);
  // Where things are: the side bar panes, the editor frames and which one holds the primary.
  const regions = () => cdp.evalWorkbench(`(() => { const rect = e => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width && r.height ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null; };
    const pane = name => rect([...document.querySelectorAll('.part.sidebar .pane')].find(p => p.querySelector('.pane-header')?.textContent.trim().toLowerCase().startsWith(name)));
    const frames = [...document.querySelectorAll('iframe.webview')].map(f => ({ src: f.src, r: rect(f) })).filter(f => f.r);
    return { viewport: { width: innerWidth, height: innerHeight }, sidebar: rect(document.querySelector('.part.sidebar')), agents: pane('agents') || pane('hierarchy'), accounts: pane('accounts'),
      primary: frames.find(f => f.src.startsWith(${JSON.stringify('PRIMARY_ORIGIN')} + '/'))?.r || null, frames: frames.map(f => f.r) }; })()`.replace('PRIMARY_ORIGIN', primary.context.origin));
  const layoutOk = l => !!(l.agents && l.accounts && l.agents.y < l.accounts.y && l.primary && l.frames.every(f => f.x <= l.primary.x));
  const agentRow = (rows, label) => rows.filter(r => r.label === label).pop();

  try {
    repo = makeRepo(path.join(s.root, 'visual-repo'), { dirty: false });
    const system = path.join(s.root, 'synthetic-system-home');
    fs.mkdirSync(path.join(system, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(system, '.claude/fixture-account.json'), JSON.stringify({ email: 'owner@fixture.example', plan: 'max' }));
    fs.writeFileSync(path.join(system, '.claude/fixture-models.json'), JSON.stringify([
      { value: 'default', displayName: 'Default (recommended)', resolvedModel: 'claude-fixture-default-1' },
      { value: 'haiku', displayName: 'Haiku', resolvedModel: 'claude-fixture-haiku-1' },
      { value: 'sonnet', displayName: 'Sonnet', resolvedModel: 'claude-fixture-sonnet-1' }]));
    fs.writeFileSync(modeFile, 'echo');
    env = { PATH: path.dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin', OVERSEER_SWARM_FIXTURE_API: '1', OVERSEER_SHARED_BOOKING_FIXTURE_API: '1',
      OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/fixture-disabled', OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-disabled',
      OVERSEER_TEST_SYSTEM_HOME: system, CLAUDE_FIXTURE_MODE_FILE: modeFile, CLAUDE_FIXTURE_VERSION: '2.1.246', FIXTURE_EDIT_BARRIER: barrier,
      OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE,CLAUDE_FIXTURE_VERSION,FIXTURE_EDIT_BARRIER', OVERSEER_PUBLIC_STATUS: 'off', OVERSEER_CONTINUITY_PROBES: 'off' };
    // The standalone app's own generated presentation defaults (tabs, activity bar, title actions),
    // exactly as its shipped profile has them; VS Code keeps its own. Both get the same Overseer settings.
    const presentation = native ? require('../standalone/shell-support').presentationDefaults(require('../../standalone/shell').manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD), process.env.OVERSEER_STANDALONE_TEST_BUILD) : {};
    result.presentation = presentation;
    s.settings({ ...presentation, 'workbench.colorTheme': 'Overseer Dark', 'overseer.experimental.swarm': true, 'overseer.experimental.autoRouting': true,
      'overseer.sideBar.openOnStartup': true, 'overseer.followNewRuns': false, 'overseer.layout.mode': 'composer', 'overseer.home.sendTo': 'agent', 'overseer.agent.openIn': undefined });
    s.install(latestVsix());
    host = s.enableHostProbe();
    const connect = async () => { cdp = await s.connect(); await s.waitOnline(90000); host.reset(); await host.ready(); mainId = await findMain(); };
    s.launch(repo, env); await connect();
    result.windowsAtStart = await workbenchWindows();
    check('one hidden fixture window', result.windowsAtStart.length === 1 && result.windowsAtStart[0].opacity === 0, result.windowsAtStart);
    await setWidth(1600);

    // ---- Fresh workspace: Agents above Accounts, the empty inspection in the center, primary chat on the right.
    await state('fresh-workspace', async () => {
      await host.command('overseer.openCenter');
      await getPrimary();
      await primary.waitFor(`!!document.querySelector('[data-chip="repo"]') && !/Loading/.test(document.querySelector('[data-chip="repo"]').textContent)`, 20000);
      await matrix('fresh-workspace', { verify: async () => {
        const l = await until(regions, layoutOk, 8000, 200), runs = s.ctl('state').runs.length;
        return { ok: layoutOk(l) && runs === 0, what: 'Agents above Accounts, primary composer rightmost, no agents yet', detail: { layout: l, runs } };
      } });
    });
    await (await getPrimary()).eval(`(() => { const t = document.querySelector('#task'); t.value = ${JSON.stringify(DRAFT)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);

    // ---- Account and model: the agent picker in the primary composer, the Claude Code group open.
    await state('account-model', async () => {
      await host.command('overseer.refreshAccounts').catch(() => cdp.command('Overseer: Refresh Account Status'));
      await until(() => s.ctl('state').profiles, ps => /@/.test(ps.find(p => p.id === 'system-claude')?.account?.label || ''), 20000, 250);
      const openPicker = async () => {
        await openPickerOnce();
        // The menu is built when it opens; the composer gets the label a moment after the daemon has it.
        const named = `[...document.querySelectorAll('.menu-group[aria-label="Claude Code"] .menu-label')].some(l => l.textContent === 'own…@fixture.example')`;
        for (const t0 = Date.now(); !await primary.eval(named) && Date.now() - t0 < 20000;) { await delay(500); await openPickerOnce(); }
      };
      const openPickerOnce = async () => {
        await primary.eval(`window.OverseerUI.closeMenu()`);
        await primary.eval(`document.querySelector('.view-composer:not([hidden]) [data-chip="target"]').click()`);
        await primary.waitFor(`!!document.querySelector('.menu-group[aria-label="Claude Code"]')`, 10000);
        await primary.eval(`(() => { const t = [...document.querySelectorAll('.menu-group-toggle')].find(b => b.querySelector('.menu-label')?.textContent === 'Claude Code'); if (t.getAttribute('aria-expanded') !== 'true') t.click(); })()`);
        await primary.waitFor(`[...document.querySelectorAll('.menu-group[aria-label="Claude Code"] .menu-label')].some(l => l.textContent === 'Sonnet')`, 20000);
        await primary.waitFor(`document.getAnimations().every(a => a.playState !== 'running')`, 5000).catch(() => {});
        await delay(300);
      };
      await matrix('account-model', { prepare: async () => { await getPrimary(); await openPicker(); }, verify: async () => {
        const items = await primary.eval(`(() => { let head = ''; return [...document.querySelector('.menu-group[aria-label="Claude Code"]').querySelectorAll('.menu-head, .menu-item')].flatMap(e => {
          if (e.classList.contains('menu-head')) { head = e.textContent; return []; }
          return [{ head, label: e.querySelector('.menu-label')?.textContent || '', hint: e.querySelector('.menu-hint')?.textContent || '', checked: e.getAttribute('aria-checked') === 'true' }]; }); })()`);
        const models = items.filter(i => i.head.startsWith('Models'));
        // This computer's sign-in (owner@fixture.example) is named by its shortened email.
        const ok = items.some(i => i.head.startsWith('Accounts') && i.label === 'own…@fixture.example')
          && models[0]?.label === 'Default model' && models[0]?.hint === 'claude-fixture-default-1' && ['Haiku', 'Sonnet'].every(m => models.some(i => i.label === m));
        return { ok, what: "this computer's sign-in with its actual models, Default first", detail: items };
      } });
      await primary.eval(`window.OverseerUI.closeMenu()`);
    });

    // ---- Auto routing and Continuity: each control's own settings dialog, opened from the composer.
    for (const kind of ['auto', 'continuity']) {
      const name = kind === 'auto' ? 'auto-routing-control' : 'continuity-control';
      const dialog = `[role="dialog"][aria-label="${kind === 'auto' ? 'Auto routing' : 'Continuity'} settings"]`;
      const opener = kind === 'auto' ? '[data-chip="auto"]' : 'button.cont-head[aria-controls="continuity-settings"]';
      await state(name, async () => {
        await matrix(name, { prepare: async () => {
          await getPrimary();
          await primary.eval(`window.OverseerUI.closeMenu(); document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover())`);
          await primary.waitFor(`!!document.querySelector(${JSON.stringify(opener)})`, 15000);
          await primary.eval(`document.querySelector(${JSON.stringify(opener)}).click()`);
          await primary.waitFor(`document.querySelector(${JSON.stringify(dialog)})?.matches(':popover-open')`, 10000);
          await delay(300);
        }, verify: async () => {
          const d = await primary.eval(`(() => { const d = document.querySelector(${JSON.stringify(dialog)}); const r = d.getBoundingClientRect();
            return { open: d.matches(':popover-open'), inside: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1, accounts: [...d.querySelectorAll('[data-account-id]')].map(e => e.dataset.accountId), text: d.innerText.slice(0, 300) }; })()`);
          return { ok: d.open && d.inside && d.accounts.includes('system-claude'), what: `${kind === 'auto' ? 'Auto routing' : 'Continuity'} settings open inside the view with the account list`, detail: d };
        } });
        await primary.eval(`document.querySelectorAll('[popover]:popover-open').forEach(e => e.hidePopover())`);
      });
    }

    // ---- Mods: the Mods view in the center beside the primary.
    await state('mods', async () => {
      await host.command('overseer.mods');
      const view = await until(async () => (await cdp.webviews(`!!document.getElementById('mods')`))[0], Boolean, 20000);
      if (!view) throw Error('Mods view did not open');
      await view.waitFor(`document.getElementById('mods').getAttribute('aria-busy') === 'false' && !!document.querySelector('.mod-row')`, 15000); // one list: the built-in settings mods are always listed
      await matrix('mods', { verify: async () => {
        const rows = await view.eval(`[...document.querySelectorAll('.mod-row')].map(r => r.textContent.trim().split(/\\s{2,}|\\n/)[0].slice(0, 40))`);
        const fit = await view.eval(`[...document.querySelectorAll('#mods button')].filter(b => b.offsetParent).every(b => { const r = b.getBoundingClientRect(); return r.right <= innerWidth + 1; })`);
        const ok = ['Caveman', 'Trail Code', 'Less tool noise'].every(n => rows.some(r => r.startsWith(n))) && fit && await draftKept();
        return { ok, what: 'Caveman, Trail Code and Less tool noise listed, controls inside the column, primary draft kept', detail: { rows, fit } };
      } });
    });

    // ---- Follow a real edit: a fixture Claude Code agent edits a.txt at line 40 when told to.
    let headRun, headDir;
    await state('follow-edit', async () => {
      fs.writeFileSync(modeFile, 'editor');
      const made = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Visual head agent', prompt: 'edit a.txt:40; edit b.txt:120-121; add a.txt:200; remove b.txt:250-252' });
      headRun = made.run.id; headDir = made.workspace?.path || repo;
      await s.selectRun(headRun);
      const review = await s.agentView(headRun);
      check('managed selection opens the exact Agent in Chat first', await review.eval(`document.body.dataset.view === 'chat' && document.body.dataset.runId === ${JSON.stringify(headRun)}`));
      await review.eval(`document.querySelector('#view-mode [data-view="follow"]').click()`);
      go(1);
      const follow = () => review.eval(`({ view: document.body.dataset.view, path: document.body.dataset.followPath || '', source: document.body.dataset.followSource || '',
        was: [...document.querySelectorAll('#follow-editor .follow-was')].map(e => getComputedStyle(e, '::after').content.replace(/^"|"$/g, '').trim()),
        lines: [...document.querySelectorAll('#follow-editor .line-numbers')].map(n => Number(n.textContent)).filter(Boolean), run: document.body.dataset.runId })`);
      await until(follow, f => f.path === 'a.txt' && f.was.some(w => /^was: L40: original/.test(w)), 30000, 250);
      await matrix('follow-edit', { verify: async () => {
        const f = await follow(), disk = fs.readFileSync(path.join(headDir, 'a.txt'), 'utf8').split('\n')[39];
        const ok = f.view === 'follow' && f.run === headRun && f.path === 'a.txt' && f.source === 'agent' && f.was.some(w => /^was: L40: original/.test(w)) && /edited by the agent/.test(disk) && await draftKept();
        return { ok, what: "Follow shows the agent's real edit of a.txt line 40, marked with what it was", detail: { ...f, lines: [Math.min(...f.lines), Math.max(...f.lines)], disk } };
      } });
    });

    // ---- Diffs: the same Agent's diffs.
    await state('diffs', async () => {
      const review = await s.agentView(headRun);
      go(2);
      await review.eval(`document.querySelector('#view-mode .seg[data-view="diffs"]').click()`);
      const diffs = () => review.eval(`({ view: document.body.dataset.view, files: [...document.querySelectorAll('#diffs .diff-file .file-path')].filter(e => e.offsetParent).map(e => e.textContent), list: document.getElementById('list-title')?.textContent })`);
      await until(diffs, d => d.view === 'diffs' && d.files.includes('a.txt') && d.files.includes('b.txt'), 30000, 250);
      await matrix('diffs', { verify: async () => {
        const d = await diffs();
        return { ok: d.view === 'diffs' && ['a.txt', 'b.txt'].every(f => d.files.includes(f)) && d.list === 'Changed' && await draftKept(), what: 'Diffs lists the changed a.txt and b.txt, list Changed', detail: d };
      } });
    });

    // ---- Optional Agent Chat: the Agent's own chat, not the primary.
    await state('agent-chat', async () => {
      const review = await s.agentView(headRun);
      await review.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
      await review.waitFor(`document.body.dataset.view === 'chat' && !!document.querySelector('#agent-chat-view #prompt')`, 15000);
      await matrix('agent-chat', { verify: async () => {
        const c = await review.eval(`({ view: document.body.dataset.view, run: document.body.dataset.runId, prompt: !!document.querySelector('#agent-chat-view #prompt')?.offsetParent })`);
        return { ok: c.view === 'chat' && c.run === headRun && c.prompt && await draftKept(), what: "the Agent's own Chat with its prompt; the primary keeps its draft", detail: c };
      } });
      await review.eval(`document.querySelector('#view-mode [data-view="audit"]').click()`);
      for (const n of [3, 4]) go(n);
      await until(() => s.ctl('state').runs.find(r => r.id === headRun)?.status, v => !['queued', 'starting', 'running'].includes(v), 30000, 250);
    });

    // ---- Named Swarm with the exact child's Audit (the swarm hierarchy fixture: worker, child, grandchild).
    let h;
    await state('swarm-child-audit', async () => {
      fs.writeFileSync(modeFile, 'nested');
      h = await hierarchy.create({ ctl: s.ctl.bind(s), home: s.home, repo });
      result.swarm = { instance: h.instance, name: h.name, worker: h.worker, child: h.child, grandchild: h.grandchild };
      await host.command('overseer.refresh');
      const pick = async () => {
        await host.command('overseer.selectRun', [h.child]);
        await until(() => s.agentRows(), rows => rows.some(r => r.label === 'child task' && r.selected), 20000, 200);
      };
      await pick();
      const audit = await s.agentView(h.child, { view: 'audit' });
      // Each selection opens the child on Chat: its Audit tab is chosen after it.
      await matrix('swarm-child-audit', { prepare: async () => { await pick(); await s.agentView(h.child, { view: 'audit' }); }, verify: async () => {
        const rows = await s.agentRows();
        const a = await audit.eval(`({ run: document.body.dataset.runId, view: document.body.dataset.view, title: document.getElementById('comparison')?.textContent, turns: document.querySelectorAll('#audit-list li').length })`);
        const ok = rows.some(r => r.label === h.name && r.aria?.includes('Swarm instance ' + h.instance) && r.level === 1 && r.expanded === 'true')
          && rows.some(r => r.label === 'Hierarchy native worker' && r.level === 3) && rows.some(r => r.label === 'child task' && r.level === 4 && r.selected)
          && a.run === h.child && a.view === 'audit' && a.title === 'child task' && await draftKept();
        return { ok, what: `named Swarm "${h.name}" expanded to the worker's exact child, whose Audit is in the center`, detail: { audit: a, rows: rows.filter(r => r.level >= 1).slice(0, 12) } };
      } });
    });

    // ---- Nine-tile Grid: nine finished agents per page.
    const gridRuns = [];
    await state('grid-nine', async () => {
      for (let i = 0; i < 9; i++) {
        const made = s.ctl('task.create', { repo, harness: 'generic', workspace_mode: 'current', program: '/bin/sh', args: ['-c', `printf 'visual grid agent ${i}\\n'`], title: `Grid agent ${String(i + 1).padStart(2, '0')}`, prompt: `Grid agent ${i + 1}` });
        await until(() => s.ctl('state').runs.find(r => r.id === made.run.id)?.status, v => v === 'completed', 20000, 150);
        gridRuns.push(made.run.id);
      }
      await host.command('overseer.openCenter');
      await (await getPrimary()).eval(`document.querySelector('#home-agent-grid').click()`);
      const grid = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`);
      const nine = `document.querySelectorAll('iframe.agent-surface').length === 9 && [...document.querySelectorAll('iframe.agent-surface')].every(f => f.contentDocument?.body.dataset.view === 'audit' && f.contentDocument.querySelectorAll('#audit-list li').length > 0)`;
      await grid.waitFor(nine, 30000);
      await matrix('grid-nine', { prepare: () => grid.waitFor(nine, 20000), verify: async () => {
        const g = await grid.eval(`({ tiles: document.querySelectorAll('iframe.agent-surface').length, page: document.querySelector('#grid-page')?.textContent, titles: [...document.querySelectorAll('.agent-grid-tile-head strong')].map(e => ({ t: e.textContent, whole: e.scrollWidth <= e.clientWidth + 1 })) })`);
        return { ok: g.tiles === 9 && /Page 1 of [2-9]/.test(g.page || '') && g.titles.length === 9 && await draftKept(), what: 'nine Agent Audits on the first page; primary keeps its draft', detail: g };
      } });
      await host.command('overseer.talk');
    });

    // ---- Pop-out: one Agent in its own window; the main window keeps the primary.
    let aux;
    await state('popout', async () => {
      if (!gridRuns.length) throw Error('no Grid agents to pop out');
      const target = { id: gridRuns[0] };
      // Its row is below the Swarm folders: select it the way the row does, through its command.
      await host.command('overseer.selectRun', [target.id]);
      await s.agentView(target.id);
      // The standalone app's Agent view pops out with its own Pop out (overseer.windows.popOut).
      // Other tool windows of the app (Mods, opened above) may be open too: the Agent's is the new one.
      const beforeIds = new Set((await workbenchWindows()).map(w => w.id));
      await host.command('overseer.windows.popOut', ['agentview', target.id]);
      const floated = await until(workbenchWindows, w => w.some(x => !beforeIds.has(x.id)), 15000, 100);
      if (!floated || !floated.some(x => !beforeIds.has(x.id))) throw Error('Agent did not move into its own window');
      const auxId = floated.find(w => !beforeIds.has(w.id)).id;
      const auxPages = (await cdp.call('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && !/workbench\.html|^devtools|vscode-webview/.test(t.url));
      const info = auxPages.find(t => /Agent view/.test(t.title || '')) || auxPages.find(t => !/Mods/.test(t.title || '')) || auxPages[0];
      if (!info) throw Error('auxiliary workbench target missing');
      const sid = (await cdp.call('Target.attachToTarget', { targetId: info.targetId, flatten: true })).sessionId;
      await cdp.call('Runtime.enable', {}, sid);
      aux = { id: auxId, sid, eval: async expression => (await cdp.call('Runtime.evaluate', { expression, returnByValue: true }, sid)).result?.value };
      const frame = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(target.id)} && document.body.dataset.rendererState === 'ready'`, 15000);
      await matrix('popout', {
        theWidth: w => setWidth(w, auxId, aux),
        capture: async name => { const file = path.join(pairs, name + '.png'); const { data } = await cdp.call('Page.captureScreenshot', { format: 'png' }, sid, 60000); fs.writeFileSync(file, Buffer.from(data, 'base64')); return file; },
        verify: async () => {
          const wins = await workbenchWindows(), auxTabs = await aux.eval(`[...document.querySelectorAll('.tab')].map(t => t.getAttribute('aria-label') || '')`);
          const mainTabs = await cdp.evalWorkbench(`[...document.querySelectorAll('.tab')].map(t => t.getAttribute('aria-label') || '')`);
          const run = await frame.eval('document.body.dataset.runId');
          const ok = wins.length === beforeIds.size + 1 && wins.every(w => w.opacity === 0) && run === target.id && !mainTabs.some(t => /^Agent:/.test(t)) && await draftKept();
          return { ok, what: 'the Agent alone in its own hidden window; the main window keeps the primary and no Agent tab', detail: { windows: wins.map(w => ({ id: w.id, opacity: w.opacity, bounds: w.bounds })), auxTabs, mainTabs, run } };
        } });
      result.popout = { auxId, run: target.id, windowsBefore: beforeIds.size };
    });

    // ---- Returned: the Agent back in the main window, beside the primary.
    await state('returned', async () => {
      if (!aux) throw Error('no popped-out Agent');
      const mainSession = cdp.workbench;
      const point = await until(() => aux.eval(`(() => { const e = [...document.querySelectorAll('.editor-group-container .title .action-label')].find(e => e.getClientRects().length && (e.getAttribute('aria-label') || '').includes('Return Agent to the Main Window')); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`), Boolean, 5000, 100);
      if (point) { try { cdp.workbench = aux.sid; await cdp.click(point.x, point.y); } finally { cdp.workbench = mainSession; } }
      else { result.returnedBy = 'command (title actions hidden)'; await host.command('overseer.windows.sendBack', ['agentview', result.popout?.run]); }
      const back = await until(workbenchWindows, w => w.length === (result.popout?.windowsBefore ?? 1), 15000, 100);
      if (!back || back.length !== (result.popout?.windowsBefore ?? 1)) throw Error('the auxiliary window did not close');
      const run = result.popout.run;
      await s.agentView(run);
      await matrix('returned', { verify: async () => {
        const wins = await workbenchWindows(), l = await regions();
        const frame = await s.agentView(run, { ms: 5000 });
        const ok = wins.length === (result.popout?.windowsBefore ?? 1) && await frame.eval(`document.body.dataset.runId === ${JSON.stringify(run)}`) && layoutOk(l) && await draftKept();
        return { ok, what: 'the pop-out window closed (the Mods window may stay), the Agent back in the center beside the primary', detail: { windows: wins.length, layout: l } };
      } });
    });

    // ---- Restored: a client restart on the same daemon brings back the workspace with the Swarm child selected.
    await state('restored', async () => {
      if (h) { await host.command('overseer.selectRun', [h.child]); await until(() => s.ctl('state').runs, Boolean, 1000); await delay(1500); }
      const pid = s.ctl('hello').pid;
      await s.quit(); s.launch(repo, env); await connect();
      await setWidth(1600);
      result.restoredDaemon = { before: pid, after: s.ctl('hello').pid };
      await getPrimary();
      await matrix('restored', { verify: async () => {
        // The restored selection is the Swarm child: its row is selected and scrolled into view.
        const rows = h ? await until(() => s.agentRows(), rows => rows.some(r => r.label === 'child task' && r.selected), 10000, 250) : await s.agentRows(), l = await regions();
        const childAudit = h ? await s.agentView(h.child, { ms: 8000 }).then(f => f.eval(`document.body.dataset.runId`)).catch(() => null) : null;
        const ok = s.ctl('hello').pid === pid && layoutOk(l) && await draftKept() && (!h || (childAudit === h.child && rows.some(r => r.label === h.name && r.expanded === 'true') && rows.some(r => r.label === 'child task' && r.selected)));
        return { ok, what: 'same daemon; the primary draft, the layout and the selected Swarm child (its Audit and its revealed row) come back', detail: { pid, childAudit, layout: l, selectedRows: rows.filter(r => r.selected).map(r => r.label), firstRows: rows.slice(0, 4).map(r => r.label), lastRows: rows.slice(-4).map(r => r.label) } };
      } });
    });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await shot('failure-setup'); } catch {}
  } finally {
    for (let n = 1; n <= 4; n++) { try { go(n); } catch {} }
    result.passed = result.checks.filter(c => c.ok).length; result.total = result.checks.length;
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    try { await s.quit(); } catch (e) { s.note('quit failed ' + e.message); }
    try { await s.stopDaemonAndWait(); } catch (e) { s.note('daemon stop failed ' + e.message); }
    const failed = result.error || !result.checks.length || result.checks.some(c => !c.ok) || Object.values(result.states).some(v => !v.ok);
    console.log(`${failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED'} ${result.passed}/${result.total}`, s.root);
    process.exit(failed ? 1 : 0);
  }
})();
