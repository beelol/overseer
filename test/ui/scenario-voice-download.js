// Packaged-UI scenario for Voice Mode's download question (AC-162, AC-222): before anything is
// downloaded the owner is asked, with what it is and the size still to fetch. On a Mac with nothing
// downloaded: the speech model and the speech detector together. Where the speech model is already
// there: the speech detector alone. Nothing is downloaded: each question is cancelled, and both
// download addresses point at a closed port on this Mac. Screenshots in Overseer Dark and Light.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay } = require('./harness');

const SPEECH = 487_614_201;
const DETECTOR = 885_098;

(async () => {
  const s = new Session('voice-download');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const nowhere = 'http://127.0.0.1:9/nothing';
  try {
    const repo = makeRepo(path.join(s.root, 'voice-repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': 'Overseer Dark', 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.launch(repo, {
      OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_VOICE_MODEL_URL: nowhere, OVERSEER_VOICE_DETECTOR_URL: nowhere,
    });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const models = path.join(s.home, 'voice', 'models');
    const shown = `[...document.querySelectorAll('.monaco-dialog-box')].find(d => d.getClientRects().length)`;
    const dialog = `(() => { const d = ${shown}; return d ? { text: d.innerText.trim(), buttons: [...d.querySelectorAll('.monaco-button')].map(b => b.textContent.trim()) } : null; })()`;
    const cancel = `(() => { const d = ${shown}; const b = [...(d ? d.querySelectorAll('.monaco-button') : [])].find(b => b.textContent.trim() === 'Cancel'); if (b) b.click(); return !!b; })()`;

    // Asks in both themes; each question is cancelled. Returns what each one said.
    const ask = async label => {
      const seen = [];
      for (const [theme, tag] of [['Overseer Dark', 'dark'], ['Overseer Light', 'light']]) {
        s.settings({ 'workbench.colorTheme': theme, 'overseer.followNewRuns': false });
        await cdp.waitFor(`document.body.classList.contains(${JSON.stringify(tag === 'light' ? 'vs' : 'vs-dark')})`, 10000).catch(() => {});
        await delay(1500);
        await cdp.command('Overseer: Voice Mode: Turn On or Off');
        const d = await cdp.waitFor(dialog, 20000, 'the download question');
        await s.screenshot(`${label}-${tag}`);
        check(`the ${label} question has a Cancel button (${tag})`, await cdp.evalWorkbench(cancel), d.buttons);
        await cdp.waitFor(`!${shown}`, 10000, 'the question closed');
        seen.push(d);
      }
      return seen;
    };
    const nothingStarted = () => {
      const v = s.ctl('voice.get');
      return { enabled: v.enabled, download: v.model.download, files: fs.existsSync(models) ? fs.readdirSync(models).sort() : [] };
    };

    // A new Mac: nothing downloaded.
    const v0 = s.ctl('voice.get');
    check('Voice Mode is off, available, and not simulated', v0.enabled === false && v0.available === true && v0.simulated === false, { enabled: v0.enabled, available: v0.available, simulated: v0.simulated });
    check('voice.get lists the speech model and the speech detector, neither downloaded, and the bytes to fetch',
      v0.model.downloaded === false && v0.model.bytes === SPEECH + DETECTOR && JSON.stringify(v0.model.files.map(f => [f.kind, f.bytes, f.downloaded])) === JSON.stringify([['speech', SPEECH, false], ['detector', DETECTOR, false]]), v0.model);
    const both = await ask('download-both');
    const bothText = 'Voice Mode turns speech into words on this Mac with a speech model (small.en) and tells your voice from other sounds with a speech detector: 466 MiB, downloaded once and kept here. Nothing you say leaves the Mac as sound.';
    check('nothing downloaded: the question names the speech model and the speech detector, and 466 MiB', both.every(d => d.text.includes(bothText) && d.buttons.includes('Download 466 MiB')), both);
    const after0 = nothingStarted();
    check('cancelled: Voice Mode stays off and nothing is downloaded', after0.enabled === false && !after0.download && after0.files.length === 0, after0);

    // The speech model already there (a stand-in file): the speech detector alone.
    fs.mkdirSync(models, { recursive: true });
    fs.writeFileSync(path.join(models, 'ggml-small.en.bin'), 'a stand-in for a downloaded speech model\n');
    const v1 = s.ctl('voice.get');
    check('with the speech model there, only the speech detector is left to fetch',
      v1.model.downloaded === false && v1.model.bytes === DETECTOR && JSON.stringify(v1.model.files.map(f => [f.kind, f.downloaded])) === JSON.stringify([['speech', true], ['detector', false]]), v1.model);
    const detector = await ask('download-detector');
    const detectorText = 'Voice Mode tells your voice from other sounds with a speech detector (0.8 MiB), downloaded once and kept here. Nothing you say leaves the Mac as sound.';
    check('the speech model there: the question names the speech detector alone, and 0.8 MiB', detector.every(d => d.text.includes(detectorText) && d.buttons.includes('Download 0.8 MiB')), detector);
    const after1 = nothingStarted();
    check('cancelled: Voice Mode stays off and nothing is downloaded', after1.enabled === false && !after1.download && JSON.stringify(after1.files) === JSON.stringify(['ggml-small.en.bin']), after1);
    fs.rmSync(path.join(models, 'ggml-small.en.bin'));
  } catch (e) {
    s.note('ERROR ' + (e.stack || e.message));
    result.checks.push({ name: 'scenario ran', ok: false, detail: e.message });
    try { await s.screenshot('error'); } catch {}
  } finally {
    try { s.ctl('daemon.stop_all'); } catch {}
    await s.quit();
    s.stopDaemon();
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.checks.filter(c => !c.ok);
    console.log(failed.length ? `${failed.length} check(s) failed` : `all ${result.checks.length} checks passed`);
    console.log(failed.length ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed.length ? 1 : 0);
  }
})();
