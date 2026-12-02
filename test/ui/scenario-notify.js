// Packaged-UI scenario for AC-52 (no banners are shown: the daemon is pointed at a FAKE helper and
// a fake fallback). Checks that the real Overseer Notifier.app ships inside the installed VSIX
// (signed, bundle id, runs), that Overseer: Test Notification reports Overseer-native delivery,
// that a denied helper falls back and says so, and that the notification's click link
// (<scheme>://beelol.overseer/open-center) opens the Overseer view with no prompt. The real banner, the permission
// prompt and the Notifications settings entry are owner-confirmed separately.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { Session, makeRepo, latestVsix, delay } = require('./harness');

(async () => {
  const s = new Session('notify');
  const result = { checks: [] };
  const check = (name, ok, detail) => { result.checks.push({ name, ok: !!ok, detail }); s.note(`${ok ? 'PASS' : 'FAIL'} ${name}`, detail); };
  try {
    // Fake helper: logs its arguments; its exit code comes from a file the test controls.
    const fake = path.join(s.root, 'Fake Notifier.app');
    fs.mkdirSync(path.join(fake, 'Contents/MacOS'), { recursive: true });
    const log = path.join(s.root, 'notifier.log'), codeFile = path.join(s.root, 'notifier.code'), fallbackLog = path.join(s.root, 'fallback.log');
    fs.writeFileSync(codeFile, '0');
    fs.writeFileSync(path.join(fake, 'Contents/MacOS/notifier'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nexit $(cat '${codeFile}')\n`, { mode: 0o755 });
    // The standalone test host runs a dev daemon (its own instance), which posts only through Overseer
    // Dev's notifier (its bundle id) and never falls back to osascript (daemon/src/background.rs).
    const devDaemon = !!s.standalone;
    // A dev daemon's links name its own Overseer Dev pair: overseer-dev-app-NAME for instance dev-NAME
    // (daemon/src/client_preferences.rs dev_app_scheme_for). Elsewhere they name the app's own scheme.
    const instance = devDaemon ? require('../../standalone/shell').INSTANCE : '';
    const linkScheme = /^dev-[a-z0-9-]+$/.test(instance) ? `overseer-dev-app-${instance.slice(4)}` : s.uriScheme();
    if (devDaemon) fs.writeFileSync(path.join(fake, 'Contents/Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.beelol.overseer.notifier.dev</string></dict></plist>\n');
    const fallback = path.join(s.root, 'fallback.sh');
    fs.writeFileSync(fallback, `#!/bin/sh\nprintf '%s|%s\\n' "$1" "$2" >> '${fallbackLog}'\n`, { mode: 0o755 });
    const repo = makeRepo(path.join(s.root, 'notify-demo'), { dirty: false });
    s.settings({ 'window.dialogStyle': 'custom' });
    s.install(latestVsix());
    // The real helper as installed from the VSIX.
    const ext = s.extensionDir();
    const app = path.join(ext, 'bin', 'Overseer Notifier.app');
    const verify = cp.spawnSync('codesign', ['--verify', '--deep', app], { encoding: 'utf8' });
    const id = cp.spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).stdout.trim();
    const name = cp.spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleName', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).stdout.trim();
    const archs = cp.spawnSync('lipo', ['-archs', path.join(app, 'Contents/MacOS/notifier')], { encoding: 'utf8' }).stdout.trim();
    const status = cp.spawnSync(path.join(app, 'Contents/MacOS/notifier'), ['--status'], { encoding: 'utf8', timeout: 15000 });
    check('the installed extension ships a signed Overseer Notifier.app (bundle id, name, universal, icon) that runs', verify.status === 0 && id === 'com.beelol.overseer.notifier' && name === 'Overseer' && /arm64/.test(archs) && /x86_64/.test(archs) && fs.existsSync(path.join(app, 'Contents/Resources/AppIcon.icns')) && /^(notDetermined|denied|authorized|provisional|ephemeral)$/.test(status.stdout.trim()),
      { verify: verify.status, id, name, archs, status: status.stdout.trim(), statusExit: status.status });

    s.launch(repo, { OVERSEER_NOTIFIER_APP: fake, OVERSEER_TEST_NOTIFIER_DIRECT: '1', OVERSEER_NOTIFY_FALLBACK: fallback });
    const cdp = await s.connect();
    await cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))`, 60000, 'status bar');
    const toast = pattern => cdp.waitFor(`[...document.querySelectorAll('.notification-toast')].map(t => t.innerText).find(t => ${pattern}.test(t)) || null`, 20000).catch(() => null);

    // Allowed: Overseer-native delivery, with the click link.
    await cdp.command('Overseer: Test Notification');
    const okToast = await toast('/test notification/');
    const args = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    check('Test Notification is delivered by the Overseer helper with the Overseer-view link', /Sent a test notification from Overseer/.test(okToast || '') && args.includes(`--open\n${linkScheme}://beelol.overseer/open-center`) && !fs.existsSync(fallbackLog), { okToast, args });
    await s.screenshot('test-notification-native');
    await cdp.command('Notifications: Clear All Notifications');

    // Denied: falls back and says so.
    fs.writeFileSync(codeFile, '3');
    await cdp.command('Overseer: Test Notification');
    const deniedToast = await toast('/not as Overseer/');
    if (devDaemon) check('with notifications denied a dev daemon posts nothing else (no osascript fallback) and tells the user how to fix it', /overseer-notifier \(denied\); not posted \(a dev daemon never falls back to osascript\)/.test(deniedToast || '') && /Allow Overseer in System Settings/.test(deniedToast || '') && !fs.existsSync(fallbackLog), { deniedToast });
    else check('with notifications denied it falls back, delivers anyway and tells the user how to fix it', /overseer-notifier \(denied\); fell back to/.test(deniedToast || '') && /Allow Overseer in System Settings/.test(deniedToast || '') && fs.existsSync(fallbackLog), { deniedToast });
    await s.screenshot('test-notification-denied');
    await cdp.command('Notifications: Clear All Notifications');

    // A notification click opens <scheme>://beelol.overseer/open-center: route it inside this window.
    // The standalone app trusts Overseer's own links (product.json trustedExtensionProtocolHandlers): no "Allow … to open this URI?" prompt, the first time or later.
    const dialog = `document.querySelector('.monaco-dialog-box')?.innerText || ''`;
    await cdp.command('Developer: Open URL');
    await cdp.input('', `${s.uriScheme()}://beelol.overseer/open-center`);
    const view = await s.editorView('true', 30000).catch(() => null);
    const asked1 = await cdp.evalWorkbench(dialog);
    check('the notification link opens the Overseer view with no "Allow … to open this URI?" prompt', !!view && !asked1, asked1);
    // Second time: the same; the view is revealed again.
    await cdp.command('View: Close All Editors'); await delay(800);
    await cdp.command('Developer: Open URL');
    await cdp.input('', `${s.uriScheme()}://beelol.overseer/open-center`);
    const again = await s.editorView('true', 20000).then(() => true, () => false);
    const asked = await cdp.evalWorkbench(dialog);
    check('later links open the Overseer view without asking either', again && !asked, { again, asked });
    await s.screenshot('link-opened-center');
  } catch (error) {
    s.note('ERROR ' + (error.stack || error.message)); result.error = error.message;
    try { await s.screenshot('error'); } catch {}
  } finally {
    // Unregister this test's temporary copy of the notifier from LaunchServices (it shares the
    // real app's bundle id; stale copies confuse macOS about which app "Overseer" is).
    try { cp.spawnSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-u', path.join(s.extensionDir(), 'bin', 'Overseer Notifier.app')]); } catch {}
    s.writeLog();
    fs.writeFileSync(path.join(s.evidence, 'result.json'), JSON.stringify(result, null, 2));
    if (!process.env.KEEP_OPEN) { await s.quit(); s.stopDaemon(); }
    const failed = result.error || result.checks.some(c => !c.ok);
    console.log(failed ? 'SCENARIO FAILED' : 'SCENARIO PASSED', s.root);
    process.exit(failed ? 1 : 0);
  }
})();
