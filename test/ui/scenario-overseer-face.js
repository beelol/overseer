// Overseer's chat layout follows what its list shows (an old voice request must not
// leave the screen blank). With nothing listed the standalone app's Overseer chat shows the
// full-colour mark over "What's next?" (AC-111, AC-142); with at least one row on screen it is the
// conversation, the composer at its foot. The Voice Mode microphone (AC-217) sits beside Send
// throughout. Every probe checks the invariant: never the conversation layout with no visible row,
// never rows on screen without it. States: empty; the owner talking; Start fresh; production's old
// unsent spoken request with Voice Mode off after the window opens again; a finish report before the
// first word. Screenshots in Overseer Dark and Overseer Light. Hidden fixture windows only;
// Overseer's turn is the Claude Code fixture, never a model.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, until, repoRoot } = require('./harness');
(async () => {
  const s = new Session('overseer-face'), result = { checks: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only');
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    const modeFile = path.join(s.root, 'claude-mode'); fs.writeFileSync(modeFile, 'overseer');
    s.launch(repo, { OVERSEER_CLAUDE_PATH: path.join(repoRoot, 'fixtures/fake-harness/claude-fixture.js'), OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode', OVERSEER_UI_REQUIRE_HIDDEN: '1',
      CLAUDE_FIXTURE_MODE_FILE: modeFile, OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE_FILE', OVERSEER_TEST_SYSTEM_HOME: path.join(s.root, 'system') });
    let cdp = await s.connect();
    let home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    // What the chat shows: the face (the mark's image is drawn from overseer-logo.png), its title, the
    // microphone beside Send, and Overseer's reports on screen.
    const FACE = `(() => {
      const shown = e => !!e && e.checkVisibility() && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0;
      const mark = document.querySelector('.view-composer .hero-mark'), title = document.querySelector('.view-composer .hero-title');
      const mic = document.getElementById('home-voice-toggle'), send = document.getElementById('start');
      return { mode: document.body.dataset.mode, conversation: document.body.dataset.conversation || '', voice: document.body.dataset.voice || '',
        mark: shown(mark), image: mark ? (getComputedStyle(mark).backgroundImage.match(/([^/]+)\\.png/) || [])[1] || null : null, markWidth: mark ? Math.round(mark.getBoundingClientRect().width) : 0,
        title: shown(title) ? title.textContent : null,
        mic: shown(mic), micLabel: mic && mic.getAttribute('aria-label'), micBesideSend: !!mic && !!send && mic.nextElementSibling === send && mic.parentElement.classList.contains('composer-row'),
        rows: [...document.querySelectorAll('#home-conv > *')].filter(shown).length,
        reports: [...document.querySelectorAll('#home-conv .home-msg.from-overseer')].filter(shown).map(e => ({ report: e.dataset.report || '', text: (e.querySelector('.home-text')?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80) })) };
    })()`;
    const micShown = f => f.mic && /Turn Voice Mode on/.test(f.micLabel || '') && f.micBesideSend;
    const faceShown = f => !!f && f.mark && f.image === 'overseer-logo' && f.markWidth === 48 && f.title === "What's next?" && f.conversation === '' && micShown(f);
    // The invariant: the conversation layout exactly when the list shows a row, never a blank chat.
    const inv = (label, f) => check(`${label}: the layout follows the list (conversation ${f.conversation === '1' ? 'on' : 'off'}, ${f.rows} visible row(s))`, (f.conversation === '1') === (f.rows > 0), f);
    const look = async (pred, label) => { const f = await until(() => home.eval(FACE), pred, 20000, 250).catch(() => null) || await home.eval(FACE); if (label) inv(label, f); return f; };
    const shotsDir = process.env.OVERSEER_FACE_SHOTS;
    const keep = (file, name) => { if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); fs.copyFileSync(file, path.join(shotsDir, name)); } };
    const THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
      ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`]];

    // ---------- 1. No conversation yet.
    for (const [theme, short, drawn] of THEMES) {
      await s.colorTheme(cdp, theme, drawn);
      const f = await look(faceShown, `empty, ${theme}`);
      check(`${theme}: the empty Overseer chat shows the full-colour mark over "What's next?" and the Voice Mode microphone beside Send`, faceShown(f), f);
      keep(await s.screenshot(`empty-${short}`), `empty-overseer-chat-${short}.png`);
    }
    await s.colorTheme(cdp, 'Overseer Dark', THEMES[0][2]);

    // ---------- 2. The owner talks to Overseer: the chat is the conversation; the microphone stays.
    s.ctl('overseer.send', { text: 'What is everyone doing?', surface: 'vscode', harness: 'claude', profile_id: 'system-claude' });
    const talked = await look(f => f.conversation === '1' && f.reports.length > 0 && micShown(f), 'the owner talked');
    check('once the owner talks, the chat is the conversation (no face) and the microphone stays beside Send', talked.conversation === '1' && !talked.mark && talked.reports.length > 0 && micShown(talked), talked);
    await until(() => s.ctl('overseer.session'), x => x.run_id && !['queued', 'starting', 'running'].includes(x.run_status), 60000, 250);
    await s.screenshot('talked');

    // ---------- 3. A new task: Start fresh archives the conversation and begins a new, empty one.
    const before = s.ctl('overseer.session').id;
    const p = await s.webviewPoint(home, '#home-fresh'); await cdp.click(p.x, p.y);
    await until(() => s.ctl('overseer.session').id, id => id && id !== before, 15000, 250);
    const fresh = await look(faceShown, 'after Start fresh');
    check('after Start fresh, the new Overseer chat shows the mark and the microphone again', faceShown(fresh), fresh);

    // ---------- 4. Production's state: Voice Mode off, and the daemon still lists one
    // spoken request that was never sent, weeks old. After Start fresh and the window opening again,
    // that old request made the new chat an empty conversation: no face, the message box at the foot.
    // (Before any agent finishes, so no "while you were away" line leads after the reload.)
    const db = (function find(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const f = path.join(dir, e.name); if (e.isFile() && e.name === 'overseer.sqlite') return f; if (e.isDirectory() && !e.isSymbolicLink()) { const x = find(f); if (x) return x; } } return null; })(s.home);
    const weeksAgo = Date.now() - 28 * 86400000;
    require('child_process').execFileSync('sqlite3', [db, `INSERT INTO voice_requests(id, ts, words, via, target, state, kind) VALUES('V-0001', ${weeksAgo}, 'an old request', 'voice', 'overseer', 'not_sent', 'request')`]);
    check('the daemon lists the old spoken request, as production does', (s.ctl('voice.requests').requests || []).some(r => r.id === 'V-0001' && r.state === 'not_sent'), s.ctl('voice.requests'));
    const old = s.ctl('overseer.session').id;
    const q = await s.webviewPoint(home, '#home-fresh'); await cdp.click(q.x, q.y);
    await until(() => s.ctl('overseer.session').id, id => id && id !== old, 15000, 250);
    cdp = await s.reload();
    home = await s.editorView(`document.body.dataset.gridOnly === '' && !!document.getElementById('home')`, 60000);
    await home.waitFor('window.__overseer.state().loaded === true', 30000);
    const prod = await look(faceShown, 'old spoken request, Overseer Light');
    check('with an old unsent spoken request listed and Voice Mode off, a new chat still shows the face, "What\'s next?" and the microphone', faceShown(prod), prod);
    keep(await s.screenshot('old-voice-request-light'), 'production-state-old-voice-request-light.png');
    await s.colorTheme(cdp, 'Overseer Dark', THEMES[0][2]);
    const prodDark = await look(faceShown, 'old spoken request, Overseer Dark');
    check('the same in Overseer Dark', faceShown(prodDark), prodDark);
    keep(await s.screenshot('old-voice-request-dark'), 'production-state-old-voice-request-dark.png');

    // ---------- 5. An agent finishes before the owner's first word in the new chat: its report is on
    // screen, so the chat is the conversation (no face), never a blank one.
    fs.writeFileSync(modeFile, 'echo');
    const run = s.ctl('task.create', { repo, harness: 'claude', prompt: 'do the Hotel fixture work', title: 'Hotel fixture' }).run.id;
    await until(() => s.ctl('state').runs.find(r => r.id === run)?.status, st => st === 'completed', 30000, 200);
    const reported = await until(() => home.eval(FACE), f => f.reports.some(r => r.report === 'finish_report' && /Hotel fixture/.test(r.text)), 90000, 500).catch(() => null) || await home.eval(FACE);
    check('a finish report before the owner\'s first word is shown in the new chat, as the conversation with the microphone beside Send', reported.reports.some(r => r.report === 'finish_report' && /Hotel fixture/.test(r.text)) && reported.conversation === '1' && !reported.mark && micShown(reported), reported);
    inv('a finish report', reported);
    for (const [theme, short, drawn] of THEMES) {
      await s.colorTheme(cdp, theme, drawn);
      const f = await look(x => x.conversation === '1' && x.reports.length > 0, `a finish report, ${theme}`);
      keep(await s.screenshot(`report-${short}`), `report-conversation-${short}.png`);
    }

  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('failure'); } catch {} }
  finally {
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); s.stopDaemon();
    const failed = result.error || !result.checks.length || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root); process.exit(failed ? 1 : 0);
  }
})();
