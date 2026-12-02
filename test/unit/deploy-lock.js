// Real kernel locking and separate Node processes; no daemon or model.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { acquire } = require('../../scripts/deploy-lock');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-deploy-lock-'));
const file = path.join(root, 'deploy.lock');
const modulePath = path.resolve(__dirname, '../../scripts/deploy-lock');
const probe = () => cp.execFileSync(process.execPath, ['-e', `const release=require(${JSON.stringify(modulePath)}).acquire(${JSON.stringify(file)}); console.log(Boolean(release)); if(release)release();`], { encoding: 'utf8' }).trim();
(async () => {
  try {
    const release = acquire(file);
    assert.equal(typeof release, 'function');
    assert.equal(acquire(file), null, 'separate descriptors contend even in one process');
    assert.equal(probe(), 'false', 'another process cannot acquire a held lock');
    release(); release();
    assert.equal(probe(), 'true', 'closing the descriptor releases the lock');
    assert.ok(fs.existsSync(file), 'the stable inode stays in place');
    const child = cp.spawn(process.execPath, ['-e', `const release=require(${JSON.stringify(modulePath)}).acquire(${JSON.stringify(file)}); if(!release)process.exit(2); console.log('ready'); setInterval(()=>{},1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', data => String(data).includes('ready') ? resolve() : reject(Error('lock holder not ready'))); });
    assert.equal(probe(), 'false');
    child.kill('SIGKILL');
    await new Promise(resolve => child.once('close', resolve));
    assert.equal(probe(), 'true', 'process death releases the kernel lock without stale PID cleanup');
    fs.symlinkSync(file, path.join(root, 'symlink'));
    assert.throws(() => acquire(path.join(root, 'symlink')), /symlink|symbolic|ELOOP/i);
    console.log('PASS exclusive descriptor lock, cross-process contention, release, crash and symlink boundaries');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
