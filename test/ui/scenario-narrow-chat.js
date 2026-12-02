// Packaged-UI scenario for AC-77 (a chat that works beside a diff), Claude fixture (no paid
// tokens): the showcase agent (Markdown, a table, code, six tool calls, two edits) is shown with
// its review, and the editor split is resized so Agent Chat is about 640, 480 and 360 px wide, in
// Overseer Dark, retaining native theme propagation to Light. The real host's first pane keeps
// every presentation predicate once. The full six-cell Dark/Light presentation matrix is also
// checked by the shipped-renderer browser contract T06–T07.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, repoRoot } = require('./harness');
const { auditExpression } = require('./audit');

const TARGETS = [640, 480, 360];
const THEMES = ['Overseer Dark', 'Overseer Light'];

(async () => {
  const s = new Session('narrow-chat');
  const result = { checks: [], audits: [], widths: [], themes: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const modeFile = path.join(s.root, 'claude-mode');
  try {
    const repo = makeRepo(path.join(s.root, 'narrow-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': THEMES[0], 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    fs.writeFileSync(modeFile, 'showcase');
    const t = s.ctl('task.create', { repo, harness: 'claude', profile_id: 'system-claude', title: 'Refresh sessions once', prompt: 'Expired sessions trigger a refresh in every tab. Make them refresh once and share the result, and add tests.' });
    for (let i = 0; i < 40 && s.ctl('state').runs.find(r => r.id === t.run.id).status !== 'completed'; i++) await delay(300);
    await cdp.call('Emulation.setDeviceMetricsOverride', { width: 1480, height: 1000, deviceScaleFactor: 0, mobile: false }, cdp.workbench);
    // Open the real Agent once. Resizing and theme changes exercise the same
    // mounted chat, just as they do for the owner.
    await s.selectRun(t.run.id);
    const agent = await s.agentView(t.run.id);
    await agent.eval(`document.querySelector('#view-mode [data-view="chat"]').click()`);
    await agent.waitFor(`document.getElementById('title')?.textContent === 'Refresh sessions once' && !!document.querySelector('#conv .msg')`, 30000);
    const chat = agent;
    // The standalone app's agents list always stays (STANDALONE-AC-03); the window width alone sets
    // the chat's width below.
    for (const th of THEMES) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (settings['workbench.colorTheme'] !== th) {
        settings['workbench.colorTheme'] = th;
        fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
      }
      const themeClass = th.endsWith('Light') ? 'vscode-light' : 'vscode-dark';
      await chat.waitFor(`document.body.classList.contains(${JSON.stringify(themeClass)})`, 10000);
      result.themes.push(th);
      for (const target of th === THEMES[0] ? TARGETS : []) {
        const sash = await cdp.evalWorkbench(`(() => {
          const split = [...document.querySelectorAll('.part.editor .monaco-sash.vertical')]
            .map(el => el.getBoundingClientRect()).find(rect => rect.width && rect.height > 200);
          return split && { x: split.left + split.width / 2, y: split.top + split.height / 2 };
        })()`);
        if (!sash) throw new Error('Editor group split handle is missing');
        const width = await chat.eval('innerWidth');
        await cdp.drag(sash, { x: sash.x + target - width, y: sash.y });
        await chat.waitFor(`Math.abs(innerWidth - ${target}) <= 10`, 10000);
        result.widths.push({theme:th,target,width:await chat.eval('innerWidth')});
        // Keep all semantic/layout predicates on a live host-produced first case.
        // Only repeated presentation measurements move to browser T06–T07.
        if (result.audits.length) continue;
        const a = await chat.eval(`(() => {
          const audit = ${auditExpression({ root: '#agent-chat-view' })};
          const title = document.getElementById('title');
          const tb = title.getBoundingClientRect();
          const nameVisible = title.scrollWidth <= title.clientWidth + 1 && title.scrollHeight <= title.clientHeight + 2 && tb.width > 60;
          const steps = [...document.querySelectorAll('#conv details.steps-fold')].map(d => d.open);
          const code = [...document.querySelectorAll('#conv pre')].map(p => ({ scrolls: getComputedStyle(p).overflowX === 'auto' || getComputedStyle(p).overflowX === 'scroll' || p.scrollWidth <= p.clientWidth + 1, inside: p.getBoundingClientRect().right <= innerWidth + 1 }));
          const composer = document.querySelector('.composer, .chat-composer, #prompt')?.closest('form, .composer, .chat-composer') || document.getElementById('prompt').parentElement;
          const cb = composer.getBoundingClientRect();
          return { width: innerWidth, audit, nameVisible, name: title.textContent, steps, code, composerFits: cb.left >= -1 && cb.right <= innerWidth + 1,
            docOverflow: document.documentElement.scrollWidth > innerWidth + 1, scrollOverflow: (() => { const sc = document.getElementById('scroll'); return sc.scrollWidth > sc.clientWidth + 1; })() };
        })()`);
        result.audits.push({ theme: th, target, ...a });
        await s.screenshot(`chat-${th.split(' ')[1].toLowerCase()}-${target}`);
      }
      if (th !== THEMES[0]) await s.screenshot('chat-light-native-theme');
    }
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench).catch(() => {});
    const A = result.audits;
    s.note('audits', A.map(a => ({ theme: a.theme, target: a.target, width: a.width, overflow: a.audit.overflow, longRuns: a.audit.longRuns.length, nameVisible: a.nameVisible, steps: a.steps, docOverflow: a.docOverflow })));
    { const A = result.widths;
      check('the chat measured about 640, 480 and 360 px wide (360 is the floor)', A.every(a => a.width >= 355 && Math.abs(a.width - a.target) <= 60), A.map(a => [a.target, a.width]));
    }
    check('both themes propagate to the actual native Agent', result.themes.length === 2 && THEMES.every(t => result.themes.includes(t)), result.themes);
    check('native first case: nothing in the chat overflows sideways (full matrix: browser T06)', A.every(a => !a.docOverflow && !a.scrollOverflow && (a.audit.overflow || []).length === 0), A.map(a => [a.theme, a.target, a.docOverflow, a.scrollOverflow, a.audit.overflow]));
    check('native first case: no text run over 80 characters outside code', A.every(a => a.audit.longRuns.length === 0), A.map(a => a.audit.longRuns));
    check("native first case: the header keeps the agent's name fully readable", A.every(a => a.nameVisible && a.name === 'Refresh sessions once'), A.map(a => [a.target, a.nameVisible]));
    check('native first case: tool steps stay folded; code blocks scroll sideways inside themselves; the composer fits', A.every(a => a.steps.length > 0 && a.steps.every(o => !o) && a.code.every(c => c.scrolls && c.inside) && a.composerFits), A.map(a => [a.target, a.steps, a.code, a.composerFits]));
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
