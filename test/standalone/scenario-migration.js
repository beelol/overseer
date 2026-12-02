// STANDALONE-AC-09: coexistence and migration on the packaged isolated app, instrumented.
// Usage: OVERSEER_UI_REQUIRE_HIDDEN=1 OVERSEER_STANDALONE_TEST_BUILD=/private/tmp/standalone-NAME \
//   node test/standalone/scenario-migration.js /absolute/evidence-directory
//
// "The original VS Code" is a fixture, never the owner's: an APFS clone of the installed Visual
// Studio Code program files, re-identified so it claims no bundle identifier, URL scheme or document
// type of the owner's editor, with its own user-data and extensions folders under a private HOME in
// this scenario's /private/tmp folder. The owner's VS Code is never launched, and its profile,
// extensions, settings, logins and windows are never read. Every window is hidden.
//
// Each phase records a full byte inventory (path, type, mode, SHA-256 or link target) of the
// original editor (program, user data, extensions, its HOME folder), the fixture credentials, a
// fixture production daemon folder, the installed standalone app/profile/extensions and its private
// daemon data, plus the system's default handlers (read-only LaunchServices queries).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { setTimeout: sleep } = require('node:timers/promises');

const source = path.resolve(__dirname, '../..');
const shell = require('../../standalone/shell');
const profile = require('../../standalone/profile');
const { launchQuiet } = require('../ui/quiet-launch');
const processes = require('../processes');
const { Cdp } = require('../ui/cdp');
const { standalonePaths } = require('../../extension/src/standalone');
const ORIGINAL = '/Applications/Visual Studio Code.app';
const FIXTURE_ID = 'com.overseer.fixture.st09-original-vscode';
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function inventory(root) {
  if (!fs.existsSync(root)) return null;
  const out = {};
  const walk = relative => {
    for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
      const child = relative ? relative + '/' + name : name, file = path.join(root, child), stat = fs.lstatSync(file);
      const mode = (stat.mode & 0o7777).toString(8);
      if (stat.isSymbolicLink()) out[child] = { type: 'link', mode, target: fs.readlinkSync(file) };
      else if (stat.isDirectory()) { out[child] = { type: 'dir', mode }; walk(child); }
      else if (stat.isFile()) out[child] = { type: 'file', mode, bytes: stat.size, sha256: sha256(file) };
      else out[child] = { type: 'other', mode };
    }
  };
  walk('');
  return out;
}
function diff(before, after) {
  const changes = { added: [], removed: [], changed: [] };
  if (before === null || after === null) return before === after ? changes : { ...changes, whole: before === null ? 'created' : 'removed' };
  for (const key of Object.keys(after)) if (!(key in before)) changes.added.push(key);
  for (const key of Object.keys(before)) {
    if (!(key in after)) changes.removed.push(key);
    else if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes.changed.push(key);
  }
  return changes;
}
const unchanged = changes => !changes.whole && !changes.added.length && !changes.removed.length && !changes.changed.length;

async function main() {
  const evidence = process.argv[2];
  assert(evidence && path.isAbsolute(evidence), 'Pass an absolute evidence directory.');
  assert.equal(process.platform, 'darwin');
  assert.equal(process.env.OVERSEER_UI_REQUIRE_HIDDEN, '1', 'This scenario only runs hidden.');
  assert.notEqual(process.env.OVERSEER_UI_FOREGROUND, '1');
  const reference = shell.manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD);
  assert.equal(reference.connection, 'isolated');
  assert.equal(reference.distribution, 'development');
  assert(fs.existsSync(ORIGINAL), 'The fixture clones the installed Visual Studio Code program files.');
  fs.mkdirSync(evidence, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync('/private/tmp/ovs-ui-'));
  processes.markFolder(root);
  const home = path.join(root, 'home'), tmp = path.join(root, 't'), probes = path.join(root, 'probes');
  const original = { root: path.join(root, 'original') };
  original.app = path.join(original.root, 'Visual Studio Code.app');
  original.code = path.join(original.app, 'Contents/MacOS/Code');
  original.userData = path.join(original.root, 'user-data');
  original.extensions = path.join(original.root, 'extensions');
  const installed = path.join(root, 'standalone-installed');
  const app = path.join(installed, path.basename(reference.app));
  const standaloneCode = path.join(app, 'Contents/MacOS', reference.appName);
  const standaloneProfile = path.join(installed, 'profile');
  const standaloneExtensions = path.join(installed, 'extensions');
  const daemon = () => { const saved = process.env.TMPDIR; process.env.TMPDIR = tmp; try { return standalonePaths(path.join(standaloneProfile, 'User/globalStorage/beelol.overseer')); } finally { if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved; } };
  const repo = path.join(root, 'repo');
  const result = { criterion: 'STANDALONE-AC-09', source: cp.execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    driverSha256: sha256(__filename), profileModuleSha256: sha256(path.join(source, 'standalone/profile.js')),
    reference: { root: path.dirname(reference.app), vsixSha256: reference.vsixSha256, executableSha256: reference.executableSha256, overseerCommit: reference.overseerCommit, archiveSha256: reference.base.archiveSha256 },
    root, phases: [], checks: [], probes: [], captures: [], cleanup: [], passed: false };
  const check = (name, ok, detail) => { result.checks.push({ name, passed: !!ok, ...(detail === undefined ? {} : { detail }) }); console.log((ok ? 'PASS ' : 'FAIL ') + name); assert(ok, name); };
  const env = {
    HOME: home, TMPDIR: tmp, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', USER: process.env.USER, LOGNAME: process.env.LOGNAME,
    OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_GATEWAY_MDNS: 'off', OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off',
    OVERSEER_OLLAMA_URL: 'http://127.0.0.1:9', ST09_PROBE_DIR: probes,
  };
  const launches = [];

  // ---------------------------------------------------------------- read-only default handlers
  const lsScript = path.join(root, 'default-handlers.js');
  fs.writeFileSync(lsScript, `ObjC.import('CoreServices');
function run(){const out={};
for(const t of ['public.plain-text','public.source-code','public.json','public.xml','com.netscape.javascript-source','net.daringfireball.markdown','public.python-script','public.shell-script','public.c-source','public.swift-source']){const r=$.LSCopyDefaultRoleHandlerForContentType($(t),$.kLSRolesAll);out['type:'+t]=r?ObjC.castRefToObject(r).js:null;}
for(const s of ['vscode','vscode-insiders','vscodium','overseer','overseer-desktop','overseer-dev-app']){const r=$.LSCopyDefaultHandlerForURLScheme($(s));out['scheme:'+s]=r?ObjC.castRefToObject(r).js:null;}
return JSON.stringify(out);}`);
  // The owner's default apps are compared, not recorded: each handler's id is kept as a short hash.
  const hashHandler = id => id == null ? null : 'app-' + crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 10);
  const handlers = () => Object.fromEntries(Object.entries(JSON.parse(cp.execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', lsScript], { encoding: 'utf8', env: { PATH: env.PATH, HOME: home } }))).map(([key, id]) => [key, hashHandler(id)]));

  // ---------------------------------------------------------------- instrumented snapshots
  const protectedAreas = {
    'original-program': () => inventory(original.app),
    'original-user-data': () => inventory(original.userData),
    'original-extensions': () => inventory(original.extensions),
    'original-home-folder': () => inventory(path.join(home, '.vscode')),
    'credentials': () => Object.fromEntries(['.codex', '.claude', '.config/gh', '.ssh', '.gitconfig'].map(item => {
      const file = path.join(home, item); return [item, fs.existsSync(file) && fs.lstatSync(file).isFile() ? sha256(file) : inventory(file)];
    })),
    'production-daemon-data': () => inventory(path.join(home, 'Library/Application Support/Overseer')),
    'default-handlers': handlers,
  };
  const standaloneAreas = {
    'standalone-app': () => inventory(app),
    'standalone-profile': () => inventory(standaloneProfile),
    'standalone-extensions': () => inventory(standaloneExtensions),
  };
  const snapshots = [];
  function snapshot(name, { skipProgram = true } = {}) {
    const areas = {};
    for (const [area, read] of Object.entries({ ...protectedAreas, ...standaloneAreas })) {
      // The 600 MB program inventory is taken at the start and end; its bytes are compared there.
      if (area === 'original-program' && skipProgram) continue;
      areas[area] = read();
    }
    const entry = { name, at: new Date().toISOString(), areas };
    snapshots.push(entry);
    fs.mkdirSync(path.join(evidence, 'snapshots'), { recursive: true });
    // Program bundles (thousands of files) are recorded by entry count and the SHA-256 of their full
    // canonical inventory; every other area is written in full. Comparisons use the full inventories.
    const written = Object.fromEntries(Object.entries(areas).map(([area, value]) => [area, value && Object.keys(value).length > 500
      ? { inventoryEntries: Object.keys(value).length, inventorySha256: crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex') } : value]));
    fs.writeFileSync(path.join(evidence, 'snapshots', String(snapshots.length).padStart(2, '0') + '-' + name + '.json'), JSON.stringify({ ...entry, areas: written }, null, 1) + '\n');
    return entry;
  }
  // Compare two snapshots. `allowed` names the only standalone areas this phase may change.
  function phase(name, before, after, { allowed = {} } = {}) {
    const record = { name, before: before.name, after: after.name, areas: {} };
    for (const area of Object.keys(after.areas)) {
      if (!(area in before.areas)) continue;
      const changes = area === 'default-handlers'
        ? { changed: Object.keys(after.areas[area]).filter(key => before.areas[area][key] !== after.areas[area][key]), added: [], removed: [] }
        : diff(before.areas[area], after.areas[area]);
      record.areas[area] = unchanged(changes) ? 'unchanged' : changes;
      if (area in protectedAreas) check(`${name}: ${area} unchanged`, unchanged(changes), unchanged(changes) ? undefined : changes);
      else if (!(area in allowed)) check(`${name}: ${area} unchanged`, unchanged(changes), unchanged(changes) ? undefined : changes);
      else {
        const expected = allowed[area];
        const ok = typeof expected === 'function' ? expected(changes) : JSON.stringify(changes) === JSON.stringify(expected);
        check(`${name}: ${area} changed exactly as expected`, ok, changes);
      }
    }
    result.phases.push(record);
    return record;
  }

  // ---------------------------------------------------------------- hidden launches
  async function open(kind, { folder, expectProbe = true } = {}) {
    const isOriginal = kind === 'original';
    const userData = isOriginal ? original.userData : standaloneProfile;
    fs.rmSync(path.join(userData, 'DevToolsActivePort'), { force: true });
    const started = Date.now();
    const launch = launchQuiet({ code: isOriginal ? original.code : standaloneCode, root, verifyHome: true, note: console.log, env,
      args: ['--remote-debugging-port=0', '--new-window', '--user-data-dir', userData, '--extensions-dir', isOriginal ? original.extensions : standaloneExtensions,
        '--skip-welcome', '--skip-release-notes', '--use-inmemory-secretstorage', '--disable-workspace-trust', ...(folder ? [folder] : [])] });
    launches.push(launch);
    await launch.ready;
    const deadline = Date.now() + 60000;
    for (;;) {
      const windows = await launch.main("require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.webContents.getURL().includes('workbench')).map(w=>({loading:w.webContents.isLoadingMainFrame()}))");
      if (Array.isArray(windows) && windows.length && windows.every(w => !w.loading)) break;
      assert(Date.now() < deadline, kind + ' workbench did not finish loading'); await sleep(100);
    }
    const cdp = await Cdp.connect(userData);
    const appName = isOriginal ? 'Visual Studio Code' : reference.appName;
    let probe;
    for (const end = Date.now() + 60000; expectProbe && !probe; await sleep(200)) {
      for (const name of fs.existsSync(probes) ? fs.readdirSync(probes).sort() : []) {
        const record = JSON.parse(fs.readFileSync(path.join(probes, name), 'utf8'));
        if (record.app === appName && record.at >= started) { probe = { ...record, file: name }; break; }
      }
      assert(probe || Date.now() < end, kind + ' fixture extension did not activate');
    }
    const events = await launch.activations();
    const activations = events.filter(event => ['app became active', 'window focused'].includes(event.what));
    check(`${kind} launch stayed hidden and never activated`, activations.length === 0, events);
    return { launch, cdp, probe, kind };
  }
  async function close(window, scope) {
    try { window.cdp.close(); } catch {}
    await window.launch.quit();
    window.launch.close();
    for (const end = Date.now() + 8000; processes.underRoots([scope]).length && Date.now() < end;) await sleep(250);
    const left = processes.reap([scope]);
    return left.length;
  }
  async function capture(window, name) {
    const file = name + '.png';
    await window.cdp.screenshot(path.join(evidence, file));
    result.captures.push(file);
  }

  try {
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    fs.mkdirSync(probes, { recursive: true });
    // ---------------------------------------------------------------- fixtures
    const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); };
    write(path.join(home, '.codex/auth.json'), '{"fixture":"codex login canary"}\n', 0o600);
    write(path.join(home, '.claude/.credentials.json'), '{"fixture":"claude login canary"}\n', 0o600);
    write(path.join(home, '.config/gh/hosts.yml'), 'github.com:\n  oauth_token: fixture-canary\n', 0o600);
    write(path.join(home, '.ssh/id_fixture'), 'fixture key canary\n', 0o600);
    write(path.join(home, '.gitconfig'), '[user]\n\tname = Fixture\n');
    const production = path.join(home, 'Library/Application Support/Overseer');
    write(path.join(production, 'overseer.sqlite'), 'fixture production history canary\n', 0o600);
    write(path.join(production, 'worktrees/run-1/dirty.txt'), 'uncommitted canary\n');
    fs.mkdirSync(repo);
    const git = (...args) => cp.execFileSync('/usr/bin/git', ['-C', repo, ...args], { env, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    write(path.join(repo, 'probe.txt'), 'migration fixture\n');
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');

    // The original editor: program clone with its own identity, so LaunchServices never treats it
    // as the owner's editor or a handler for any file type or URL scheme.
    fs.mkdirSync(original.root, { recursive: true });
    cp.execFileSync('/bin/cp', ['-cR', ORIGINAL, original.app]);
    const info = path.join(original.app, 'Contents/Info.plist');
    cp.execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', FIXTURE_ID, info]);
    for (const key of ['CFBundleDocumentTypes', 'CFBundleURLTypes']) cp.spawnSync('/usr/bin/plutil', ['-remove', key, info]);
    cp.execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', original.app], { stdio: 'ignore' });
    result.originalProgram = { clonedFrom: ORIGINAL, version: JSON.parse(fs.readFileSync(path.join(original.app, 'Contents/Resources/app/package.json'), 'utf8')).version, bundleIdentifier: FIXTURE_ID };
    write(path.join(original.userData, 'User/settings.json'), `{
  // Fixture owner's VS Code settings (JSONC with comments and a trailing comma).
  "editor.fontSize": 19,
  "editor.lineNumbers": "relative",
  "editor.wordWrap": "on",
  "files.trimTrailingWhitespace": true,
  "overseer.daemonSocket": "/never/import.sock",
  "editor.secretToken": "fixture-only-token",
  "telemetry.telemetryLevel": "off", "update.mode": "none", "extensions.autoUpdate": false, "extensions.autoCheckUpdates": false,
  "window.dialogStyle": "custom", "security.workspace.trust.enabled": false, "workbench.startupEditor": "none", "workbench.tips.enabled": false,
  "chat.disableAIFeatures": true,
}
`);
    write(path.join(original.userData, 'User/keybindings.json'), '// fixture keybindings\n[{ "key": "ctrl+shift+9", "command": "editor.action.commentLine" }]\n');
    write(path.join(original.userData, 'User/snippets/fixture.code-snippets'), '{"fixture":{"prefix":"fx","body":"fixture"}}\n');
    const extension = (name, { license = 'MIT', main } = {}) => {
      const dir = path.join(original.extensions, `fixture.${name}-1.0.0`);
      write(path.join(dir, 'package.json'), JSON.stringify({ name, publisher: 'fixture', version: '1.0.0', license, engines: { vscode: '^1.80.0' },
        ...(main ? { main, activationEvents: ['onStartupFinished'] } : {}) }, null, 2));
      return dir;
    };
    // The probe reaches its code through a relative directory link and its data through an
    // absolute link: both internal links must be rebased into an independent copy.
    const probe = extension('migration-probe', { main: './out/main.js' });
    write(path.join(probe, 'lib/data.json'), '{"payload":"internal link payload"}\n');
    write(path.join(probe, 'lib/main.js'), `const vscode = require('vscode'), fs = require('fs'), path = require('path');
exports.activate = () => {
  const dir = process.env.ST09_PROBE_DIR; if (!dir) return;
  const c = vscode.workspace.getConfiguration(), data = path.join(__dirname, 'absolute-data.json');
  const record = { app: vscode.env.appName, at: Date.now(), main: fs.realpathSync(__filename), data: fs.realpathSync(data), payload: JSON.parse(fs.readFileSync(data, 'utf8')).payload,
    settings: Object.fromEntries(['editor.fontSize', 'editor.lineNumbers', 'editor.wordWrap', 'files.trimTrailingWhitespace', 'overseer.daemonSocket', 'editor.secretToken'].map(k => [k, c.get(k) ?? null])),
    extensions: vscode.extensions.all.filter(e => e.id.startsWith('fixture.')).map(e => e.id).sort() };
  fs.writeFileSync(path.join(dir, record.app.replace(/\\W+/g, '-') + '-' + record.at + '.json'), JSON.stringify(record, null, 1));
};
exports.deactivate = () => {};
`);
    fs.symlinkSync('lib', path.join(probe, 'out'));
    fs.symlinkSync(path.join(fs.realpathSync(probe), 'lib/data.json'), path.join(probe, 'lib/absolute-data.json'));
    extension('proprietary', { license: 'UNLICENSED' });
    const escape = extension('escape');
    fs.symlinkSync(path.join(home, '.codex/auth.json'), path.join(escape, 'login.json'));
    const second = extension('second');
    write(path.join(second, 'index.js'), 'module.exports = 2;\n');

    // ---------------------------------------------------------------- 1. original VS Code first run
    let window = await open('original', { folder: repo });
    const baselineProbe = window.probe;
    result.probes.push({ phase: 'original-before', ...baselineProbe });
    check('original VS Code runs its own settings and extensions', baselineProbe.settings['editor.fontSize'] === 19 && baselineProbe.settings['editor.lineNumbers'] === 'relative' &&
      baselineProbe.extensions.includes('fixture.migration-probe') && baselineProbe.main.startsWith(fs.realpathSync(original.extensions) + '/'), baselineProbe);
    await capture(window, 'original-before');
    result.cleanup.push({ scope: 'original first run', reaped: await close(window, original.root) });
    const s0 = snapshot('baseline', { skipProgram: false });

    // ---------------------------------------------------------------- 2. install
    // Installing the development app is placing the exact built bundle and its fresh profile in a
    // standalone root; the build itself is not repeated. The executable must match build.json.
    fs.mkdirSync(installed);
    cp.execFileSync('/bin/cp', ['-cR', reference.app, app]);
    cp.execFileSync('/bin/cp', ['-cR', reference.profile, standaloneProfile]);
    check('installed executable matches the qualified build', sha256(standaloneCode) === reference.executableSha256);
    const settingsFile = path.join(standaloneProfile, 'User/settings.json');
    const defaults = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    fs.writeFileSync(settingsFile, JSON.stringify({ ...defaults, 'window.dialogStyle': 'custom', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
      'overseer.sideBar.openOnStartup': false }, null, 2) + '\n');
    fs.writeFileSync(path.join(installed, 'build.json'), JSON.stringify({ ...reference, app, profile: standaloneProfile }, null, 2) + '\n');
    shell.manifest(installed);
    const s1 = snapshot('installed');
    phase('install', s0, s1, { allowed: { 'standalone-app': c => c.whole === 'created', 'standalone-profile': c => c.whole === 'created' } });

    // ---------------------------------------------------------------- 3. use: first standalone launch and a durable run
    window = await open('standalone', { folder: repo, expectProbe: false });
    await window.cdp.waitFor(`[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer ${shell.INSTANCE} \\d+ active/.test(e.textContent))`, 60000, 'isolated Overseer daemon activation');
    const paths = daemon();
    const daemonEnv = { ...env, OVERSEER_INSTANCE: shell.INSTANCE, OVERSEER_HOME: paths.home, OVERSEER_SOCKET: paths.socket, OVERSEER_TEST_SYSTEM_HOME: paths.systemHome };
    const daemonBinary = path.join(app, `Contents/Resources/app/extensions/overseer/bin/overseerd-darwin-${process.arch}`);
    const ctl = (method, params = {}) => { const msg = JSON.parse(cp.execFileSync(daemonBinary, ['ctl', method, JSON.stringify(params)], { env: daemonEnv, encoding: 'utf8' }).split('\n')[0]); if (msg.error) throw Error(msg.error.message); return msg.result; };
    const hello = ctl('hello');
    check('the app uses its private daemon inside its own profile', fs.realpathSync(hello.data_dir) === fs.realpathSync(paths.home), hello);
    const created = ctl('task.create', { repo, workspace_mode: 'worktree', harness: 'generic', program: '/bin/echo', args: ['fixture'], prompt: '', title: 'migration fixture run' });
    const runId = created.run.id;
    for (const end = Date.now() + 20000; ; await sleep(200)) {
      const run = ctl('state').runs.find(r => r.id === runId);
      if (run?.status === 'completed') break;
      assert(Date.now() < end && !['failed', 'interrupted'].includes(run?.status), 'fixture run did not complete');
    }
    await capture(window, 'standalone-first-use');
    check('a fresh standalone profile has none of the original settings or extensions', !('editor.fontSize' in JSON.parse(fs.readFileSync(settingsFile, 'utf8'))) &&
      !fs.readdirSync(standaloneExtensions).some(name => name.startsWith('fixture.')));
    result.cleanup.push({ scope: 'standalone first use', reaped: await close(window, installed) });
    const s2 = snapshot('after-first-use');
    phase('first use', s1, s2, { allowed: { 'standalone-profile': () => true, 'standalone-extensions': () => true } });
    const daemonHome = paths.home;

    // ---------------------------------------------------------------- 4. import: cancel, partial, interrupted, accept
    const cli = (...args) => {
      const r = cp.spawnSync(process.execPath, [path.join(source, 'scripts/standalone'), ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      // Plans live in the evidence folder; its absolute (checkout) path is not recorded.
      return { status: r.status, stdout: r.stdout, stderr: r.stderr.trim().split(evidence).join('<evidence>'), json: r.status === 0 ? JSON.parse(r.stdout) : null };
    };
    const sourceUser = path.join(original.userData, 'User');
    const savePlan = (name, plan) => { const file = path.join(evidence, 'plans', name + '.json'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(plan, null, 2) + '\n'); return file; };
    const settingsJson = () => fs.readFileSync(settingsFile, 'utf8');
    const record = (name, value) => { (result.imports ||= {})[name] = value; };

    const fullPreview = cli('preview-import', '--root', installed, '--source-user', sourceUser, '--settings', 'editor.lineNumbers,editor.wordWrap,files.trimTrailingWhitespace',
      '--keybindings', '--source-extensions', original.extensions, '--extensions', 'fixture.migration-probe-1.0.0');
    check('full import preview is produced without writing', fullPreview.status === 0, fullPreview.stderr);
    const fullPlan = savePlan('full-import-preview', fullPreview.json);
    const s3 = snapshot('after-preview');
    phase('import preview', s2, s3);
    const cancelled = [cli('apply-import', '--plan', fullPlan, '--confirm', ''), cli('apply-import', '--plan', fullPlan, '--confirm', 'cancel')];
    check('Cancel and a wrong confirmation refuse the import', cancelled.every(r => r.status !== 0 && /preview changed/.test(r.stderr)), cancelled.map(r => r.stderr));
    const s4 = snapshot('after-import-cancel');
    phase('import cancel', s3, s4);
    record('cancel', cancelled.map(r => r.stderr));

    const settingsBefore = settingsJson();
    const partialPreview = cli('preview-import', '--root', installed, '--source-user', sourceUser, '--settings', 'editor.fontSize,overseer.daemonSocket,editor.secretToken,editor.notPresent',
      '--source-extensions', original.extensions, '--extensions', 'fixture.proprietary-1.0.0,fixture.uninstalled-1.0.0,../escape');
    check('partial import preview names every skipped item', partialPreview.status === 0 &&
      JSON.stringify(partialPreview.json.skipped.map(item => item.item).sort()) === JSON.stringify(['../escape', 'editor.notPresent', 'editor.secretToken', 'fixture.proprietary-1.0.0', 'fixture.uninstalled-1.0.0', 'overseer.daemonSocket']),
      partialPreview.json?.skipped);
    const partialPlan = savePlan('partial-import-preview', partialPreview.json);
    const partial = cli('apply-import', '--plan', partialPlan, '--confirm', partialPreview.json.confirmation);
    check('partial import applies only the permitted setting', partial.status === 0 && JSON.stringify(partial.json.settings) === '["editor.fontSize"]' && partial.json.extensions.length === 0, partial.json);
    const s5 = snapshot('after-partial-import');
    phase('partial import', s4, s5, { allowed: { 'standalone-profile': { added: [], removed: [], changed: ['User/settings.json'] } } });
    const merged = JSON.parse(settingsJson());
    check('partial import merges one value and keeps every existing standalone setting', merged['editor.fontSize'] === 19 &&
      Object.entries(JSON.parse(settingsBefore)).every(([key, value]) => JSON.stringify(merged[key]) === JSON.stringify(value)) && !('overseer.daemonSocket' in merged) && !('editor.secretToken' in merged));
    record('partial', { result: partial.json, settingsBefore: JSON.parse(settingsBefore), settingsAfter: merged });

    // Interrupted and refused imports: nothing half-written.
    const escapePreview = cli('preview-import', '--root', installed, '--source-user', sourceUser, '--settings', 'editor.lineNumbers', '--keybindings',
      '--source-extensions', original.extensions, '--extensions', 'fixture.second-1.0.0,fixture.escape-1.0.0');
    const escaped = cli('apply-import', '--plan', savePlan('escape-import-preview', escapePreview.json), '--confirm', escapePreview.json.confirmation);
    check('an extension linking outside itself (to a login file) refuses the whole import', escaped.status !== 0 && /escapes its selected directory/.test(escaped.stderr), escaped.stderr);
    const s6 = snapshot('after-refused-import');
    phase('refused import', s5, s6);
    const interrupted = [];
    for (const step of ['staged-extension', 'committed-extension', 'committed-file']) {
      const plan = JSON.parse(fs.readFileSync(fullPlan, 'utf8'));
      let error;
      try { profile.apply(plan, plan.confirmation, { faults: name => { if (name === step) throw Error('fixture interruption at ' + step); } }); } catch (e) { error = e.message; }
      interrupted.push({ step, error });
      const after = snapshot('after-interrupted-import-' + step);
      phase('import interrupted at ' + step, s6, after);
    }
    check('every interrupted import reported its interruption', interrupted.every(item => /fixture interruption/.test(item.error)), interrupted);
    record('interrupted', interrupted);

    const accepted = cli('apply-import', '--plan', fullPlan, '--confirm', fullPreview.json.confirmation);
    check('accepted import copies the selected settings, keybindings and extension', accepted.status === 0 &&
      JSON.stringify(accepted.json.extensions) === '["fixture.migration-probe"]' && accepted.json.settings.length === 3, accepted.json || accepted.stderr);
    const s7 = snapshot('after-accepted-import');
    const copied = 'fixture.migration-probe-1.0.0';
    phase('accepted import', s6, s7, { allowed: {
      'standalone-profile': c => !c.whole && !c.removed.length && JSON.stringify(c.changed) === '["User/settings.json"]' && JSON.stringify(c.added) === '["User/keybindings.json"]',
      // The copied folder, registered in the editor's existing extension registry.
      'standalone-extensions': c => !c.whole && !c.removed.length && JSON.stringify(c.changed) === '["extensions.json"]' && c.added.length > 0 && c.added.every(item => item === copied || item.startsWith(copied + '/')),
    } });
    const copy = path.join(standaloneExtensions, copied);
    const links = { out: fs.readlinkSync(path.join(copy, 'out')), absolute: fs.readlinkSync(path.join(copy, 'lib/absolute-data.json')) };
    check('copied internal links are relative and resolve inside the copy', !path.isAbsolute(links.out) && !path.isAbsolute(links.absolute) &&
      fs.realpathSync(path.join(copy, 'out/main.js')).startsWith(fs.realpathSync(copy) + '/') && fs.realpathSync(path.join(copy, 'lib/absolute-data.json')).startsWith(fs.realpathSync(copy) + '/'), links);
    const sourceFiles = Object.fromEntries(Object.entries(s7.areas['original-extensions']).filter(([key]) => key.startsWith(copied + '/')).map(([key, value]) => [key.slice(copied.length + 1), value]));
    const copyFiles = Object.fromEntries(Object.entries(s7.areas['standalone-extensions']).filter(([key]) => key.startsWith(copied + '/')).map(([key, value]) => [key.slice(copied.length + 1), value]));
    check('the copy has the same files and bytes as the original extension', Object.keys(sourceFiles).every(key => sourceFiles[key].type === 'link' ? copyFiles[key]?.type === 'link' : JSON.stringify(sourceFiles[key]) === JSON.stringify(copyFiles[key])) && Object.keys(copyFiles).length === Object.keys(sourceFiles).length);
    check('keybindings arrive as a list after the existing (empty) ones', JSON.stringify(JSON.parse(fs.readFileSync(path.join(standaloneProfile, 'User/keybindings.json'), 'utf8'))) === JSON.stringify([{ key: 'ctrl+shift+9', command: 'editor.action.commentLine' }]));
    record('accepted', { result: accepted.json, links, settingsAfter: JSON.parse(settingsJson()) });

    // ---------------------------------------------------------------- 5. use after import
    window = await open('standalone', { folder: repo });
    result.probes.push({ phase: 'standalone-after-import', ...window.probe });
    const p = window.probe;
    check('the standalone app runs the imported settings and the copied extension from its own folder', p.settings['editor.fontSize'] === 19 && p.settings['editor.lineNumbers'] === 'relative' &&
      p.settings['editor.wordWrap'] === 'on' && p.settings['files.trimTrailingWhitespace'] === true && p.settings['overseer.daemonSocket'] !== '/never/import.sock' && p.settings['editor.secretToken'] === null &&
      JSON.stringify(p.extensions) === '["fixture.migration-probe"]' && p.main.startsWith(fs.realpathSync(standaloneExtensions) + '/') && p.data.startsWith(fs.realpathSync(standaloneExtensions) + '/') && p.payload === 'internal link payload', p);
    await capture(window, 'standalone-after-import');
    result.cleanup.push({ scope: 'standalone after import', reaped: await close(window, installed) });
    const s8 = snapshot('after-use-with-imports');
    phase('use after import', s7, s8, { allowed: { 'standalone-profile': () => true,
      // The editor keeps its own extension registry; the copied extension's files never change.
      'standalone-extensions': c => !c.whole && [...c.added, ...c.removed, ...c.changed].every(item => item !== copied && !item.startsWith(copied + '/')) } });

    // ---------------------------------------------------------------- 6. removal: refusal, destructive Cancel, separate data removal
    const refused = cli('preview-remove', '--root', installed, '--remove-profile');
    check('profile removal is refused while the profile holds the private daemon data', refused.status !== 0 && /still holds Overseer data/.test(refused.stderr) && /worktrees/.test(refused.stderr), refused.stderr);
    const s9 = snapshot('after-refused-removal');
    phase('refused profile removal', s8, s9);
    const dataPreview = cli('preview-data-removal', '--root', installed, '--data-home', daemonHome);
    check('separate data-removal preview names the actual run and preserved worktree', dataPreview.status === 0 && dataPreview.json.runs.some(r => r.id === runId) && dataPreview.json.worktrees_preserved.length === 1, dataPreview.json || dataPreview.stderr);
    const dataPlan = savePlan('data-removal-preview', dataPreview.json);
    const dataCancel = [cli('remove-data', '--root', installed, '--plan', dataPlan, '--confirm', ''), cli('remove-data', '--root', installed, '--plan', dataPlan, '--confirm', 'cancel')];
    check('data removal Cancel and a wrong confirmation refuse', dataCancel.every(r => r.status !== 0), dataCancel.map(r => r.stderr));
    const s10 = snapshot('after-data-removal-cancel');
    phase('data removal cancel', s9, s10);
    const dataRemoved = cli('remove-data', '--root', installed, '--plan', dataPlan, '--confirm', dataPreview.json.confirmation);
    check('confirmed data removal removes run history and accounts', dataRemoved.status === 0 && dataRemoved.json.status === 'removed', dataRemoved.json || dataRemoved.stderr);
    const s11 = snapshot('after-data-removal');
    phase('data removal', s10, s11, { allowed: { 'standalone-profile': c => !c.whole && !c.added.length && c.removed.some(item => item.endsWith('/home/overseer.sqlite')) && c.removed.every(item => /\/home\/(overseer\.sqlite|runs|profiles)/.test(item)) } });
    const worktree = dataPreview.json.worktrees_preserved[0].name;
    check('the preserved worktree is still on disk after data removal', fs.existsSync(worktree), worktree);
    const stillRefused = cli('preview-remove', '--root', installed, '--remove-profile');
    check('profile removal still refuses while a worktree folder is inside the profile', stillRefused.status !== 0 && /worktrees/.test(stillRefused.stderr), stillRefused.stderr);
    const kept = path.join(root, 'kept-worktree');
    fs.renameSync(worktree, kept);
    const keptInventory = inventory(kept);
    const s12 = snapshot('after-worktree-moved');
    const removal = cli('preview-remove', '--root', installed, '--remove-profile');
    check('removal preview names the app, profile and extensions only', removal.status === 0 && JSON.stringify(removal.json.paths) === JSON.stringify([app, standaloneProfile, standaloneExtensions].map(item => fs.realpathSync(item))), removal.json || removal.stderr);
    const removalPlan = savePlan('removal-preview', removal.json);
    const removalCancel = [cli('remove', '--plan', removalPlan, '--confirm', ''), cli('remove', '--plan', removalPlan, '--confirm', 'cancel')];
    check('destructive Cancel and a wrong confirmation refuse removal', removalCancel.every(r => r.status !== 0 && /exact removal preview/.test(r.stderr)), removalCancel.map(r => r.stderr));
    const s13 = snapshot('after-removal-cancel', { skipProgram: false });
    phase('destructive removal cancel', s12, s13);
    const removed = cli('remove', '--plan', removalPlan, '--confirm', removal.json.confirmation);
    check('confirmed removal removes the app, profile and extensions', removed.status === 0 && removed.json.status === 'removed', removed.json || removed.stderr);
    const s14 = snapshot('after-removal', { skipProgram: false });
    phase('removal', s13, s14, { allowed: { 'standalone-app': c => c.whole === 'removed', 'standalone-profile': c => c.whole === 'removed', 'standalone-extensions': c => c.whole === 'removed' } });
    check('the moved worktree folder survives removal byte-identical', JSON.stringify(inventory(kept)) === JSON.stringify(keptInventory));
    // Whole-run comparison of everything the owner's side holds, including the program bytes.
    phase('whole run (baseline to after removal)', s0, s14, { allowed: { 'standalone-app': c => c.whole === 'removed' || c.whole === 'created' || unchanged(c), 'standalone-profile': () => true, 'standalone-extensions': () => true } });

    // ---------------------------------------------------------------- 7. the original VS Code reopens the same state
    window = await open('original', { folder: repo });
    result.probes.push({ phase: 'original-after', ...window.probe });
    const { at: _a, file: _f, ...before } = baselineProbe, { at: _b, file: _g, ...after } = window.probe;
    check('the original VS Code reopens with the same settings, extensions and extension files', JSON.stringify(before) === JSON.stringify(after), { before, after });
    await capture(window, 'original-after');
    result.cleanup.push({ scope: 'original reopen', reaped: await close(window, original.root) });
    result.passed = true;
  } catch (error) {
    result.failure = { message: error.message, stack: error.stack };
    throw error;
  } finally {
    for (const launch of launches) { try { launch.close(); } catch {} }
    const reaped = processes.reap([root]);
    result.cleanup.push({ scope: root, reapedAtEnd: reaped.length });
    const left = processes.underRoots([root]).length;
    result.cleanup.push({ scope: root, remaining: left });
    try {
      cp.execFileSync('/bin/chmod', ['-R', 'u+w', root]);
      if (!left) fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
      result.cleanup.push({ scope: root, removed: !fs.existsSync(root) });
    } catch (error) { result.cleanup.push({ scope: root, failure: error.message }); }
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  }
}

main().then(() => console.log('STANDALONE-AC-09 migration scenario passed')).catch(error => { console.error(error.stack || error.message); process.exitCode = 1; });
