// AC-327, the Voice pack section, in the hidden isolated standalone app with generated test packs only
// (no owner audio, no paid turn). Voice packs are not mods: the section is a window of its own beside
// Audio Mode, a single choice between the two built-in voices (the Overseer pack and System voice)
// and local pack folders, each of which
// describes itself. System voice is a built-in pack that speaks: on a fresh
// install it is listed below Overseer with its twelve lines, and chosen it says them in its words.
// It checks: Overseer is the default; a pack added from a folder is a second choice
// with its own name, description and voice; choosing it makes it Audio Mode's source while Audio Mode
// stays off; a partial pack added with the window's Add button says which alerts it covers and that
// the rest play the Overseer tone; a chosen pack whose files changed on disk shows and plays its new lines
// at once, with no warning and nothing to review; nothing
// about voice packs is in the Mods list; no folder path is on the page. Screenshots in Overseer Dark and
// Light. GALLERY_OUT copies each screenshot there as <view>-<theme>.png.
const fs = require('fs'), path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');
const THEMES = [['Overseer Dark', 'dark', `document.querySelector('.monaco-workbench').classList.contains('vs-dark')`],
  ['Overseer Light', 'light', `document.querySelector('.monaco-workbench').classList.contains('vs') && !document.querySelector('.monaco-workbench').classList.contains('vs-dark')`]];
const KEYS = ['agent_started', 'agent_complete', 'agent_permission_required', 'agent_reply_required', 'agent_sign_in_required', 'agent_cannot_continue',
  'agent_failed', 'agent_stopped_unexpectedly', 'agents_need_attention', 'swarm_initiated', 'swarm_complete', 'swarm_needs_attention'];

/** A short 8 kHz mono 8-bit WAV: synthetic, generated here, never a recording. */
function wav(seconds, marker) {
  const data = Math.floor(8000 * seconds), b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(data, 40);
  for (let i = 0; i < data; i++) b[44 + i] = marker.charCodeAt(i % marker.length);
  return b;
}
/** A test pack folder: only an audio-pack.json that describes the pack, and a generated clip for each
 * key it maps (all twelve unless `keys` says fewer: a partial pack). */
function writePack(dir, id, label, description, voice, keys = KEYS) {
  fs.mkdirSync(path.join(dir, 'audio'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'audio-pack.json'), JSON.stringify({ schema: 1, id, label, description, voice, lines: Object.fromEntries(keys.map(k => [k, `audio/${k}.wav`])) }, null, 2));
  for (const k of keys) fs.writeFileSync(path.join(dir, 'audio', k + '.wav'), wav(0.25, `SYNTHETIC-${id}-${k}`));
}

(async () => {
  const s = new Session('standalone-voice-pack'), result = { checks: [], shots: [] };
  if (!process.env.OVERSEER_STANDALONE_TEST_BUILD) {
    result.skipped = 'standalone app only'; s.note('SKIP standalone app only'); s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    console.log('SCENARIO PASSED (skipped outside the standalone app)', s.root); process.exit(0);
  }
  const out = process.env.GALLERY_OUT; if (out) fs.mkdirSync(out, { recursive: true });
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  let cdp, theme = THEMES[0];
  const shot = async view => {
    const name = `${view}-${theme[1]}`;
    try {
      const file = await s.inToolWindow(/Voice Pack/, () => s.screenshot(name), 8000);
      if (out) fs.copyFileSync(file, path.join(out, name + '.png'));
      result.shots.push({ view, theme: theme[0], file: name + '.png' });
    } catch (error) { s.note('MISSING ' + name, error.message); result.shots.push({ view, theme: theme[0], missing: error.message.slice(0, 200) }); }
  };
  try {
    const a = fs.realpathSync(fs.mkdtempSync(path.join(s.root, 'test-pack-a-')));
    const b = fs.realpathSync(fs.mkdtempSync(path.join(s.root, 'test-pack-b-')));
    writePack(a, 'test-pack-a', 'Test pack A', 'A generated test pack: twelve short synthetic tones.', 'Test voice A');
    writePack(b, 'test-pack-b', 'Test pack B', 'A second generated test pack, changed after it is added.', 'Test voice B');
    const log = path.join(s.root, 'audio.log');
    const repo = makeRepo(path.join(s.root, 'repo'), { dirty: false });
    s.settings({ 'workbench.colorTheme': THEMES[0][0], 'overseer.followNewRuns': false });
    s.install(latestVsix());
    s.enableHostProbe();
    s.launch(repo, { OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode',
      OVERSEER_TEST_AUDIO_LOG: log, OVERSEER_TEST_FLAGSHIP_DEFAULTS: 'off', OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off' });
    cdp = await s.connect();
    if (!s.quiet) throw Error('this scenario needs the hidden isolated launcher');
    await (await s.editorView(`document.body.dataset.gridOnly === ''`, 60000)).waitFor('window.__overseer.state().loaded === true', 30000);
    const command = async (name, args) => { await s.hostProbe.begin(name, args === undefined ? [] : [args]); await delay(300); };
    const setTheme = async t => { theme = t; const f = path.join(s.profile, 'User/settings.json'); if (!fs.existsSync(f)) { s.note('settings.json was missing; writing it again'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}'); } await s.colorTheme(cdp, t[0], t[2]); await delay(1500); };
    const bothThemes = async view => { for (const t of THEMES) { await setTheme(t); await shot(view); } await setTheme(THEMES[0]); };
    const choices = `[...document.querySelectorAll('.vp-choice')].map(c => ({ id: c.dataset.pack, checked: c.querySelector('.vp-radio').getAttribute('aria-checked'), disabled: c.querySelector('.vp-radio').disabled, text: c.innerText }))`;

    // A fresh install: Overseer chosen, System voice listed below it with its twelve lines.
    await command('overseer.voicePack');
    let page = await cdp.webview(`document.body.dataset.tool === 'voice-pack' && document.querySelectorAll('.vp-choice').length === 2`, 30000);
    const freshList = await page.eval(choices);
    check('a fresh install lists Overseer (chosen, the default) and System voice below it', freshList.length === 2 && freshList[0].id === 'builtin' && freshList[0].checked === 'true' && /Default/.test(freshList[0].text)
      && freshList[1].id === 'system' && freshList[1].checked === 'false' && /System voice/.test(freshList[1].text) && /Built in/.test(freshList[1].text), freshList);
    await bothThemes('voice-pack-fresh');
    // System voice chosen: it previews its twelve lines and says them in its own words (no file).
    await page.eval(`document.querySelector('[data-pack="system"] .vp-radio').click()`);
    const sys = await page.waitFor(`(() => { const c = document.querySelector('[data-pack="system"]'); if (c?.querySelector('.vp-radio').getAttribute('aria-checked') !== 'true') return null; const d = c.querySelector('details.vp-lines'); if (d) d.open = true;
      return { lines: [...c.querySelectorAll('.vp-line')].map(l => l.querySelector('.vp-line-text').textContent), macVoice: [...c.querySelectorAll('button')].some(b => /Choose the Mac voice/.test(b.textContent)) }; })()`, 15000).catch(() => null);
    check('choosing System voice makes it the voice, with its twelve lines and a Mac voice choice, and Audio Mode stays off', !!sys && sys.lines.length === 12 && sys.lines[0] === 'Agent started.' && sys.macVoice
      && s.ctl('audio.voice_pack.list').selected === 'system' && s.ctl('audio.get').track === 'system' && s.ctl('audio.get').enabled === false, sys);
    await page.eval(`document.querySelector('[data-pack="system"] .vp-line[data-key="agent_complete"] button').click()`);
    const said = `speech:system:${require('crypto').createHash('sha256').update('Agent complete.').digest('hex').slice(0, 12)}:agent_complete`;
    const heard = await until(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), t => t.split('\n').includes(said), 15000, 200);
    check('Play says that line with the Mac speech engine', (heard || '').split('\n').includes(said), (heard || '').split('\n').slice(-3));
    await page.eval(`window.scrollTo(0, 0)`);
    await bothThemes('voice-pack-system-chosen');
    s.ctl('audio.voice_pack.select', { id: 'builtin' });

    // Two test packs added from their folders; neither is chosen.
    for (const dir of [a, b]) s.ctl('audio.voice_pack.add', { path: dir, confirm: true });
    const listed = s.ctl('audio.voice_pack.list');
    const local = listed.packs.filter(p => !p.builtin);
    check('the daemon adds both test packs from their folders, the Overseer pack still the choice', listed.selected === 'builtin' && local.length === 2 && local.every(p => p.available && !p.selected), listed);

    await command('overseer.voicePack');
    page = await cdp.webview(`document.body.dataset.tool === 'voice-pack' && document.querySelectorAll('.vp-choice').length === 4`, 30000);
    const first = await page.eval(choices);
    check('one radio group: Overseer (default, checked), System voice, and the two packs, each named and described by its own manifest',
      first.length === 4 && first[0].id === 'builtin' && first[1].id === 'system' && /System voice/.test(first[1].text) && first[0].checked === 'true' && /Overseer/.test(first[0].text) && /Default/.test(first[0].text)
      && first.filter(c => c.checked === 'true').length === 1 && /Test pack A/.test(first[2].text) && /A generated test pack/.test(first[2].text) && /Test voice A/.test(first[2].text), first);
    await bothThemes('voice-pack-default');

    await page.eval(`document.querySelector('[data-pack="test-pack-a"] .vp-radio').click()`);
    const picked = await page.waitFor(`(() => { const c = ${choices}; return c.find(x => x.id === 'test-pack-a')?.checked === 'true' ? c : null; })()`, 15000).catch(() => null);
    const source = s.ctl('audio.pack.state');
    check('choosing a pack makes it the one choice and Audio Mode\'s source, and Audio Mode stays off', Array.isArray(picked) && picked.filter(c => c.checked === 'true').length === 1
      && source.source === 'mod' && source.label === 'Test pack A' && source.valid === true && s.ctl('audio.get').enabled === false, { picked, source });
    const lines = await page.eval(`[...document.querySelectorAll('[data-pack="test-pack-a"] .vp-line')].map(l => ({ key: l.dataset.key, text: l.querySelector('.vp-line-text').textContent, play: !l.querySelector('button').disabled }))`);
    check('the chosen pack lists its twelve lines, each with Play', lines.length === 12 && lines[0].text === 'Agent started.' && lines[11].text === 'Swarm needs attention.' && lines.every(l => l.play), lines);
    await page.eval(`document.querySelector('[data-pack="test-pack-a"] .vp-line[data-key="agent_complete"] button').click()`);
    const played = await until(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), t => /^voice:test-pack-a:[0-9a-f]{12}:agent_complete$/m.test(t), 15000, 200);
    check('Play previews that line on the Mac, with Audio Mode off', /voice:test-pack-a:[0-9a-f]{12}:agent_complete/.test(played || '') && s.ctl('audio.get').enabled === false, played);
    const pageText = await page.eval(`document.body.innerText`);
    check('no folder path on the page', !pageText.includes(a) && !pageText.includes(s.root), pageText.includes(a) ? 'path shown' : 'none');
    await page.eval(`window.scrollTo(0, 0)`);
    await bothThemes('voice-pack-local');

    // A partial pack, added through the window's own Add button: the folder
    // dialog is answered in the main process, so nothing native shows. It says which alerts are its
    // own; every other line says "Overseer tone" and previews that tone.
    const c = fs.realpathSync(fs.mkdtempSync(path.join(s.root, 'test-pack-c-')));
    const covered = ['agent_started', 'agent_complete', 'agent_failed'];
    writePack(c, 'test-pack-c', 'Test pack C', 'A generated partial test pack: three of the twelve alerts.', 'Test voice C', covered);
    await s.quiet.main(`(() => { const { dialog } = require('electron'); const original = dialog.showOpenDialog; dialog.showOpenDialog = async () => { dialog.showOpenDialog = original; return { canceled: false, filePaths: [${JSON.stringify(c)}] }; }; return true; })()`);
    await page.eval(`[...document.querySelectorAll('button')].find(b => /Add a pack folder/.test(b.textContent)).click()`);
    const partial = await page.waitFor(`(() => { const p = document.querySelector('[data-pack="test-pack-c"]'); if (!p) return null; p.querySelector('details.vp-lines').open = true;
      return { text: p.innerText, lines: [...p.querySelectorAll('.vp-line')].map(l => ({ key: l.dataset.key, covered: l.dataset.covered, tone: /Overseer tone/.test(l.innerText), play: !l.querySelector('button').disabled })) }; })()`, 20000).catch(() => null);
    check('a partial pack added through the window shows which alerts it covers, and the rest say Overseer tone', !!partial && /3 of 12 alerts/.test(partial.text) && partial.lines.length === 12
      && partial.lines.every(l => l.play && (l.covered === 'true') === covered.includes(l.key) && l.tone === !covered.includes(l.key)) && s.ctl('audio.voice_pack.list').packs.some(p => p.id === 'test-pack-c' && p.available), partial);
    await page.eval(`document.querySelector('[data-pack="test-pack-c"] .vp-line[data-key="agent_reply_required"] button').click()`);
    const toned = await until(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), t => /^tone:test-pack-c:agent_reply_required$/m.test(t), 15000, 200);
    check('a line the partial pack leaves out previews the Overseer tone', /tone:test-pack-c:agent_reply_required/.test(toned || ''), (toned || '').split('\n').slice(-3));
    await page.eval(`(() => { const p = document.querySelector('[data-pack="test-pack-c"]'); p.querySelector('details.vp-lines').open = true; p.scrollIntoView({ block: 'start' }); })()`);
    await bothThemes('voice-pack-partial');

    // A chosen pack whose files change on disk: Overseer reads the folder as
    // it is now, so the page shows its new lines and description at once and Play plays the new
    // clip. No "Unavailable", no red reason, nothing to review.
    s.ctl('audio.voice_pack.select', { id: 'test-pack-b' });
    const recut = KEYS.filter(k => k !== 'agent_failed' && k !== 'swarm_needs_attention');
    writePack(b, 'test-pack-b', 'Test pack B', 'Test pack B, recut on disk after it was added: ten alerts now.', 'Test voice B', recut);
    fs.rmSync(path.join(b, 'audio', 'agent_failed.wav')); fs.rmSync(path.join(b, 'audio', 'swarm_needs_attention.wav'));
    fs.writeFileSync(path.join(b, 'audio', 'agent_complete.wav'), wav(0.5, 'CHANGED-test-pack-b'));
    await command('overseer.voicePack');
    const changed = await page.waitFor(`(() => { const c = document.querySelector('[data-pack="test-pack-b"]'); if (!c || !/recut on disk/.test(c.innerText)) return null; c.querySelector('details.vp-lines').open = true;
      return { checked: c.querySelector('.vp-radio').getAttribute('aria-checked'), text: c.innerText, red: !!c.querySelector('.vp-error, .vp-unavailable, .vp-unreadable'),
        buttons: [...c.querySelectorAll('button')].map(x => x.textContent), lines: [...c.querySelectorAll('.vp-line')].map(l => ({ key: l.dataset.key, covered: l.dataset.covered, play: !l.querySelector('button').disabled })) }; })()`, 15000).catch(() => null);
    const row = s.ctl('audio.voice_pack.list').packs.find(p => p.id === 'test-pack-b');
    check('a chosen pack whose files changed shows its new lines at once: still chosen and playable, with no warning and nothing to review', !!changed && changed.checked === 'true' && !changed.red
      && !/Unavailable|Review the change|changed since/.test(changed.text) && !changed.buttons.some(t => /Review/.test(t)) && /10 of 12 alerts/.test(changed.text)
      && changed.lines.length === 12 && changed.lines.every(l => l.play && (l.covered === 'true') === recut.includes(l.key))
      && row?.available === true && !('changed' in row) && !('fingerprint' in row) && s.ctl('audio.pack.state').valid === true, { changed, row });
    await page.eval(`document.querySelector('[data-pack="test-pack-b"] .vp-line[data-key="agent_complete"] button').click()`);
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(b, 'audio', 'agent_complete.wav'))).digest('hex').slice(0, 12);
    const fresh = await until(() => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), t => t.includes(`voice:test-pack-b:${sha}:agent_complete`), 15000, 200);
    check('Play plays the changed clip as it is now on disk', (fresh || '').includes(`voice:test-pack-b:${sha}:agent_complete`), (fresh || '').split('\n').slice(-3));
    await page.eval(`document.querySelector('[data-pack="test-pack-b"]').scrollIntoView({ block: 'start' })`);
    await bothThemes('voice-pack-changed');

    // Voice packs are not mods: nothing of them in the Mods list.
    const mods = s.ctl('mods.list');
    check('the Mods list carries no voice pack', !('voice_packs' in mods) && !JSON.stringify(mods).includes('test-pack-'), Object.keys(mods));
    await s.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && /^Voice Pack/.test(w.getTitle())).forEach(w => w.close())`);
  } catch (error) { result.error = error.message; s.note('ERROR ' + error.stack); try { await s.screenshot('error'); } catch {} }
  finally {
    if (out) fs.writeFileSync(path.join(out, 'voice-pack.json'), JSON.stringify(result, null, 2));
    s.writeLog(); fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    await s.quit().catch(() => {}); try { await s.stopDaemonAndWait(); } catch { s.stopDaemon(); }
    const failed = result.checks.filter(c => !c.ok).length;
    console.log(result.error || failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', JSON.stringify({ checks: result.checks.length, failed, shots: result.shots.length }), s.root);
    process.exit(result.error || failed ? 1 : 0);
  }
})();
