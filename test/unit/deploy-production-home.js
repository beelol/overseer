// scripts/deploy installs production into its own home (<data>/bin), from the build's own outputs.
// The real deploy CLI against a private HOME, socket and stand-in tools (cargo, helper build scripts, VS Code's CLI) and a
// stand-in daemon that speaks the socket protocol. No real build, no owner state, nothing registered.
const assert = require('assert'), fs = require('fs'), net = require('net'), os = require('os'), path = require('path'), cp = require('child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync('/private/tmp') ? '/private/tmp' : os.tmpdir(), 'ovs-ph-')));
const home = path.join(root, 'home'), repo = path.join(root, 'repo'), tools = path.join(root, 'tools'), socket = path.join(root, 's.sock');
const codeLog = path.join(root, 'code.log'), serveLog = path.join(root, 'serve.log');
const daemonName = `overseerd-${process.platform}-${process.arch}`;
const data = process.platform === 'darwin' ? path.join(home, 'Library/Application Support/Overseer') : path.join(home, 'data/overseer');
const bin = path.join(data, 'bin');
const git = (...args) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
function executable(file, body) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o755 }); }
// The stand-in daemon: socket-path, version, serve (hello with the deploy lease, run.active, the lease's
// prepare/commit/cancel, daemon.shutdown). `broken` never answers.
const daemon = (stamp, from, broken = false) => `
const net=require('net'),fs=require('fs');const cmd=process.argv[2];
if(cmd==='socket-path'){console.log(${JSON.stringify(socket)});process.exit(0);}
if(cmd==='version'){console.log('overseerd 0.1.0 (protocol 1, build ${stamp})');process.exit(0);}
if(cmd!=='serve')process.exit(1);
// Like the real daemon, close the deploy's lock descriptor it was handed (OVERSEER_DEPLOY_FD).
if(process.env.OVERSEER_DEPLOY_FD){try{fs.closeSync(Number(process.env.OVERSEER_DEPLOY_FD));}catch{}}
fs.appendFileSync(${JSON.stringify(serveLog)},JSON.stringify({pid:process.pid,exe:process.argv[1],from:${JSON.stringify(from)},stamp:${JSON.stringify(stamp)}})+'\\n');
if(${broken})process.exit(1);
try{fs.unlinkSync(${JSON.stringify(socket)});}catch{}
// One connection may carry several requests (the deploy lease keeps its connection open).
const server=net.createServer(c=>{c.on('error',()=>{});let b='';c.on('data',d=>{b+=d;let k;while((k=b.indexOf('\\n'))>=0){const r=JSON.parse(b.slice(0,k));b=b.slice(k+1);
 const result=r.method==='hello'?{pid:process.pid,protocol:1,build:${JSON.stringify(stamp)},instance:null,features:{deploy_lease:true}}:r.method==='run.active'?[]:{ok:true};
 c.write(JSON.stringify({id:r.id,result})+'\\n');if(r.method==='daemon.shutdown'||r.method==='daemon.deploy.commit')setTimeout(()=>process.exit(0),50);}});});
server.listen(${JSON.stringify(socket)});`;
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const s = net.createConnection(socket); let b = '';
  s.on('connect', () => s.write(JSON.stringify({ id: 1, method, params }) + '\n'));
  s.on('data', d => { b += d; const k = b.indexOf('\n'); if (k < 0) return; s.destroy(); resolve(JSON.parse(b.slice(0, k)).result); });
  s.on('error', reject);
});
// Started through a shell that exits at once, so the daemon is not this test's child (no zombie).
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const serves = () => fs.existsSync(serveLog) ? fs.readFileSync(serveLog, 'utf8').trim().split('\n').map(JSON.parse) : [];
const history = () => JSON.parse(fs.readFileSync(path.join(data, 'deploys/history.json'), 'utf8'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('OVERSEER_') && k !== 'OVERSEERD'));
Object.assign(env, { HOME: home, XDG_DATA_HOME: path.join(home, 'data'), PATH: tools + path.delimiter + process.env.PATH, OVERSEER_CODE: path.join(tools, 'code'), OVERSEER_DEPLOY_CACHE: path.join(root, 'cache') });
const target = ['--skip-notifier-registration', '--skip-menubar', '--no-wait', '--yes', '--json'];
const deploy = (args, extra = {}) => cp.spawnSync(process.execPath, [path.resolve(__dirname, '../../scripts/deploy'), ...args, ...target], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 60000 });
const commit = message => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
let failures = 0;
const check = (name, fn) => { try { fn(); console.log('ok  ', name); } catch (e) { failures++; console.log('FAIL', name, '\n    ', e.stack.split('\n').slice(0, 4).join('\n     ')); } };
(async () => {
  try {
    // Stand-in tools. cargo writes the release daemon (stamped) and the TUI into target/release.
    executable(path.join(tools, 'npm'), 'process.exit(0);');
    executable(path.join(tools, 'code'), `require('fs').appendFileSync(${JSON.stringify(codeLog)},JSON.stringify(process.argv.slice(2))+'\\n');`);
    executable(path.join(tools, 'cargo'), `const fs=require('fs'),path=require('path');const dir=path.resolve('target/release');fs.mkdirSync(dir,{recursive:true});
const socket=${JSON.stringify(socket)},serveLog=${JSON.stringify(serveLog)};const stamp=process.env.OVERSEER_BUILD_COMMIT;const broken=fs.existsSync('broken');const daemon=${daemon.toString()};
if(process.argv.includes('overseerd'))fs.writeFileSync(path.join(dir,'overseerd'),'#!'+process.execPath+'\\n'+daemon(stamp,'cargo',broken),{mode:0o755});
if(process.argv.includes('overseer-tui'))fs.writeFileSync(path.join(dir,'overseer-tui'),'#!/bin/sh\\n',{mode:0o755});`);
    // The fixture source: a packager whose VSIX carries its own (different) daemon copy, and helper builds honouring --out.
    fs.mkdirSync(repo); git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@localhost'); git('config', 'commit.gpgsign', 'false');
    fs.mkdirSync(path.join(repo, 'extension/scripts'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'extension/scripts/package.js'), `const fs=require('fs'),path=require('path'),cp=require('child_process');
const sha=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim().slice(0,12);const stage=path.resolve('stage/extension/bin');fs.mkdirSync(stage,{recursive:true});
fs.writeFileSync(path.resolve('stage/extension/package.json'),JSON.stringify({publisher:'beelol',name:'overseer',version:'0.1.0'}));
fs.writeFileSync(path.join(stage,${JSON.stringify(daemonName)}),'#!'+process.execPath+'\\nif(process.argv[2]==="version")console.log("overseerd 0.1.0 (protocol 1, build '+sha+')");else process.exit(9);',{mode:0o755});
cp.execFileSync('zip',['-qr',path.resolve('extension/overseer-0.1.0.vsix'),'extension'],{cwd:path.resolve('stage')});`);
    const apps = { notifier: 'Overseer Notifier.app', listener: 'Overseer Listener.app', menubar: 'Overseer Menu.app' };
    for (const [helper, app] of Object.entries(apps)) {
      fs.mkdirSync(path.join(repo, 'extension', helper), { recursive: true });
      fs.writeFileSync(path.join(repo, 'extension', helper, 'build.js'), `const fs=require('fs'),path=require('path');const out=process.argv[process.argv.indexOf('--out')+1];const exe=path.join(out,${JSON.stringify(app)},'Contents/MacOS/helper');fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'#!/bin/sh\\n',{mode:0o755});`);
    }
    fs.writeFileSync(path.join(repo, '.gitignore'), 'stage/\ntarget/\n*.vsix\n');
    const A = commit('A');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b'); const B = commit('B');
    fs.writeFileSync(path.join(repo, 'broken'), ''); const C = commit('C (a daemon that never answers)');

    // No production yet. A first deploy whose daemon never answers leaves nothing behind.
    let r = deploy(['--repo', repo, '--ref', C, '--no-fetch']);
    check('a failed first deploy leaves no production home and records nothing', () => {
      assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /did not answer.*stays where it was found/s);
      for (const name of ['current', daemonName]) assert.ok(!fs.existsSync(path.join(bin, name)), `no ${name} in the home`);
      assert.ok(!fs.existsSync(path.join(data, 'deploys/history.json')), 'nothing recorded');
    });

    r = deploy(['--repo', repo, '--ref', A, '--no-fetch']);
    let out = r.status === 0 ? JSON.parse(r.stdout) : null;
    const hello = await call('hello').catch(() => null);
    check('the first deploy starts production from <data>/bin', () => {
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(hello.build, A.slice(0, 12)); assert.strictEqual(out.restarted, false);
      assert.strictEqual(out.daemon, path.join(bin, daemonName));
      const started = serves().at(-1); assert.strictEqual(started.from, 'cargo', 'the daemon comes from the cargo build, not the VSIX copy');
      assert.strictEqual(started.exe, path.join(bin, daemonName), 'started through the stable link in <data>/bin');
    });
    check('the home holds the build whole: a version folder, current/, and stable links to the daemon and helpers', () => {
      const version = history().at(-1).home_version;
      assert.ok(version && version.endsWith(A.slice(0, 12)), version);
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', version));
      assert.strictEqual(fs.readlinkSync(path.join(bin, daemonName)), path.join('current', daemonName));
      for (const name of ['overseer-tui', ...(process.platform === 'darwin' ? Object.values(apps) : [])]) assert.ok(fs.existsSync(path.join(bin, name)), name);
      assert.deepStrictEqual(fs.readdirSync(path.join(bin, 'versions')).filter(n => n.startsWith('.')), [], 'no staging leftovers');
    });
    check('VS Code is never touched (retired); the menu-bar item points at the home daemon', () => {
      assert.ok(!fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy'), 'utf8').includes('done.vscode'), 'the summary names no VS Code (it printed "VS Code: undefined")');
      assert.ok(!fs.existsSync(codeLog), 'VS Code\'s command line tool was not run');
      if (process.platform === 'darwin') assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data, 'menubar/menubar.json'), 'utf8')).daemon, path.join(bin, daemonName));
      if (process.platform === 'darwin') assert.match(out.app.reason, /standalone\/shell\.js/, 'no app in this fixture: said, not failed');
    });

    r = deploy(['--repo', repo, '--ref', B, '--no-fetch']);
    out = r.status === 0 ? JSON.parse(r.stdout) : null;
    check('a second deploy installs and restarts once, never touching VS Code', () => {
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(!fs.existsSync(codeLog), 'VS Code\'s command line tool was not run'); assert.strictEqual(out.vscode, undefined);
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', history().at(-1).home_version));
      assert.strictEqual(fs.readdirSync(path.join(bin, 'versions')).length, 2, 'the previous version is kept for rollback');
    });
    const pidB = (await call('hello')).pid;
    r = deploy(['--repo', repo, '--ref', C, '--no-fetch']);
    const afterC = await call('hello').catch(() => null);
    check('a new daemon that never answers: current/ goes back to the previous version, which is started again; nothing recorded', () => {
      assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /did not answer.*previous version.*started again/s);
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', history().at(-1).home_version));
      assert.strictEqual(history().length, 2);
      assert.ok(!alive(pidB)); assert.strictEqual(afterC.build, B.slice(0, 12)); assert.strictEqual(serves().at(-1).exe, path.join(bin, daemonName));
    });
    const versionsBefore = fs.readdirSync(path.join(bin, 'versions')).length;
    r = deploy(['--rollback']);
    out = r.status === 0 ? JSON.parse(r.stdout) : null;
    const rolled = await call('hello').catch(() => null);
    check('--rollback switches back to the kept version folder of A (no new copy)', () => {
      assert.strictEqual(r.status, 0, r.stderr);
      assert.strictEqual(rolled.build, A.slice(0, 12));
      assert.strictEqual(out.home_version, history()[0].home_version);
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', history()[0].home_version));
      assert.strictEqual(fs.readdirSync(path.join(bin, 'versions')).length, versionsBefore);
    });
    const st = cp.spawnSync(process.execPath, [path.resolve(__dirname, '../../scripts/deploy'), '--status', '--json'], { env, encoding: 'utf8' });
    check('--status names the daemon in the home and its version', () => {
      const s = JSON.parse(st.stdout); assert.strictEqual(s.daemon, path.join(bin, daemonName)); assert.strictEqual(s.home_version, history()[0].home_version);
    });
    // A deploy recorded before production had its own home (no home_version) is not a rollback target.
    const historyFile = path.join(data, 'deploys/history.json'), kept = fs.readFileSync(historyFile, 'utf8');
    const old = JSON.parse(kept); old.at(-1).previous = 1; delete old[1].home_version; fs.writeFileSync(historyFile, JSON.stringify(old, null, 2));
    r = deploy(['--rollback']);
    check('--rollback refuses a build deployed before production had its own home, and changes nothing', () => {
      assert.notStrictEqual(r.status, 0); assert.match(r.stderr, /before production had its own home/);
      assert.strictEqual(fs.readlinkSync(path.join(bin, 'current')), path.join('versions', history()[0].home_version));
    });
    fs.writeFileSync(historyFile, kept);

    if (process.platform === 'darwin') {
      // The Overseer app, open: a stand-in shell.js whose install records what it was given, a stand-in
      // app process, and the test's app control (quit stops it, open starts it again). Never the
      // owner's app: in a private HOME the deploy addresses only $OVERSEER_TEST_APP_CONTROL.
      fs.rmSync(path.join(repo, 'broken'));
      fs.mkdirSync(path.join(repo, 'standalone'), { recursive: true });
      const installLog = path.join(root, 'app-install.log'), controlLog = path.join(root, 'app-control.log');
      fs.writeFileSync(path.join(repo, 'standalone/shell.js'), `const fs=require('fs');module.exports={base:{url:'https://example.invalid/VSCodium-test.zip',sha256:'0'.repeat(64)},
install({archive,vsix}){const ps=require('child_process').spawnSync('ps',['-axo','command='],{encoding:'utf8'}).stdout;fs.appendFileSync(${JSON.stringify(installLog)},JSON.stringify({archive,vsix,running:ps.includes(${JSON.stringify(path.join(home, 'Applications/Overseer.app/Contents/'))})})+'\\n');return {installedApp:'rebuilt'};}};`);
      const D = commit('D (an app to rebuild)');
      const appExe = path.join(home, 'Applications/Overseer.app/Contents/MacOS/Overseer');
      executable(appExe, 'setInterval(()=>{},1000);');
      const control = path.join(tools, 'app-control');
      executable(control, `const [action,app]=process.argv.slice(2);const cp=require('child_process');require('fs').appendFileSync(${JSON.stringify(controlLog)},action+' '+app+'\\n');
if(action==='quit')cp.spawnSync('pkill',['-TERM','-f',app+'/Contents/MacOS/Overseer']);else cp.spawnSync('/bin/sh',['-c','"$0" </dev/null >/dev/null 2>&1 &',app+'/Contents/MacOS/Overseer']);`);
      const archive = path.join(root, 'cache/vscodium/VSCodium-test.zip'); fs.mkdirSync(path.dirname(archive), { recursive: true }); fs.writeFileSync(archive, 'zip');
      const appRunning = () => cp.spawnSync('pgrep', ['-f', appExe]).status === 0;
      r = deploy(['--repo', repo, '--ref', D, '--no-fetch']);
      out = r.status === 0 ? JSON.parse(r.stdout) : null;
      check('a closed app is rebuilt from the cached pinned archive and not opened', () => {
        assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(out.app.status, 'installed', JSON.stringify(out.app)); assert.ok(!out.app.reopened);
        assert.ok(!appRunning()); assert.ok(!fs.existsSync(controlLog));
      });
      cp.spawnSync('/bin/sh', ['-c', '"$0" </dev/null >/dev/null 2>&1 &', appExe]);
      for (let k = 0; k < 50 && !appRunning(); k++) cp.spawnSync('sleep', ['0.1']);
      r = deploy(['--repo', repo, '--ref', D, '--no-fetch']);
      out = r.status === 0 ? JSON.parse(r.stdout) : null;
      check('in a private HOME without the test control an open app is never asked to quit: left as it is, said', () => {
        assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(out.app.status, 'skipped'); assert.match(out.app.reason, /could not be asked to quit/);
        assert.ok(appRunning(), 'still running'); assert.ok(!fs.existsSync(controlLog));
      });
      fs.rmSync(installLog, { force: true });
      r = deploy(['--repo', repo, '--ref', D, '--no-fetch'], { OVERSEER_TEST_APP_CONTROL: control });
      out = r.status === 0 ? JSON.parse(r.stdout) : null;
      for (let k = 0; k < 50 && !appRunning(); k++) cp.spawnSync('sleep', ['0.1']);
      check('with no runs active an open app is asked to quit, rebuilt once it has quit, and opened again', () => {
        assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(out.app.status, 'installed', JSON.stringify(out.app)); assert.strictEqual(out.app.reopened, true);
        const installs = fs.readFileSync(installLog, 'utf8').trim().split('\n').map(JSON.parse);
        assert.strictEqual(installs.length, 1); assert.strictEqual(installs[0].archive, archive, 'the archive from the deploy cache'); assert.strictEqual(installs[0].running, false, 'rebuilt only after it quit');
        assert.deepStrictEqual(fs.readFileSync(controlLog, 'utf8').trim().split('\n').map(l => l.split(' ')[0]), ['quit', 'open']);
        assert.ok(appRunning(), 'open again');
      });
    }
  } finally {
    try { await call('daemon.shutdown'); } catch {}
    const left = cp.spawnSync('pgrep', ['-f', root], { encoding: 'utf8' }).stdout.split('\n').map(Number).filter(Boolean);
    for (const pid of left) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log(failures ? `${failures} failed` : 'all passed');
  process.exitCode = failures ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
