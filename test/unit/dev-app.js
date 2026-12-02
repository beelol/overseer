// `just dev` (scripts/dev-app, scripts/dev-app-instance.js), README "How Overseer runs": run in any
// checkout with no flags, it starts that checkout's dev daemon and its own copy of Overseer Dev
// ("Overseer Dev ! NAME": own bundle id, URL scheme, profile, the checkout's extension/) as a pair.
// Several checkouts' pairs run side by side; running again in one checkout restarts its daemon and
// brings its window forward; quitting an app stops only its own daemon. A fake app bundle and a fake
// scripts/dev under a temporary dev root: no daemon, no window. Run: node test/unit/dev-app.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { standaloneDevPin, devAppLabel, devAppWindowTitle } = require('../../extension/src/standalone');
const { nameFor, prepareExtension } = require('../../scripts/dev-app-instance');

const SCRIPT = path.resolve(__dirname, '../../scripts/dev-app');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-dev-app-')));
const root = path.join(tmp, 'dev-root'), base = path.join(tmp, 'Fake Dev.app'), calls = path.join(tmp, 'dev-calls.log');
const appLog = path.join(tmp, 'app.log'), pidDir = path.join(tmp, 'pids');
let failures = 0;
const check = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { failures++; console.log('FAIL', name, '-', e.stack || e.message); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(fn, ms = 10000) { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(100); } return fn(); }
const git = (cwd, ...args) => cp.execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

// A fake scripts/dev: records its calls; up marks the instance running, down stops it.
const fakeDev = path.join(tmp, 'fake-dev.js');
fs.writeFileSync(fakeDev, `
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), name = args[args.indexOf('--name') + 1], dir = path.join(${JSON.stringify(root)}, name);
fs.appendFileSync(${JSON.stringify(calls)}, args.join(' ') + '\\n');
fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
const flag = path.join(dir, 'running');
if (args[0] === 'up') fs.writeFileSync(flag, '');
if (args[0] === 'down') fs.rmSync(flag, { force: true });
if (args[0] === 'status') console.log(JSON.stringify({ instance: 'dev-' + name, socket: path.join(dir, 'overseerd.sock'), home: path.join(dir, 'home'), bin: path.join(dir, 'bin'), commit: 'abc1234', dirty: false, running: fs.existsSync(flag) }));
`);
// A fake app: its launcher is replaced in each copy; the binary beside it records what it was given
// and, like Code OSS, hands a second launch with the same profile (the same arguments) over to the first.
fs.mkdirSync(path.join(base, 'Contents/MacOS'), { recursive: true }); fs.mkdirSync(pidDir);
fs.writeFileSync(path.join(base, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Fake Dev</string><key>CFBundleName</key><string>Overseer Dev</string><key>CFBundleIdentifier</key><string>com.beelol.overseer.dev</string></dict></plist>\n`);
fs.writeFileSync(path.join(base, 'Contents/MacOS/Fake Dev'), '#!/bin/sh\necho base launcher >> ' + JSON.stringify(appLog) + '\nwhile :; do sleep 0.2; done\n', { mode: 0o755 });
fs.writeFileSync(path.join(base, 'Contents/MacOS/Fake Dev.bin'), `#!/bin/sh
key=$(echo "$*" | cksum | cut -d' ' -f1)
echo "$$ pin=$OVERSEER_DEV_APP_INSTANCE@$OVERSEER_DEV_APP_SOCKET args=$*" >> ${JSON.stringify(appLog)}
if [ -f ${JSON.stringify(pidDir)}/$key ] && kill -0 "$(cat ${JSON.stringify(pidDir)}/$key)" 2>/dev/null; then echo "forwarded $OVERSEER_DEV_APP_INSTANCE" >> ${JSON.stringify(appLog)}; exit 0; fi
echo $$ > ${JSON.stringify(pidDir)}/$key
while :; do sleep 0.2; done
`, { mode: 0o755 });

// A main checkout with the live worktree and two feature worktrees.
const main = path.join(tmp, 'overseer');
fs.mkdirSync(main); git(main, 'init', '-q', '-b', 'main');
fs.writeFileSync(path.join(main, 'README.md'), 'x\n'); git(main, 'add', '.');
git(main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base');
const wt = name => { const dir = path.join(main, '.claude/worktrees', name); git(main, 'worktree', 'add', '-q', '--detach', dir); return fs.realpathSync(dir); };
const live = wt('live'), groups = wt('account-groups'), other = wt('Other_Fix');

const env = { ...process.env, OVERSEER_DEV_ROOT: root, OVERSEER_DEV_APP_DEV_SCRIPT: fakeDev, OVERSEER_SOCKET: '/should/not/reach/the/app' };
// `just dev` runs `node scripts/dev-app` in the checkout; only the app stand-in is a flag here.
const run = cwd => cp.spawnSync(process.execPath, [SCRIPT, '--app', base], { cwd, env, encoding: 'utf8' });
const lines = file => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } };
const state = name => JSON.parse(fs.readFileSync(path.join(root, name, 'dev-app.json'), 'utf8'));
const copy = name => path.join(root, name, 'app', `Overseer Dev ! ${name}.app`);
const plist = (app, key) => cp.execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
const started = [];

(async () => {
  await check('only the live source of a standalone app honours the dev pin; a pair is labelled "Overseer Dev ! NAME"', () => {
    const env = { OVERSEER_DEV_APP_SOCKET: '/x/overseerd.sock', OVERSEER_DEV_APP_INSTANCE: 'dev-live', OVERSEER_DEV_APP_DAEMON: '/x/bin/overseerd' };
    assert.deepStrictEqual(standaloneDevPin({ standalone: true, development: true, env }), { socket: '/x/overseerd.sock', instance: 'dev-live', daemon: '/x/bin/overseerd' });
    assert.strictEqual(standaloneDevPin({ standalone: true, development: false, env }), null, 'a packaged (production-mode) extension ignores it');
    assert.strictEqual(standaloneDevPin({ standalone: false, development: true, env }), null);
    assert.strictEqual(standaloneDevPin({ standalone: true, development: true, env: { ...env, OVERSEER_DEV_APP_INSTANCE: 'production' } }), null, 'only a dev-NAME instance');
    assert.strictEqual(standaloneDevPin({ standalone: true, development: true, env: { ...env, OVERSEER_DEV_APP_SOCKET: 'relative.sock' } }), null);
    assert.strictEqual(standaloneDevPin({ standalone: true, development: true, env: {} }), null);
    assert.strictEqual(devAppLabel('dev-account-groups'), 'Overseer Dev ! account-groups');
    assert.ok(devAppWindowTitle('dev-live').endsWith('${separator}Overseer Dev ! live'));
  });

  await check('each checkout gets its own dev daemon name: live, main, or the worktree name', () => {
    assert.strictEqual(nameFor(live, main), 'live', 'dev-live keeps its data');
    assert.strictEqual(nameFor(main, main), 'main');
    assert.strictEqual(nameFor(groups, main), 'account-groups');
    assert.strictEqual(nameFor(other, main), 'other-fix');
    assert.strictEqual(nameFor('/x/.codex/worktrees/queue-pause/overseer', main), 'queue-pause', 'a folder named overseer goes by its parent');
    assert.strictEqual(nameFor('/x/elsewhere/live', main), 'live-wt', 'never the live worktree\'s data');
    assert.ok(/^[a-z0-9][a-z0-9-]{0,31}$/.test(nameFor('/x/' + 'Very Long Name '.repeat(5), main)));
  });

  await check('just dev in a worktree starts its daemon and opens its own copy of the app on its extension and profile', async () => {
    const r = run(groups);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(lines(calls), [`up --name account-groups --repo ${groups} --restart --vault --notifier`, 'status --name account-groups --json']);
    const app = copy('account-groups');
    assert.strictEqual(plist(app, 'CFBundleDisplayName'), 'Overseer Dev ! account-groups', 'the Dock name');
    assert.strictEqual(plist(app, 'CFBundleName'), 'Overseer Dev', 'Electron finds its helpers by it');
    assert.strictEqual(plist(app, 'CFBundleIdentifier'), 'com.beelol.overseer.dev.account-groups');
    assert.strictEqual(plist(app, 'CFBundleURLTypes.0.CFBundleURLSchemes.0'), 'overseer-dev-app-account-groups', 'its links open it, not another checkout\'s');
    const st = await until(() => { try { return state('account-groups'); } catch { return null; } });
    started.push(st.pid, st.watcher);
    const seen = await until(() => lines(appLog).find(l => l.startsWith(`${st.pid} `)));
    const sock = path.join(root, 'account-groups/overseerd.sock'), home = path.join(root, 'account-groups/app');
    assert.ok(seen.includes(`pin=dev-account-groups@${sock}`), seen);
    assert.ok(seen.includes(`--extensionDevelopmentPath=${groups}/extension`), seen);
    assert.ok(seen.includes(`--user-data-dir=${home}/profile`) && seen.includes(`--extensions-dir=${home}/extensions`), 'its own profile inside the dev daemon folder: ' + seen);
    assert.ok(fs.existsSync(path.join(home, 'profile/User/settings.json')), 'the profile starts with the app\'s defaults');
    assert.ok(alive(st.pid) && alive(st.watcher));
    assert.match(r.stdout, /Overseer Dev ! account-groups on .*opened with dev-account-groups/);
  });

  await check('another checkout opens its own pair beside the first', async () => {
    fs.writeFileSync(calls, '');
    const r = run(other);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(lines(calls), [`up --name other-fix --repo ${other} --restart --vault --notifier`, 'status --name other-fix --json']);
    const st = await until(() => { try { return state('other-fix'); } catch { return null; } });
    started.push(st.pid, st.watcher);
    await until(() => lines(appLog).some(l => l.startsWith(`${st.pid} `)));
    assert.ok(alive(st.pid) && alive(state('account-groups').pid), 'both apps are open');
  });

  await check('just dev again in the same checkout restarts its daemon and brings its window forward', async () => {
    fs.writeFileSync(calls, '');
    const before = state('account-groups');
    const r = run(groups);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(lines(calls), [`up --name account-groups --repo ${groups} --restart --vault --notifier`, 'status --name account-groups --json']);
    assert.strictEqual(lines(appLog).filter(l => l === 'forwarded dev-account-groups').length, 1, 'the second launch handed over and exited');
    assert.deepStrictEqual(state('account-groups'), before, 'the same app and watcher');
    assert.match(r.stdout, /already open, brought forward/);
  });

  await check('quitting one app stops only its own dev daemon', async () => {
    fs.writeFileSync(calls, '');
    const st = state('account-groups');
    process.kill(st.pid, 'SIGTERM');
    assert.ok(await until(() => !fs.existsSync(path.join(root, 'account-groups/running')) && !alive(st.watcher), 15000), 'down ran and the watcher ended');
    assert.deepStrictEqual(lines(calls), ['down --name account-groups']);
    assert.ok(fs.existsSync(path.join(root, 'other-fix/running')) && alive(state('other-fix').pid), 'the other pair is untouched');
  });

  await check('live keeps the owner\'s Overseer Dev profile, so an Overseer Dev opened from the Dock is refused first', async () => {
    fs.writeFileSync(calls, '');
    const outside = cp.spawn(path.join(base, 'Contents/MacOS/Fake Dev'), [], { stdio: 'ignore' });
    started.push(outside.pid);
    await until(() => lines(appLog).includes('base launcher'));
    const r = run(live);
    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /open outside just dev/);
    assert.deepStrictEqual(lines(calls), [], 'no dev daemon started');
    process.kill(outside.pid, 'SIGKILL');
    await until(() => !alive(outside.pid));
    const ok = run(live);
    assert.strictEqual(ok.status, 0, ok.stderr);
    const st = await until(() => { try { return state('live'); } catch { return null; } });
    started.push(st.pid, st.watcher);
    const seen = await until(() => lines(appLog).find(l => l.startsWith(`${st.pid} `)));
    assert.ok(seen.includes(`--extensionDevelopmentPath=${live}/extension`) && !seen.includes('--user-data-dir'), seen);
    assert.strictEqual(plist(copy('live'), 'CFBundleDisplayName'), 'Overseer Dev ! live');
  });

  await check('the checkout\'s extension is made ready: its review bundle is built when missing or stale, once', () => {
    const repo = path.join(tmp, 'prep'), bd = path.join(repo, 'extension/branch-diff');
    for (const d of ['scripts', 'review', 'tooling/review/node_modules']) fs.mkdirSync(path.join(bd, d), { recursive: true });
    fs.writeFileSync(path.join(bd, 'review/browser.js'), '');
    fs.writeFileSync(path.join(bd, 'scripts/build-review.js'), `const fs=require('fs'),p=require('path');fs.mkdirSync(p.join(__dirname,'../dist'),{recursive:true});fs.writeFileSync(p.join(__dirname,'../dist/review.js'),'');fs.appendFileSync(p.join(__dirname,'../built.log'),'x');`);
    const quiet = { log: () => {} };
    assert.strictEqual(prepareExtension(repo, quiet), true);
    assert.strictEqual(prepareExtension(repo, quiet), false, 'fresh: nothing to do');
    assert.strictEqual(prepareExtension(repo, { ...quiet, noBuild: true }), false);
    assert.strictEqual(fs.readFileSync(path.join(bd, 'built.log'), 'utf8'), 'x');
  });

  for (const pid of started) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  for (const name of fs.readdirSync(pidDir)) { try { process.kill(Number(fs.readFileSync(path.join(pidDir, name), 'utf8')), 'SIGKILL'); } catch {} }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failures ? `${failures} FAILED` : 'all passed');
  process.exit(failures ? 1 : 0);
})();
