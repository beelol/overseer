// Actual build/verification CLI boundary using a tiny private fixture VSIX.
const assert = require('assert'), fs = require('fs'), net = require('net'), path = require('path'), os = require('os'), cp = require('child_process');
const root = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync('/private/tmp') ? '/private/tmp' : os.tmpdir(), 'ovs-dv-')));
const home = path.join(root, 'home'), repo = path.join(root, 'repo'), remote = path.join(root, 'remote.git'), bin = path.join(root, 'bin');
const statusFile = path.join(root, 'status.json'), installed = path.join(root, 'installed'), socket = path.join(root, 'p.sock');
let server, child;
const git = (...args) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function executable(file, body) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '#!' + process.execPath + '\n' + body, { mode: 0o700 }); }
(async () => {
  try {
    fs.mkdirSync(repo); fs.mkdirSync(home); git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@localhost'); git('config', 'commit.gpgsign', 'false');
    cp.execFileSync('git', ['init', '-q', '--bare', remote]);
    git('remote', 'add', 'origin', 'https://github.com/fixture/overseer.git');
    git('config', `url.${remote}.insteadOf`, 'https://github.com/fixture/overseer.git');
    const scripts = path.join(repo, 'extension/scripts'); fs.mkdirSync(scripts, { recursive: true });
    fs.writeFileSync(path.join(scripts, 'package.js'), `
      const fs=require('fs'), path=require('path'), cp=require('child_process');
      const sha=cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
      const stage=path.resolve('package-stage/extension/bin'); fs.mkdirSync(stage,{recursive:true});
      fs.writeFileSync(path.resolve('package-stage/extension/package.json'),JSON.stringify({publisher:'beelol',name:'overseer',version:'0.1.0'}));
      fs.writeFileSync(path.join(stage,'overseerd-'+process.platform+'-'+process.arch),'#!'+process.execPath+'\\nconsole.log('+JSON.stringify('overseerd 0.1.0 (protocol 1, build '+sha.slice(0,12)+')')+');',{mode:0o700});
      cp.execFileSync('zip',['-qr',path.resolve('extension/fixture.vsix'),'extension'],{cwd:path.resolve('package-stage')});
      fs.writeFileSync(${JSON.stringify(statusFile)},JSON.stringify({sha,statuses:[{id:2,context:'overseer/local-verification',state:'failure'}]}));
    `);
    // Production's binaries come from their own build outputs: inert stand-ins for the helpers' build scripts.
    for (const helper of ['notifier', 'listener', 'menubar']) { fs.mkdirSync(path.join(repo, 'extension', helper), { recursive: true }); fs.writeFileSync(path.join(repo, 'extension', helper, 'build.js'), `const out=process.argv[process.argv.indexOf('--out')+1];require('fs').mkdirSync(require('path').join(out,${JSON.stringify(helper)}+'.app'),{recursive:true});`); }
    fs.writeFileSync(path.join(repo, 'README.md'), 'old build fixture');
    git('add', 'README.md'); git('commit', '-qm', 'old build fixture');
    const old = git('rev-parse', 'HEAD');
    const cache = path.join(root, 'cache', 'build');
    fs.mkdirSync(cache, { recursive: true });
    cp.execFileSync('git', ['init', '-q', cache]);
    cp.execFileSync('git', ['-C', cache, 'fetch', '-q', repo, `${old}:refs/deploy/target`]);
    git('add', '.'); git('commit', '-qm', 'private deploy fixture'); git('push', '-q', 'origin', 'main');
    const commit = git('rev-parse', 'HEAD');
    const shallow = path.join(root, 'shallow-source');
    cp.execFileSync('git', ['clone', '-q', '--depth', '1', '-b', 'main', 'file://' + remote, shallow]);
    const shallowGit = (...args) => cp.execFileSync('git', ['-C', shallow, ...args], { encoding: 'utf8' }).trim();
    shallowGit('remote', 'set-url', 'origin', 'https://github.com/fixture/overseer.git');
    shallowGit('config', `url.${remote}.insteadOf`, 'https://github.com/fixture/overseer.git');
    assert.equal(shallowGit('rev-parse', '--is-shallow-repository'), 'true');
    fs.writeFileSync(statusFile, JSON.stringify({ sha: commit, statuses: [{ id: 1, context: 'overseer/local-verification', state: 'success' }] }));
    executable(path.join(bin, 'gh'), `process.stdout.write(require('fs').readFileSync(${JSON.stringify(statusFile)}));`);
    executable(path.join(bin, 'npm'), 'process.exit(0);');
    // cargo: the release daemon (stamped with OVERSEER_BUILD_COMMIT) and the TUI, in the build clone's target/.
    executable(path.join(bin, 'cargo'), `const fs=require('fs'),path=require('path');const dir=path.resolve('target/release');fs.mkdirSync(dir,{recursive:true});const stamp=process.env.OVERSEER_BUILD_COMMIT;if(stamp)fs.writeFileSync(path.join(dir,'overseerd'),'#!'+process.execPath+'\\nconsole.log('+JSON.stringify('overseerd 0.1.0 (protocol 1, build '+stamp+')')+');',{mode:0o700});else fs.writeFileSync(path.join(dir,'overseer-tui'),'#!/bin/sh\\n',{mode:0o700});`);
    executable(path.join(bin, 'code'), `require('fs').writeFileSync(${JSON.stringify(installed)},'unexpected install'); process.exit(66);`);
    executable(path.join(home, '.vscode/extensions/beelol.overseer-0.1.0/bin', `overseerd-${process.platform}-${process.arch}`), `console.log(process.argv[2]==='socket-path'?${JSON.stringify(socket)}:'overseerd fixture');`);
    const calls = [];
    server = net.createServer(connection => {
      connection.on('error', () => {}); let buffer = '';
      connection.on('data', data => { buffer += data; if (!buffer.includes('\n')) return; const request = JSON.parse(buffer.split('\n')[0]); calls.push(request.method); connection.end(JSON.stringify({ id: request.id, result: request.method === 'hello' ? { pid: 1, protocol: 1, instance: null } : [] }) + '\n'); });
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('OVERSEER_') && key !== 'OVERSEERD'));
    Object.assign(env, { HOME: home, XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), PATH: bin + path.delimiter + process.env.PATH, OVERSEER_CODE: path.join(bin, 'code'), OVERSEER_DEPLOY_CACHE: path.join(root, 'cache') });
    const result = await new Promise((resolve, reject) => {
      child = cp.spawn(process.execPath, [path.resolve(__dirname, '../../scripts/deploy'), '--repo', shallow, '--ref', commit, '--verified-main', commit, '--yes', '--no-wait', '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = ''; child.stdout.on('data', data => out += data); child.stderr.on('data', data => err += data);
      const timer = setTimeout(() => { child.kill(); reject(Error('private verified deploy timed out')); }, 15000);
      child.once('error', reject); child.once('close', code => { clearTimeout(timer); resolve({ code, out, err }); });
    });
    assert.equal(cp.execFileSync('git', ['-C', cache, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), commit, result.err);
    assert.equal(result.code, 1, result.err); assert.match(result.err, /verification failure/i);
    assert.equal(JSON.parse(result.err.trim().split('\n').pop()).error.code, 'verification_failure');
    assert.equal(fs.existsSync(installed), false, 'revoked status must stop before VS Code install');
    assert.equal(JSON.parse(fs.readFileSync(statusFile)).statuses[0].id, 2, 'fixture build must have changed the verification status');
    assert.ok(!calls.includes('daemon.shutdown'), 'no shutdown on revoked verification');
    console.log('PASS exact verification succeeds before build, then revoked status refuses installation');
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
