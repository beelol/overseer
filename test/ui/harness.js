// Shared setup for packaged-UI scenarios: isolated VS Code profile + extensions dir,
// VSIX installed with the real `code` CLI, isolated OVERSEER_HOME, fixture repos.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { pathToFileURL } = require('node:url');
const { Cdp, delay } = require('./cdp');
const quiet = require('./quiet-launch');
const processes = require('../processes');
const plainWords = require('./plain-words');

const repoRoot = path.resolve(__dirname, '../..');
if (process.env.OVERSEER_TEST_PRIVATE_RUNTIME !== undefined && process.env.OVERSEER_TEST_PRIVATE_RUNTIME !== '1') throw Error('Private runtime must be explicitly set to 1 or omitted.');
const standaloneBuild = process.env.OVERSEER_STANDALONE_TEST_BUILD ? require('../../standalone/shell').manifest(process.env.OVERSEER_STANDALONE_TEST_BUILD) : null;
if (standaloneBuild && (standaloneBuild.connection !== 'isolated' || standaloneBuild.distribution === 'release')) throw Error('Packaged parity tests require an isolated development standalone build.');
const CODE = standaloneBuild ? path.join(standaloneBuild.app, 'Contents/Resources/app/bin/overseer') : process.env.OVERSEER_CODE || '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = require('net').createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

require('../../scripts/git-fallback').ensureGit('ui harness'); // AC-159
function git(cwd, ...args) { return cp.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim(); }

function makeRepo(dir, { dirty = true } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  // Set the fixed fixture identity and safeguards in one local write.
  fs.appendFileSync(path.join(dir, '.git', 'config'),
    '\n[user]\n\tname = Overseer Test\n\temail = overseer-test@example.invalid\n[commit]\n\tgpgsign = false\n[core]\n\thooksPath = /dev/null\n');
  const lines = Array.from({ length: 300 }, (_, i) => `L${i + 1}: original`).join('\n') + '\n';
  fs.writeFileSync(path.join(dir, 'a.txt'), lines); fs.writeFileSync(path.join(dir, 'b.txt'), lines);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n'); fs.writeFileSync(path.join(dir, 'c.txt'), 'c base\n');
  git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'fixture base');
  if (dirty) {
    fs.appendFileSync(path.join(dir, 'README.md'), 'pre-existing unstaged edit\n');
    fs.writeFileSync(path.join(dir, 'c.txt'), 'c staged edit\n'); git(dir, 'add', 'c.txt');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'pre-existing untracked\n');
  }
  return dir;
}

function snapshotTree(dir) {
  const out = {};
  const walk = rel => {
    for (const name of fs.readdirSync(path.join(dir, rel))) {
      if (name === '.git') continue;
      const r = path.join(rel, name), abs = path.join(dir, r);
      if (fs.statSync(abs).isDirectory()) walk(r); else out[r] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk('');
  return { files: out, status: git(dir, 'status', '--porcelain=v1'), stash: git(dir, 'stash', 'list'), head: git(dir, 'rev-parse', 'HEAD'), index: git(dir, 'diff', '--cached') };
}

// Whatever a scenario started goes when it ends, however it ends: normally, on an error, or
// interrupted (Ctrl-C, a killed test-all). Its daemon, shims, harnesses and VS Code are found by
// its temporary folder (test/processes.js); other children (the mock server) are listed here.
const roots = new Set();
const children = new Set();
function reapAll() {
  for (const child of children) { try { child.kill('SIGKILL'); } catch {} }
  children.clear();
  if (process.env.KEEP_OPEN || !roots.size) return;
  const stopped = processes.reap([...roots]);
  for (const s of sessions) if (s.standalone) {
    try { s.ctl('hello', {}, { wait: false }); }
    catch { fs.rmSync(s.standalone.socketDir, { recursive: true, force: true }); }
  }
  if (stopped.length) console.log(`stopped ${stopped.length} process(es) the scenario left: ${[...new Set(stopped.map(p => p.cmd.split(' ')[0].split('/').pop()))].join(', ')}`);
}
let hooked = false;
const sessions = new Set();
/** AC-245: a scenario that showed an internal word fails, whatever its own checks said. */
function plainWordsVerdict() {
  if (process.env.OVERSEER_PLAIN_WORDS === 'off' || process.env.OVERSEER_PLAIN_WORDS === 'report') return;
  const hits = [...sessions].flatMap(s => [...s.words.values()]);
  if (!hits.length) return;
  console.log(`PLAIN WORDS FAILED: ${hits.length} owner-facing text(s) showed internal words (plain-words.json in the evidence)`);
  for (const h of hits.slice(0, 8)) console.log(`  FAIL ${h.where}: ${h.leaks.map(l => l.why + ' "' + l.match + '"').join(', ')} in ${JSON.stringify(h.text.slice(0, 120))}`);
  process.exitCode = 1;
}
/**
 * A credential must never reach the evidence (SWARM-23 review): a scenario logs only approved
 * response fields, never a whole response that carries a bearer token. This rejects a regression by
 * failing the scenario when any written evidence file holds a string-valued field named `token`
 * (an admission response's bearer token). A schema field named token with a non-string value, as in
 * an OpenAPI definition, is not a value and is left alone.
 */
function secretsVerdict() {
  const bad = [];
  for (const s of sessions) {
    let files;
    try { files = fs.readdirSync(s.evidence); } catch { continue; }
    for (const f of files.filter(f => /\.(log|json)$/.test(f))) {
      let text;
      try { text = fs.readFileSync(path.join(s.evidence, f), 'utf8'); } catch { continue; }
      if (/"token"\s*:\s*"/.test(text)) bad.push(`${s.name}/${f}`);
    }
  }
  if (!bad.length) return;
  console.log(`CREDENTIAL LEAK: evidence holds a "token" field (log only approved response fields): ${bad.join(', ')}`);
  process.exitCode = 1;
}
function hookExit() {
  if (hooked) return;
  hooked = true;
  process.on('exit', plainWordsVerdict);
  process.on('exit', secretsVerdict);
  process.on('exit', reapAll);
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) process.on(signal, () => { console.log(`${signal}: stopping what the scenario started`); process.exit(code); });
}

function uiEvidenceRoot() {
  if (process.env.OVERSEER_TEST_UI_RUN_EVIDENCE !== '1') {
    return path.join(repoRoot, 'docs/verification/evidence/ui');
  }
  const run = process.env.OVERSEER_TEST_RUN;
  if (!/^ta-\d+-[a-z0-9]+$/.test(run || '')) throw new Error('Invalid release evidence run ID');
  return path.join(repoRoot, '.test-all-logs', run, 'ui');
}

function installVsix(vsix, profile, extensions, env) {
  return cp.execFileSync(CODE, ['--user-data-dir', profile, '--shared-data-dir', path.join(profile, 'shared-data'), '--extensions-dir', extensions, '--install-extension', vsix, '--force'], { encoding: 'utf8', ...(env ? { env } : {}) });
}

class Session {
  /** ownerDaemon: use the owner's own daemon and data (no OVERSEER_HOME) — live sessions only. */
  constructor(name, { ownerDaemon = false, temporarySecrets = false, privateRuntime = process.env.OVERSEER_TEST_PRIVATE_RUNTIME === '1' } = {}) {
    if (ownerDaemon && privateRuntime) throw Error('Private runtime cannot use an owner daemon or account home.');
    if (privateRuntime && (process.env.OVERSEER_UI_FOREGROUND === '1' || process.env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS === '1')) throw Error('Private runtime requires the hidden fixture.');
    this.privateRuntime = privateRuntime;
    temporarySecrets ||= privateRuntime;
    if (ownerDaemon && temporarySecrets) throw Error('Temporary secret storage requires a private fixture, never an owner session.');
    this.temporarySecrets = temporarySecrets;
    if (standaloneBuild && ownerDaemon) throw Error('Standalone fixture qualification cannot use an owner daemon or owner logins.');
    this.name = name;
    this.root = fs.realpathSync(fs.mkdtempSync('/tmp/ovs-ui-'));
    processes.markFolder(this.root);
    // On the owner's own daemon (live sessions) its runs are the owner's daemon's: never reaped here.
    if (!ownerDaemon) roots.add(this.root);
    hookExit();
    this.home = ownerDaemon ? null : path.join(this.root, 'overseer-home');
    this.profile = path.join(this.root, 'profile');
    this.extensions = path.join(this.root, 'extensions');
    if (standaloneBuild) {
      this.standalone = require('../../extension/src/standalone').standalonePaths(path.join(this.profile, 'User/globalStorage/beelol.overseer'));
      this.home = this.standalone.home;
    }
    this.evidence = path.join(uiEvidenceRoot(), name);
    fs.rmSync(this.evidence, { recursive: true, force: true });
    fs.mkdirSync(this.evidence, { recursive: true });
    if(process.env.OVERSEER_TEST_STAGE_MANIFEST==='1') {
      const stage=process.env.OVERSEER_TEST_STAGE,sourceCommit=process.env.OVERSEER_TEST_SOURCE;
      if(!stage?.startsWith('UI ')||!/^[a-f0-9]{40,64}$/.test(sourceCommit||''))throw Error('Invalid release stage identity');
      const base=path.join(repoRoot,'.test-all-logs',process.env.OVERSEER_TEST_RUN),dir=path.join(base,'stage-manifests');
      if(!path.resolve(this.evidence).startsWith(path.resolve(base)+path.sep))throw Error('Release checks escaped owned evidence');
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      const id=require('crypto').createHash('sha256').update(stage+'\0'+name).digest('hex');
      fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify({schema:1,stage,sourceCommit,result:path.join(this.evidence,'result.json')}),{flag:'wx',mode:0o600});
    }
    this.log = [];
    this.shot = 0;
    // AC-245: the owner-facing text read at each screenshot; any internal word fails the scenario.
    this.words = new Map();
    sessions.add(this);
  }

  baseEnv() {
    // Flagship mods (Overtune) are on by default for the owner since Mods v2; a fixture daemon starts
    // without them, as the daemon's and TUI's test daemons do, so fixture prompts stay the owner's
    // words. A scenario that wants them sets OVERSEER_TEST_FLAGSHIP_DEFAULTS=on.
    const flagship = process.env.OVERSEER_TEST_FLAGSHIP_DEFAULTS || 'off';
    // Catalog mods (AC-329) come from local stand-ins for their GitHub repositories, never github.com.
    const catalog = process.env.OVERSEER_TEST_GITHUB_BASE ? {} : require('./mod-catalog').catalogEnv();
    if (this.privateRuntime) return { ...require('../standalone/permission-support').permissionEnvironment(this, process.env), ...catalog, OVERSEER_UI_REQUIRE_HIDDEN: '1', OVERSEER_TEST_FLAGSHIP_DEFAULTS: flagship };
    const env = { ...process.env };
    if (this.home) Object.assign(env, catalog);
    if (this.home) env.OVERSEER_HOME = this.home; else delete env.OVERSEER_HOME;
    if (this.home) env.OVERSEER_TEST_FLAGSHIP_DEFAULTS = flagship;
    // A scenario's daemon is never advertised on the owner's network.
    if (this.home) env.OVERSEER_GATEWAY_MDNS = 'off';
    if (this.standalone) {
      env.OVERSEER_INSTANCE = require('../../standalone/shell').INSTANCE;
      env.OVERSEER_SOCKET = this.standalone.socket;
      env.OVERSEER_TEST_SYSTEM_HOME = this.standalone.systemHome;
      for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'OPENCODE_CONFIG_DIR', 'OVERSEER_HARNESS_ENV_PASSTHROUGH']) delete env[key];
    }
    return env;
  }

  /**
   * OVERSEER_TEST_PHONE_ACCESS=on runs any scenario with phone access turned on (AC-116, AC-132),
   * the way the owner turns it on: a request on the daemon's own socket. Never on the owner's daemon.
   */
  async phoneAccess() {
    if (process.env.OVERSEER_TEST_PHONE_ACCESS !== 'on' || !this.home) return;
    for (let i = 0; i < 80; i++) {
      try {
        if (this.ctl('gateway.status').enabled) return;
        const port = await freePort();
        const status = this.ctl('gateway.enable', { port });
        if (status.enabled) { this.note('phone access is on for this scenario', { port }); return; }
      } catch {}
      await delay(250);
    }
    throw new Error('phone access could not be turned on for this scenario');
  }

  async waitOnline(timeout = 60000) {
    const prefix = standaloneBuild ? 'Overseer ' + require('../../standalone/shell').INSTANCE : 'Overseer';
    const pattern = String.raw`(^|\s)${prefix} \d+ active(\s|$)`;
    const expression = `[...document.querySelectorAll('.statusbar-item')].some(e => new RegExp(${JSON.stringify(pattern)}).test(e.textContent))`;
    await this.cdp.waitFor(expression, timeout, 'exact private host activation');
    const hello = this.ctl('hello');
    if (!this.home || path.resolve(hello.data_dir) !== path.resolve(this.home)) throw Error('Activated host does not use the exact private daemon home.');
    if (this.standalone && (hello.pid !== this.fixtureDaemon?.pid || hello.instance !== require('../../standalone/shell').INSTANCE || path.resolve(hello.socket) !== path.resolve(this.standalone.socket))) throw Error('Activated native host has a different private daemon identity.');
    return hello;
  }

  note(msg, data) {
    const line = `[${new Date().toISOString()}] ${msg}${data === undefined ? '' : ' ' + JSON.stringify(data)}`;
    console.log(line); this.log.push(line);
  }

  settings(extra = {}) {
    fs.mkdirSync(path.join(this.profile, 'User'), { recursive: true });
    fs.writeFileSync(path.join(this.profile, 'User/settings.json'), JSON.stringify({
      'telemetry.telemetryLevel': 'off', 'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false,
      'git.autofetch': false, 'git.openRepositoryInParentFolders': 'always', 'workbench.startupEditor': 'none',
      'security.workspace.trust.enabled': false, 'files.autoSave': 'off', 'update.mode': 'none',
      'workbench.tips.enabled': false, 'overseer.sideBar.openOnStartup': false, 'chat.disableAIFeatures': true, 'window.restoreWindows': 'none',
      'editor.minimap.enabled': false, 'workbench.secondarySideBar.defaultVisibility': 'hidden', 'window.dialogStyle': 'custom',
      // Opening an agent defaults to Follow (AC-233); the scenarios written for the review (Diffs
      // only) keep opening it. scenario-agent-head drops this to test the default.
      'overseer.agent.openIn': 'diffs', ...extra,
    }, null, 2));
  }

  /**
   * Sets the profile's colour theme in settings.json and waits until the workbench draws it
   * (`drawn`, an expression on the workbench). VS Code sees the file through a watcher, and a
   * write that lands before the watcher is (re)installed, as just after a window reload on a
   * loaded Mac, is never seen. So the same contents are written again every 5 s until the theme
   * is drawn, up to `ms`; each extra write is noted in the log.
   */
  /**
   * The Accounts side bar: the one accounts tree in a webview view. Focuses
   * the section first; returns its frame.
   */
  async accountsView(ms = 20000) {
    await this.cdp.host.begin('overseer.accounts.focus', []).catch(() => {});
    return this.cdp.webview(`document.body.dataset.view === 'accounts' && !!document.querySelector('#accounts .atree')`, ms);
  }

  async colorTheme(cdp, theme, drawn, ms = 45000) {
    const file = path.join(this.profile, 'User/settings.json');
    const end = Date.now() + ms;
    for (let write = 1; ; write++) {
      const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      cur['workbench.colorTheme'] = theme;
      fs.writeFileSync(file, JSON.stringify(cur, null, 2));
      try { return await cdp.waitFor(drawn, Math.max(1000, Math.min(5000, end - Date.now())), 'theme ' + theme); }
      catch (error) {
        if (Date.now() >= end) throw error;
        this.note(`theme ${theme} not drawn after settings.json write ${write}; writing it again`);
      }
    }
  }

  /** The installed Overseer extension folder: the standalone app's built-in copy, or the one in this profile's extensions. */
  extensionDir() {
    return standaloneBuild ? path.join(standaloneBuild.app, 'Contents/Resources/app/extensions/overseer') :
      path.join(this.extensions, fs.readdirSync(this.extensions).find(d => d.startsWith('beelol.overseer')));
  }

  /** The app's URL scheme (vscode, or the standalone app's own): notification and phone links use it. */
  uriScheme() {
    return standaloneBuild ? JSON.parse(fs.readFileSync(path.join(standaloneBuild.app, 'Contents/Resources/app/product.json'), 'utf8')).urlProtocol : 'vscode';
  }

  daemonBinary() {
    return path.join(this.extensionDir(), 'bin', `overseerd-${process.platform}-${process.arch}`);
  }

  install(vsix) {
    if (standaloneBuild) {
      const shell = require('../../standalone/shell');
      if (shell.sha256(vsix) !== standaloneBuild.vsixSha256) throw Error('The requested VSIX differs from this standalone build. Rebuild the isolated app first.');
      const entry = standaloneBuild.bundledExtensions.find(e => e.id === 'beelol.overseer');
      const manifest = path.join(standaloneBuild.app, 'Contents/Resources/app/extensions/overseer/package.json');
      if (!entry || shell.sha256(manifest) !== entry.manifestSha256) throw Error('The built-in Overseer manifest differs from its recorded build.');
      fs.mkdirSync(this.extensions, { recursive: true });
      fs.writeFileSync(path.join(this.evidence, 'install.log'), `Using the real built-in Overseer; stable Code OSS does not permit replacing built-ins.\nVSIX SHA256 ${standaloneBuild.vsixSha256}\nSource ${standaloneBuild.overseerCommit}\n`);
      this.note('using exact-source built-in Overseer', { source: standaloneBuild.overseerCommit, vsixSha256: standaloneBuild.vsixSha256 });
      // Commands run through this window's own extension host, never the palette, so scenarios can
      // run side by side in the gate (cdp.command); the same probe the VS Code host had.
      if (this.home) this.enableHostProbe();
      return;
    }
    const started = performance.now();
    const seed = process.env.OVERSEER_TEST_UI_EXTENSION_SEED;
    const reuse = this.home && seed && vsix === process.env.OVERSEER_TEST_UI_VSIX && !fs.existsSync(this.extensions);
    const command = reuse
      ? 'Copied exact VS Code installation into this isolated extensions directory'
      : `$ code --user-data-dir <profile> --shared-data-dir <profile>/shared-data --extensions-dir <ext> --install-extension ${path.basename(vsix)} --force`;
    let out;
    if (reuse) {
      fs.cpSync(seed, this.extensions, { recursive: true, errorOnExist: true, force: false, mode: fs.constants.COPYFILE_FICLONE });
      out = command;
    } else {
      out = installVsix(vsix, this.profile, this.extensions, this.privateRuntime ? this.baseEnv() : undefined);
    }
    // Check the isolated installation registry and on-disk package directly.
    // Both the seed installation and each scenario's activation use real VS Code.
    const registryFile = path.join(this.extensions, 'extensions.json');
    const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
    const installed = registry.filter(entry => entry.identifier?.id?.toLowerCase() === 'beelol.overseer');
    if (installed.length !== 1) throw new Error(`Expected one installed Overseer extension, found ${installed.length}`);
    const { relativeLocation, version } = installed[0];
    if (typeof relativeLocation !== 'string' || !relativeLocation.startsWith('beelol.overseer-') ||
        path.basename(relativeLocation) !== relativeLocation) throw new Error('Invalid installed Overseer extension location');
    const manifest = JSON.parse(fs.readFileSync(path.join(this.extensions, relativeLocation, 'package.json'), 'utf8'));
    if (manifest.publisher !== 'beelol' || manifest.name !== 'overseer' || manifest.version !== version) {
      throw new Error('Installed Overseer registry and package manifest disagree');
    }
    if (reuse) {
      // VS Code also records an absolute URI. Keep it inside this session
      // even on versions that prefer it over the relative location.
      const location = path.join(this.extensions, relativeLocation);
      installed[0].location = { $mid: 1, scheme: 'file', path: location, fsPath: location, external: pathToFileURL(location).href };
      fs.writeFileSync(registryFile, JSON.stringify(registry));
    }
    fs.writeFileSync(path.join(this.evidence, 'install.log'), `${command}\n${out}\n` +
      `Installed registry and package manifest: beelol.overseer@${version}\n`);
    this.note('installed', out.trim());
    this.note('extension installation timing', { milliseconds: Math.round(performance.now() - started), reused: Boolean(reuse) });
    // Every fixture window runs its commands from the extension host (cdp.command), not through
    // the command palette and the keyboard, so scenarios can run side by side.
    if (this.home) this.enableHostProbe();
  }

  launch(folder, env = {}) {
    if (this.privateRuntime) {
      env = { ...this.baseEnv(), ...env };
      if (env.OVERSEER_UI_REQUIRE_HIDDEN !== '1' || env.OVERSEER_UI_FOREGROUND === '1' || env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS === '1') throw Error('Private runtime cannot enable a visible or native-focus launch.');
    }
    if (this.temporarySecrets) {
      const marker = JSON.parse(fs.readFileSync(path.join(this.root, '.ovs-test-run'), 'utf8'));
      if (!this.home || !this.home.startsWith(this.root + path.sep) || this.profile !== path.join(this.root, 'profile') || marker.pid !== process.pid || !env.HOME?.startsWith(this.root + path.sep)) throw Error('Temporary secrets require this process-owned private fixture/home/profile.');
    }
    this.nativeWindowFocus = !!standaloneBuild && env.OVERSEER_UI_REQUIRE_HIDDEN === '1' && env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS === '1';
    if (this.standalone && (!this.fixtureDaemon || this.fixtureDaemon.exitCode !== null || this.fixtureDaemon.signalCode !== null)) {
      // The synthetic daemon starts first, exactly as the standalone permission qualification.
      // The app then joins that existing isolated instance; it cannot discover owner accounts.
      fs.mkdirSync(this.standalone.socketDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(this.standalone.systemHome, { recursive: true });
      const bin = this.daemonBinary();
      this.fixtureDaemon = cp.spawn(bin, ['serve'], { env: { ...this.baseEnv(), OVERSEER_CLAUDE_PATH: '/nonexistent/fixture-disabled', OVERSEER_CODEX_PATH: '/nonexistent/fixture-disabled', OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-disabled', OVERSEER_ANTIGRAVITY_PATH: '/nonexistent/fixture-disabled', ...env }, stdio: ['ignore', fs.openSync(path.join(this.root,'standalone-daemon.log'),'a'), fs.openSync(path.join(this.root,'standalone-daemon-error.log'),'a')] });
      children.add(this.fixtureDaemon);
      // The scenario's exit stops it (reapAll); it must not keep a finished scenario's process alive.
      this.fixtureDaemon.unref();
      this.ctl('hello');
    }
    fs.rmSync(path.join(this.profile, 'DevToolsActivePort'), { force: true });
    this.customDialogs();
    const args = ['--remote-debugging-port=0', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
      '--new-window', '--user-data-dir', this.profile, '--shared-data-dir', path.join(this.profile, 'shared-data'), '--extensions-dir', this.extensions, '--skip-welcome', '--skip-release-notes',
      // Pinned Code OSS accepts this test flag; NativeSecretStorageService bypasses the
      // encryption probe before accessing Keychain. A marked private reference fixture
      // can also opt in. Normal Code and shared/daily storage stay unchanged.
      ...(this.temporarySecrets || standaloneBuild?.connection === 'isolated' && standaloneBuild.distribution !== 'release' ? ['--use-inmemory-secretstorage'] : []),
      ...(env.OVERSEER_TEST_TRUST ? [] : ['--disable-workspace-trust']), ...(folder ? [folder] : [])];
    const hidden = quiet.wanted(CODE);
    if ((this.privateRuntime || env.OVERSEER_UI_REQUIRE_HIDDEN === '1' || process.env.OVERSEER_UI_REQUIRE_HIDDEN === '1') && !hidden) {
      throw new Error('This test requires a hidden VS Code launch.');
    }
    if (hidden) {
      // macOS: the window opens behind whatever the owner is using and never becomes the active app.
      this.quiet?.close();
      const launchEnv = { ...this.baseEnv(), ...env };
      if (!this.nativeWindowFocus) delete launchEnv.OVERSEER_TEST_NATIVE_WINDOW_FOCUS;
      this.quiet = quiet.launchQuiet({ code: CODE, args, env: launchEnv, root: this.root, note: msg => this.note(msg), keepAwake: true,
        ...(this.privateRuntime ? { verifyHome: true, phase: (name, detail) => this.note('hidden startup ' + name, detail) } : {}) });
      // Nothing to wait on: `open` returns at once; the window is found and killed by its profile.
      const profile = this.profile;
      this.child = { kill: signal => { for (const pid of cp.spawnSync('pgrep', ['-f', profile], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean)) { try { process.kill(Number(pid), signal); } catch {} } } };
      return;
    }
    this.child = cp.spawn(CODE, args,
    { env: { ...this.baseEnv(), ...env }, stdio: ['ignore', fs.openSync(path.join(this.root, 'code-' + Date.now() + '.log'), 'a'), fs.openSync(path.join(this.root, 'code-err-' + Date.now() + '.log'), 'a')], detached: false });
  }

  /** Every test window draws its modal dialogs inside the window, never as a macOS alert on the owner's screen (AC-249). */
  customDialogs() {
    const file = path.join(this.profile, 'User/settings.json');
    let settings = {};
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (settings['window.dialogStyle'] === 'custom') return;
    if ('window.dialogStyle' in settings) this.note(`window.dialogStyle was ${JSON.stringify(settings['window.dialogStyle'])}; a test window uses custom dialogs`);
    settings['window.dialogStyle'] = 'custom';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(settings, null, 2));
  }

  verifySharedStorage() {
    // --user-data-dir alone no longer isolates application-wide storage in Code.
    // A fresh fixture must actually open its requested private database, not just accept a flag.
    const database = path.join(this.profile, 'shared-data', 'sharedStorage', 'state.vscdb');
    const profile = fs.realpathSync(this.profile);
    const actual = fs.realpathSync(database);
    const relative = path.relative(profile, actual);
    if (!fs.statSync(actual).isFile() || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('UI fixture shared storage is outside its private profile');
    }
    fs.writeFileSync(path.join(this.evidence, 'shared-storage.json'), JSON.stringify({ database: actual, profile, exists: true, private: true }, null, 2) + '\n');
  }

  async connect() {
    await this.quiet?.ready;
    if (this.privateRuntime && this.standalone && this.quiet) {
      // A debugger endpoint can exist before its native main frame finishes loading.
      // This is a prerequisite for attachment, never a substitute for CDP/DOM assertions.
      const loaded = await until(() => this.quiet.main(`require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes('workbench')).map(w => ({ id:w.id, loading:w.webContents.isLoadingMainFrame() }))`),
        windows => windows?.length > 0 && windows.every(window => !window.loading), 30000, 200);
      if (!loaded?.length || loaded.some(window => window.loading)) throw Error('Native workbench main frames did not finish loading before debugger attachment.');
      this.note('hidden native workbench main frames loaded', loaded);
    }
    // Reuse the existing real workbench/DOM readiness before asking about a native window.
    // A resumed main-process inspector does not mean Code OSS has created that window yet.
    this.cdp = await Cdp.connect(this.profile, this.nativeWindowFocus ? { nativeWindowFocus: true } : undefined);
    if (this.hasSecondWindow) {
      // A standalone second window shares this app: reconnect (after a reload) to this window's own
      // page, never the other one, and read only this window's views.
      const own = this.workbenchTarget;
      if (own && own !== this.cdp.attachedWorkbenchTargetId && (await this.cdp.call('Target.getTargets')).targetInfos.some(t => t.targetId === own)) await attachPage(this.cdp, own);
      this.cdp.ownWindowOnly = true;
    }
    this.workbenchTarget = this.cdp.attachedWorkbenchTargetId;
    let native;
    if (this.nativeWindowFocus) {
      native = await this.quiet.main(`(() => { const win = require('electron').BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('workbench')); if (!win || !globalThis.__overseerNativeFocus) throw Error('Native fixture target controller unavailable'); return globalThis.__overseerNativeFocus.target(win); })()`);
      if (!native?.targetId || !native?.windowId) throw Error('Native fixture primary target identity unavailable.');
      await this.cdp.bindWorkbenchTarget(native.targetId);
      fs.writeFileSync(path.join(this.evidence, 'native-primary-target.json'), JSON.stringify(native, null, 2) + '\n');
      this.cdp.focusWorkbenchWindow = async () => {
        const result = await this.quiet.main(`(() => { const win = require('electron').BrowserWindow.fromId(${native.windowId}); if (!win || !globalThis.__overseerNativeFocus) throw Error('Native fixture focus controller unavailable'); win.focus(); return globalThis.__overseerNativeFocus.settled; })()`);
        if (!result?.available) throw Error(result?.error || 'Native fixture focus could not be confirmed.');
        if (result.documents?.find(doc => doc.id === native.windowId)?.targetId !== native.targetId) throw Error('Native and CDP workbench targets do not match.');
      };
    }
    this.hostProbe?.reset();
    // cdp.command runs commands through this window's own extension host (see Cdp.command).
    if (this.hostProbe) this.cdp.host = this.hostProbe;
    const deadline = Date.now() + 15000;
    for (;;) {
      try {
        this.verifySharedStorage();
        break;
      } catch (error) {
        if (error.code !== 'ENOENT' || Date.now() >= deadline) throw error;
        await delay(50);
      }
    }
    await this.phoneAccess();
    return this.cdp;
  }

  // Optional real extension-host setup channel. Keyboard/pointer assertions
  // continue through CDP; setup commands can await VS Code's actual promise.
  enableHostProbe(extensions = this.extensions) {
    if (this.hostProbe && this.hostProbeExtensions === extensions && fs.existsSync(this.hostProbe.fixture)) return this.hostProbe;
    this.hostProbe = require('./host-api').install({ root: this.root, extensions, ownerDaemon: !this.home });
    this.hostProbeExtensions = extensions;
    installVsix(this.hostProbe.vsix, this.profile, extensions, this.privateRuntime ? this.baseEnv() : undefined);
    return this.hostProbe;
  }

  async reload() {
    const before = await this.cdp.evalWorkbench('performance.timeOrigin');
    await this.cdp.command('Developer: Reload Window');
    await this.cdp.waitFor(`performance.timeOrigin > ${before}`, 60000, 'reloaded workbench document');
    return this.connect();
  }

  async screenshot(label, clip) {
    const file = path.join(this.evidence, `${String(++this.shot).padStart(2, '0')}-${label}.png`);
    await this.cdp.screenshot(file, clip);
    this.note('screenshot ' + path.relative(repoRoot, file));
    await this.checkWords(label);
    return file;
  }

  /** AC-245: reads the owner-facing text of the window and keeps what shows an internal word. */
  async checkWords(label) {
    if (process.env.OVERSEER_PLAIN_WORDS === 'off' || !this.cdp) return;
    // Agents' titles and prompts are the owner's words, not Overseer's.
    let owned = [];
    try { const st = this.home ? this.ctl('state', {}, { wait: false }) : null; if (st) owned = [...(st.tasks || []).flatMap(t => [t.title, t.prompt]), ...(st.runs || []).map(r => r.title)]; } catch { /* no daemon */ }
    for (const hit of await plainWords.collect(this.cdp, owned)) {
      const key = hit.where + '|' + hit.text;
      if (!this.words.has(key)) { this.words.set(key, { ...hit, at: label }); this.note('PLAIN WORDS: internal words on screen', hit); }
    }
  }

  ctl(method, params = {}, { wait = true } = {}) {
    const bin = this.daemonBinary();
    // The status bar can read "Overseer" before the daemon listens (a loaded Mac starts it slowly):
    // a request that cannot reach the socket yet waits for it, up to 30 s.
    let out;
    for (const end = Date.now() + (wait ? 30000 : 0); ;) {
      // Bounded: a request the daemon never answers must fail the scenario, not hang it until the
      // stage deadline kills it with nothing written and its VS Code left running.
      try { out = cp.execFileSync(bin, ['ctl', method, JSON.stringify(params)], { env: this.baseEnv(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, killSignal: 'SIGKILL' }); break; }
      catch (e) {
        if (!/cannot connect to .*overseerd\.sock/.test(String(e.stderr || '') + String(e.stdout || '') + e.message) || Date.now() > end) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    }
    const msg = JSON.parse(out.split('\n')[0]);
    if (msg.error) throw new Error(msg.error.message);
    return msg.result;
  }

  async quit() {
    // Close VS Code the way a user does (Cmd+Q); fall back to SIGTERM.
    // In a background launch the app is never active, so its Quit menu shortcut cannot fire: quit through the app.
    if (this.quiet) {
      const events = await this.quiet.activations();
      this.note('background window: main-process events', events);
      await this.quiet.quit();
    }
    else { try { await this.cdp?.focusWorkbench(); await this.cdp?.key('q', { meta: true }); } catch {} }
    const profilePids = () => this.privateRuntime
      ? require('./editor-processes').editorProcessIds({ root: this.root, profile: this.profile, app: standaloneBuild?.app || '/Applications/Visual Studio Code.app', env: this.baseEnv() })
      : cp.spawnSync('pgrep', ['-f', this.profile], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
    const waitForExit = async ms => {
      const deadline = Date.now() + ms;
      let pids = profilePids();
      while (pids.length && Date.now() < deadline) {
        await delay(100);
        pids = profilePids();
      }
      return pids;
    };
    const pids = await waitForExit(15000);
    try { this.cdp?.close(); } catch {}
    this.cdp = null;
    this.quiet?.close(); this.quiet = null;
    if (!pids.length) return;
    this.note('VS Code did not quit on Cmd+Q; sending SIGTERM', pids.length);
    for (const pid of pids) { try { process.kill(Number(pid), 'SIGTERM'); } catch {} }
    // Orphaned Electron helpers (network/GPU services) can outlive the app.
    const left = await waitForExit(20000);
    if (!left.length) return;
    this.note('killing leftover VS Code helper processes', left.length);
    for (const pid of left) { try { process.kill(Number(pid), 'SIGKILL'); } catch {} }
    await waitForExit(500);
  }

  stopDaemon() {
    // Runs outlive a daemon's shutdown (their shims keep them going for the next daemon): a
    // scenario's runs end with it. A run left going also kept its harness retrying against a mock
    // server that was gone (the `opencode run … sequence3 15` of scenario-follow, for days).
    try { for (const r of this.ctl('run.active', {}, { wait: false })) { try { this.ctl('run.interrupt', { run_id: r.id }, { wait: false }); } catch {} } } catch {}
    try { this.ctl('daemon.shutdown', {}, { wait: false }); } catch {}
  }

  async stopDaemonAndWait() {
    let pid;
    try {
      const hello = this.ctl('hello', {}, { wait: false });
      if (path.resolve(hello.data_dir) === path.resolve(this.home)) pid = hello.pid;
    } catch {}
    this.stopDaemon();
    if (!Number.isSafeInteger(pid) || pid <= 1) return;
    const exited = await until(() => {
      try { process.kill(pid, 0); return false; }
      catch (error) { if (error.code === 'ESRCH') return true; throw error; }
    }, Boolean, 10000, 100);
    if (!exited) throw new Error('Isolated fixture daemon did not exit after shutdown');
  }

  // A multi-window scenario has one shared set of assertions. Retain that
  // verdict for EVERY participating Session, with explicit cohort identity;
  // the release collector still requires every manifest's own result file.
  writeScenarioResult(result, companions = []) {
    const cohort = [this, ...companions];
    if (!Array.isArray(result?.checks) || new Set(cohort).size !== cohort.length ||
        cohort.some(session => !sessions.has(session)) ||
        new Set(cohort.map(session => session.evidence)).size !== cohort.length) {
      throw Error('Scenario results require distinct owned sessions and actual checks.');
    }
    const participants = cohort.map(session => ({ name: session.name, root: session.root, evidence: session.evidence }));
    for (const session of cohort) {
      fs.writeFileSync(path.join(session.evidence, 'result.json'), JSON.stringify({
        ...result, scenarioResult: { owner: this.name, session: session.name, participants },
      }, null, 2));
    }
  }

  writeLog() {
    fs.writeFileSync(path.join(this.evidence, 'scenario.log'), this.log.join('\n') + '\n');
    if (process.env.OVERSEER_PLAIN_WORDS !== 'off') fs.writeFileSync(path.join(this.evidence, 'plain-words.json'), JSON.stringify({ checked: this.shot, leaks: [...this.words.values()] }, null, 2) + '\n');
  }

  /** Shows the Overseer view container (clicking the activity icon only when it is not already visible). */
  async openOverseerView() {
    const agentsVisible = `[...document.querySelectorAll('.pane-header')].some(h => h.offsetParent && /Agents|Hierarchy/.test(h.textContent))`;
    const sideBarShown = `(() => { const p = document.querySelector('.part.sidebar'); return !!p && p.offsetWidth > 0; })()`;
    // The activity icon toggles: right after a launch the extension's own startup shows Overseer
    // (VS Code first restores Explorer for a moment), and a click landing just after that hides the
    // side bar. Give the startup a moment first, and click again only if a click hid it.
    if (await this.cdp.waitFor(agentsVisible, 2000).catch(() => false)) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.cdp.evalWorkbench(agentsVisible)) return;
      const icon = await this.cdp.waitFor(`(() => { const a = [...document.querySelectorAll('.activitybar .action-item a, .activitybar .action-label')].find(a => /^Overseer/.test(a.getAttribute('aria-label') || '')); if (!a) return null; const b = a.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`, 20000);
      await this.cdp.click(icon.x, icon.y);
      if (await this.cdp.waitFor(agentsVisible, 3000).catch(() => false)) return;
      if (await this.cdp.evalWorkbench(sideBarShown)) break;
    }
    await this.cdp.waitFor(agentsVisible, 20000, 'Overseer Agents sidebar');
  }

  /**
   * Makes this window's extension host see the window as focused, and returns once the extension
   * itself says so (its ui.window report, read back from the daemon's notices.get). A hidden test
   * window is focused only by CDP focus emulation, which starts when the harness attaches. VS Code
   * reads the window's focus for the extension host once when the host starts (document.hasFocus())
   * and again only on a native window focus event, which a window that never activates does not
   * get. So whether vscode.window.state.focused starts true depends on which came first. Here the
   * window's own Electron focus event makes VS Code read the emulated focus again. For a scenario
   * that asserts something only a focused window does (AC-129's "looking at"); one window only.
   */
  async focusWindow(ms = 10000) {
    const said = () => { try { return this.ctl('notices.get'); } catch { return undefined; } };
    const end = Date.now() + ms;
    let state = said(), emitted;
    while (state?.vscode_focused !== true && Date.now() < end) {
      if (this.cdp?.focusWorkbenchWindow) await this.cdp.focusWorkbenchWindow();
      if (this.quiet) emitted = await this.quiet.main(`(() => { const ws = require('electron').BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes('workbench')); if (ws.length !== 1) return 'windows: ' + ws.length; ws[0].emit('focus'); return 'focus'; })()`);
      state = await until(said, st => st?.vscode_focused === true, Math.min(2000, Math.max(0, end - Date.now())), 100);
    }
    if (state?.vscode_focused !== true) {
      const doc = await this.cdp?.evalWorkbench('({ hasFocus: document.hasFocus(), active: document.activeElement?.tagName })').catch(error => error.message);
      throw new Error('the window did not become focused for its extension host: ' + JSON.stringify({ emitted, doc, notices: state }));
    }
    return state;
  }

  /** Selects an agent by clicking its row in the side bar's agents list (Gate K). */
  async selectAgent(title, { settle = 1500, runId } = {}) {
    await this.openOverseerView();
    const rowPoint = () => this.agentRowPoint(title, { ms: 30000 });
    const pt = await rowPoint();
    const agentTab = `[...document.querySelectorAll('.tab.active')].some(t => (t.getAttribute('aria-label') || '').startsWith(${JSON.stringify('Agent: ' + title + ',')}))`;
    const tabBefore = await this.cdp.evalWorkbench(agentTab); // already the visible tab of its group
    await this.cdp.click(pt.x, pt.y);
    // A first click coming from a focused webview can be taken by focus alone: click again if the row is not selected.
    // The row's selected class can lag the click's command. This title's Agent becoming the visible
    // tab of its group (it was not before the click) means the click landed; a second click would queue a second
    // selection (which reopens Audit after the caller has moved on). An Agent already visible proves nothing.
    const selected = async () => (await this.agentRows()).some(r => r.selected && r.label === title) || (!tabBefore && await this.cdp.evalWorkbench(agentTab));
    for (let i = 0; i < 10 && !(await selected()); i++) await delay(100);
    // The tree may have re-rendered since the first measurement (a row folded or appeared above
    // this one): measure the row again, or the second click lands on whichever agent moved there.
    if (!(await selected())) { const again = await rowPoint(); this.note('selectAgent: row not selected after the first click; clicking again', { title, first: pt, again }); await this.cdp.click(again.x, again.y); }
    // Positive settling values historically selected a fixed pause. Observe the
    // same actual Agent activation and renderer instead; explicit zero retains
    // first-click/timing probes that deliberately make their own observations.
    if (settle > 0) {
      // Primary may keep keyboard focus, and standalone can deliberately hide
      // its tab bar. Observe the active Agent in its own editor region.
      const nativeReady = tabs => Array.isArray(tabs) && tabs.some(tab => tab.active === true &&
        tab.label === 'Agent: ' + title && /^(?:mainThreadWebview-)?overseer\.review$/.test(tab.viewType || ''));
      const native = this.hostProbe
        ? until(() => this.hostProbe.tabs(), nativeReady, 30000).then(tabs => {
          if (!nativeReady(tabs)) throw new Error('Native Agent did not become selected in its editor region: ' + title);
        })
        // The standalone app's built-in look has no tab strip at all: its Agent webview (below) is the proof.
        : this.cdp.waitFor(`![...document.querySelectorAll('.editor-group-container .tab')].some(tab => tab.offsetParent) || [...document.querySelectorAll('.editor-group-container .tab.active')].some(tab => tab.offsetParent && (tab.getAttribute('aria-label') || '').startsWith(${JSON.stringify('Agent: ' + title + ',')}))`, 30000, 'native Agent activation ' + title)
          .catch(async error => {
            // What the editor area held instead, so a failure says where the Agent went.
            this.note('selectAgent: editor tabs when the Agent did not activate', await this.cdp.evalWorkbench(`[...document.querySelectorAll('.editor-group-container')].map(g => [...g.querySelectorAll('.tab')].map(t => (t.classList.contains('active') ? '*' : '') + (t.offsetParent ? '' : '(hidden)') + (t.getAttribute('aria-label') || '')))`).catch(e => e.message));
            throw error;
          });
      await Promise.all([
        native,
        this.cdp.webview(`document.body.dataset.embedded !== 'true' && document.body.dataset.rendererState === 'ready' && ${runId ? 'document.body.dataset.runId === ' + JSON.stringify(runId) : "document.getElementById('comparison')?.textContent === " + JSON.stringify(title)}`, 30000),
      ]);
      // A managed selection ends by bringing the Agent forward with keyboard focus
      // (extension.js selectRunNow → head.focus), after its tab is already active and
      // rendered. Let that focus land before the caller types or opens the palette,
      // or it arrives mid-command; bounded, since a direct primary may keep focus.
      await this.cdp.waitFor(`document.activeElement?.tagName === 'IFRAME'`, 2000, 'selected Agent focus').catch(() => {});
    }
  }

  /** Overseer chat's Agent grid button, to show the grid. In the standalone app the button closes a
   * grid already in its middle slot, so a grid already shown is left as it is. */
  async showGridFrom(home) {
    if (this.hostProbe && (await this.hostProbe.tabs()).some(t => t.label === 'Agent grid')) { this.note('the grid is already in its slot'); return; }
    await home.eval(`document.querySelector('#home-agent-grid').click()`);
  }

  /** The standalone app opens tool views (New Agent's full form, Mods, Settings) in windows of their
   * own: runs `fn` with this session's keyboard, pointer and workbench reads pointed at the window whose
   * title matches `title` (main window when there is none), then points them back. */
  async inToolWindow(title, fn, ms = 15000) {
    const cdp = this.cdp, main = cdp.workbench, focus = cdp.focusWorkbenchWindow;
    let page, others = [];
    for (const end = Date.now() + ms; !page && Date.now() < end; await delay(200)) {
      const { targetInfos } = await cdp.call('Target.getTargets');
      others = targetInfos.filter(t => t.type === 'page' && t.targetId !== cdp.attachedWorkbenchTargetId && t.targetId !== cdp.workbenchTargetId && !/^devtools|vscode-webview/.test(t.url));
      // The window titled like the view; else the one other window of the app.
      page = others.find(t => title.test(t.title || '')) || (others.length === 1 ? others[0] : undefined);
    }
    if (!page) { this.note('no tool window for ' + title + '; using the main window', others.map(t => [t.title, t.url.slice(0, 80)])); return fn(cdp); }
    this.note('tool window', { title: page.title });
    const { sessionId } = await cdp.call('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await cdp.call('Runtime.enable', {}, sessionId).catch(() => {});
    await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
    cdp.workbench = sessionId; cdp.focusWorkbenchWindow = undefined;
    try { return await fn(cdp); } finally { cdp.workbench = main; cdp.focusWorkbenchWindow = focus; }
  }

  /** The standalone app shows no editor tabs (STANDALONE-AC-03): the native editors by slot from the
   * host probe, left to right, each slot's editors in order ('*' marks a slot's active editor). */
  async editorSlots() {
    const tabs = await this.hostProbe.tabs();
    const cols = [...new Set(tabs.map(t => t.column))].sort((a, b) => a - b);
    return cols.map(c => tabs.filter(t => t.column === c).map(t => (t.active ? '*' : '') + t.label));
  }
  /** The label of the focused slot's active editor (what a tab strip would show as focused), or ''. */
  async focusedEditor() {
    const t = (await this.hostProbe.tabs()).find(t => t.groupActive && t.active);
    return t ? t.label : '';
  }
  /** Waits until the focused slot's active editor is `title`. */
  async waitFocusedEditor(title, ms = 15000) {
    const got = await until(() => this.focusedEditor().catch(() => ''), l => l === title, ms, 200);
    if (got !== title) throw new Error(`Timed out waiting for focused ${title} (last: ${JSON.stringify(got)})`);
  }

  /** Visible rows of the side bar's Agents view, in order: label, description, level, expanded, selected, focused. */
  // The Hierarchy is Overseer's own list (a webview view, extension/src/agents-list.js): its page.
  hierarchy(ms = 30000) {
    return this.cdp.webview(`document.body.dataset.view === 'hierarchy' && !!document.querySelector('#agents .alist')`, ms);
  }
  /** Where the Hierarchy's page starts in the window: the webview over the Hierarchy pane's body. */
  async hierarchyOrigin() {
    const at = await this.cdp.evalWorkbench(`(() => { const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      const body = pane?.querySelector('.pane-body')?.getBoundingClientRect(); if (!body) return null;
      const frame = [...document.querySelectorAll('iframe.webview')].map(f => f.getBoundingClientRect()).find(r => r.width > 0 && r.height > 0 && r.left + r.width / 2 >= body.left && r.left + r.width / 2 <= body.right && r.top + r.height / 2 >= body.top && r.top + r.height / 2 <= body.bottom);
      const r = frame || body; return { x: r.left, y: r.top }; })()`);
    if (!at) throw new Error('The Hierarchy is not open');
    return at;
  }
  /** Whether the Hierarchy has the keyboard: the window's focus is its webview and its page has a row focused. */
  async hierarchyFocused() {
    const own = await this.cdp.evalWorkbench(`(() => { const a = document.activeElement; if (!a || a.tagName !== 'IFRAME') return false;
      const pane = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header')?.textContent.trim() || ''));
      const body = pane?.querySelector('.pane-body')?.getBoundingClientRect(), r = a.getBoundingClientRect(); if (!body) return false;
      return r.left + r.width / 2 >= body.left && r.left + r.width / 2 <= body.right && r.top + r.height / 2 >= body.top && r.top + r.height / 2 <= body.bottom; })()`).catch(() => false);
    if (!own) return false;
    // The row the keys act on: the focused row, or, when the page's body has the keyboard (a redraw
    // replaced the focused row), the row kept as its place (extension/media/agents-list.js).
    return (await this.hierarchy(5000)).eval(`(() => { const a = document.activeElement; if (a?.closest?.('.alist-row')) return true;
      return (!a || a === document.body || a === document.documentElement || a.id === 'agents') && !!document.querySelector('.alist-row[tabindex="0"]'); })()`).catch(() => false);
  }
  /** The Hierarchy's rows as they are drawn: label, description, level, folded or not, selected, its group (the top row above it). */
  async agentRows() {
    const frame = await this.hierarchy(15000).catch(() => null);
    if (!frame) return [];
    return frame.eval(`[...document.querySelectorAll('.alist-row')].map(r => ({ label: r.dataset.label, description: r.dataset.desc || '', level: Number(r.getAttribute('aria-level')),
      expanded: r.getAttribute('aria-expanded'), selected: r.classList.contains('selected'), focused: document.activeElement === r || ([document.body, document.documentElement, document.getElementById('agents'), null].includes(document.activeElement) && r.tabIndex === 0), aria: r.getAttribute('aria-label'), group: r.dataset.group || '', kind: r.dataset.kind }))`).catch(() => []);
  }
  /**
   * A point on a Hierarchy row, in the window: `part` 'row' (its title), 'twistie', or a button's
   * title ('button:Archive'), which shows once the pointer rests on the row. `group` narrows to the
   * rows under a top row ('' for top rows); without it, the last row with that label.
   */
  async agentRowPoint(label, { group, part = 'row', ms = 20000 } = {}) {
    const frame = await this.hierarchy(ms);
    const button = part.startsWith('button:') ? part.slice(7) : '';
    const find = `(() => { const rows = [...document.querySelectorAll('.alist-row')].filter(r => r.dataset.label === ${JSON.stringify(label)} && (${JSON.stringify(group ?? null)} === null || r.dataset.group === ${JSON.stringify(group ?? '')}));
      const r = rows.pop(); if (!r) return null; r.scrollIntoView({ block: 'nearest' });
      const t = ${JSON.stringify(part)} === 'twistie' ? r.querySelector('.alist-twistie') : ${JSON.stringify(button)} ? [...r.querySelectorAll('.alist-action')].find(b => (b.getAttribute('aria-label') || b.title || '').startsWith(${JSON.stringify(button)})) : r.querySelector('.alist-label') || r;
      if (!t) return null; const b = t.getBoundingClientRect(); if (!b.width) return null;
      return { x: ${JSON.stringify(part)} === 'row' ? Math.min(b.left + 40, b.right - 2) : b.left + b.width / 2, y: b.top + b.height / 2 }; })()`;
    let inner;
    if (button) {
      // A row's buttons show while the pointer rests on it.
      const row = await this.agentRowPoint(label, { group, part: 'row', ms });
      await this.cdp.move(row.x, row.y); await delay(300);
    }
    inner = await frame.waitFor(find, ms).catch(() => null);
    if (!inner) throw new Error(`Hierarchy row ${label}${button ? ' button ' + button : part === 'twistie' ? ' chevron' : ''} not found`);
    const at = await this.hierarchyOrigin();
    return { x: at.x + inner.x, y: at.y + inner.y };
  }
  /** Chooses `item` from a Hierarchy row's menu (its right-click menu, drawn in the list's page). */
  async agentRowMenu(label, item, { group } = {}) {
    const frame = await this.hierarchy();
    const pt = await this.agentRowPoint(label, { group });
    await this.cdp.click(pt.x, pt.y, { button: 'right' });
    const inner = await frame.waitFor(`(() => { const b = [...document.querySelectorAll('.menu .menu-item')].find(b => b.offsetParent && (b.querySelector('.menu-label')?.textContent.trim() || '').startsWith(${JSON.stringify(item)}));
      if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + Math.min(r.width / 2, 40), y: r.top + r.height / 2 }; })()`, 10000).catch(() => null);
    if (!inner) throw new Error(`Hierarchy row ${label}: no ${item} in its menu`);
    const at = await this.hierarchyOrigin();
    await this.cdp.click(at.x + inner.x, at.y + inner.y);
  }
  /** What a Hierarchy row's right-click menu offers. */
  async agentRowMenuItems(label, { group } = {}) {
    const frame = await this.hierarchy();
    const pt = await this.agentRowPoint(label, { group });
    await this.cdp.click(pt.x, pt.y, { button: 'right' });
    const items = await frame.waitFor(`(() => { const b = [...document.querySelectorAll('.menu .menu-item')].filter(b => b.offsetParent).map(b => b.querySelector('.menu-label')?.textContent.trim()); return b.length ? b : null; })()`, 10000).catch(() => []);
    await this.cdp.key('Escape');
    return items || [];
  }

  /** Clicks a side-bar Agents row by label (the last match, so agents win over their Needs-you rows); twisty clicks the expander. */
  async clickAgentRow(label, { twisty = false, settle = 700, group } = {}) {
    const pt = await this.agentRowPoint(label, { group, part: twisty ? 'twistie' : 'row' });
    await this.cdp.click(pt.x, pt.y);
    await delay(settle);
  }

  /** Search Agents opens VS Code's input box (AC-264: no Search section in the side bar): waits until its field has the keyboard. */
  async searchFocused(ms = 8000) {
    await this.cdp.waitFor(`(() => { const w = document.querySelector('.quick-input-widget'); const i = w?.querySelector('input'); return !!w && w.style.display !== 'none' && /Search agents/.test(w.querySelector('.quick-input-title')?.textContent || '') && i === document.activeElement; })()`, ms, 'the search box');
  }
  /** What the Agents view's title says beside it while a search or filter narrows the list ("“beta” · 1 match"). */
  agentsDescription() {
    return this.cdp.evalWorkbench(`(() => { const p = [...document.querySelectorAll('.pane')].find(p => /^(Agents|Hierarchy)/.test(p.querySelector('.pane-header .title')?.textContent.trim() || '')); return p?.querySelector('.pane-header .description')?.textContent.trim() || ''; })()`);
  }

  /** Selects an agent by run id (its task's title) in the side bar. */
  async selectRun(runId, opts) {
    const st = this.ctl('state');
    const run = st.runs.find(r => r.id === runId);
    const task = run && st.tasks.find(t => t.id === run.task_id);
    if (!task) throw new Error('unknown run ' + runId);
    return this.selectAgent(task.title, { ...opts, runId });
  }

  /** The selected native Agent, excluding grid copies; optional tabs use the real view controls. */
  async agentView(runId, { view, ms = 30000 } = {}) {
    const frame = await this.cdp.webview(`document.body.dataset.embedded !== 'true' && document.body.dataset.runId === ${JSON.stringify(runId)} && !!document.getElementById('view-mode')`, ms);
    await frame.waitFor(`document.body.dataset.rendererState === 'ready'`, ms);
    if (view) {
      if (await frame.eval(`document.body.dataset.view !== ${JSON.stringify(view)}`)) await frame.eval(`document.querySelector('#view-mode [data-view=' + ${JSON.stringify(JSON.stringify(view))} + ']').click()`);
      await frame.waitFor(`document.body.dataset.view === ${JSON.stringify(view)}`, ms);
    }
    return frame;
  }

  /**
   * The window's own line (home's composer note; notice-center.js `say`) once it matches `pattern`
   * (a RegExp literal as text), or null. Home is opened first when it is not on screen: the line
   * waits for it.
   */
  async windowLine(pattern, ms = 20000) {
    const home = `document.body.dataset.gridOnly !== '1' && !!document.querySelector('.composer-note')`;
    const view = await this.editorView(home, 5000).catch(async () => { await this.cdp.command('Overseer: Open Overseer View'); return this.editorView(home, ms); });
    return view.waitFor(`[...document.querySelectorAll('.composer-note')].map(n => n.textContent).find(t => ${pattern}.test(t)) || null`, ms).catch(() => null);
  }

  /** The Overseer editor view (chat, composer or grid) once it is ready. */
  editorView(extra = 'true', ms = 30000) {
    return this.cdp.webview(`document.body.dataset.ready === '1' && !!document.querySelector('.view-chat') && (${extra})`, ms);
  }

  /**
   * A second window on this Session's daemon. In VS Code: a second isolated profile joined to the
   * same fixture daemon. The standalone app gives every profile its own private daemon (it refuses
   * a shared one by design), so there the owner's way to have two windows on one daemon is a second
   * window of the same app and profile: New Window from the first window. That window shares the
   * first window's settings and extensions, opens without a folder, and its webview lookups stay
   * inside it, so a check of the second window can never read the first one's views.
   */
  secondWindow(name) {
    if (!this.standalone) { const other = new Session(name); other.home = this.home; return other; }
    this.hasSecondWindow = true;
    if (this.cdp) this.cdp.ownWindowOnly = true;
    const w = Object.create(Session.prototype);
    Object.assign(w, { name, primary: this, secondWindow: true, root: this.root, home: this.home, profile: this.profile, extensions: this.extensions,
      standalone: this.standalone, privateRuntime: this.privateRuntime, temporarySecrets: this.temporarySecrets, log: [], shot: 0, words: new Map(),
      evidence: path.join(uiEvidenceRoot(), name) }, secondWindowMethods);
    fs.rmSync(w.evidence, { recursive: true, force: true });
    fs.mkdirSync(w.evidence, { recursive: true });
    sessions.add(w);
    return w;
  }

  /** Absolute page coordinates of an element inside a webview frame, once it has stopped moving:
   *  a click aimed while a view is still settling (the review arriving, columns resizing, a
   *  composer rendering its choices) would land where the element was, not where it is (AC-149).
   *  With `hit`, the point must also reach the element itself (nothing drawn over it), and the
   *  wait is `hit` ms: for a control whose card a host refresh rebuilds and moves. */
  async webviewPoint(frame, selector, { hit = 0 } = {}) {
    let last;
    const end = Date.now() + (hit || 12 * 120); // retain the original layout observation budget
    do {
      let p;
      try { p = await this.webviewPointOnce(frame, selector, { hit: !!hit }); }
      catch (error) {
        if (error.message !== 'element not found ' + selector) throw error;
        // A semantic host refresh may replace the target between readiness and
        // measurement. Observe attachment again, never repeat a pointer action.
        p = null;
      }
      if (p && last && Math.abs(p.x - last.x) < 1 && Math.abs(p.y - last.y) < 1) return p;
      last = p;
      // Observe a completed paint in this actual frame instead of charging every
      // stable target a fixed120ms. Coordinates and iframe origin are re-read.
      await frame.eval('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    } while (Date.now() < end);
    throw new Error('Webview target did not stop moving: ' + selector);
  }

  async webviewPointOnce(frame, selector, { hit = false } = {}) {
    const inner = await frame.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; const r = e.getBoundingClientRect(); const x = r.left + Math.min(r.width / 2, 40), y = r.top + Math.min(r.height / 2, 12); return { x, y, w: innerWidth, h: innerHeight, hit: e.contains(document.elementFromPoint(x, y)) }; })()`);
    if (!inner) throw new Error('element not found ' + selector);
    if (hit && !inner.hit) return null;
    const frames = await this.cdp.evalWorkbench(`[...document.querySelectorAll('iframe.webview')].map(f => { const r = f.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, src: f.src }; }).filter(r => r.w > 0 && r.h > 0)`);
    const origin = frame.context.origin || '';
    const match = frames.find(f => origin && f.src.startsWith(origin)) || frames.find(f => Math.abs(f.w - inner.w) < 3 && Math.abs(f.h - inner.h) < 3) || frames[0];
    return { x: match.x + inner.x, y: match.y + inner.y };
  }
}

/** Drives the workbench page `targetId` (one window of an app with several) through `cdp`. */
async function attachPage(cdp, targetId) {
  const { sessionId } = await cdp.call('Target.attachToTarget', { targetId, flatten: true });
  await cdp.call('Runtime.enable', {}, sessionId);
  cdp.workbench = sessionId; cdp.attachedWorkbenchTargetId = targetId; cdp.targets.set(targetId, sessionId);
  await cdp.call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
  await cdp.call('Page.enable', {}, sessionId);
  await cdp.waitFor(`!!document.querySelector('.monaco-workbench .part.activitybar, .monaco-workbench .part.editor')`, 60000, 'workbench of its own window');
}

// What differs for a standalone second window (Session.secondWindow): it has no profile, folder,
// app launch or daemon of its own. Everything else (ctl, screenshots, webview points) is Session's.
const secondWindowMethods = {
  settings() { this.note('second window: the first window\'s profile settings apply'); },
  install() {},
  launch(folder) { this.folder = folder; }, // opened by connect(), from the first window
  async connect() {
    const main = this.primary.cdp;
    if (!main) throw Error('Open the first window before its second window.');
    const pages = async () => (await main.call('Target.getTargets')).targetInfos.filter(t => t.type === 'page' && t.url.includes('workbench'));
    const known = new Set((await pages()).map(t => t.targetId));
    // File: New Window. Through the host probe when the first window has one: a synthetic ⇧⌘N
    // sometimes never reaches the keybinding service of a hidden app (gate).
    if (main.host) await main.command('New Window');
    else { await main.focusWorkbench(); await main.key('n', { meta: true, shift: true }); }
    let page;
    for (const end = Date.now() + 60000; !page && Date.now() < end; await delay(250)) page = (await pages()).find(t => !known.has(t.targetId));
    if (!page) throw Error('The second window did not open.');
    const cdp = await Cdp.connect(this.profile);
    await attachPage(cdp, page.targetId);
    cdp.ownWindowOnly = true;
    // One app opens a folder in one window only; the first window holds this one's folder.
    this.note('second window of the same profile opened, without a folder');
    Object.assign(this, { cdp, primaryCdp: main, targetId: page.targetId });
    return cdp;
  },
  async reload() {
    const before = await this.cdp.evalWorkbench('performance.timeOrigin');
    await this.cdp.command('Developer: Reload Window');
    await this.cdp.waitFor(`performance.timeOrigin > ${before}`, 60000, 'reloaded second window');
    return this.cdp;
  },
  /** Closes only this window; after the first window quit the app, there is nothing left to close. */
  async quit() {
    const cdp = this.cdp; this.cdp = null;
    if (!cdp) return;
    const main = this.primary.cdp;
    if (main && main === this.primaryCdp) {
      try { await cdp.focusWorkbench(); await cdp.key('w', { meta: true, shift: true }); } catch {} // File: Close Window
      const open = async () => (await main.call('Target.getTargets')).targetInfos.some(t => t.targetId === this.targetId);
      if (!await until(async () => !await open(), Boolean, 15000, 250)) this.note('second window did not close');
    }
    try { cdp.close(); } catch {}
  },
};

/**
 * Waits until Overseer: New Agent is enabled, read from its own action in the Agents view title.
 * The command is enabled only in a trusted workspace; right after a relaunch the status bar can
 * read active before the window has settled that, and a palette or shortcut used then loses it.
 */
async function newAgentEnabled(s, ms = 30000) {
  await s.openOverseerView();
  await s.cdp.waitFor(`[...document.querySelectorAll('.pane-header .actions .action-label')].some(a => /^New Agent/.test(a.getAttribute('aria-label') || '') &&
    !a.classList.contains('disabled') && a.getAttribute('aria-disabled') !== 'true')`, ms, 'New Agent enabled');
}

/**
 * Waits for a condition instead of a fixed time (AC-149): calls `get` until `ok(value)` holds or
 * `ms` pass, and returns the last value either way, so the check that follows reports what was
 * there. A loaded machine takes longer to get there; it never makes the check pass sooner.
 */
async function until(get, ok = Boolean, ms = 30000, step = 150) {
  const end = Date.now() + ms;
  for (;;) {
    let value;
    try { value = await get(); } catch (error) { value = undefined; if (Date.now() > end) throw error; }
    if (ok(value) || Date.now() > end) return value;
    await delay(step);
  }
}

function startMock(root, env = {}) {
  const portFile = path.join(root, 'mock.port');
  const child = cp.spawn(process.execPath, [path.join(repoRoot, 'fixtures/mock-openai/server.js')], { env: { ...process.env, MOCK_PORT: '0', MOCK_PORT_FILE: portFile, MOCK_LOG: path.join(root, 'mock.log'), ...env }, stdio: 'ignore' });
  children.add(child);
  child.on('exit', () => children.delete(child));
  // The port once the server has written it (a loaded machine starts node later than 5 s).
  return { child, port: async () => Number(await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').trim(), Boolean, 30000, 100)) };
}

function openCodeConfig(port) {
  return JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    provider: { mock: { npm: '@ai-sdk/openai-compatible', name: 'Mock (deterministic fixture)', options: { baseURL: `http://127.0.0.1:${port}/v1` }, models: { 'mock-coder': { name: 'Mock Coder', tool_call: true } } } },
    model: 'mock/mock-coder', small_model: 'mock/mock-coder', autoupdate: false, share: 'disabled',
    agent: { general: { permission: { task: 'allow' } } },
  }, null, 2);
}

/**
 * Writes the mock's OpenCode config into a profile's config folder. OpenCode installs
 * `@opencode-ai/plugin` there from npm in the background, and on a loaded Mac that install froze
 * the session mid-run; the fixture has no plugins, so the folder is marked installed.
 */
function writeOpenCodeConfig(dir, port) {
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ packages: { '': { dependencies: { '@opencode-ai/plugin': '*' } } } }));
  fs.writeFileSync(path.join(dir, 'opencode.json'), openCodeConfig(port));
}

function latestVsix() {
  const supplied = process.env.OVERSEER_TEST_UI_VSIX;
  if (supplied) {
    if (!path.isAbsolute(supplied) || !fs.statSync(supplied).isFile()) throw new Error('Expected an absolute path to the release test VSIX');
    return testBuild(supplied);
  }
  const dir = path.join(repoRoot, 'extension');
  const vsix = fs.readdirSync(dir).filter(f => f.endsWith('.vsix')).sort().pop();
  if (!vsix) throw new Error('Build the VSIX first: node extension/scripts/package.js --test-hooks');
  return testBuild(path.join(dir, vsix));
}
/** Scenarios steer the daemon with OVERSEER_TEST_* hooks, which only a test build reads. */
function testBuild(vsix) {
  const listing = require('child_process').spawnSync('unzip', ['-Z1', vsix], { encoding: 'utf8' });
  if (listing.status === 0 && !listing.stdout.split('\n').includes('extension/bin/test-hooks')) {
    throw new Error(`${vsix} is a release build, which ignores OVERSEER_TEST_* hooks; build it with node extension/scripts/package.js --test-hooks`);
  }
  return vsix;
}

/** The one accounts tree's rows in a frame, as plain records (any page that draws account-tree.js). */
const ACCOUNT_ROWS = `[...document.querySelectorAll('#accounts .atree-row')].filter(r => r.offsetParent).map(r => ({ level: Number(r.getAttribute('aria-level')), id: r.dataset.row, label: (r.querySelector('.atree-label')?.textContent || '').trim(), description: (r.querySelector('.atree-desc')?.textContent || '').trim(), checked: r.querySelector('.atree-check') ? r.querySelector('.atree-check').getAttribute('aria-checked') === 'true' : null, dim: r.classList.contains('dim'), expanded: r.getAttribute('aria-expanded') }))`;
module.exports = { installVsix, Session, makeRepo, snapshotTree, startMock, openCodeConfig, writeOpenCodeConfig, latestVsix, git, delay, until, repoRoot, uiEvidenceRoot, newAgentEnabled, ACCOUNT_ROWS };
