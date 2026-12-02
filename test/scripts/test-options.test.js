const test = require('node:test'), assert = require('node:assert/strict');
const { parse, fixtureEnvironment } = require('../../scripts/test-options');
test('candidate defaults bound UI, Nextest and inherited fixture runtimes', () => {
  assert.deepEqual(parse([]), { serial: false, requestedJobs: 4, jobs: 4, rustJobs: Math.min(12, require('node:os').availableParallelism()), overlap: true, fixtureWorkers: '2', rustFixtureWorkers: '1' });
  assert.equal(parse([], {}, 1).overlap, false);
  assert.equal(parse([], {}, 1).jobs, 1);
  assert.equal(parse(['--jobs=7', '--rust-jobs=3'], {}, 2).jobs, 2);
  assert.equal(parse(['--jobs=7', '--rust-jobs=3'], {}, 2).rustJobs, 3);
  assert.equal(parse(['--jobs=99']).jobs, 8);
  assert.equal(parse(['--rust-jobs=8']).rustJobs, 8, 'the former default remains an explicit diagnostic option');
  assert.equal(parse(['--rust-jobs=16']).jobs, 4, 'Rust capacity never raises native UI concurrency');
});
test('serial explicitly selects Cargo and one UI worker without overlap', () => {
  assert.deepEqual(parse(['--serial']), { serial: true, requestedJobs: 1, jobs: 1, rustJobs: undefined, overlap: false, fixtureWorkers: '2', rustFixtureWorkers: '1' });
  assert.equal(parse(['--serial', '--jobs=1', '--no-overlap']).rustJobs, undefined);
  for (const arg of ['--rust-jobs=1', '--jobs=2', '--overlap']) assert.throws(() => parse(['--serial', arg]), /--serial/);
});
test('overlap opt-out and legacy opt-in preserve explicit worker counts', () => {
  assert.equal(parse(['--no-overlap']).overlap, false);
  assert.equal(parse(['--overlap']).overlap, true);
  assert.equal(parse(['--no-ui']).overlap, false);
  assert.equal(parse(['--jobs=1']).overlap, false);
  assert.throws(() => parse(['--overlap', '--no-overlap']), /conflicts/);
});
test('invalid explicit values fail rather than selecting defaults or being rounded', () => {
  for (const name of ['--jobs', '--rust-jobs']) {
    for (const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '2x', '9007199254740992']) assert.throws(() => parse([`${name}=${value}`]), /positive integer/);
    assert.throws(() => parse([name]), /positive integer/);
    assert.throws(() => parse([`${name}=2`, `${name}=3`]), /once/);
  }
  for (const value of ['', '0', '-2', '1.5', '9007199254740992']) assert.throws(() => parse([], { OVERSEER_TEST_OVERLAP_DAEMON_WORKERS: value }), /positive integer/);
  assert.equal(parse([], { OVERSEER_TEST_OVERLAP_DAEMON_WORKERS: '3' }).fixtureWorkers, '3');
});
test('exclusive runtime environment clears inherited ordinary worker limits', () => {
  assert.deepEqual(fixtureEnvironment('2'), { OVERSEER_TEST_DAEMON_WORKERS: '2', TOKIO_WORKER_THREADS: '2' });
  const exclusive = { TOKIO_WORKER_THREADS: '2', OVERSEER_TEST_DAEMON_WORKERS: '2', ...fixtureEnvironment() };
  assert.equal(exclusive.TOKIO_WORKER_THREADS, undefined);
  assert.equal(exclusive.OVERSEER_TEST_DAEMON_WORKERS, undefined);
});
test('invalid CLI options fail before acquiring the release lock or starting checks', () => {
  const path = require('path'), cp = require('child_process');
  const root = path.resolve(__dirname, '../..');
  const run = cp.spawnSync(process.execPath, ['scripts/test-all', '--jobs=0'], { cwd: root, encoding: 'utf8', timeout: 2000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--jobs requires a positive integer/);
  assert.equal(run.stdout, '');
  const source = require('fs').readFileSync(path.join(root, 'scripts/test-all'), 'utf8');
  assert(source.includes("'test/scripts/test-options.test.js'"), 'the release self-checks must include option boundaries');
});

test('the isolated Node repair preserves runner identity, arguments and timing', () => {
  const runtime = require('../../scripts/test-node-runtime');
  assert(runtime.needsRuntime('darwin','arm64','v24.20.0'));
  assert(!runtime.needsRuntime('darwin','arm64','v24.22.0'));
  assert(!runtime.needsRuntime('linux','arm64','v24.20.0'));
  assert(!runtime.needsRuntime('darwin','x64','v24.20.0'));
  let called;
  const replaced = Error('process replaced');
  const options={platform:'darwin',arch:'arm64',version:'v24.20.0',env:{PATH:'/original',KEEP:'yes'},prepare:()=>'/isolated/node/bin/node',execve:(binary,args,env)=>{called={binary,args,env};throw replaced}};
  assert.throws(()=>runtime.runIfNeeded('/repo/scripts/test-all',['--serial'],1234,options),error=>error===replaced);
  assert.equal(called.binary,'/isolated/node/bin/node');
  assert.deepEqual(called.args,['/isolated/node/bin/node','/repo/scripts/test-all','--serial']);
  assert.equal(called.env.OVERSEER_TEST_RUNTIME_STARTED_MS,'1234');
  assert(called.env.PATH.startsWith('/isolated/node/bin'));
  assert.equal(called.env.KEEP,'yes');
  assert.equal(runtime.runIfNeeded('/script',[],1234,{...options,version:'v24.22.0',prepare:()=>{throw Error('must not install')}}),null);
  assert.throws(()=>runtime.runIfNeeded('/script',[],1234,{...options,execve:()=>{throw Error('exec refused')}}),/exec refused/);
  assert.throws(()=>runtime.runIfNeeded('/script',[],1234,{...options,execve:()=>{}}),/unexpectedly returned/);
});
test('the pinned runtime refuses a changed cached binary', () => {
  const fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
  const runtime=require('../../scripts/test-node-runtime'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-node-check-'));
  try {const file=path.join(dir,'node'),bytes='fixture runtime';fs.writeFileSync(file,bytes);const hash=crypto.createHash('sha256').update(bytes).digest('hex');assert.equal(runtime.verify(file,hash),file);fs.appendFileSync(file,'changed');assert.throws(()=>runtime.verify(file,hash),/checksum mismatch/);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('runtime replacement keeps the actual PID and propagates exit and cancellation', () => {
  if (process.platform === 'win32' || process.platform === 'os400' || typeof process.execve !== 'function') return;
  const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-runtime-exec-'));
  try {
    const target=path.join(directory,'target.js');
    fs.writeFileSync(target,"console.log(JSON.stringify({pid:process.pid,original:Number(process.argv[2]),started:process.env.OVERSEER_TEST_RUNTIME_STARTED_MS}));if(process.argv[3]==='cancel')process.kill(process.pid,'SIGINT');else process.exit(7);");
    const modulePath=require.resolve('../../scripts/test-node-runtime');
    for(const mode of ['exit','cancel']) {
      const script=`require(${JSON.stringify(modulePath)}).runIfNeeded(${JSON.stringify(target)},[String(process.pid),${JSON.stringify(mode)}],1234,{platform:'darwin',arch:'arm64',version:'v24.20.0',prepare:()=>process.execPath});`;
      const result=cp.spawnSync(process.execPath,['-e',script],{encoding:'utf8',timeout:3000});
      assert.ifError(result.error);
      const receipt=JSON.parse(result.stdout.trim());
      assert.equal(receipt.pid,receipt.original,'exec replacement must preserve runner PID');
      assert.equal(receipt.started,'1234');
      if(mode==='exit')assert.equal(result.status,7);else assert.equal(result.signal,'SIGINT');
    }
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
});

// The faster candidate changes ordinary Rust admission/runtime only.
test('Rust fixture runtime is independent of native UI and respects explicit shared overrides', () => {
  assert.equal(parse([], {}, 8, 2).rustJobs, 2);
  assert.equal(parse(['--rust-jobs=8'], {}, 8, 2).rustJobs, 8);
  const shared = parse([], {OVERSEER_TEST_OVERLAP_DAEMON_WORKERS:'3'});
  assert.equal(shared.fixtureWorkers,'3');assert.equal(shared.rustFixtureWorkers,'3');
  const split = parse([], {OVERSEER_TEST_OVERLAP_DAEMON_WORKERS:'3',OVERSEER_TEST_RUST_DAEMON_WORKERS:'1'});
  assert.equal(split.fixtureWorkers,'3');assert.equal(split.rustFixtureWorkers,'1');
  for(const invalid of ['', '0', '-1', '1.5']) assert.throws(()=>parse([], {OVERSEER_TEST_RUST_DAEMON_WORKERS:invalid}),/positive integer/);
  const source=require('fs').readFileSync(require('path').resolve(__dirname,'../../scripts/test-all'),'utf8');
  assert.match(source,/not default\(\)'\], options\.rustFixtureWorkers\);/,'ordinary Rust consumes the independently measured runtime');
  assert.match(source,/fixtureEnvironment\(exclusiveNames\.includes\(name\) \|\| options\.serial \? undefined : options\.fixtureWorkers\)/,'native UI and exclusive fixture boundaries retain their settings');
});


test('an already repaired parent pins PATH children without downloading or replacing itself', t => {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
  const runtime=require('../../scripts/test-node-runtime'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'overseer-child-runtime-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const decoy=path.join(dir,process.platform==='win32'?'node.cmd':'node');
  fs.writeFileSync(decoy,process.platform==='win32'?'@exit /b 87\r\n':'#!/bin/sh\nexit 87\n',{mode:0o700});
  const env={...process.env,PATH:dir+path.delimiter+(process.env.PATH||''),KEEP:'preserved'};
  assert.equal(runtime.runIfNeeded('/unused',[],1234,{platform:'darwin',arch:'arm64',version:'v24.22.0',env,execPath:process.execPath,prepare:()=>assert.fail('already repaired runtime must not download'),execve:()=>assert.fail('already repaired runtime must not replace')}),null);
  const child=cp.spawnSync('node',['-p','JSON.stringify([process.execPath,process.env.KEEP])'],{env,encoding:'utf8'});
  assert.equal(child.status,0,child.stderr);
  assert.deepEqual(JSON.parse(child.stdout),[process.execPath,'preserved']);
  assert(env.PATH.split(path.delimiter).includes(dir),'other tools on the original PATH remain reachable');
  const first=env.PATH;
  runtime.runIfNeeded('/unused',[],1234,{platform:'darwin',arch:'arm64',version:'v24.22.0',env,execPath:process.execPath});
  assert.equal(env.PATH,first,'repeated bootstrap does not grow PATH');
});
