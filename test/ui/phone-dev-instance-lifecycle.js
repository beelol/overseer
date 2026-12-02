const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const BUILD_ENV = new Set([
  'ALL_PROXY',
  'DEVELOPER_DIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOGNAME',
  'NODE_EXTRA_CA_CERTS',
  'NO_PROXY',
  'PATH',
  'SDKROOT',
  'SHELL',
  'SSL_CERT_DIR',
  'SSL_CERT_FILE',
  'TERM',
  'USER',
  'all_proxy',
  'http_proxy',
  'https_proxy',
  'no_proxy',
]);

/** A child environment that cannot fall back to the owner's Overseer state or harness logins. */
function isolatedEnvironment(parent, systemHome, extra = {}) {
  const env = {};
  for (const key of BUILD_ENV) if (parent[key] !== undefined) env[key] = parent[key];
  const temp = path.join(systemHome, 'tmp');
  fs.mkdirSync(temp, { recursive: true });
  return {
    ...env,
    HOME: systemHome,
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    OVERSEER_TEST_SYSTEM_HOME: systemHome,
    ...extra,
  };
}

async function stopChild(child, graceMs = 10_000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const end = Date.now() + graceMs;
  while (child.exitCode === null && child.signalCode === null && Date.now() < end) await delay(50);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  while (child.exitCode === null && child.signalCode === null) await delay(25);
}

function processRow(pid) {
  const listed = cp.spawnSync('ps', ['-p', String(pid), '-o', 'pid=,pgid=,command='], {
    encoding: 'utf8',
  });
  if (listed.error) throw new Error(`could not inspect process ${pid}: ${listed.error.message}`);
  if(listed.status!==0){if(listed.status===1&&!listed.stdout.trim()&&!listed.stderr?.trim())return null;throw new Error(`could not inspect process ${pid}`);}
  if(!listed.stdout.trim())return null;
  const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(listed.stdout.trim());
  if (!match) throw new Error(`could not parse process ownership for ${pid}`);
  return { pid: Number(match[1]), processGroup: Number(match[2]), command: match[3] };
}

// A denied signal probe is not absence. Only a successful, bounded, complete
// numeric census can independently establish that the recorded group is empty.
function groupInventory(processGroup) {
  try {
    const listed=cp.spawnSync('/bin/ps',['-axo','pid=,pgid='],{encoding:'utf8',timeout:5000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});
    if(listed.error||listed.status!==0||listed.signal||typeof listed.stdout!=='string'||typeof listed.stderr!=='string'||listed.stderr.trim())return {complete:false,reason:'ps-failed',status:listed.status,signal:listed.signal,errorCode:listed.error?.code};
    if(!listed.stdout.endsWith('\n'))return {complete:false,reason:'incomplete-output'};
    const seen=new Set(),targetPids=[];let ownRow=false;
    for(const line of listed.stdout.trimEnd().split('\n')){
      const match=/^\s*([0-9]+)\s+([0-9]+)\s*$/.exec(line);if(!match)return {complete:false,reason:'malformed-row'};
      const pid=Number(match[1]),pgid=Number(match[2]);
      if(!Number.isSafeInteger(pid)||!Number.isSafeInteger(pgid)||pid>2147483647||pgid>2147483647||seen.has(pid))return {complete:false,reason:'invalid-or-duplicate-pid'};
      seen.add(pid);if(pid===process.pid)ownRow=true;if(pgid===processGroup)targetPids.push(pid);
    }
    if(!ownRow)return {complete:false,reason:'missing-self-row'};
    return {complete:true,empty:targetPids.length===0,reason:targetPids.length?'present':'empty',targetPids:targetPids.slice(0,32),targetCount:targetPids.length};
  }catch(error){return {complete:false,reason:'spawn-threw',errorCode:error.code};}
}
function probeFailure(error,stage,processGroup,inventory) {
  const diagnostic={stage,signal:stage==='probe-zero'?0:stage,processGroup,code:error.code,census:inventory};
  // Diagnostics inspect only numeric IDs already observed in this owned group.
  // This does not turn a present/uncertain group into permission to signal it.
  if(inventory?.complete&&inventory.targetPids?.length){
    try{
      const states=cp.spawnSync('/bin/ps',['-p',inventory.targetPids.join(','),'-o','pid=,pgid=,stat='],{encoding:'utf8',timeout:5000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
      diagnostic.targetStates=states.status===0&&!states.error&&!states.stderr?.trim()&&typeof states.stdout==='string'&&states.stdout.split('\n').filter(Boolean).every(line=>/^\s*[0-9]+\s+[0-9]+\s+[A-Za-z+<NsEWLXTsVIZU?-]+\s*$/.test(line))?states.stdout.trim().split('\n'):['unavailable'];
    }catch{diagnostic.targetStates=['unavailable'];}
  }
  error.cleanupGroupProbe=diagnostic;
  error.message+=` [owned-group ${JSON.stringify(diagnostic)}]`;
  return error;
}
function processGroupAlive(processGroup) {
  try { process.kill(-processGroup, 0); return true; } catch(error) {
    if(error.code==='ESRCH')return false;
    if(error.code==='EPERM'){
      const inventory=groupInventory(processGroup);
      if(inventory.complete&&inventory.empty)return false;
      throw probeFailure(error,'probe-zero',processGroup,inventory);
    }
    throw error;
  }
}

async function waitForGroupEmpty(processGroup,end) {
  while(true){
    let denied=null;
    try{if(!processGroupAlive(processGroup))return true;}
    catch(error){
      const probe=error.cleanupGroupProbe;
      // A complete, still-present group after a signal may only be waiting for
      // Node's child reaper. Yield conservatively; this grants no new signal.
      if(error.code!=='EPERM'||probe?.stage!=='probe-zero'||!probe.census?.complete||probe.census.empty)throw error;
      denied=error;
    }
    if(Date.now()>=end){if(denied)throw denied;return false;}
    await delay(50);
  }
}

/** Stops only recorded detached phone-runner groups whose live leader still matches its runner. */
async function stopOwnedProcessGroups(groups, note = () => {}, graceMs = 5_000) {
  const current = processRow(process.pid);
  let stopped = 0;
  for (const group of groups) {
    if (!Number.isInteger(group?.pid) || group.pid <= 1 || group.processGroup !== group.pid)
      throw new Error('owned phone process group must name its detached leader');
    if (!group.runner || typeof group.runner !== 'string')
      throw new Error('owned phone process group must name its runner');
    if (current && group.processGroup === current.processGroup)
      throw new Error(`refusing to stop the scenario process group ${group.processGroup}`);
    const leader = processRow(group.pid);
    if(!leader){if(processGroupAlive(group.processGroup))throw new Error(`owned phone process group ${group.processGroup} remains without a verifiable leader`);continue;}
    if (leader.processGroup !== group.processGroup || !leader.command.includes(group.runner))
      throw new Error(`owned phone process group ${group.processGroup} does not match its recorded runner`);
    try { process.kill(-group.processGroup, 'SIGTERM'); } catch (error) {
      if (error.code !== 'ESRCH') throw error.code==='EPERM'?probeFailure(error,'SIGTERM',group.processGroup,groupInventory(group.processGroup)):error;
    }
    const end = Date.now() + graceMs;
    if (!(await waitForGroupEmpty(group.processGroup,end))) {
      try { process.kill(-group.processGroup, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error.code==='EPERM'?probeFailure(error,'SIGKILL',group.processGroup,groupInventory(group.processGroup)):error;
      }
      const killedEnd=Date.now()+graceMs;
      if(!(await waitForGroupEmpty(group.processGroup,killedEnd)))throw new Error(`owned phone process group ${group.processGroup} remains after escalation`);
    }
    stopped += 1;
    note('owned phone process group stopped', { pid: group.pid, processGroup: group.processGroup });
  }
  return stopped;
}

/**
 * One idempotent cleanup path for normal completion, failure and SIGINT/SIGTERM. Callbacks keep
 * the helper testable without Xcode while the scenario supplies the real dev/simctl operations.
 */
function createNativeProofCleanup(options) {
  let pending = null;
  return function cleanup() {
    if (pending) return pending;
    pending = (async () => {
      const errors = [];
      const attempt = async work => {
        try { await work(); } catch (error) { errors.push(error); }
      };
      let ownedGroups = [];
      if (options.ownedGroups) await attempt(() => { ownedGroups = options.ownedGroups(); });
      await attempt(() => options.cleanDev());
      for (const child of options.children()) await attempt(() => stopChild(child));
      await attempt(() => stopOwnedProcessGroups(ownedGroups, options.note));
      const simulator = options.simulator();
      if (simulator) await attempt(() => options.deleteSimulator(simulator));
      if(!errors.length||!options.keepTempOnCleanupError){
        for (const generated of options.generatedPaths) {
          await attempt(() => fs.rmSync(generated, { recursive: true, force: true }));
        }
      }
      await attempt(() => options.writeLog());
      if(!errors.length||!options.keepTempOnCleanupError)await attempt(() => fs.rmSync(options.temp, { recursive: true, force: true }));
      else options.note('private proof cleanup uncertain; ownership state retained',options.temp);
      if (errors.length) {
        const details = errors.map(error => error?.message || String(error)).join('; ');
        throw new AggregateError(errors, `native proof cleanup failed: ${details}`);
      }
    })();
    return pending;
  };
}

/** A caught signal waits for the same cleanup path before the scenario exits. */
function installSignalCleanup(cleanup, proc = process) {
  let caught = false;
  const handlers = new Map();
  for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const handler = () => {
      if (caught) return;
      caught = true;
      cleanup().then(
        () => proc.exit(code),
        error => {
          console.error(error.stack || error.message);
          proc.exit(code);
        },
      );
    };
    handlers.set(signal, handler);
    proc.on(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) proc.off(signal, handler);
  };
}

module.exports = {
  createNativeProofCleanup,
  installSignalCleanup,
  isolatedEnvironment,
  stopChild,
  stopOwnedProcessGroups,
};
