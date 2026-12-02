// ON SCREEN (the menu opens on this Mac's screen for a moment, twice: run it with --only=menubar-review) —
// AC-254 in the Mac's menu bar (the review things), against a dev daemon with the Claude fixture (no paid turns). The dev item is the real
// Overseer Menu.app (scripts/dev up --menubar); its evidence modes open its real menu in-process and
// capture only its own windows (no screen recording). Checked: with two agents needing you, three
// finished and not reviewed and one reviewed, the menu has Needs you (unchanged) and then To review,
// the three newest first with their state, how long ago they ended and their repository; choosing one
// opens Overseer at that agent (its open-agent link, given to a logging stand-in for the app, so
// nothing opens); once one is reviewed it leaves the section. Light and dark menus.
// The dev root and repositories are temporary; the owner's daemon and data are never involved, and nothing is registered as a login item.
const fs = require('fs');
const net = require('net');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, delay, repoRoot } = require('./harness');

const DEV = path.join(repoRoot, 'scripts/dev');

function call(socket, method, params = {}) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket); let buf = '';
    c.setEncoding('utf8');
    c.on('connect', () => c.write(JSON.stringify({ id: 1, method, params }) + '\n'));
    c.on('data', d => { buf += d; const k = buf.indexOf('\n'); if (k < 0) return; c.destroy(); const m = JSON.parse(buf.slice(0, k)); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
    c.on('error', reject);
  });
}

(async () => {
  if (process.platform !== 'darwin') { console.log('SCENARIO PASSED (not macOS: no menu bar)'); process.exit(0); }
  const s = new Session('menubar-review');
  const root = path.join(s.root, 'dr');
  const env = { ...process.env, OVERSEER_DEV_ROOT: root };
  for (const k of Object.keys(env)) if (k.startsWith('OVERSEER_') && k !== 'OVERSEER_DEV_ROOT' && k !== 'OVERSEER_CODE') delete env[k];
  const dev = (...args) => {
    const r = cp.spawnSync(process.execPath, [DEV, ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    s.note(`$ scripts/dev ${args.join(' ')} → exit ${r.status}`, (r.stdout + r.stderr).trim().split('\n').slice(-6).join(' | '));
    if (r.status !== 0) throw new Error(`scripts/dev ${args.join(' ')} failed: ${r.stderr.slice(-2000)}`);
    return r.stdout;
  };
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  const inst = path.join(root, 'rv');
  const app = path.join(inst, 'bin/Overseer Menu.app');
  const bin = path.join(app, 'Contents/MacOS/overseer-menu');
  const config = path.join(inst, 'bin/menubar.json');
  // The item's config with a stand-in for the app: choosing an agent hands its link to this logger.
  const opened = path.join(s.root, 'opened.log');
  const standIn = path.join(s.root, 'open-app.sh');
  fs.writeFileSync(standIn, `#!/bin/sh\nprintf '%s\\n' "$@" >> '${opened}'\n`, { mode: 0o755 });
  const choosing = path.join(s.root, 'menubar-choose.json');
  const menu = (cfg, ...args) => {
    for (let attempt = 1; ; attempt++) {
      const r = cp.spawnSync(bin, ['--config', cfg, ...args], { env: { ...env, OVERSEER_MENU_DEBUG: '1' }, encoding: 'utf8', timeout: 30000 });
      s.note(`$ overseer-menu ${args.join(' ')} → exit ${r.status}`, (r.stdout + r.stderr).trim().slice(-600));
      // A menu that never opened (macOS sometimes holds a new binary's first menu) is tried once more.
      if (r.status === null && attempt === 1 && !/chose/.test(r.stderr || '')) continue;
      return { status: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
    }
  };
  let socket;
  const snap = () => call(socket, 'menubar.snapshot');
  const until = async (what, pred, ms = 60000) => {
    const t0 = Date.now(); let last;
    while (Date.now() - t0 < ms) { last = await snap().catch(e => ({ error: e.message })); if (pred(last)) return last; await delay(300); }
    throw new Error(`timed out: ${what}: ${JSON.stringify(last).slice(0, 800)}`);
  };

  try {
    const up = JSON.parse(dev('up', '--name', 'rv', '--json', '--menubar'));
    socket = up.socket;
    await delay(1500);
    // The captures below start the same app; one dev item at a time in the menu bar.
    for (const pid of cp.spawnSync('pgrep', ['-f', app], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)) try { process.kill(Number(pid)); } catch {}
    fs.writeFileSync(choosing, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')), code: standIn, code_args: [] }));

    fs.writeFileSync(path.join(inst, 'fixture-mode'), 'menubar');
    const repos = Object.fromEntries(['site', 'notes'].map(n => [n, makeRepo(path.join(s.root, n), { dirty: false })]));
    const start = (repo, title, prompt) => call(socket, 'task.create', { repo: repos[repo], harness: 'claude', profile_id: 'system-claude', prompt, title }).then(r => r.run.id);
    const ended = async id => { for (let i = 0; i < 200; i++) { const r = (await call(socket, 'state')).runs.find(x => x.id === id); if (r?.ended_ms) return r; await delay(100); } throw new Error('never ended: ' + id); };

    // One finished and reviewed, two that need you, three finished and not reviewed.
    const seen = await start('notes', 'Notes index', 'finish');
    await call(socket, 'review.seen', { marks: { [seen]: (await ended(seen)).ended_ms } });
    await start('site', 'Write the changelog', 'ask: npm test');
    await start('notes', 'Add the release notes', 'ask: cargo test -p overseerd');
    const done = [];
    for (const [repo, title] of [['site', 'Site header'], ['site', 'Site footer'], ['notes', 'Notes search']]) { const id = await start(repo, title, 'finish'); await ended(id); done.push(id); await delay(300); }
    const v = await until('two waiting and three to review', x => x.waiting?.length === 2 && x.review?.length === 3);
    check('Needs you is unchanged: the two requests, newest first',
      v.waiting.map(w => w.question).join() === 'Run cargo test -p overseerd?,Run npm test?', v.waiting);
    check('To review lists the three not reviewed, newest first, with their state, how long ago they ended and their repository; the reviewed one is not there',
      v.review.map(r => r.title).join() === 'Notes search,Site footer,Site header' && v.review.every(r => r.state === 'Done' && /^(now|\d+m)$/.test(r.ago)) && v.review.map(r => r.repo).join() === 'notes,site,site' && !v.review.some(r => r.title === 'Notes index'),
      v.review);
    for (const look of ['light', 'dark']) {
      const r = menu(config, '--capture', path.join(s.evidence, `needs-you-and-to-review-${look}`), '--appearance', look, '--when', '3 to review');
      if (r.status !== 0) throw new Error(`capture ${look} failed: ${r.err || r.out}`);
    }
    check('the menu shows Needs you, then To review (see needs-you-and-to-review-*.png)', ['light', 'dark'].every(l => fs.existsSync(path.join(s.evidence, `needs-you-and-to-review-${l}.png`))));

    // Choosing one opens Overseer at that agent (nothing opens: the link goes to the stand-in).
    const chose = menu(choosing, '--choose-item', 'Site footer');
    const link = (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8') : '').trim().split('\n').pop() || '';
    check('choosing an agent under To review opens Overseer at that agent (its open-agent link)',
      chose.status === 0 && link.endsWith(`://beelol.overseer/open-agent?run=${done[1]}`) && chose.out.includes(link), { chose, link });
    // Its review opened (here the daemon's mark, as the app sends when it opens): it leaves the section.
    await call(socket, 'review.seen', { marks: { [done[1]]: Date.now() } });
    const after = await until('two to review', x => x.review?.length === 2);
    check('once its review is opened it leaves To review; Needs you stays',
      after.review.map(r => r.title).join() === 'Notes search,Site header' && after.waiting.length === 2, { review: after.review, waiting: after.waiting.length });
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
  } finally {
    s.writeLog();
    try { await s.quit(); } catch {}
    try { dev('clean', '--all'); } catch (e) { s.note('clean failed: ' + e.message); }
    for (const pid of cp.spawnSync('pgrep', ['-f', app], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)) try { process.kill(Number(pid)); } catch {}
    const left = cp.spawnSync('pgrep', ['-f', root], { encoding: 'utf8' }).stdout.trim();
    if (left) { s.note('left running after clean', left); result.error = result.error || 'processes left running'; }
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
