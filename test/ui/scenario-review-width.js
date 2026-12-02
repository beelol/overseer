// Packaged-UI scenario for AC-76 (a review that stays clean at any width), fixtures only. A
// generic agent edits distant lines (one of them 260 characters long) and writes an 800-line
// file. At 900, 1280 and 1600 px in Overseer Dark and Overseer Light, in the review: the header
// and each file header stay on one line; no hunk Accept/Revert control covers any code; nothing
// overflows sideways; file rows carry codicons; the large diff starts collapsed with its count.
const fs = require('fs');
const path = require('path');
const { Session, makeRepo, latestVsix, delay, until } = require('./harness');

const WIDTHS = [900, 1280, 1600];
const THEMES = ['Overseer Dark', 'Overseer Light'];

(async () => {
  const s = new Session('review-width');
  const result = { checks: [], audits: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    const repo = makeRepo(path.join(s.root, 'width-repo'), { dirty: false });
    const settingsFile = path.join(s.profile, 'User/settings.json');
    s.settings({ 'workbench.colorTheme': THEMES[0], 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    s.launch(repo, { OVERSEER_CODEX_PATH: '/nonexistent/codex', OVERSEER_CLAUDE_PATH: '/nonexistent/claude', OVERSEER_OPENCODE_PATH: '/nonexistent/opencode' });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer/.test(e.textContent))`, 60000, 'status bar');
    const long = 'L20: ' + 'a very long edited line that keeps going '.repeat(6).trim();
    const script = `sed -i '' -e 's/^L20: original$/${long}/' -e 's/^L140: original$/L140: agent edit/' -e 's/^L260: original$/L260: agent edit/' a.txt; ` +
      `sed -i '' -e 's/^L5: original$/L5: agent edit/' b.txt; i=1; while [ $i -le 800 ]; do echo "generated line $i"; i=$((i+1)); done > big.txt; echo done`;
    const t = s.ctl('task.create', { repo, harness: 'generic', program: '/bin/sh', args: ['-c', script], prompt: '', title: 'Wide edits' });
    await until(() => s.ctl('state').runs.find(r => r.id === t.run.id).status === 'completed', Boolean, 60000, 300);
    await cdp.command('Overseer: Switch Agent…'); await cdp.waitQuickTitle('Switch to agent'); await cdp.type('Wide edits'); await delay(300); await cdp.key('Enter');
    const review = await cdp.webview(`!!document.getElementById('diffs') && document.body.dataset.runId === ${JSON.stringify(t.run.id)}`, 30000);
    await review.eval(`document.querySelector('#view-mode [data-view="diffs"]').click()`);
    // The hunk and file buttons show only with Diffs' Hide accepted on.
    await review.eval(`document.body.dataset.hideAccepted === '1' || document.getElementById('hide-accepted').click()`);
    await review.waitFor(`document.querySelectorAll('.hunk-actions').length >= 3`, 30000);
    const settle = () => review.eval(`document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))`);
    const theme = async name => { const cur = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); cur['workbench.colorTheme'] = name; fs.writeFileSync(settingsFile, JSON.stringify(cur, null, 2)); await review.waitFor(`document.body.dataset.vscodeThemeName === ${JSON.stringify(name)}`, 20000); await settle(); };
    const width = async w => { await cdp.call('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 0, mobile: false }, cdp.workbench); await until(() => cdp.evalWorkbench('innerWidth'), x => x === w, 20000); await settle(); };
    const audit = () => review.eval('(' + require('./review-width-contract').audit.toString() + ')()');
    for (const th of THEMES) {
      await theme(th);
      for (const w of WIDTHS) {
        await width(w);
        // Scroll through the diffs so every hunk renders once.
        await review.eval(`document.getElementById('diffs').scrollTop = 0`); await review.waitFor(`document.getElementById('diffs').scrollTop === 0`, 20000); await settle();
        // Measured once the review has settled at this width: while it is still laying out, a
        // reading can catch it mid-resize (for longer on a loaded machine: up to 20 s here). What
        // a transient reading showed is kept.
        let a = await audit();
        const transient = [];
        for (const end = Date.now() + 20000; a.overflow && Date.now() < end;) { transient.push({ wide: a.wide, parts: a.parts, sizes: a.sizes }); await delay(500); a = await audit(); }
        if (transient.length) s.note(`review at ${w} px in ${th}: overflow in ${transient.length} reading(s) before it settled`, { settled: !a.overflow, transient: transient.slice(0, 6) });
        (result.inputs ||= []).push({ theme: th, window: w, ...await require('./presentation-fixture').inputs(review) });
        result.audits.push({ theme: th, window: w, ...a, ...(transient.length ? { transient } : {}) });
        await s.screenshot(`review-${th.split(' ')[1].toLowerCase()}-${w}`);
      }
    }
    await cdp.call('Emulation.clearDeviceMetricsOverride', {}, cdp.workbench).catch(() => {});
    s.note('audits', result.audits.map(a => ({ theme: a.theme, window: a.window, review: a.width, toolbar: a.toolbar, overlaps: a.overlaps.length, overflow: a.overflow, hunks: a.hunks })));
    for (const value of require('./review-width-contract').evaluateAudits(result.audits)) check(value.name,value.ok,value.detail);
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
