// STANDALONE-AC-04/13: shared production socket policy in a synthetic private home.
// Usage: node test/standalone/scenario-shared-clients.js <shared-development-build.json> <matching.vsix>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

const bounded = promise => Promise.race([
  promise,
  sleep(10000, null, { ref: false }).then(() => { throw Error('Private fixture RPC timed out'); }),
]);

async function main() {
  const [manifest, vsix] = process.argv.slice(2);
  assert(manifest && vsix, 'Pass the shared development build.json and its matching VSIX.');
  assert.equal(process.platform, 'darwin');
  const source = path.resolve(__dirname, '../..');
  const claudeSource = path.join(source, 'fixtures/fake-harness/claude-fixture.js');
  const build = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.equal(build.connection, 'shared');
  assert.equal(build.distribution, 'development');
  assert.equal(build.instance, 'production');
  assert.equal(build.bundleIdentifier, 'com.beelol.overseer.dev');
  assert.match(build.version, /^\d+\.\d+\.\d+$/);
  const app = fs.realpathSync(path.join(path.dirname(manifest), 'Overseer Dev.app'));
  assert.equal(app, build.app);
  const standaloneExecutable = path.join(app, 'Contents/MacOS/Overseer Dev');
  assert.equal(sha256(standaloneExecutable), build.executableSha256,
    'Standalone executable must match the build manifest');
  assert.equal(sha256(vsix), build.vsixSha256, 'VSIX must match the standalone build manifest');
  const standalone = path.join(app, 'Contents/Resources/app/extensions/overseer');
  const ownerHome = process.env.HOME;
  const root = fs.mkdtempSync('/private/tmp/ovs-sh-');
  const home = path.join(root, 'h');
  const closeGate=path.join(root,'client-close-gate');
  const editor = path.join(home, '.vscode/extensions/beelol.overseer-' + build.version);
  const socket = path.join(home, 'Library/Application Support/Overseer/run/overseerd.sock');
  const { launchQuiet } = require(path.join(source, 'test/ui/quiet-launch.js'));
  const processes = require(path.join(source, 'test/processes.js'));
  const { Cdp } = require(path.join(source, 'test/ui/cdp.js'));
  const evidence = fs.mkdtempSync('/private/tmp/overseer-shared-clients-evidence-');
  const result = { source: build.overseerCommit, vsixSha256: build.vsixSha256,
    executableSha256: build.executableSha256, driverSha256: sha256(__filename),
    fixturePhasePassed: false, fullVerify: false, captures: [], cleanup: [],
    limits: ['Synthetic private HOME and fixture harnesses; no owner accounts, signing or release qualification.'] };
  console.log('Retained evidence: ' + evidence);
  let daemon, clients = [], env;
  const windows = [];
  async function capturePair(stage) {
    for (const [index, window] of windows.entries()) {
      const file = stage + '-' + (window.imported ? 'standalone' : 'vscode') + '-' + index + '.png';
      await window.cdp.screenshot(path.join(evidence, file));
      result.captures.push({ stage, client: window.imported ? 'standalone' : 'vscode', file });
    }
  }
  try {
    assert.notEqual(home, ownerHome);
    assert(Buffer.byteLength(socket) < 100);
    fs.mkdirSync(editor, { recursive: true, mode: 0o700 });
    execFileSync('ditto', ['-x', '-k', vsix, path.join(root, 'unpacked')]);
    fs.cpSync(path.join(root, 'unpacked/extension'), editor, { recursive: true });
    function installFixture(name, source) {
      const executable = path.join(root, name);
      fs.writeFileSync(executable, fs.readFileSync(source, 'utf8').replace(/^#![^\n]+/, '#!' + process.execPath), { mode: 0o700 });
      return executable;
    }
    const claude = installFixture('claude-fixture', claudeSource);
    const codex = installFixture('codex-fixture', path.join(source, 'fixtures/fake-harness/codex-app-fixture.js'));
    fs.mkdirSync(closeGate);fs.writeFileSync(path.join(closeGate,'release'),'initial');
    env = {
      HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: root,
      OVERSEER_CONTINUITY_PROBES: 'off', OVERSEER_PUBLIC_STATUS: 'off', OVERSEER_GATEWAY_MDNS: 'off',
      OVERSEER_CLAUDE_PATH: claude, CLAUDE_FIXTURE_MODE: 'echo', OVERSEER_HARNESS_ENV_PASSTHROUGH: 'CLAUDE_FIXTURE_MODE,CLAUDE_FIXTURE_HANDOFF_GATE', CLAUDE_FIXTURE_HANDOFF_GATE:closeGate, OVERSEER_CODEX_PATH: codex,
      OVERSEER_OPENCODE_PATH: '/nonexistent/fixture-opencode', OVERSEER_OLLAMA_URL: 'http://127.0.0.1:1',
    };
    const binary = root => path.join(root, 'bin', 'overseerd-darwin-' + process.arch);
    assert.equal(sha256(binary(standalone)), sha256(binary(editor)), 'Both packages must contain the same daemon binary');
    for (const extension of [editor, standalone]) {
      assert(!fs.existsSync(path.join(extension, 'bin/overseer-dev-instance')), 'A marked dev daemon cannot serve this fixture');
    }
    const newClients = () => [editor, standalone].map(root => {
      const { DaemonClient } = require(path.join(root, 'src/daemon-client.js'));
      const client = new DaemonClient(binary(root), () => {}, { production: true, env: {
        ...env, OVERSEER_HOME: path.join(home, 'trap'), OVERSEER_SOCKET: path.join(home, 'trap.sock'),
        OVERSEER_INSTANCE: 'dev-trap',
      } });
      assert.equal(client.socketPath(), socket);
      return client;
    });
    async function start() {
      clients = newClients();
      daemon = spawn(binary(standalone), ['serve'], { env, stdio: 'ignore' });
      const deadline = Date.now() + 5000;
      for (;;) {
        assert.equal(daemon.exitCode, null);
        try { await bounded(clients[0].connect()); break; }
        catch (error) {
          if (!['ENOENT', 'ECONNREFUSED'].includes(error.code) || Date.now() >= deadline) throw error;
          await sleep(50);
        }
      }
      await bounded(clients[1].connect());
      const hellos = await bounded(Promise.all(clients.map(client => client.request('hello'))));
      assert(hellos.every(hello => hello.pid === daemon.pid && !hello.instance));
    }
    async function stop(client) {
      const exited = once(daemon, 'close');
      await bounded(client.request('daemon.shutdown'));
      assert.deepEqual(await bounded(exited), [0, null]);
      for (const client of clients) client.dispose();
    }
    await start();
    const repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    const git = (...args) => execFileSync('/usr/bin/git', ['-C', repo, ...args], { env });
    git('init', '-q', '-b', 'main');
    const importProbe = path.join(repo, 'profile-probe.txt');
    fs.writeFileSync(importProbe, 'isolated profile probe\n');
    git('add', 'profile-probe.txt');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'fixture');
    async function createRun(i, observe = true) {
      const created = await bounded(clients[i].request('task.create', {
        repo, workspace_mode: 'worktree', harness: 'generic', program: '/bin/echo', args: ['fixture'], prompt: '', title: 'shared-client-' + i,
      }));
      if (observe) assert((await bounded(clients[1 - i].request('state'))).runs.some(run => run.id === created.run.id));
      const deadline = Date.now() + 10000;
      for (;;) {
        const { runs } = await bounded(clients[i].request('state'));
        const run = runs.find(run => run.id === created.run.id);
        if (run.status === 'completed') break;
        assert(Date.now() < deadline && !['failed', 'interrupted'].includes(run.status), 'fixture run did not complete');
        await sleep(50);
      }
      return created.run.id;
    }
    const cleanupRun = await createRun(0);
    await createRun(1);

    const subscriber = clients[0];
    const disconnected = once(subscriber, 'disconnected');
    subscriber.socket.destroy();
    await bounded(disconnected);
    clearTimeout(subscriber.retry);
    const cursor = subscriber.cursor;
    const missed = await createRun(1, false);
    const replayDatabase=path.join((await bounded(clients[1].request('hello'))).data_dir,'overseer.sqlite');
    assert(fs.realpathSync(replayDatabase).startsWith(home+path.sep),'replay journal must belong to the actual private daemon');
    assert(Number.isSafeInteger(cursor)&&cursor>=0);
    const expectedReplay=JSON.parse(execFileSync('/usr/bin/sqlite3',['-readonly','-json',replayDatabase,'SELECT seq FROM events WHERE seq>'+cursor+' ORDER BY seq'],{env,encoding:'utf8'})||'[]').map(row=>row.seq);
    assert(expectedReplay.length>0,'actual disconnected interval must contain durable events');
    const replayThrough=expectedReplay.at(-1);
    const seen = [];
    subscriber.on('event', event => seen.push(event));
    const replayed = once(subscriber, 'replayed');
    await bounded(subscriber.connect());
    await bounded(replayed);
    assert(seen.every(event => event.seq > cursor));
    assert.equal(new Set(seen.map(event => event.seq)).size, seen.length);
    assert.equal(seen.filter(event => event.run_id === missed && event.kind === 'turn_started').length, 1);
    const actualReplay=seen.filter(event=>event.seq<=replayThrough).map(event=>event.seq);
    assert.deepEqual(actualReplay,expectedReplay,'every durable event in the disconnected interval replays once, without gaps');
    result.eventReplay={after:cursor,through:replayThrough,expectedSeqs:expectedReplay,actualSeqs:actualReplay};
    console.log('The disconnected packaged client replayed the missed fixture turn once from its prior cursor.');
    const accounts = await Promise.all([
      bounded(clients[0].request('profile.create', { name: 'Fixture Codex', harness: 'codex' })),
      bounded(clients[1].request('profile.create', { name: 'Fixture Claude', harness: 'claude' })),
    ]);
    const readManual = client => bounded(client.request('client.preferences.get')).then(value => value.manual);
    for (const [i, harness] of ['codex', 'claude'].entries()) {
      const manual = { account: accounts[i].id, harness, model: '' };
      await bounded(clients[i].request('client.preferences.set', { manual }));
      assert.deepEqual(await readManual(clients[1 - i]), manual);
    }
    const selected = { account: accounts[1].id, harness: 'claude', model: '' };
    const initialPid = daemon.pid;
    await stop(clients[1]);
    await start();
    assert.notEqual(daemon.pid, initialPid);
    for (const client of clients) assert.deepEqual(await readManual(client), selected);
    const stale = { text: 'Synthetic shared routing check', harness: 'codex', profile_id: accounts[0].id };
    const launched = await bounded(clients[0].request('overseer.send', stale));
    assert(launched.run_id);
    async function completedTurns(count) {
      const deadline = Date.now() + 10000;
      for (;;) {
        const { runs } = await bounded(clients[0].request('state', { include_hidden: true }));
        const run = runs.find(run => run.id === launched.run_id);
        const turns = await bounded(clients[0].request('run.turns', { run_id: launched.run_id }));
        assert.equal(run.profile_id, accounts[1].id);
        assert.equal(run.harness, 'claude');
        assert(turns.length <= count);
        if (run.status === 'completed' && turns.length === count && turns.every(turn => turn.status === 'completed')) return;
        assert(Date.now() < deadline && !['failed', 'interrupted'].includes(run.status), 'selected fixture turn did not complete');
        await sleep(50);
      }
    }
    await completedTurns(1);
    const followup = await bounded(clients[1].request('overseer.send', { text: 'Synthetic cross-client follow-up' }));
    assert.equal(followup.run_id, launched.run_id);
    await completedTurns(2);
    const profileImport = require(path.join(source, 'standalone/profile.js'));
    const importSource = path.join(root, 'import-source');
    const importSettings = path.join(importSource, 'settings.json');
    fs.mkdirSync(importSource);
    fs.writeFileSync(importSettings, JSON.stringify({
      'editor.fontSize': 23, 'editor.lineNumbers': 'off',
      'overseer.daemonSocket': '/nonexistent/excluded-profile-socket',
    }));
    const importKeys = path.join(importSource, 'keybindings.json');
    const importExtension = path.join(importSource, 'extensions/fixture.migration-1.0.0');
    const importedKeys = [{ key: 'ctrl+shift+9', command: 'editor.action.commentLine' }];
    fs.writeFileSync(importKeys, JSON.stringify(importedKeys));
    fs.mkdirSync(importExtension, { recursive: true });
    fs.writeFileSync(path.join(importExtension, 'package.json'), JSON.stringify({
      name: 'migration', publisher: 'fixture', version: '1.0.0', license: 'MIT', engines: { vscode: '^1.90.0' },
      main: './index.js',
      activationEvents: ['onCommand:fixture.migration.openFontProbe'],
      contributes: { commands: [{ command: 'fixture.migration.openFontProbe', title: 'Open Isolated Font Probe' }] },
    }));
    const fontProbeAck=path.join(root,'font-probe-opened.json');
    fs.writeFileSync(path.join(importExtension, 'index.js'), `
      const vscode = require('vscode');
      exports.activate = context => {
        context.subscriptions.push(vscode.commands.registerCommand('fixture.migration.openFontProbe', async () => {
          const folder = vscode.workspace.workspaceFolders[0].uri;
          const editor=await vscode.window.showTextDocument(vscode.Uri.joinPath(folder, 'profile-probe.txt'));
          require('fs').writeFileSync(${JSON.stringify(fontProbeAck)},JSON.stringify({file:editor.document.uri.fsPath,activeFile:vscode.window.activeTextEditor?.document.uri.fsPath||null}));
        }));
      };
    `);
    const inventory = directory => fs.readdirSync(directory, { recursive: true }).sort().flatMap(relative => {
      const file = path.join(directory, relative);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) return [[relative, 'symlink', fs.readlinkSync(file)]];
      return stat.isFile() ? [[relative, 'file', sha256(file)]] : [];
    });
    const sourceDigest = inventory(importSource);

    async function openEditor(code, extensions, previous) {
      const root = previous?.root || fs.realpathSync(fs.mkdtempSync('/private/tmp/ovs-ui-'));
      if (!previous) processes.markFolder(root);
      const imported = previous?.imported ?? code === standaloneExecutable;
      const owned = previous || { root, code, imported, extensions: imported ? path.join(root, 'extensions') : extensions };
      if (!previous) {
        windows.push(owned);
        if (imported) {
          owned.app = path.join(root, path.basename(app));
          execFileSync('/bin/cp', ['-cR', app, owned.app]);
          owned.code = path.join(owned.app, path.relative(app, standaloneExecutable));
          assert.equal(sha256(owned.code), build.executableSha256);
        }
      }
      const profile = path.join(root, 'profile');
      fs.mkdirSync(path.join(profile, 'User'), { recursive: true });
      fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
      const settings = path.join(profile, 'User/settings.json');
      if (!previous) fs.writeFileSync(settings, JSON.stringify({
        'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false,
        'window.dialogStyle': 'custom', 'window.menuStyle': 'custom',
        'security.workspace.trust.enabled': false, 'workbench.startupEditor': 'none', 'overseer.sideBar.openOnStartup': false,
      }));
      if (imported && !previous) {
        const options = { sourceUser: importSource, targetProfile: profile };
        const targetDigest = sha256(settings);
        const full = profileImport.preview({ ...options, settings: ['editor.fontSize', 'editor.lineNumbers'] });
        assert.deepEqual(Object.keys(full.settings), ['editor.fontSize', 'editor.lineNumbers']);
        assert.throws(() => profileImport.apply(full, ''), /preview changed/);
        assert.equal(sha256(settings), targetDigest, 'Unconfirmed import preserves the target bytes');
        const partial = profileImport.preview({ ...options, settings: ['editor.fontSize', 'overseer.daemonSocket'] });
        assert.equal(sha256(settings), targetDigest, 'Preview must not write');
        assert.deepEqual(partial.skipped.map(item => item.item), ['overseer.daemonSocket']);
        const applied = profileImport.apply(partial, partial.confirmation);
        assert.deepEqual(applied.settings, ['editor.fontSize']);
        assert.equal(JSON.parse(fs.readFileSync(settings))['editor.lineNumbers'], undefined);
        const accept = profileImport.preview({
          ...options, settings: ['editor.lineNumbers'], keybindings: true,
          sourceExtensions: path.dirname(importExtension), extensions: [path.basename(importExtension)],
        });
        assert.deepEqual(accept.skipped, []);
        const accepted = profileImport.apply(accept, accept.confirmation);
        assert.deepEqual(accepted.settings, ['editor.lineNumbers']);
        assert.deepEqual(accepted.extensions, ['fixture.migration']);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(profile, 'User/keybindings.json'))), importedKeys);
        assert.deepEqual(inventory(path.join(owned.extensions, path.basename(importExtension))), inventory(importExtension));
      }
      const saved = JSON.parse(fs.readFileSync(settings));
      assert.equal(saved['editor.fontSize'], imported ? 23 : undefined);
      assert.equal(saved['overseer.daemonSocket'], undefined);
      assert.equal(saved['editor.lineNumbers'], imported ? 'off' : undefined);
      owned.launch = launchQuiet({ code: owned.code, root, verifyHome: true, note: console.log,
        env: { ...env, OVERSEER_UI_REQUIRE_HIDDEN: '1' },
        args: ['--remote-debugging-port=0', '--new-window', '--user-data-dir', profile,
          '--shared-data-dir', path.join(profile, 'shared-data'), '--extensions-dir', owned.extensions,
          '--skip-welcome', '--skip-release-notes', '--use-inmemory-secretstorage', repo] });
      await owned.launch.ready;
      // The inspector can exist before the final native workbench main frame.
      // Observe actual load completion before binding a CDP target, as the
      // current Session native harness already does; never retry a failed test.
      const loadDeadline=Date.now()+30000;let loadedWindows;
      for(;;){
        loadedWindows=await owned.launch.main("require('electron').BrowserWindow.getAllWindows().filter(w=>!w.isDestroyed()&&w.webContents.getURL().includes('workbench')).map(w=>({id:w.id,loading:w.webContents.isLoadingMainFrame()}))");
        if(Array.isArray(loadedWindows)&&loadedWindows.length&&loadedWindows.every(w=>!w.loading))break;
        if(!Array.isArray(loadedWindows))result.unavailableMainFrameObservations=(result.unavailableMainFrameObservations||0)+1;
        assert(Date.now()<loadDeadline,'actual workbench main frame did not finish loading');await sleep(25);
      }
      (result.workbenchLoads||=[]).push({client:imported?'standalone':'official-vscode',windows:loadedWindows});
      const cdp = await Cdp.connect(profile);
      owned.cdp = cdp;
      await cdp.waitFor("[...document.querySelectorAll('.statusbar-item')].some(e => /Overseer (?:dev-standalone-shell12 )?\\d+ active/.test(e.textContent))",25000,'actual Overseer daemon-backed activation');
      let primary;
      if (imported) {
        // Native startup already owns a primary. Use that actual loaded
        // view for workflow setup instead of racing its focus with a palette.
        primary = await cdp.webview("!!document.querySelector('#home-account')", 25000);
        await primary.waitFor("window.__overseer.state().loaded === true", 25000);
        await primary.eval("window.overseerApi.postMessage({type:'command',command:'overseer.talk'})");
        await primary.waitFor("document.activeElement === document.querySelector('#task')", 25000);
      }
      if (imported) {
        // Open the native editor through the imported fixture extension.
        // This also proves the copied extension can activate after restart.
        // The native startup already opened the actual primary. Migration setup uses
        // its existing command bridge; keyboard palette behavior has separate coverage.
        fs.rmSync(fontProbeAck,{force:true});
        const tabDeadline=Date.now()+15000;
        await primary.eval("window.overseerApi.postMessage({ type: 'command', command: 'fixture.migration.openFontProbe' })");
        const fontProbe = `(() => {
          const groups = [...document.querySelectorAll('.editor-group-container')];
          const group = groups.find(group => [...group.querySelectorAll('.tab[aria-selected="true"], .tab.active')]
            .some(tab => tab.querySelector('.label-name')?.textContent === 'profile-probe.txt'));
          const lines = [...(group?.querySelectorAll('.monaco-editor .view-lines') || [])]
            .find(lines => lines.checkVisibility() && lines.textContent.replace(/\\u00a0/g, ' ').includes('isolated profile probe'));
          return lines && getComputedStyle(lines).fontSize;
        })()`;
        try {
          // A visible tab can precede showTextDocument's completion. Observe the
          // actual imported extension's awaited API result before pointer input.
          for(;;){
            let opened;try{opened=JSON.parse(fs.readFileSync(fontProbeAck,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
            if(opened?.file===importProbe){(result.fontProbeOpens||=[]).push(opened);break;}
            assert(Date.now()<tabDeadline,'imported extension did not finish opening the exact native editor');await sleep(25);
          }
          // Select the real imported editor tab with native pointer input. The
          // primary is a separate pane and may retain focus after the setup message.
          const tabPoint = await cdp.waitFor(`(() => {
            const tab = [...document.querySelectorAll('.tab')].find(tab =>
              tab.checkVisibility() && tab.querySelector('.label-name')?.textContent === 'profile-probe.txt');
            if (!tab) return null;
            const label = tab.querySelector('.label-name'), r = label.getBoundingClientRect();
            // The right pane can clip a long native tab. Its full box center may
            // lie under editor actions; use the visible leading label instead.
            const x = r.left + Math.min(3, r.width / 2), y = r.top + r.height / 2;
            return document.elementFromPoint(x, y)?.closest('.tab') === tab ? {x,y} : null;
          })()`, Math.max(1,tabDeadline-Date.now()), 'actual imported editor tab');
          await cdp.click(tabPoint.x, tabPoint.y);
          await cdp.waitFor(`${fontProbe} === '23px'`, 30000, 'native editor renders the imported font size');
        } catch (error) {
          const observed = await cdp.evalWorkbench(fontProbe).catch(() => null);
          const probeTabs = await cdp.evalWorkbench(`[...document.querySelectorAll('.tab')].filter(tab =>
            tab.querySelector('.label-name')?.textContent === 'profile-probe.txt').map(tab => ({
              selected: tab.getAttribute('aria-selected'), active: tab.classList.contains('active'),
              visible: tab.checkVisibility()
            }))`).catch(() => []);
          throw new Error(`Imported font probe observed ${JSON.stringify({ observed, probeTabs })}`, { cause: error });
        }
      }
      if (primary) await primary.eval("window.overseerApi.postMessage({type:'command',command:'overseer.talk'})");
      else await cdp.command('Overseer: Talk to Overseer');
      return cdp.webview("!!document.querySelector('#home-account')", 25000);
    }
    fs.writeFileSync(path.join(accounts[0].home, 'codex', 'auth.json'), '{}');
    fs.writeFileSync(path.join(accounts[1].home, 'claude', 'fixture-account.json'), JSON.stringify({
      email: 'original@example.test', plan: 'fixture', orgId: 'fixture-claude',
    }));
    for (const profile of accounts) {
      assert((await bounded(clients[0].request('profile.status', { id: profile.id }))).logged_in);
    }
    const official = await openEditor('/Applications/Visual Studio Code.app/Contents/MacOS/Code', path.dirname(editor));
    const shared = await openEditor(standaloneExecutable);
    for (const view of [official, shared]) {
      await view.waitFor("document.querySelector('#home-account')?.title.includes('ori')", 15000);
    }
    console.log('Both hidden packaged workbenches rendered the selected synthetic account.');
    await capturePair('selected-account');
    async function pick(view, id, harnessLabel) {
      await view.eval("document.querySelector('#home-account').click()");
      const group = `[...document.querySelectorAll('.menu-group-toggle')].find(b => b.textContent.includes(${JSON.stringify(harnessLabel)}))`;
      await view.waitFor(`!!(${group})`, 10000);
      await view.eval(`if ((${group}).getAttribute('aria-expanded') === 'false') (${group}).click()`);
      const option = `document.getElementById(${JSON.stringify('overseer-account-' + id)})`;
      const label = await view.waitFor(`(${option})?.checkVisibility() && !(${option}).disabled && (${option}).querySelector('.menu-label').textContent`, 10000);
      await view.eval(`(${option}).click()`);
      return label;
    }
    async function assertSelected(id, label) {
      for (const view of [official, shared]) {
        await view.waitFor(`document.querySelector('#home-account')?.title.includes(${JSON.stringify(label)})`, 15000);
      }
      assert.equal((await readManual(clients[0])).account, id);
    }
    await assertSelected(accounts[0].id, await pick(official, accounts[0].id, 'Codex'));
    await assertSelected(accounts[1].id, await pick(shared, accounts[1].id, 'Claude Code'));
    console.log('Changing the rendered account in either editor updated the other editor and the exact shared profile.');
    async function sendFrom(view, text) {
      await view.eval(`(() => {
        const input = document.querySelector('#task');
        input.value = ${JSON.stringify(text)};
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await view.waitFor("document.querySelector('#start')?.checkVisibility() && !document.querySelector('#start').disabled", 10000);
      await view.eval("document.querySelector('#start').click()");
    }
    async function waitRenderedTurn(matches, count) {
      const deadline = Date.now() + 15000;
      for (;;) {
        const session = await bounded(clients[0].request('overseer.session'));
        if (session.run_id && matches(session.run_id) && session.run_status === 'completed') {
          const { runs } = await bounded(clients[0].request('state', { include_hidden: true }));
          const run = runs.find(run => run.id === session.run_id);
          assert.equal(run.profile_id, accounts[1].id);
          const turns = await bounded(clients[0].request('run.turns', { run_id: run.id }));
          assert(turns.length <= count, 'Rendered send delivered more than once');
          if (turns.length === count && turns.every(turn => turn.status === 'completed')) return run.id;
        }
        assert(Date.now() < deadline, 'Rendered composer did not complete the shared-account turn');
        await sleep(100);
      }
    }
    const text = 'Synthetic rendered shared-account send';
    const before = await bounded(clients[0].request('overseer.session'));
    await sendFrom(official, text);
    const renderedRun = await waitRenderedTurn(id => id !== before.run_id, 1);
    await shared.waitFor(`document.body.textContent.includes(${JSON.stringify(text)})`, 15000);
    const renderedFollowup = 'Synthetic rendered cross-client follow-up';
    await sendFrom(shared, renderedFollowup);
    await waitRenderedTurn(id => id === renderedRun, 2);
    await official.waitFor(`document.body.textContent.includes(${JSON.stringify(renderedFollowup)})`, 15000);
    console.log('Rendered sends from both editors completed on one selected run and appeared in the peer.');
    await capturePair('shared-conversation');

    async function holdActive(view,text){
      fs.rmSync(path.join(closeGate,'release'));
      for(const name of fs.readdirSync(closeGate).filter(name=>name.startsWith('started-')))fs.rmSync(path.join(closeGate,name));
      await sendFrom(view,text);const deadline=Date.now()+15000;
      for(;;){
        const session=await bounded(clients[0].request('overseer.session'));
        const observed=fs.readdirSync(closeGate).filter(name=>name.startsWith('started-')).some(name=>fs.readFileSync(path.join(closeGate,name),'utf8').includes(text));
        if(session.run_id===renderedRun&&session.run_status==='running'&&observed)return session;
        assert(Date.now()<deadline,'actual fixture did not reach its controlled running boundary');await sleep(25);
      }
    }
    async function requireStillActive(client){
      assert.equal((await bounded(client.request('hello'))).pid,daemon.pid);
      const session=await bounded(client.request('overseer.session'));
      assert.equal(session.run_id,renderedRun);assert.equal(session.run_status,'running','closing a client must not stop the active turn');
    }
    const heldAcrossCodeClose='Synthetic active turn across VS Code close';
    await holdActive(shared,heldAcrossCodeClose);
    const closedPeer = windows[0];
    await closedPeer.launch.quit();
    closedPeer.launch.close();
    processes.reap([closedPeer.root]);
    await requireStillActive(clients[1]);
    fs.writeFileSync(path.join(closeGate,'release'),'after-code-close');await waitRenderedTurn(id=>id===renderedRun,3);
    const whileClosed = 'Synthetic rendered follow-up with the peer closed';
    await sendFrom(shared, whileClosed);
    await waitRenderedTurn(id => id === renderedRun, 4);
    assert.equal((await bounded(clients[1].request('hello'))).pid, daemon.pid);
    const rejoined = await openEditor(closedPeer.code, closedPeer.extensions, closedPeer);
    await rejoined.waitFor(`document.body.textContent.includes(${JSON.stringify(whileClosed)})`, 15000);
    console.log('Standalone continued on the same daemon and run while VS Code was closed; VS Code replayed the missing turn on reopen.');
    const heldAcrossNativeClose='Synthetic active turn across standalone close';
    await holdActive(rejoined,heldAcrossNativeClose);
    const closedNative=windows[1];
    await closedNative.launch.quit();closedNative.launch.close();processes.reap([closedNative.root]);
    await requireStillActive(clients[0]);
    fs.writeFileSync(path.join(closeGate,'release'),'after-native-close');await waitRenderedTurn(id=>id===renderedRun,5);
    const whileNativeClosed='Synthetic rendered follow-up with standalone closed';
    await sendFrom(rejoined,whileNativeClosed);await waitRenderedTurn(id=>id===renderedRun,6);
    assert.equal((await bounded(clients[0].request('hello'))).pid,daemon.pid);
    const nativeRejoined=await openEditor(closedNative.code,closedNative.extensions,closedNative);
    await nativeRejoined.waitFor(`document.body.textContent.includes(${JSON.stringify(whileNativeClosed)})`,15000);
    result.clientRejoins=['official-vscode','standalone'];
    result.activeTurnAcrossClientClose={runId:renderedRun,daemonPid:daemon.pid,closedClients:['official-vscode','standalone'],completedTurns:6};
    console.log('VS Code continued on the same daemon/run while standalone closed; standalone replayed its missed turn on reopen.');


    async function startRenderedAgent(clientIndex) {
      const { cdp } = windows[clientIndex];
      await cdp.command('Overseer: New Agent');
      const view = await cdp.webview("document.body.dataset.mode === 'composer' && document.querySelector('#target')?.checkVisibility()", 15000);
      // New Agent has its own remembered defaults, independent of primary chat.
      // Choose this fixture's intended Agent account through the actual picker;
      // primary-route selection must remain unchanged.
      const primaryBefore=await readManual(clients[clientIndex]);
      assert.equal(primaryBefore.account, accounts[1].id);
      await view.waitFor("document.querySelector('#target')?.dataset.target === 'agent'",15000);
      if(clientIndex===0){
        await view.eval("document.querySelector('#target').click()");
        const group="[...document.querySelectorAll('.menu-group-toggle')].find(e=>e.querySelector('.menu-label')?.textContent==='Claude Code')";
        await view.waitFor(`!!(${group})`,10000);
        await view.eval(`if((${group}).getAttribute('aria-expanded')==='false')(${group}).click()`);
        const option=`[...document.querySelectorAll('.menu-agent .menu-item')].filter(e=>e.checkVisibility()&&!e.disabled&&e.querySelector('.menu-label')?.textContent===${JSON.stringify(accounts[1].name)})`;
        await view.waitFor(`(${option}).length===1`,10000);
        await view.eval(`(${option})[0].click();document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));`);
        await view.waitFor(`document.querySelector('#target')?.dataset.target === 'agent' &&
          document.querySelector('#target')?.textContent.includes('Claude Code')`,15000);
      }else{
        // The first real start has now saved the shared Agent route. The peer
        // must inherit it, independently of the primary route, without re-picking.
        const remembered=(await bounded(clients[clientIndex].request('client.preferences.get'))).agent_manual;
        assert.equal(remembered?.account,accounts[1].id,'the peer must remember the first client Agent account');
        assert.equal(remembered?.harness,'claude');
        await view.waitFor("document.querySelector('#target')?.textContent.includes('Claude Code')",15000);
      }
      assert.deepEqual(await readManual(clients[clientIndex]),primaryBefore,'Agent picker cannot retarget primary chat');
      // As in the existing composer contract, choices become remembered defaults
      // only after an actual successful Agent start, not while editing a draft.
      const prompt = `Synthetic direct start from ${clientIndex === 0 ? 'VS Code' : 'standalone'}`;
      await sendFrom(view, prompt);
      const deadline = Date.now() + 20000;
      for (;;) {
        const { runs, workspaces } = await bounded(clients[1 - clientIndex].request('state'));
        const matches = runs.filter(run => run.title === prompt);
        assert(matches.length <= 1, 'Rendered launch created duplicate agents');
        const run = matches[0];
        if (run?.status === 'completed') {
          assert.equal(run.profile_id, accounts[1].id);
          const workspace = workspaces.find(item => item.id === run.workspace_id);
          assert.equal(workspace?.kind, 'worktree');
          assert.equal(fs.realpathSync(workspace.repo_root), fs.realpathSync(repo));
          assert.notEqual(fs.realpathSync(workspace.path), fs.realpathSync(repo));
          const turns = await bounded(clients[1 - clientIndex].request('run.turns', { run_id: run.id }));
          assert.equal(turns.length, 1);
          assert.equal(turns[0].prompt, prompt);
          const agentChoice=(await bounded(clients[clientIndex].request('client.preferences.get'))).agent_manual;
          if(agentChoice?.account!==accounts[1].id||agentChoice?.harness!=='claude'){
            assert(Date.now()<deadline,'successful Agent start did not persist its actual defaults');await sleep(25);continue;
          }
          assert.deepEqual(await readManual(clients[clientIndex]),primaryBefore,'successful Agent start cannot retarget primary chat');
          (result.agentRouteChoices||=[]).push({client:clientIndex,primaryBefore,agentChoice});
          return prompt;
        }
        assert(Date.now() < deadline && !['failed', 'interrupted'].includes(run?.status), `Direct launch did not finish: ${prompt}`);
        await sleep(50);
      }
    }
    const directTitles = [await startRenderedAgent(0), await startRenderedAgent(1)];
    for (const { cdp } of windows) {
      await cdp.command('View: Show Overseer');
      await cdp.waitFor(`(() => {
        const labels = [...document.querySelectorAll('.monaco-list-row .label-name')]
          .filter(label => label.checkVisibility()).map(label => label.textContent.trim());
        return ${JSON.stringify(directTitles)}.every(title => labels.filter(label => label === title).length === 1);
      })()`, 20000, 'both direct agents appear once in the rendered sidebar');
    }
    const sharedHome = fs.realpathSync(path.dirname(path.dirname(socket)));
    const authorities = await Promise.all(clients.map(client => bounded(client.request('hello'))));
    assert(authorities.every(hello => hello.pid === daemon.pid && fs.realpathSync(hello.data_dir) === sharedHome));
    const databases = fs.readdirSync(home, { recursive: true })
      .filter(file => path.basename(file) === 'overseer.sqlite')
      .map(file => fs.realpathSync(path.join(home, file)));
    assert.deepEqual(databases, [path.join(sharedHome, 'overseer.sqlite')]);
    console.log('Both packaged sidebars render both direct agents once and share one daemon PID and database.');
    const removalViews = [];
    for (const { cdp } of windows) {
      await cdp.command('Overseer: Talk to Overseer');
      removalViews.push(await cdp.webview("!!document.querySelector('#home-account')", 15000));
    }

    const accountControl = kind => `[role="dialog"][aria-label="${kind} settings"] [data-account-id="${accounts[1].id}"] input`;
    async function openPolicy(view, kind) {
      const chip = kind === 'Auto routing' ? '[data-chip="auto"]' : '.cont-notice .cont-head';
      await view.eval(`(() => {
        document.querySelectorAll('[popover]:popover-open').forEach(popover => popover.hidePopover());
        [...document.querySelectorAll(${JSON.stringify(chip)})].find(button => button.checkVisibility())?.click();
      })()`);
      await view.waitFor(`!!document.querySelector(${JSON.stringify(accountControl(kind))})?.checkVisibility()`, 15000);
    }
    async function assertPolicy(allowed) {
      for (const view of removalViews) {
        for (const kind of ['Auto routing', 'Continuity']) {
          await openPolicy(view, kind);
          await view.waitFor(`document.querySelector(${JSON.stringify(accountControl(kind))})?.checked === ${allowed}`, 15000);
        }
      }
      for (const client of clients) {
        const { settings } = await bounded(client.request('settings.get'));
        assert.equal(settings.excludedProfiles.includes(accounts[1].id), !allowed);
        assert.equal((await readManual(client)).account, accounts[1].id);
      }
    }
    await assertPolicy(true);
    await openPolicy(removalViews[0], 'Auto routing');
    await removalViews[0].eval(`document.querySelector(${JSON.stringify(accountControl('Auto routing'))}).click()`);
    await assertPolicy(false);
    await openPolicy(removalViews[1], 'Continuity');
    await removalViews[1].eval(`document.querySelector(${JSON.stringify(accountControl('Continuity'))}).click()`);
    await assertPolicy(true);
    for (const view of removalViews) {
      await view.eval(`document.querySelectorAll('[popover]:popover-open').forEach(popover => popover.hidePopover())`);
    }
    console.log('Both editors share Auto and Continuity permissions without changing the manual default.');

    const originalConversation = await bounded(clients[0].request('overseer.session'));
    assert(originalConversation.messages.some(message => message.text === text));
    const database = path.join(sharedHome, 'overseer.sqlite');
    const sqlString = value => "'" + String(value).replaceAll("'", "''") + "'";
    const rows = query => JSON.parse(execFileSync('/usr/bin/sqlite3', ['-readonly', '-json', database, query], { env, encoding: 'utf8' }) || '[]');
    const historyRows = () => rows('SELECT seq,id,ts,source,surface,text FROM overseer_messages WHERE session_id=' + sqlString(originalConversation.id) + ' ORDER BY seq');
    const originalMessages = historyRows();
    assert(originalMessages.some(message => message.text === text));
    const routingBeforeRemoval = (await bounded(clients[0].request('state', { include_hidden: true }))).runs
      .map(run => ({ id: run.id, profile_id: run.profile_id }));
    const exclusionsBeforeRemoval = (await bounded(clients[0].request('settings.get'))).settings.excludedProfiles;
    const officialCdp = windows[0].cdp;
    await officialCdp.command('View: Show Overseer');
    // The Accounts side bar is the one accounts tree (a webview view): the row's own menu.
    await Promise.resolve(officialCdp.host?.begin('overseer.accounts.focus', [])).catch(() => {});
    const accountsFrame = await officialCdp.webview(`document.body.dataset.view === 'accounts' && [...document.querySelectorAll('#accounts .atree-row.atree-account')].some(r => r.querySelector('.atree-label').textContent.trim() === 'Fixture Claude')`, 15000);
    await accountsFrame.eval(`[...document.querySelectorAll('#accounts .atree-row.atree-account')].find(r => r.querySelector('.atree-label').textContent.trim() === 'Fixture Claude').querySelector('.atree-more').click()`);
    await accountsFrame.waitFor(`!!document.getElementById('accounts-menu-overseer-removeAccount')`, 10000, 'account menu');
    await accountsFrame.eval(`document.getElementById('accounts-menu-overseer-removeAccount').click()`);
    const confirm = await officialCdp.waitFor(`(() => {
      const dialog = document.querySelector('.monaco-dialog-box');
      if (!dialog?.textContent.includes('Remove the account Fixture Claude?')) return null;
      const button = [...dialog.querySelectorAll('.monaco-button')].find(b => b.textContent.trim() === 'Remove Account');
      if (!button) return null;
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`, 10000, 'exact fixture removal confirmation');
    await officialCdp.click(confirm.x, confirm.y);
    await officialCdp.waitFor(`!document.querySelector('.monaco-dialog-box')?.checkVisibility()`,
      15000, 'fixture account removal dialog closed');
    const removalDeadline = Date.now() + 10000;
    while ((await bounded(clients[0].request('profile.list'))).some(profile => profile.id === accounts[1].id)) {
      assert(Date.now() < removalDeadline, 'The confirmed account removal did not reach the shared daemon');
      await sleep(100);
    }
    // Current AC107 requires a permitted same-harness fallback, preferring its
    // system account. Preserve the separate explicit-empty/refusal assertions too.
    const fallback = { account: 'system-claude', harness: 'claude', model: '' };
    for (const [index, view] of removalViews.entries()) {
      assert.deepEqual(await readManual(clients[index]), fallback);
      await view.waitFor("document.querySelector('#home-account')?.title.includes(\"Mac's default login\")", 15000);
    }
    assert.deepEqual((await bounded(clients[0].request('settings.get'))).settings.excludedProfiles, exclusionsBeforeRemoval,
      'Account removal does not broaden routing allowances');
    const fallbackText = 'Synthetic permitted fallback check';
    const fallbackTurn = await bounded(clients[1].request('overseer.send', { text: fallbackText }));
    const fallbackDeadline = Date.now() + 15000;
    for (;;) {
      const current = await bounded(clients[0].request('state', { include_hidden: true }));
      for (const before of routingBeforeRemoval) {
        assert.equal(current.runs.find(run => run.id === before.id)?.profile_id, before.profile_id,
          'Fallback must not retarget an existing run');
      }
      const run = current.runs.find(run => run.id === fallbackTurn.run_id);
      assert.equal(run?.profile_id, fallback.account);
      assert.equal(run?.harness, fallback.harness);
      if (run.status === 'completed') break;
      assert(Date.now() < fallbackDeadline && !['failed','interrupted'].includes(run.status), 'Fallback fixture turn did not complete');
      await sleep(50);
    }
    const fallbackConversation = await bounded(clients[0].request('overseer.session'));
    assert(fallbackConversation.messages.some(message => message.text === fallbackText));
    if (fallbackConversation.id !== originalConversation.id) assert(rows('SELECT archived_ms FROM overseer_sessions WHERE id=' + sqlString(originalConversation.id))[0]?.archived_ms > 0, 'The prior account-bound conversation is durably archived');
    assert.deepEqual(historyRows().filter(message => originalMessages.some(before => before.id === message.id)), originalMessages,
      'Account-bound session rotation preserves every prior conversation message');
    console.log('Selected-account removal chose the same permitted system fallback in both clients; the next real fixture turn used it without retargeting old runs or broadening routing allowances.');
    await bounded(clients[0].request('client.preferences.set', { manual: null }));
    for (const [index, view] of removalViews.entries()) {
      await view.waitFor("document.querySelector('#home-account')?.checkVisibility() && document.querySelector('#home-account').title === 'Choose the account Overseer will use.'", 15000);
      assert.equal(await readManual(clients[index]), null, 'Explicit empty choice remains empty in both clients');
      await view.eval("document.querySelector('#home-account').click()");
      await view.waitFor("!!document.querySelector('.menu-group-toggle')?.checkVisibility()", 10000);
      await view.eval("document.querySelector('#home-account').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
      assert.equal(await readManual(clients[index]), null, 'Opening recovery choices must not choose an account');
    }
    await assert.rejects(bounded(clients[1].request('client.preferences.set', {
      manual: { account: accounts[1].id, harness: 'claude', model: '' },
    })), /no longer available/);
    assert.equal(await readManual(clients[0]), null);
    await assert.rejects(bounded(clients[0].request('overseer.send', stale)), /Choose an available account/);
    console.log('Explicit empty choice refused a stale send; a removed account could not be restored.');
    console.log('Both packaged clients saw the exact synthetic default change and removal; a stale account could not be restored.');
    const beforeCleanup = await bounded(clients[0].request('state'));
    const cleanupTask = beforeCleanup.tasks.find(task =>
      task.id === beforeCleanup.runs.find(run => run.id === cleanupRun)?.task_id);
    const workspace = beforeCleanup.workspaces.find(ws => ws.id === cleanupTask?.workspace_id);
    assert.equal(workspace?.kind, 'worktree');
    assert(fs.realpathSync(workspace.path).startsWith(root + path.sep), 'cleanup worktree must be private');
    const canary = path.join(workspace.path, 'uncommitted-cleanup-probe.txt');
    fs.writeFileSync(canary, 'keep this uncommitted fixture file\n');
    const canaryDigest = sha256(canary);
    const branches = git('branch', '--list').toString();
    await bounded(clients[0].request('task.archive', { task_id: cleanupTask.id, archived: true }));
    for (const [index, window] of windows.entries()) {
      const { cdp } = window;
      await cdp.command('Overseer: Clean Up Archived Worktrees…');
      const cancel = await cdp.waitFor(`(() => {
        const dialog = document.querySelector('.monaco-dialog-box');
        if (!dialog?.innerText.includes('With uncommitted work') ||
            !dialog.innerText.includes(${JSON.stringify(cleanupTask.title)})) return null;
        const button = [...dialog.querySelectorAll('.monaco-button')]
          .find(item => item.textContent.trim() === 'Cancel');
        if (!button?.checkVisibility()) return null;
        const bounds = button.getBoundingClientRect();
        return { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 };
      })()`, 15000, 'private archived-worktree preview names uncommitted work');
      await cdp.click(cancel.x, cancel.y);
      await cdp.waitFor(`!document.querySelector('.monaco-dialog-box')?.checkVisibility()`,
        15000, 'cleanup preview closed on Cancel');
      const retained = await bounded(clients[1 - index].request('state'));
      assert(retained.runs.some(run => run.id === cleanupRun && run.status === 'completed'));
      assert(retained.workspaces.some(ws => ws.id === workspace.id && !ws.removed_ms));
      assert.equal(sha256(canary), canaryDigest, 'Cancel must preserve the uncommitted bytes');
      assert.equal(git('branch', '--list').toString(), branches, 'Cancel must preserve branches');
    }
    console.log('Both packaged editors previewed and canceled archived-worktree cleanup without changing the worktree, branches or run.');
    for (const window of windows) {
      await window.launch.quit();
      window.launch.close();
      processes.reap([window.root]);
    }
    await stop(clients[1]);
    await start();
    for (const client of clients) assert.equal(await readManual(client), null);
    for (const window of windows) {
      const reopened = await openEditor(window.code, window.extensions, window);
      await reopened.waitFor(`document.querySelector('#home-account')?.checkVisibility() && document.querySelector('#home-account').title === 'Choose the account Overseer will use.' &&
        document.body.textContent.includes(${JSON.stringify(fallbackText)})`, 15000);
      const persisted = await bounded(clients[0].request('overseer.session'));
      assert.equal(persisted.id, fallbackConversation.id, 'Restart preserves the current fallback conversation');
      assert.deepEqual(historyRows().filter(message => originalMessages.some(before => before.id === message.id)), originalMessages, 'Restart preserves archived conversation history');
    }
    assert.deepEqual(inventory(importSource), sourceDigest, 'The import source must remain unchanged');
    console.log('Both editors reopened their private profiles with conversation retained; the standalone editor rendered its imported font before and after restart.');

    console.log('Both packaged clients retained the selection after restart, then retained its removal across another restart.');
    const [reference, installed] = windows;
    assert(installed.imported && !reference.imported);
    await reference.launch.quit();
    reference.launch.close();
    processes.reap([reference.root]);
    const referenceUser = path.join(reference.root, 'profile/User');
    const referenceFiles = inventory(referenceUser);
    const referenceExtensions = inventory(editor);
    const durableRuns = async () => {
      const state = await bounded(clients[0].request('state'));
      return state.runs.map(({ id, status, task_id }) => [id, status, task_id]).sort();
    };
    const beforeRemoval = await durableRuns();
    await installed.launch.quit();
    installed.launch.close();
    processes.reap([installed.root]);
    const hello = await bounded(clients[0].request('hello'));
    const daemonHome = fs.realpathSync(path.dirname(path.dirname(socket)));
    assert.equal(hello.pid, daemon.pid);
    assert.equal(fs.realpathSync(hello.data_dir), daemonHome);
    assert(daemonHome.startsWith(home + path.sep) && daemon.exitCode === null);
    // Freeze only this fixture's child for the byte comparison. Keep its
    // PID, socket and on-disk SQLite files in place while removing the app.
    assert(daemon.kill('SIGSTOP'), 'pause the owned fixture daemon');
    try {
      const deadline = Date.now() + 5000;
      while (!/^T/.test(execFileSync('/bin/ps', ['-o', 'state=', '-p', String(daemon.pid)], { encoding: 'utf8' }).trim())) {
        assert(Date.now() < deadline, 'fixture daemon did not pause');
        await sleep(25);
      }
      const daemonFiles = inventory(daemonHome);
      assert(daemonFiles.some(([file]) => file === 'overseer.sqlite'), 'snapshot includes the actual fixture database');
      const removal = profileImport.removalPreview({
        app: installed.app, profile: path.join(installed.root, 'profile'),
      }, installed.root, { removeProfile: true });
      const isRunning = () => processes.underRoots([installed.root]).length > 0;
      assert.throws(() => profileImport.remove(removal, '', { isRunning }), /confirming/);
      assert.equal(sha256(installed.code), build.executableSha256, 'Canceled removal preserves the app');
      assert.deepEqual(inventory(daemonHome), daemonFiles, 'Preview and Cancel preserve daemon bytes');
      assert.equal(profileImport.remove(removal, removal.confirmation, { isRunning }).status, 'removed');
      assert.deepEqual(inventory(daemonHome), daemonFiles, 'Confirmed removal preserves daemon bytes');
    } finally {
      daemon.kill('SIGCONT');
    }
    assert(!fs.existsSync(installed.app) && !fs.existsSync(path.join(installed.root, 'profile')));
    assert.deepEqual(inventory(referenceUser), referenceFiles);
    assert.deepEqual(inventory(editor), referenceExtensions);
    assert.deepEqual(await durableRuns(), beforeRemoval);
    assert.equal(sha256(canary), canaryDigest);
    assert.equal((await bounded(clients[0].request('hello'))).pid, daemon.pid);
    const afterRemoval = await openEditor(reference.code, reference.extensions, reference);
    await afterRemoval.waitFor(`document.body.textContent.includes(${JSON.stringify(fallbackText)})`, 15000);
    assert.deepEqual(historyRows().filter(message => originalMessages.some(before => before.id === message.id)), originalMessages, 'App removal preserves archived conversation history');
    assert((await bounded(clients[0].request('state'))).runs.some(run => run.id === cleanupRun));
    console.log('Standalone removal preserved the live daemon and the reference profile, extension and worktree; VS Code reopened the same conversation.');
    clients[0].dispose();
    assert.equal((await bounded(clients[1].request('hello'))).pid, daemon.pid);
    // Close the remaining fixture editor before stopping its daemon: it must not
    // auto-reconnect/start a replacement during the separate offline data action.
    await reference.launch.quit();
    reference.launch.close();
    processes.reap([reference.root]);
    await stop(clients[1]);
    const loginCanary = path.join(home, 'external-login-canary');
    fs.writeFileSync(loginCanary, 'external fixture login stays untouched\n');
    const dataCommand = (...args) => JSON.parse(execFileSync(process.execPath,
      [path.join(source, 'scripts/standalone'), ...args], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    const dataBefore = inventory(daemonHome);
    const dataPreview = dataCommand('preview-data-removal', '--root', path.dirname(manifest), '--data-home', daemonHome);
    assert(dataPreview.runs.some(run => run.id === cleanupRun), 'Data preview names the actual retained run');
    assert(dataPreview.accounts.length > 0 && dataPreview.accounts.every(account => account.id && account.name), 'Data preview names the actual account records');
    assert(dataPreview.worktrees_preserved.some(worktree => canary.startsWith(worktree.name + path.sep)), 'Data preview names the actual preserved dirty worktree');
    assert.deepEqual(inventory(daemonHome), dataBefore, 'Separate data preview/Cancel preserve every original byte');
    const planFile = path.join(root, 'data-preview.json');
    fs.writeFileSync(planFile, JSON.stringify(dataPreview));
    assert.throws(() => dataCommand('remove-data', '--root', path.dirname(manifest), '--plan', planFile, '--confirm', 'wrong-confirmation'));
    assert.deepEqual(inventory(daemonHome), dataBefore, 'Rejected data confirmation preserves every original byte');
    const dataRemoved = dataCommand('remove-data', '--root', path.dirname(manifest), '--plan', planFile, '--confirm', dataPreview.confirmation);
    assert.equal(dataRemoved.status, 'removed');
    assert(!fs.existsSync(path.join(daemonHome, 'overseer.sqlite')));
    assert(!fs.existsSync(path.join(daemonHome, 'profiles')));
    assert.equal(sha256(canary), canaryDigest, 'Confirmed data removal preserves the dirty worktree');
    assert.equal(git('branch', '--list').toString(), branches, 'Confirmed data removal preserves repository branches');
    assert.equal(fs.readFileSync(loginCanary, 'utf8'), 'external fixture login stays untouched\n');
    console.log('Separate packaged data removal named runs, accounts and preserved worktrees; Cancel was byte-identical and confirmation preserved worktree and external-login canaries.');
    console.log('Both packaged production protocol clients share one private daemon, see each other’s runs, and survive the other client closing.');
    result.fixturePhasePassed = true;
  } catch (error) {
    result.failure = { name: error.name, message: error.message, stack: error.stack };
    for (const [index, window] of windows.entries()) {
      try { await window.cdp?.screenshot(path.join(evidence, 'failure-' + index + '.png')); }
      catch (captureError) { result.captureFailure = captureError.message; }
    }
    throw error;
  } finally {
    // Release only this fixture's completion gate even after a failed assertion.
    if(fs.existsSync(closeGate))fs.writeFileSync(path.join(closeGate,'release'),'cleanup');
    for (const window of windows.reverse()) {
      try { await window.launch?.quit(); } catch {}
      window.launch?.close();
      processes.reap([window.root]);
      try {
        const remaining = require('./checked-processes').countOwned(window.root,
          { ...env, HOME: path.join(window.root, 'inventory-home') });
        result.cleanup.push({ scope: window.root, remaining });
        assert.equal(remaining, 0, 'Private editor processes must stop before removing their profile');
        fs.rmSync(window.root, { recursive: true, force: true, maxRetries: 4 });
      } catch (error) { result.cleanup.push({ scope: window.root, failure: error.message }); }
    }
    for (const client of clients) client.dispose();
    if (daemon?.pid && daemon.exitCode === null && daemon.signalCode === null) {
      const closed = once(daemon, 'close');
      daemon.kill('SIGKILL');
      await closed;
    }
    try {
      const remaining = require('./checked-processes').countOwned(root, { ...env, HOME: home });
      result.cleanup.push({ scope: root, remaining });
      assert.equal(remaining, 0, 'Private daemon processes must stop before removing their data');
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    } catch (error) { result.cleanup.push({ scope: root, failure: error.message }); }
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    assert(!result.cleanup.some(item => item.failure), 'Shared-client process cleanup failed; retained exact scopes in result.json');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
