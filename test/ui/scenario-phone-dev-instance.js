// ON SCREEN — AC-210 native iOS proof: a debug phone is pinned to dev A while a standard gateway
// and dev B are also live. Fixture agents only; the installed Overseer and owner logins are unused.
const assert = require('assert');
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { pathToFileURL } = require('url');

const { makeRepo, repoRoot, delay, uiEvidenceRoot } = require('./harness');
const { freePort } = require('./ref-phone');
const { validateNativeIsolationProof } = require('./phone-dev-instance-proof');
const {
  createNativeProofCleanup,
  installSignalCleanup,
  isolatedEnvironment,
} = require('./phone-dev-instance-lifecycle');

const DEV = path.join(repoRoot, 'scripts/dev');
const LAB = path.join(repoRoot, 'phone/e2e/lab.mjs');
const FLOW = path.join(repoRoot, 'phone/e2e/flows/dev-instance.yaml');
let BIN = path.join(repoRoot, 'target/debug/overseerd');
const EVIDENCE = path.join(uiEvidenceRoot(), process.env.OVERSEER_PHONE_DEV_PLATFORM==='android'?'phone-dev-instance-android':'phone-dev-instance');
const BUNDLE = 'com.beelol.overseer.phone';
const MAX = 64 * 1024 * 1024;

function call(socket, method, params = {}) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    let buffer = '';
    client.setEncoding('utf8');
    client.on('connect', () => client.write(`${JSON.stringify({ id: 1, method, params })}\n`));
    client.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      client.destroy();
      const reply = JSON.parse(buffer.slice(0, end));
      reply.error ? reject(new Error(reply.error.message || reply.error.code)) : resolve(reply.result);
    });
    client.on('error', reject);
  });
}

async function until(name, fn, timeout = 60000, signal) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if(signal?.aborted)throw Error(`${name} cancelled after native UI failure`);
    try {
      const value = await fn();
      if (value) return value;
    } catch {}
    await delay(150);
  }
  throw new Error(`${name} did not happen within ${timeout} ms`);
}

function run(command, args, options = {}) {
  const result = cp.spawnSync(command, args, { cwd: repoRoot, env: options.env || process.env, encoding: 'utf8', maxBuffer: MAX });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stdout || ''}${result.stderr || ''}`);
  return result.stdout.trim();
}

function runCaptured(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(command, args, { cwd: options.cwd || repoRoot, env: options.env || process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    options.onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
}

function runtimeVersion(runtime) {
  const match = /iOS-(\d+)-(\d+)/.exec(runtime);
  return match ? [Number(match[1]), Number(match[2])] : [0, 0];
}

function createDisposableSimulator(name) {
  const listed = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'available', '--json']));
  const templates = Object.entries(listed.devices)
    .flatMap(([runtime, devices]) => devices.map(device => ({ ...device, runtime })))
    .filter(device => device.name === 'iPhone 17 Pro' && device.isAvailable && device.runtime.includes('iOS'));
  templates.sort((a, b) => {
    const [aMajor, aMinor] = runtimeVersion(a.runtime);
    const [bMajor, bMinor] = runtimeVersion(b.runtime);
    return bMajor - aMajor || bMinor - aMinor;
  });
  const template = templates[0];
  assert.ok(template, 'an available iPhone 17 Pro simulator template exists');
  assert.ok(template.deviceTypeIdentifier, 'the simulator template names its device type');
  const udid = run('xcrun', ['simctl', 'create', name, template.deviceTypeIdentifier, template.runtime]);
  assert.match(udid, /^[0-9A-F-]{36}$/i, 'simctl returned the disposable simulator UDID');
  return udid;
}

function snapshot(status, devices) {
  return {
    fingerprint: status.fingerprint,
    port: status.port,
    paired: status.paired,
    sessions: status.sessions,
    devices: devices.devices,
    pairingOpen: status.pairing?.open === true,
  };
}

function copyNamedScreenshot(from, to) {
  const stack = [from];
  while (stack.length) {
    const current = stack.pop();
    if (!fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (entry.name === 'dev-a-only-while-standard-code-open.png') {
        fs.copyFileSync(file, to);
        return true;
      }
    }
  }
  return false;
}

function copyLastScreenshot(from, to) {
  const found = [];
  const stack = [from];
  while (stack.length) {
    const current = stack.pop();
    if (!fs.existsSync(current)) continue;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(file);
      else if (entry.name.endsWith('.png')) found.push({ file, mtime: fs.statSync(file).mtimeMs });
    }
  }
  found.sort((a, b) => b.mtime - a.mtime);
  if (!found[0]) return false;
  fs.copyFileSync(found[0].file, to);
  return true;
}

function ownedPhoneGroups(devRoot) {
  if (!fs.existsSync(devRoot)) return [];
  const groups = [];
  for (const entry of fs.readdirSync(devRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(devRoot, entry.name, 'instance.json');
    if (!fs.existsSync(file)) continue;
    const phone = JSON.parse(fs.readFileSync(file, 'utf8')).phone;
    if (!phone?.pid || !phone.process_group || !phone.runner) continue;
    groups.push({ pid: phone.pid, processGroup: phone.process_group, runner: phone.runner });
  }
  return groups;
}

async function waitForOutput(child, output, pattern, timeout) {
  return until(pattern.toString(), () => {
    if (child.exitCode !== null) throw new Error(`phone launcher exited ${child.exitCode}:\n${output.text}`);
    return pattern.test(output.text);
  }, timeout);
}

(async () => {
  const platform=process.env.OVERSEER_PHONE_DEV_PLATFORM||'ios';
  if(!['ios','android'].includes(platform))throw Error('proof platform must be ios or android');
  if (process.platform !== 'darwin') throw new Error('the native iOS proof requires macOS');
  let preparedArtifact=null;
  const artifactSelector=process.env.OVERSEER_ANDROID_PREBUILT_RECEIPT;
  if(artifactSelector){
    if(platform!=='android')throw Error('Prebuilt Android receipt cannot select another platform');
    const {verifyAndroidArtifact}=await import(pathToFileURL(path.join(repoRoot,'phone/scripts/lib/android-artifact.mjs')).href);
    preparedArtifact=verifyAndroidArtifact(artifactSelector,repoRoot);
    BIN=preparedArtifact.daemon;
    const expectedTarget=path.join(preparedArtifact.root,'rust-target'),repoTarget=path.join(repoRoot,'target');
    if(fs.existsSync(repoTarget)){if(fs.realpathSync(repoTarget)!==expectedTarget)throw Error('Foreign runtime target refused');}
    else fs.symlinkSync(expectedTarget,repoTarget,'dir');
  }
  if (!fs.existsSync(BIN)) throw new Error('target/debug/overseerd is missing; run cargo build -p overseerd -p overseer-tui first');
  const temp = fs.realpathSync(fs.mkdtempSync(platform==='android'?'/tmp/ovs-android-ac210-':'/tmp/ovs-phone-dev-'));
  const devRoot = path.join(temp, 'dev');
  const stateFile = path.join(temp, 'standard.json');
  const maestroOut = path.join(temp, 'maestro');
  const systemHome = path.join(temp, 'system-home');
  const simulatorName = platform==='android'?`Overseer_AC210_${crypto.randomBytes(6).toString('hex')}`:`Overseer AC210 ${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(systemHome, { recursive: true });
  const source = run('git', ['rev-parse', '--short=12', 'HEAD']);
  const javaHome = process.env.JAVA_HOME || (platform==='ios'?run('/usr/libexec/java_home', ['-v', '17']):null);
  if(platform==='android'&&(!javaHome||!process.env.ANDROID_HOME))throw Error('Android proof requires explicit JAVA_HOME17 and ANDROID_HOME');
  const isolatedBase = isolatedEnvironment(process.env, systemHome, {
    CI: '1',
    EXPO_UNSTABLE_HEADLESS: '1',
    PATH: `/opt/homebrew/bin:${process.env.PATH}`,
  });
  let baseEnv = {
    ...isolatedBase,
    OVERSEER_DEV_ROOT: devRoot,
    OVERSEER_DEV_MENUBAR: 'off',
    OVERSEER_IOS_SIMULATOR: simulatorName,
    ...(preparedArtifact?{OVERSEER_ANDROID_PREBUILT_RECEIPT:artifactSelector}:{}),
  };
  const standardEnv = { ...isolatedBase, OVERSEER_BIN: BIN };
  const launchTrace=[];
  const dev = (...args) => {launchTrace.push({program:process.execPath,args:[DEV,...args]});return run(process.execPath, [DEV, ...args], { env: baseEnv });};
  const generated = ['ios', 'android', '.expo']
    .map(name => path.join(repoRoot, 'phone', name))
    .filter(file => !fs.existsSync(file));
  fs.rmSync(EVIDENCE, { recursive: true, force: true });
  fs.mkdirSync(EVIDENCE, { recursive: true });
  const log = [];
  const note = (message, value) => {
    const line = `[${new Date().toISOString()}] ${message}${value === undefined ? '' : ` ${JSON.stringify(value)}`}`;
    log.push(line);
    console.log(line);
  };
  let lab = null;
  let phone = null;
  let simulator = null;
  let android = null;
  let flowChild = null;
  const phoneOutput = { text: '' };
  let failure = null;
  const cleanup = createNativeProofCleanup({
    cleanDev: async () => dev('clean', '--all'),
    children: () => [flowChild, phone, lab].filter(Boolean),
    ownedGroups: () => ownedPhoneGroups(devRoot),
    note,
    simulator: () => simulator,
    deleteSimulator: async udid => {
      if(platform==='android'){await android.cleanup();note('disposable Android processes stopped',android.proof);return;}
      cp.spawnSync('xcrun', ['simctl', 'terminate', udid, BUNDLE], { stdio: 'ignore' });
      cp.spawnSync('xcrun', ['simctl', 'shutdown', udid], { stdio: 'ignore' });
      const removed = cp.spawnSync('xcrun', ['simctl', 'delete', udid], { encoding: 'utf8' });
      if (removed.status !== 0) throw new Error(`could not delete disposable simulator ${udid}: ${removed.stderr || removed.error?.message}`);
      note('disposable simulator deleted', { name: simulatorName, udid });
    },
    generatedPaths: generated,
    writeLog: async () => fs.writeFileSync(path.join(EVIDENCE, 'scenario.log'), `${log.join('\n')}\n`),
    temp,
    keepTempOnCleanupError: platform==='android',
  });
  const removeSignalCleanup = installSignalCleanup(cleanup);
  try {
    if(platform==='android'){
      const helpers=await import(pathToFileURL(path.join(repoRoot,'test/ui/phone-dev-android.mjs')).href);
      android=await helpers.createPrivateAndroid({root:temp,env:{...baseEnv,JAVA_HOME:javaHome,ANDROID_HOME:process.env.ANDROID_HOME,OVERSEER_ANDROID_GRADLE_SEED:process.env.OVERSEER_ANDROID_GRADLE_SEED},name:simulatorName,note,evidence:EVIDENCE,onResource:resource=>{android=resource;simulator=resource.target.serial;}});
      baseEnv={...baseEnv,...android.env};
      simulator=android.target.serial;
    }else simulator = createDisposableSimulator(simulatorName);
    note('disposable simulator', { name: simulatorName, udid: simulator });
    const standardPort = await freePort();
    const labOutput = { text: '' };
    lab = cp.spawn(process.execPath, [LAB, 'start', '--port', String(standardPort), '--state', stateFile, '--survive'], {
      cwd: repoRoot,
      env: standardEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    lab.stdout.on('data', chunk => { labOutput.text += chunk; });
    lab.stderr.on('data', chunk => { labOutput.text += chunk; });
    await until('the isolated standard phone lab', () => fs.existsSync(stateFile), 60000);
    const a = JSON.parse(dev('up', '--name', 'a', '--no-build', '--json'));
    const b = JSON.parse(dev('up', '--name', 'b', '--no-build', '--json'));
    const repo = makeRepo(path.join(temp, 'dev-a-repo'), { dirty: false });
    const created = await call(a.socket, 'task.create', {
      repo,
      harness: 'generic',
      program: '/bin/sh',
      args: ['-c', 'printf "dev A only\\n"'],
      prompt: '',
      title: 'DEV A ONLY — native isolation',
    });
    const devRun = created.run.id;
    await until('the dev A fixture agent', async () => /completed|failed/.test((await call(a.socket, 'state')).runs.find(run => run.id === devRun)?.status || ''), 30000);

    const pinA = JSON.parse(dev('phone', '--name', 'a', '--platform', platform, '--dry-run')).pin;
    const pinB = JSON.parse(dev('phone', '--name', 'b', '--platform', platform, '--dry-run')).pin;
    note('dev pins', { a: pinA, b: pinB });

    launchTrace.push({program:process.execPath,args:[DEV,'phone','--name','a','--platform',platform]});
    phone = cp.spawn(process.execPath, [DEV, 'phone', '--name', 'a', '--platform', platform], {
      cwd: repoRoot,
      env: baseEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const phoneLog=(chunk,stream)=>{if(platform==='android'&&phoneOutput.text.length+chunk.length>MAX){phoneOutput.truncated=true;return;}phoneOutput.text+=chunk;stream.write(chunk);};
    phone.stdout.on('data', chunk => phoneLog(chunk,process.stdout));
    phone.stderr.on('data', chunk => phoneLog(chunk,process.stderr));
    await waitForOutput(phone, phoneOutput, new RegExp(`\\([Dd]ebug\\) is open on ${simulatorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 420000);

    if(phoneOutput.truncated)throw Error('Android runner output exceeded bounded proof log');
    if(platform==='android')Object.assign(process.env,android.env);
    else process.env.OVERSEER_IOS_SIMULATOR = simulatorName;
    const deviceModule = await import(pathToFileURL(path.join(repoRoot, 'phone/e2e/device.mjs')).href);
    const device = deviceModule.device(platform);
    assert.strictEqual(device.id, simulator, 'the phone runner and proof use the exact disposable simulator');

    run(process.execPath, [LAB, 'code', stateFile], { env: standardEnv });
    const standardState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const standardBefore = snapshot(await call(standardState.socket, 'gateway.status'), await call(standardState.socket, 'gateway.devices'));
    const standardHome=platform==='android'?fs.realpathSync(standardState.home):standardState.home;
    if(platform==='android'&&(path.dirname(standardHome)!=='/private/tmp'||!path.basename(standardHome).startsWith('ovs-e2e')||fs.statSync(standardHome).uid!==process.getuid()))throw Error('Standard counter snapshot must use this private lab home');
    const counters=()=>JSON.parse(run('/usr/bin/sqlite3',['-readonly',path.join(standardHome,'overseer.sqlite'),"SELECT coalesce(json_group_array(json_object('id',id,'last_counter',last_counter)),'[]') FROM (SELECT id,last_counter FROM devices ORDER BY id)"]));
    if(platform==='android')standardBefore.deviceCounters=counters();
    assert.ok(standardBefore.pairingOpen, 'the standard pairing code is open before dev A pairs');
    const pairA = await call(a.socket, 'gateway.pair_start');
    const confirmAbort=new AbortController();
    const confirm = until('dev A pairing request', async () => {
      const status = await call(a.socket, 'gateway.status');
      const waiting = status.pairing?.waiting?.[0];
      if (!waiting) return false;
      await call(a.socket, 'gateway.pair_confirm', { request: waiting.request, accept: true });
      return waiting.request;
    }, 120000, platform==='android'?confirmAbort.signal:undefined);

    const flowArgs = [
      '--udid', device.id,
      'test', '--debug-output', maestroOut, '--flatten-debug-output',
      '-e', `APP=${BUNDLE}`,
      '-e', 'NAME=Dev A exact isolation',
      '-e', `CODE=${pairA.code}`,
      '-e', `DEV_RUN=${devRun}`,
      '-e', `STANDARD_SHOWCASE=${standardState.runs.showcase}`,
      '-e', `STANDARD_NESTED=${standardState.runs.nested}`,
      '-e', `STANDARD_PERMISSION=${standardState.runs.permission}`,
      FLOW,
    ];
    const flowPromise=platform==='android'?(await import(pathToFileURL(path.join(repoRoot,'test/ui/phone-dev-android.mjs')).href)).pairAndroidUi({android,code:pairA.code,name:'Dev A exact isolation',devRun,standardRuns:Object.values(standardState.runs),evidence:EVIDENCE,note}):runCaptured('maestro',flowArgs,{env:{...baseEnv,JAVA_HOME:javaHome,MAESTRO_CLI_NO_ANALYTICS:'1',MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED:'true'},onSpawn:child=>{flowChild=child;}});
    let flow;
    if(platform==='android'){
      const observed=await Promise.allSettled([flowPromise.catch(error=>{confirmAbort.abort();throw error;}),confirm]);
      if(observed[0].status==='rejected')throw observed[0].reason;
      if(observed[1].status==='rejected')throw observed[1].reason;
      flow=observed[0].value;
    }else [flow]=await Promise.all([flowPromise,confirm]);
    fs.writeFileSync(path.join(EVIDENCE, platform==='android'?'native-ui.log':'maestro.log'), `${flow.stdout || ''}${flow.stderr || ''}`);
    if (flow.status !== 0) {
      copyLastScreenshot(maestroOut, path.join(EVIDENCE, 'failure.png'));
      throw new Error(`the native Maestro flow failed (${flow.status}):\n${flow.stdout || ''}${flow.stderr || ''}`);
    }
    fs.rmSync(path.join(EVIDENCE, 'failure.png'), { force: true });
    const standardAfter = snapshot(await call(standardState.socket, 'gateway.status'), await call(standardState.socket, 'gateway.devices'));
    if(platform==='android')standardAfter.deviceCounters=counters();
    const devAStatus = await call(a.socket, 'gateway.status');
    const scopedPairingKey = device.keys().find(key => key.startsWith(`overseer.instance.dev-a.${pinA.fingerprint}.`) && key.endsWith('.pairing'));
    const proof = {
      source,
      platform,
      ...(preparedArtifact?{artifactReuse:{...preparedArtifact,qualification:'APK/daemon verified; TUI copy-only unqualified',driverLaunchTrace:launchTrace,noDriverTuiCommand:launchTrace.every(x=>!x.args.some(a=>String(a).includes('overseer-tui')))}}:{}),
      simulator: platform==='android'?{...android.proof,udid:simulator}:{name:simulatorName,udid:simulator,disposable:true},
      devA: {
        ...pinA,
        paired: devAStatus.paired,
        sessions: devAStatus.sessions,
        displayedRuns: platform==='android'?flow.displayedRuns:[devRun],
        scopedPairingKey,
      },
      devB: pinB,
      standard: { codeSha256: crypto.createHash('sha256').update(standardState.code).digest('hex'), before: standardBefore, after: standardAfter, ...(platform==='android'?{afterCodeSha256:crypto.createHash('sha256').update(JSON.parse(fs.readFileSync(stateFile,'utf8')).code).digest('hex')}:{}) },
      expected: { devRuns: [devRun], standardRuns: Object.values(standardState.runs) },
    };
    const summary = validateNativeIsolationProof(proof);
    assert.strictEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).code, standardState.code, 'the standard lab retained the same code identity');
    assert.ok(platform==='android'?fs.existsSync(path.join(EVIDENCE,'dev-a-only-while-standard-code-open.png')):copyNamedScreenshot(maestroOut, path.join(EVIDENCE, 'dev-a-only-while-standard-code-open.png')), 'the native screenshot was collected');
    fs.writeFileSync(path.join(EVIDENCE, 'proof.json'), JSON.stringify({ ...proof, summary }, null, 2));
    note('native isolation proof passed', summary);
  } catch (error) {
    failure = error;
    note('ERROR', error.stack || error.message);
  } finally {
    if(platform==='android'){
      try{
        fs.writeFileSync(path.join(EVIDENCE,'phone-launch.log'),phoneOutput.text);
        const buildLog=path.join(repoRoot,'phone/android/build/gradle-debug.log');
        if(fs.existsSync(buildLog))fs.copyFileSync(buildLog,path.join(EVIDENCE,'gradle-debug.log'));
      }catch(error){failure ||= error;note('Android diagnostic retention failed',error.message);}
    }
    try { await cleanup(); } catch (error) { failure ||= error; note('cleanup failed', error.message); }
    removeSignalCleanup();
  }
  if (failure) {
    console.log('SCENARIO FAILED', failure.message);
    process.exit(1);
  }
  console.log('SCENARIO PASSED', EVIDENCE);
})().catch(error => {
  console.error(error.stack || error.message);
  process.exit(1);
});
