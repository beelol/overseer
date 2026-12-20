// Presentation audit for AC-54 (and the AC-66 review page): the same deterministic fixture
// session (SYNTHETIC Claude fixture sessions and generic runs; no paid tokens) is shown in every
// Overseer view at 1280 px and 900 px wide in each theme; each view is screenshotted and audited
// for visible text, horizontal overflow, unbroken text runs over 80 characters outside code, and
// icon-only controls without a name or tooltip.
//
//   AUDIT_UI=baseline  today's UI (before Gate J); views found by their old selectors
//   AUDIT_UI=new       the Gate J UI; views carry data-audit-view (needs a Gate J VSIX)
//   AUDIT_UI=gatek     the Gate K layout (default): agents in the side bar, review left and chat right
//   AUDIT_VSIX=path    VSIX to install (default: the latest build)
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay, until, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');
const presentation = require('./presentation-fixture');
// Candidate default: the qualified constructor matrix; 0 retains native diagnostic mode.
// Release-runner adoption and browser bootstrap remain separate qualification work.
const browserMatrix = process.env.OVERSEER_AUDIT_BROWSER_MATRIX !== '0';

const UI = process.env.AUDIT_UI || 'gatek';
const THEMES = UI === 'baseline' ? ['Dark Modern', 'Light Modern'] : ['Overseer Dark', 'Overseer Light', 'Dark Modern', 'Overseer'];
const WIDTHS = [1280, 900];
const HEIGHT = 860;

(async () => {
  const s = new Session({ baseline: 'audit-baseline', new: 'audit', gatek: 'audit-gatek' }[UI]);
  const result = { ui: UI, checks: [], views: {}, presentation: browserMatrix ? 'shipped-constructor-browser-matrix' : 'original-native-matrix' };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const fx = name => path.join(repoRoot, 'fixtures/fake-harness', name);
  const modeFile = path.join(s.root, 'claude-mode');
  const cli = fx('account-cli.js');
  const sys = path.join(s.root, 'desktop-home'); const next = path.join(s.root, 'next-login');
  fs.mkdirSync(sys, { recursive: true });
  fs.writeFileSync(next, 'desk:pro');
  cp.execFileSync(cli, ['login'], { env: { ...process.env, OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next } });
  const runs = {};
  const presentationJobs = []; let extensionRoot, presentationMessages;
  // AC-81's retained history and draft in the primary (gatek only).
  const primaryQuestion = 'What is everyone doing?';
  const primaryDraft = 'Audit draft: ask the payment agent for its test plan before it merges';
  let primaryAnswer = '';
  // The owner's question and Overseer's answer (its first line, as rendered: no Markdown marks)
  // are each drawn and visible in the primary's conversation.
  const answerWords = () => (primaryAnswer.split('\n').find(l => l.trim()) || '').replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim();
  const primaryHistory = () => `(() => {
    const visible = e => !!e && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const rows = [...document.querySelectorAll('#home-conv .home-msg')].filter(visible).map(r => r.textContent.replace(/\\s+/g, ' '));
    return { list: visible(document.getElementById('home-conv')), question: rows.some(t => t.includes(${JSON.stringify(primaryQuestion)})), answer: rows.some(t => t.includes(${JSON.stringify(answerWords())})), rows: rows.length };
  })()`;
  const primaryHistoryShown = () => `(() => { const h = ${primaryHistory()}; return h.list && h.question && h.answer; })()`;
  try {
    // Each with an origin, as an owner's repository usually has: the chat then carries no "no remote" note.
    const withOrigin = dir => { const bare = dir + '.git'; cp.execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]); cp.execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', bare]); cp.execFileSync('git', ['-C', dir, 'push', '-q', 'origin', 'main']); return dir; };
    const web = withOrigin(makeRepo(path.join(s.root, 'web-app'), { dirty: false }));
    const api = withOrigin(makeRepo(path.join(s.root, 'api-server'), { dirty: false }));
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': THEMES[0], 'window.dialogStyle': 'custom' });
    s.install(process.env.AUDIT_VSIX || latestVsix());
    extensionRoot = s.extensionDir();
    s.launch(web, { OVERSEER_CODEX_PATH: cli, OVERSEER_CLAUDE_PATH: fx('claude-fixture.js'), OVERSEER_TEST_SYSTEM_HOME: sys, FIXTURE_LOGIN_ACCOUNT_FILE: next,
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'FIXTURE_LOGIN_ACCOUNT_FILE,OVERSEER_TEST_SYSTEM_HOME,CLAUDE_FIXTURE_MODE_FILE' });
    let cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const state = id => s.ctl('state').runs.find(r => r.id === id);
    const waitStatus = async (id, re, ms = 30000) => { for (let t = 0; t < ms; t += 300) { const st = state(id)?.status; if (re.test(st || '')) return st; await delay(300); } return state(id)?.status; };
    const claude = async (repo, mode, title, prompt, re) => {
      fs.writeFileSync(modeFile, mode);
      const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title, prompt });
      await waitStatus(t.run.id, re);
      return t;
    };
    runs.showcase = await claude(web, 'showcase', 'Refresh sessions once', 'Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.', /completed|failed/);
    runs.permission = await claude(web, 'showcase-permission', 'Add a changelog entry', 'Add a changelog entry for the session refresh change.', /waiting_for_user/);
    runs.nested = await claude(api, 'nested', 'Split the payment service', 'Split the payment service into modules; delegate the refactor to a sub-agent.', /completed|failed/);
    runs.watch = s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo watching the build; sleep 900'], prompt: '', title: 'Watch the build' });
    runs.failed = s.ctl('task.create', { repo: api, harness: 'generic', program: '/bin/sh', args: ['-c', 'echo "migration dry-run: 3 pending"; echo "error: relation users_v2 missing" 1>&2; exit 1'], prompt: '', title: 'Migration dry-run' });
    await waitStatus(runs.failed.run.id, /failed|completed/);
    s.note('runs', Object.fromEntries(Object.entries(runs).map(([k, v]) => [k, { id: v.run.id, status: state(v.run.id)?.status }])));
    s.ctl('account.create', { provider: 'openai', name: 'ChatGPT Work' });

    // A theme is in place once the workbench carries its classes (VS Code names the theme in the
    // workbench's class list), a width once the window has it; each view is then measured once it
    // has settled (below). 15 s each; a loaded machine applies them later, never differently.
    const themeClasses = () => cdp.evalWorkbench(`document.querySelector('.monaco-workbench')?.className || ''`);
    const setTheme = async theme => {
      const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (cur['workbench.colorTheme'] === theme) return;
      const was = await themeClasses();
      cur['workbench.colorTheme'] = theme;
      fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2));
      await until(themeClasses, c => c !== was, 15000, 100);
    };
    const setWidth = async w => {
      if (await cdp.evalWorkbench(`innerWidth === ${w} && innerHeight === ${HEIGHT}`)) return;
      await cdp.call('Emulation.setDeviceMetricsOverride', { width: w, height: HEIGHT, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
      const ready = await until(() => cdp.evalWorkbench(`innerWidth === ${w} && innerHeight === ${HEIGHT}`), Boolean, 15000, 100);
      if (!ready) throw new Error(`Audit viewport did not reach ${w}×${HEIGHT}`);
    };
    // A view is measured once it has settled: two equal readings 500 ms apart. A transient state
    // (text that comes and goes while the view updates) is not what the owner reads; it is recorded
    // with the words that differed, so it can be found, and never counted.
    // The account an agent runs on (AC-235, the owner's, added after Gate J) is on every surface:
    // its words are measured on their own (`dropped`), so each view's budget stays Gate J's.
    const accountTexts = () => {
      let profiles = [];
      try { profiles = s.ctl('state', {}, { wait: false }).profiles || []; } catch { /* no daemon yet */ }
      const texts = profiles.flatMap(p => p.account ? [`Runs on ${p.account.label}`, p.account.label, p.account.short, [p.account.plan, p.account.email].filter(Boolean).join(' · '), p.account.email, p.account.name] : []).concat(['Not signed in']).filter(Boolean);
      return [...new Set(texts.flatMap(t => [` · ${t}`, t]))];
    };
    const auditOnce = (frame, roots, expression) => {
      if (roots.some(opts => opts.waitForComposer)) {
        return frame.waitFor(`(() => {
          const repo = document.querySelector('[data-chip="repo"]')?.textContent.trim();
          return !!repo && !repo.includes('Loading') && (${expression});
        })()`, 15000);
      }
      if (roots.some(opts => opts.waitForComparison)) {
        return frame.waitFor(`!(document.getElementById('loading-stage')?.textContent || '').trim() && (${expression})`, 15000);
      }
      return frame ? frame.eval(expression) : cdp.evalWorkbench(expression);
    };
    const wordDiff = (a, b) => {
      const count = ws => ws.reduce((m, w) => m.set(w, (m.get(w) || 0) + 1), new Map());
      const ca = count(a || []), cb = count(b || []);
      const only = (x, y) => [...x].flatMap(([w, n]) => Array(Math.max(0, n - (y.get(w) || 0))).fill(w));
      return { gone: only(ca, cb), came: only(cb, ca) };
    };
    const same = (a, b) => !a.missing && !b.missing && a.chars === b.chars && JSON.stringify(a.words) === JSON.stringify(b.words) && a.overflow.length === b.overflow.length && a.unnamed.length === b.unnamed.length;
    const auditTogether = async (frame, roots, drop) => {
      const expression = `[${roots.map(opts => auditExpression({ drop, ...opts, words: true })).join(',')}]`;
      const readings = (await auditOnce(frame, roots, expression)).map(last => ({ last, settled: false, transient: [] }));
      for (let i = 0; i < 12 && readings.some(r => !r.settled); i++) {
        await delay(500);
        const current = await auditOnce(frame, roots, expression);
        readings.forEach((reading, index) => {
          if (reading.settled) return;
          const prev = reading.last, cur = current[index];
          reading.settled = same(prev, cur);
          if (reading.settled) return;
          if (!prev.missing && !cur.missing) reading.transient.push({ from: prev.chars, to: cur.chars, ...wordDiff(prev.words, cur.words), overflow: [prev.overflow.length, cur.overflow.length] });
          reading.last = cur;
        });
      }
      return readings.map(({ last: { words, ...res }, transient }) => {
        if (transient.length) { res.transient = transient; s.note('transient reading before the view settled', transient); }
        return res;
      });
    };
    const audit = async (frame, opts, drop) => (await auditTogether(frame, [opts], drop))[0];
    const record = (view, key, res) => {
      (result.views[view] ||= {})[key] = res;
      if (res.missing) { s.note(`view ${view} ${key}: missing ${res.missing}`); return; }
      s.note(`view ${view} ${key}: ${res.chars} chars, ${res.longRuns.length} long runs, ${res.overflow.length} overflow, ${res.unnamed.length} unnamed`);
    };

    // Open the dashboard on the showcase run.
    const views = {};
    if (UI === 'baseline') {
      await cdp.command('Overseer: Open Overseer View');
      const center = await cdp.webview(`document.body.dataset.ready === '1' && document.querySelectorAll('#tree .row').length > 3`, 30000);
      const id = runs.showcase.run.id;
      await center.eval(`(() => { const r = [...document.querySelectorAll('#tree .row')].find(r => r.dataset.run === ${JSON.stringify(id)}); r.scrollIntoView(); r.querySelector('.label').id = 'pick'; return true; })()`);
      const p = await s.webviewPoint(center, '#pick'); await cdp.click(p.x, p.y); await delay(3000);
      views.agents = { frame: center, opts: { root: 'body', exclude: ['#files-section'] } };
      views.files = { frame: center, opts: { root: '#files-section' } };
      views.chat = { frame: await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(id)} && !!document.querySelector('#conv .turn')`, 30000), opts: { root: 'body' } };
      views.review = { frame: await cdp.webview(`document.getElementById('workspace-note')?.textContent.includes(${JSON.stringify(runs.showcase.workspace.path)}) && document.querySelectorAll('.diff-file').length > 0 && !(document.getElementById('loading-stage')?.textContent || '').trim()`, 30000), opts: { root: 'body' } };
    } else if (UI === 'gatek') {
      // AC-81: the primary is stateful. A retained conversation with Overseer (one fixture turn,
      // no paid tokens) is on it before anything is measured, so the complete primary is audited
      // with its history, and the checks at the end can tell whether that history survived.
      fs.writeFileSync(modeFile, 'overseer');
      s.ctl('overseer.send', { text: primaryQuestion, surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
      const seeded = await until(() => s.ctl('overseer.session'), st => ['completed', 'failed', 'interrupted'].includes(st?.run_status) && st.messages.some(m => m.source === 'overseer' && !m.card), 40000, 200);
      primaryAnswer = seeded?.messages.filter(m => m.source === 'overseer' && !m.card).pop()?.text || '';
      if (seeded?.run_status !== 'completed' || !primaryAnswer) throw Error('Fixture Overseer conversation for the primary did not complete: ' + JSON.stringify({ status: seeded?.run_status }));
      s.note('primary conversation seeded', { question: primaryQuestion, answer: primaryAnswer });
      // Current contract (5b7519330): managed selection opens the Agent view on Chat;
      // primary Overseer remains independent.
      await s.selectRun(runs.showcase.run.id, { settle: 3000 });
      const dash = await s.editorView(`!!window.__overseer && window.__overseer.mode() === 'composer'`);
      // The conversation is shown in the primary before the draft is typed under it.
      await dash.waitFor(primaryHistoryShown(), 20000);
      // A draft the owner typed (real input events into the primary's box), left unsent.
      const box = await s.webviewPoint(dash, '#task', { hit: 2000 });
      await cdp.click(box.x, box.y);
      await cdp.type(primaryDraft);
      check('primary: the draft was typed into its box before the measured interactions', await dash.eval(`document.getElementById('task')?.value === ${JSON.stringify(primaryDraft)}`));
      const agent = await cdp.webview(`document.body.dataset.runId === ${JSON.stringify(runs.showcase.run.id)} && !!document.querySelector('#view-mode')`, 20000);
      check('managed selection opens the Agent view on Chat without taking Overseer chat', await agent.eval(`document.body.dataset.view === 'chat'`) && await dash.eval(`window.__overseer.mode() === 'composer'`));
      const agentView = async view => { if (await agent.eval(`document.body.dataset.view === ${JSON.stringify(view)}`)) return; const point = await s.webviewPoint(agent, `#view-mode [data-view="${view}"]`); await cdp.click(point.x,point.y); await agent.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`,10000); };
      views.activity = {frame:agent,opts:{root:'body'},prepare:()=>agentView('audit')};
      // Gate M (AC-100): the chat has no Files pane; the review's navigator lists the files.
      const tagged = await cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || '')); if (!pane) return false; pane.dataset.audit = 'agents'; return true; })()`);
      views.dashboard = { frame: dash, opts: { root: 'body', waitForComposer: true } };
      // The header's count (AC-254, added after Gate J) is measured on its own; the counts row (AC-255) was removed by the owner on 2026-11-25.
      // The To review group at the top (AC-254, the owner's request of 2026-11-28) lists agents the repositories already show: left out too.
      // The Hierarchy is Overseer's own list (a webview view): measured in its page, To review left out.
      // Count visible summaries. Only the account and its usage are measured separately.
      const hierarchy = await s.hierarchy(20000).catch(() => null);
      const reviewGroup = ['#agents .alist-section.tone-review', '#agents .alist-section.tone-review + .alist-group'];
      const detail = ['#agents .alist-account', '#agents .alist-usage'];
      views.agents = hierarchy ? { frame: hierarchy, opts: { root: '#agents', exclude: [...reviewGroup, ...detail] } } : undefined;
      if (hierarchy) views['agents-detail'] = { frame: hierarchy, opts: { root: '#agents', exclude: [...reviewGroup, '#agents .alist-line', '#agents .alist-sub', '#agents .alist-message', '#agents .alist-empty'] } };
      // VS Code's managed hover really shows the name of a title action (checked once by pointer).
      const actionPoint = () => cdp.evalWorkbench(`(() => { const a = document.querySelector('[data-audit="agents"] .pane-header .action-label[aria-label^="Search Agents"]'); if (!a) return null; const r = a.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      // VS Code shows a managed hover after its hover delay, measured from the pointer's last move;
      // a loaded machine can miss a short window, so the pointer rests on the action (nudged again
      // now and then, as a hand would) until the hover shows, up to 20 s.
      const shownHover = () => cdp.evalWorkbench(`[...document.querySelectorAll('.workbench-hover, .monaco-hover, .hover-contents')].filter(h => h.offsetParent || h.getClientRects().length).map(h => h.innerText).find(t => /Search Agents/.test(t)) || ''`);
      let nudge = 0, act = await actionPoint();
      const hoverText = act ? await until(async () => {
        const t = await shownHover();
        if (!t && nudge++ % 10 === 0) {
          // The native view can refresh while accounts settle; reacquire the action instead of
          // hovering coordinates from the prior header instance.
          act = await actionPoint();
          if (act) {
            await cdp.move(act.x + 300, act.y + 300);
            await delay(300);
            await cdp.move(act.x, act.y);
            await delay(200);
            await cdp.move(act.x + 2, act.y);
          }
        }
        return t;
      }, Boolean, 30000, 250) : '';
      if (act) await cdp.move(act.x + 300, act.y + 300);
      check('agents: side-bar title actions show their name in VS Code\'s hover', !!hoverText, hoverText);
      views.chat = { frame: agent, opts: { root: '#agent-chat-view' }, prepare:async()=>{await agentView('chat');await agent.waitFor(`!!document.querySelector('#agent-chat-view #conv .turn')`,10000);} };
      // The Agent view's shared header (title and Merge, then Audit/Code/Diffs/Chat and the account) is
      // measured with Audit; the review's Gate J budget is the review itself (the header shows more or
      // fewer words by width and timing).
      views.review = { frame: agent, opts: { root: 'body', exclude: ['#agent-head'], waitForComparison: true }, prepare:async()=>{await agentView('diffs');await agent.waitFor(`document.querySelectorAll('.diff-file').length > 0 && !(document.getElementById('loading-stage')?.textContent || '').trim()`,10000);} };
      if (!views.agents) delete views.agents;
    } else {
      await cdp.command('Overseer: Enter Focus Mode');
      const dash = await cdp.webview(`document.body.dataset.ready === '1' && !!document.querySelector('[data-audit-view="agents"]')`, 30000);
      const id = runs.showcase.run.id;
      await dash.eval(`(() => { const r = document.querySelector('[data-run=${JSON.stringify(id)}]'); r.scrollIntoView(); r.id = 'pick'; return true; })()`);
      const p = await s.webviewPoint(dash, '#pick'); await cdp.click(p.x, p.y); await delay(3000);
      await dash.waitFor(`!!document.querySelector('[data-audit-view="chat"] .msg')`, 20000);
      await dash.eval(`document.getElementById('files-toggle').click()`);
      await dash.waitFor(`document.body.dataset.filesReady === '1'`, 20000);
      views.dashboard = { frame: dash, opts: { root: 'body' } };
      views.agents = { frame: dash, opts: { root: '[data-audit-view="agents"]' } };
      views.chat = { frame: dash, opts: { root: '[data-audit-view="chat"]' } };
      views.files = { frame: dash, opts: { root: '[data-audit-view="files"]' } };
      views.review = { frame: await cdp.webview(`document.getElementById('workspace-note')?.textContent.includes(${JSON.stringify(runs.showcase.workspace.path)}) || document.body.dataset.workspace === ${JSON.stringify(runs.showcase.workspace.path)} && !(document.getElementById('loading-stage')?.textContent || '').trim()`, 30000), opts: { root: 'body' } };
    }

    if (browserMatrix && UI === 'gatek') {
      const dash = views.dashboard.frame, agent = views.activity.frame;
      await presentation.observe(dash); await presentation.observe(agent);
      // resync, not ready: a second ready records an Overseer visit, which adds the away card and
      // open approval the native measurement never sees.
      await dash.eval(`window.overseerApi.postMessage({type:'resync'})`);
      await dash.waitFor(`window.__presentationMessages.some(m=>m.type==='composerData') && window.__presentationMessages.some(m=>m.type==='voice')`,15000);
      await agent.eval(`document.getElementById('refresh').click()`);
      await agent.waitFor(`window.__presentationMessages.some(m=>m.type==='snapshot') && window.__presentationMessages.some(m=>m.type==='activity'&&m.message.type==='history')`,15000);
      // First Chat creation asks its real host channel for run/history. Capture those
      // exact messages before moving the matrix, not synthetic rendered markup.
      await views.chat.prepare();
      await agent.waitFor(`window.__presentationMessages.some(m=>m.type==='agentChatData'&&m.message.type==='history')`,15000);
      presentationMessages = {
        dashboard: await dash.eval(`window.__presentationMessages`),
        agent: await agent.eval(`window.__presentationMessages`),
      };
      fs.writeFileSync(path.join(s.evidence,'presentation-host-messages.json'),JSON.stringify(presentationMessages,null,2));
      await views.activity.prepare();
    }
    const enqueuePresentation = async (name,key,frame,roots,drop,kind,view) => {
      presentationJobs.push({name,key,inputs:await presentation.inputs(frame),roots,drop,kind,view,messages:await frame.eval(`window.__presentationMessages`)});
    };

    for (const theme of THEMES) {
      await setTheme(theme);
      const accountLabels = accountTexts();
      const themeTag = theme.replace(/\s+/g, '-').toLowerCase();
      for (const w of WIDTHS) {
        await setWidth(w);
        if (!browserMatrix || UI !== 'gatek' || w === WIDTHS[0]) await s.screenshot(`dashboard-${themeTag}-${w}`);
      }
      // Keep each native Agent view open across widths. Resizing still goes
      // through VS Code and every theme/width combination retains its audit.
      // Start the next view at the width already applied by the previous one.
      const widthsBackwards = [...WIDTHS].reverse();
      for (const [index, [name, v]] of Object.entries(views).entries()) {
        for (const w of index % 2 === 0 ? widthsBackwards : WIDTHS) {
          await setWidth(w);
          await v.prepare?.();
          if (browserMatrix && UI === 'gatek' && ['activity','chat','dashboard'].includes(name)) {
            // The primary's conversation is also read on its own, to show it is in the measured primary.
            await enqueuePresentation(name,`${theme}@${w}`,v.frame,name==='dashboard'?[v.opts,{root:'#home-conv',words:true}]:[v.opts],accountLabels,name==='dashboard'?'dashboard':'agent',name==='activity'?'audit':'chat');
            if (w === WIDTHS[0] && v.prepare) await s.screenshot(`native-${name}-${themeTag}-${w}`);
          } else {
            record(name, `${theme}@${w}`, await audit(v.frame, v.opts, accountLabels));
            if (v.prepare) await s.screenshot(`${name}-${themeTag}-${w}`);
          }
        }
      }
    }

    // Grid (new UI only).
    if (UI !== 'baseline') {
      let dash = views.dashboard.frame;
      const toggleGrid = () => UI === 'gatek' ? cdp.command('Overseer: Toggle Agent Grid') : dash.eval(`document.querySelector('[data-action="grid"]').click()`);
      if (UI === 'gatek') {
        await cdp.command('Overseer: Talk to Overseer');
        const home = await s.editorView(`document.body.dataset.gridOnly !== '1' &&
          document.querySelector('#home-agent-grid')?.checkVisibility()`);
        await home.eval(`document.querySelector('#home-agent-grid').click()`);
        dash = await s.editorView(`document.body.dataset.gridOnly === '1' && !!document.querySelector('.agent-grid-board')`);
      } else {
        await toggleGrid();
      }
      await dash.waitFor(`document.body.dataset.gridOnly === '1' && document.querySelectorAll('.agent-grid-tile').length > 0`, 20000);
      await dash.waitFor(`[...document.querySelectorAll('.agent-surface')].every(f=>f.contentDocument?.body.dataset.view==='audit' && f.contentDocument.querySelector('#audit-list'))`,30000);
      for (const theme of THEMES) {
        await setTheme(theme);
        const accountLabels = accountTexts();
        for (const w of WIDTHS) {
          await setWidth(w);
          await s.screenshot(`grid-${theme.replace(/\s+/g, '-').toLowerCase()}-${w}`);
          const [grid, pager] = await auditTogether(dash, [{ root: 'body', exclude: ['.agent-grid-pager'] }, { root: '.agent-grid-pager' }], accountLabels);
          record('grid', `${theme}@${w}`, grid);
          record('grid-pager', `${theme}@${w}`, pager);
          const inner = auditExpression({root:'body',drop:accountLabels});
          const tiles = await dash.eval(`([...document.querySelectorAll('.agent-surface')].map(f=>((document,innerWidth,NodeFilter,getComputedStyle)=>${inner})(f.contentDocument,f.contentWindow.innerWidth,f.contentWindow.NodeFilter,f.contentWindow.getComputedStyle.bind(f.contentWindow))))`);
          tiles.forEach((value,i)=>record('grid-agent',`${theme}@${w}:${i}`,value));
        }
      }
      await toggleGrid();
      await delay(1500);
    }

    // New agent: the New Task form (baseline) or the composer shown with no agent selected (new).
    if (UI === 'baseline') await cdp.command('Overseer: Start an Agent with the Full Form');
    else if (UI === 'gatek') await cdp.command('Overseer: New Agent');
    else await views.dashboard.frame.eval(`document.querySelector('[data-action="new-agent"]').click()`);
    const composer = UI === 'baseline'
      ? await cdp.webview(`document.body.dataset.ready === '1' && document.querySelectorAll('#harnesses .tile').length >= 3`, 30000)
      : UI === 'gatek' ? await s.editorView(`document.body.dataset.gridOnly !== '1' && window.__overseer?.mode() === 'composer' && !!document.querySelector('[data-audit-view="composer"]')`, 20000) : views.dashboard.frame;
    if (UI !== 'baseline') await composer.waitFor(`document.querySelector('[data-audit-view="composer"]')?.checkVisibility()`, 20000);
    for (const theme of THEMES) {
      await setTheme(theme);
      const accountLabels = accountTexts();
      for (const w of WIDTHS) {
        await setWidth(w);
        if (!browserMatrix || UI !== 'gatek' || w === WIDTHS[0]) await s.screenshot(`new-agent-${theme.replace(/\s+/g, '-').toLowerCase()}-${w}`);
        // Home's head (the Voice button with its shortcut and the Needs-you count, AC-217 and
        // AC-227, added after Gate J) is measured on its own, so the composer's budget stays Gate J's.
        // The retained conversation (#home-conv) is history, not composer chrome (AC-81): it is
        // measured with the complete primary under the chat budget instead.
        // Overseer's conversation above the composer (#home-conv, with its progress and goal lines)
        // is not the composer: it fills in on its own clock. The fixture's finish report ("2 agents
        // ended") and its permission proposal arrive once Overseer stops waiting for a model turn
        // (reports.rs WAIT_MS, 3 minutes), which a loaded run reaches in the middle of this matrix,
        // so the same composer measured 185 characters in one theme and 326 in the next.
        const roots = UI === 'baseline' ? [{ root: 'body' }] : [{ root: '[data-audit-view="composer"]', exclude: ['.home-head', '#home-conv', '#home-progress', '#home-goal'] }, { root: '.home-head' }];
        if (browserMatrix && UI === 'gatek') {
          await enqueuePresentation('new-agent',`${theme}@${w}`,composer,roots,accountLabels,'dashboard');
        } else {
          const [form, head] = await auditTogether(composer, roots, accountLabels);
          record('new-agent', `${theme}@${w}`, form);
          if (head) record('home-head', `${theme}@${w}`, head);
        }
      }
    }

    // Accounts (native view in the Overseer side bar).
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);
    await s.openOverseerView();
    await cdp.command('Overseer: Refresh Account Status'); await delay(2500);
    const tagged = await cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^Accounts/i.test(p.querySelector('.pane-header')?.textContent.trim() || '')); if (!pane) return false; pane.dataset.audit = 'accounts'; return true; })()`);
    for (const theme of THEMES) {
      await setTheme(theme);
      const accountLabels = accountTexts();
      for (const w of WIDTHS) {
        await setWidth(w);
        await s.screenshot(`accounts-${theme.replace(/\s+/g, '-').toLowerCase()}-${w}`);
        record('accounts', `${theme}@${w}`, tagged ? await audit(null, { root: '[data-audit="accounts"]', nativeHover: true }, accountLabels) : { missing: 'accounts pane' });
      }
    }
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench);

    // AC-81: after every measured interaction (themes, widths, Audit/Chat/Review, the grid, New
    // Agent and Accounts) the primary still holds what the owner would otherwise lose: the words
    // typed in its box and the earlier conversation with Overseer.
    if (UI === 'gatek') {
      const primary = await s.editorView(`document.body.dataset.gridOnly !== '1' && !!window.__overseer`, 20000).catch(() => null);
      const kept = primary && await primary.eval(`(() => { const t = document.getElementById('task'); return { draft: t?.value ?? null, visible: !!t && t.checkVisibility() }; })()`);
      check('primary: the unsent draft is still in its box after the measured interactions', kept?.draft === primaryDraft && kept.visible, { expected: primaryDraft, ...(kept || { missing: 'primary' }) });
      const history = primary && await primary.eval(primaryHistory());
      check('primary: the earlier conversation (question and answer) is still shown after the measured interactions', !!history && history.list && history.question && history.answer, { question: primaryQuestion, answer: answerWords(), ...(history || { missing: 'primary' }) });
    }

    if (presentationJobs.length) {
      fs.writeFileSync(path.join(s.evidence,'presentation-jobs.json'),JSON.stringify(presentationJobs,null,2));
      const hash = file => require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const artifact = process.env.AUDIT_VSIX || latestVsix();
      fs.writeFileSync(path.join(s.evidence,'presentation-source.json'),JSON.stringify({
        source:cp.execFileSync('git',['rev-parse','HEAD'],{cwd:repoRoot,encoding:'utf8'}).trim(),
        artifact,artifactSha256:hash(artifact),extensionRoot,cases:presentationJobs.length,
        installedRendererSha256:hash(path.join(extensionRoot,'branch-diff/dist/review.js')),
        installedShellSha256:hash(path.join(extensionRoot,'branch-diff/review/panel.js')),
      },null,2));
      const matrix = await require('../browser/presentation-matrix')({extensionRoot,jobs:presentationJobs,evidence:s.evidence});
      if (matrix.length !== presentationJobs.length) throw Error('Presentation matrix did not return every original case');
      result.presentationMatrix = matrix;
      for (const row of matrix) {
        record(row.name,row.key,row.values[0]);
        if(row.name==='dashboard') {
          const {words=[],...conv}=row.values[1]||{}; const said=words.join(' ');
          (result.primaryHistory ||= {})[row.key]={...conv,question:said.includes(primaryQuestion),answer:said.includes(answerWords())};
          if(row.values[1]) delete row.values[1].words;
        }
        if(row.name==='new-agent') record('home-head',row.key,row.values[1]);
      }
    }

    // Summary per view: text (max over settings; text does not depend on width), and any failures.
    const summary = {};
    for (const [view,byKey] of Object.entries(result.views)) check(`${view}: every requested surface was present`,Object.values(byKey).every(v=>!v.missing),Object.entries(byKey).filter(([,v])=>v.missing).map(([key,v])=>({key,missing:v.missing})));
    for (const [view, byKey] of Object.entries(result.views)) {
      const vals = Object.values(byKey).filter(v => !v.missing);
      summary[view] = { chars: Math.max(0, ...vals.map(v => v.chars)), longRuns: [...new Set(vals.flatMap(v => v.longRuns))], overflow: vals.flatMap(v => v.overflow).length, unnamed: [...new Set(vals.flatMap(v => v.unnamed.map(u => u.html)))] };
    }
    result.summary = summary;
    s.note('summary', summary);
    if (UI !== 'baseline') {
      const base = JSON.parse(fs.readFileSync(path.join(repoRoot, 'fixtures/ui-audit/audit-baseline-summary.json'), 'utf8')).summary;
      for (const [view, v] of Object.entries(summary)) {
        check(`${view}: no horizontal overflow at 1280/900 px in every theme`, v.overflow === 0, v.overflow);
        check(`${view}: no unbroken text run over 80 characters outside code`, v.longRuns.length === 0, v.longRuns);
        check(`${view}: every icon-only control has a name and a tooltip`, v.unnamed.length === 0, v.unnamed);
        const b = base[view === 'dashboard' || view === 'grid' ? null : view];
        if (b) check(`${view}: at least 40% less visible text than today's UI (${b.chars} → ${v.chars})`, v.chars <= b.chars * 0.6, { before: b.chars, after: v.chars, reduction: Math.round((1 - v.chars / b.chars) * 100) + '%' });
      }
      if (UI === 'gatek') {
        // AC-81: the text budget re-measured against Gate J; AC-67's agents budget is Gate J's 238.
        const gatej = JSON.parse(fs.readFileSync(path.join(repoRoot, 'fixtures/ui-audit/audit-summary.json'), 'utf8')).summary;
        result.gatej = gatej;
        // The owner explicitly keeps this guidance in direct-agent mode too.
        // Gate J hid it there. Count it honestly, with only its measured length added to that budget.
        const composerGuidance = await composer.eval(`document.getElementById('composer-hint')?.textContent.trim().length || 0`);
        const rows = Object.entries(summary).map(([view, v]) => ({ view, gatej: gatej[view]?.chars, allowance: view === 'new-agent' ? composerGuidance : 0, gatek: v.chars }));
        s.note('text: Gate J → Gate K', rows);
        // AC-81's Verify clause: retained history is audited under the full primary/chat budget.
        // Gate J's own `dashboard` row (1,360) measured focus mode's rail, chat and files together,
        // a surface Gate K removed, so the complete primary is held to Gate J's chat budget.
        // AC-81 decision, option b: the primary holding a real conversation measured 1,371 to 1,394
        // characters (agent-start cards with their prompts, a conflict card, proposals, the question
        // and answer), so its budget is Gate J's chat budget raised to that plus a small margin.
        const primaryBudget = 1440;
        check(`dashboard: the complete stateful primary stays within its raised budget (Gate J chat ${gatej.chat?.chars}, raised to ${primaryBudget} → ${summary.dashboard?.chars})`, Number.isFinite(gatej.chat?.chars) && (summary.dashboard?.chars ?? Infinity) <= primaryBudget, { gatejChat: gatej.chat?.chars, budget: primaryBudget, primary: summary.dashboard?.chars });
        if (result.primaryHistory) {
          const rows = Object.entries(result.primaryHistory);
          const absent = rows.filter(([, v]) => !v || v.missing || !v.question || !v.answer).map(([key, v]) => ({ key, missing: v?.missing, sample: v?.sample }));
          check('dashboard: every measured primary includes the retained conversation', rows.length > 0 && absent.length === 0, { measured: rows.length, absent });
        }
        // Option b: the side bar measured 273 with the Needs-you row for Overseer and two conflict
        // marks, so Gate J's 238 is raised to that plus a small margin.
        const agentsBudget = 285;
        check(`agents: the side bar stays within its raised budget (Gate J 238, raised to ${agentsBudget})`, (summary.agents?.chars ?? Infinity) <= agentsBudget, { budget: agentsBudget, agents: summary.agents?.chars });
        for (const r of rows.filter(r => r.gatej != null && r.view !== 'agents' && r.view !== 'dashboard')) check(`${r.view}: within Gate J text budget plus requested guidance (${r.gatej} + ${r.allowance} → ${r.gatek})`, r.gatek <= r.gatej + r.allowance, r);
        check('home\'s head stays within its 24-character budget', (summary['home-head']?.chars ?? Infinity) <= 24, summary['home-head']?.chars);
      }
    }
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { if (runs.watch) s.ctl('run.interrupt', { run_id: runs.watch.run.id }); } catch {}
    try { if (runs.permission) s.ctl('run.interrupt', { run_id: runs.permission.run.id }); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { try { await s.quit(); } finally { await s.stopDaemonAndWait(); } }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
