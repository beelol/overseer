'use strict';
const assert = require('assert/strict');
const fs = require('fs/promises');
const path = require('path');
const { promisify } = require('util');
const execFile = promisify(require('child_process').execFile);
const { openDesktop } = require('../../extension/src/desktop-open');

(async () => {
  const root = await fs.mkdtemp('/private/tmp/ovs-desktop-open-');
  try {
    const app = path.join(root, 'Editor 2.app'), project = path.join(root, 'Game with spaces');
    await fs.mkdir(app);
    await fs.mkdir(path.join(project, 'Assets'), { recursive: true });
    await fs.mkdir(path.join(project, 'ProjectSettings'));
    const document = path.join(root, 'sample $(touch nope);.txt');
    await fs.writeFile(document, 'Synthetic document.');
    const log = path.join(root, 'arguments.json'), program = path.join(root, 'launch.cjs');
    await fs.writeFile(program, `const fs=require('fs');fs.writeFileSync(process.env.ARGUMENT_LOG,JSON.stringify(process.argv.slice(2)));if(process.env.FAIL_LAUNCH){process.stderr.write('LaunchServices error -10827');process.exit(1)}process.stdout.write(process.env.BUNDLE_ID||'');if(process.env.SLOW_LAUNCH)setTimeout(()=>{},1000);`);
    let bundle = 'com.unity3d.UnityEditor5.x', fail = false, calls = 0;
    const run = (binary, args, options) => {
      calls++;
      assert(['/usr/bin/open', '/usr/bin/plutil'].includes(binary));
      return execFile(process.execPath, [program, ...args], { ...options, env: { ...process.env, ARGUMENT_LOG: log, BUNDLE_ID: binary.endsWith('plutil') ? bundle : '', FAIL_LAUNCH: fail ? '1' : '' } });
    };
    const options = { trusted: true, platform: 'darwin', run };
    const named = { application: { kind: 'name', value: 'TextEdit' }, path: document };
    assert.match(await openDesktop(named, options), /LaunchServices accepted/);
    assert.deepEqual(JSON.parse(await fs.readFile(log)), ['-a', 'TextEdit', '--', document]);
    await openDesktop({ application: { kind: 'bundle_id', value: 'com.apple.TextEdit' } }, options);
    assert.deepEqual(JSON.parse(await fs.readFile(log)), ['-b', 'com.apple.TextEdit']);
    await openDesktop({ application: { kind: 'path', value: app }, path: project, open_mode: 'unity_project' }, options);
    assert.deepEqual(JSON.parse(await fs.readFile(log)), ['-n', '-a', app, '--args', '-projectPath', project]);
    bundle = 'com.example.Editor';
    await assert.rejects(openDesktop({ application: { kind: 'path', value: app }, path: project, open_mode: 'unity_project' }, options), /requires a Unity editor/);
    const before = calls;
    for (const request of [
      { ...named, args: ['-c', 'exit'] },
      { application: { kind: 'name', value: '--args' } },
      { application: { kind: 'path', value: '/bin/sh' } },
      { ...named, path: 'https://example.com' },
      { ...named, open_mode: 'command' },
      { ...named, open_mode: 'unity_project' },
      { ...named, path: path.join(root, 'missing') },
    ]) await assert.rejects(openDesktop(request, options));
    await assert.rejects(openDesktop(named, { ...options, trusted: false }), /trusted workspace/);
    await assert.rejects(openDesktop(named, { ...options, platform: 'linux' }), /macOS/);
    assert.equal(calls, before, 'refusals never start a process');
    await assert.rejects(openDesktop(named, { ...options, expiresMs: 0 }), /expired before opening/);
    const slow = (binary, args, config) => execFile(process.execPath, [program, ...args], { ...config, timeout: 50, env: { ...process.env, ARGUMENT_LOG: log, SLOW_LAUNCH: '1' } });
    await assert.rejects(openDesktop(named, { ...options, run: slow }), /outcome unknown/);
    fail = true;
    await assert.rejects(openDesktop(named, options), /LaunchServices.*-10827/);
    console.log('Desktop open: local selectors, exact version path, Unity project, trust, injection refusal and real process failures PASS');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
