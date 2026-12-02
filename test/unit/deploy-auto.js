// Real Git/state/kernel-lock controller tests. The private deploy executable is
// an explicit boundary fixture; actual deploy authorization is tested separately.
const assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const { cycle } = require('../../scripts/deploy-auto');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ovs-auto-controller-'));
const fixtures = [];
function fixture(name, changed = 'daemon/source.rs') {
  const home = path.join(root, name), stateDir = path.join(home, 'auto'), repo = path.join(stateDir, 'repository'), remote = path.join(home, 'remote.git');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => cp.execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  cp.execFileSync('git', ['init', '-q', '--bare', remote]);
  // Fixed private fixture settings: one config write replaces five setup-only
  // Git processes. Commits, push/fetch, status and kernel locking remain real.
  fs.appendFileSync(path.join(repo, '.git/config'),
    '\n[user]\n\tname = Fixture\n\temail = fixture@localhost\n[commit]\n\tgpgsign = false\n' +
    '[remote "origin"]\n\turl = https://github.com/fixture/overseer.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n' +
    '[url ' + JSON.stringify(remote) + ']\n\tinsteadOf = https://github.com/fixture/overseer.git\n');
  fs.mkdirSync(path.join(repo, 'daemon'), { recursive: true }); fs.writeFileSync(path.join(repo, 'daemon/source.rs'), 'one'); git('add', '.'); git('commit', '-qm', 'one'); const before = git('rev-parse', 'HEAD');
  fs.mkdirSync(path.dirname(path.join(repo, changed)), { recursive: true }); fs.writeFileSync(path.join(repo, changed), 'two'); git('add', '.'); git('commit', '-qm', 'two'); const commit = git('rev-parse', 'HEAD'); git('push', '-q', 'origin', 'main');
  const productionFile = path.join(home, 'production.json'), controlFile = path.join(home, 'control.json'), statusFile = path.join(home, 'status.json'), callsFile = path.join(home, 'deploy-calls.jsonl');
  const installed = sha => ({ deployed: { commit: sha, build: sha.slice(0, 12) }, running: { pid: 1, build: sha.slice(0, 12) }, installed: `overseerd (build ${sha.slice(0, 12)})` });
  const status = (state, id = 1) => fs.writeFileSync(statusFile, JSON.stringify({ sha: commit, statuses: state ? [{ id, state, context: 'overseer/local-verification' }] : [] }));
  fs.writeFileSync(productionFile, JSON.stringify(installed(before))); fs.writeFileSync(controlFile, JSON.stringify({ mode: 'ready' })); status('success');
  const gh = path.join(home, 'gh'); fs.writeFileSync(gh, '#!' + process.execPath + '\n' + `process.stdout.write(require('fs').readFileSync(${JSON.stringify(statusFile)}));`, { mode: 0o700 });
  const deployScript = path.join(stateDir, 'runner/deploy'); fs.mkdirSync(path.dirname(deployScript), { recursive: true });
  fs.writeFileSync(deployScript, `
    const fs=require('fs'), args=process.argv.slice(2);
    if(args.includes('--status')) {process.stdout.write(fs.readFileSync(${JSON.stringify(productionFile)}));process.exit(0);}
    const control=JSON.parse(fs.readFileSync(${JSON.stringify(controlFile)}));
    fs.writeFileSync(${JSON.stringify(path.join(home, 'environment.json'))},JSON.stringify({home:process.env.HOME,data:process.env.XDG_DATA_HOME,config:process.env.XDG_CONFIG_HOME,cache:process.env.XDG_CACHE_HOME}));
    fs.appendFileSync(${JSON.stringify(callsFile)},JSON.stringify(args)+'\\n');
    if(control.mode==='busy')process.exit(3);
    if(control.mode==='lease-busy'){console.error(JSON.stringify({error:{code:'production_busy'}}));process.exit(1);}
    if(control.mode==='lease-owned'){console.error(JSON.stringify({error:{code:'deployment_in_progress'}}));process.exit(1);}
    if(control.mode==='failed')process.exit(1);
    if(control.mode==='main_changed'){console.error(JSON.stringify({error:{code:'main_changed'}}));process.exit(1);}
    if(control.mode==='unavailable'){console.error(JSON.stringify({error:{code:'production_state_unavailable'}}));process.exit(1);}
    if(control.mode==='orphan') {
      const nested=require('child_process').spawn(process.execPath,['-e','process.on("SIGTERM",()=>{});console.log("ready");setInterval(()=>{},1000)'],{stdio:['ignore','pipe','ignore']});
      nested.stdout.once('data',()=>{fs.writeFileSync(${JSON.stringify(path.join(home, 'nested.pid'))},String(nested.pid));nested.stdout.destroy();});
      setInterval(()=>{},1000);return;
    }
    if(control.mode==='hang') {
      const nested=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
      fs.writeFileSync(${JSON.stringify(path.join(home, 'nested.pid'))},String(nested.pid));
      process.on('SIGTERM',()=>nested.once('close',()=>process.exit(1)));setInterval(()=>{},1000);return;
    }
    const sha=args[args.indexOf('--verified-main')+1];
    const finish=()=>{ const verification=JSON.parse(fs.readFileSync(${JSON.stringify(statusFile)})).statuses[0];
      const result={commit:sha,build:sha.slice(0,12),verification:{...verification,commit:sha,status_id:verification.id}};
      fs.writeFileSync(${JSON.stringify(productionFile)},JSON.stringify({deployed:result,running:{pid:1,build:result.build},installed:'overseerd (build '+result.build+')'}));
      console.log(JSON.stringify(result)); };
    if(control.mode==='delay')setTimeout(finish,100);else finish();
  `);
  const config = { home, stateDir, repo, githubRepo: 'fixture/overseer', deployScript, gh };
  const stateFile = path.join(stateDir, 'state.json');
  const value = { config, commit, before, productionFile, stateFile, installed, status, control: mode => fs.writeFileSync(controlFile, JSON.stringify({ mode })), calls: () => fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n') : [], state: () => JSON.parse(fs.readFileSync(stateFile)) };
  fixtures.push(value); return value;
}
(async () => {
  let failures = 0;
  async function check(name, fn) { try { await fn(); console.log('ok', name); } catch (error) { failures++; console.error('FAIL', name, error.stack); } }
  try {
    await check('green commit deploys once and remains settled after a fresh process', async () => {
      const f = fixture('green'); assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal((await cycle(f.config)).status, 'current'); assert.equal(f.calls().length, 1);
      const configFile = path.join(f.config.home, 'config.json'); fs.writeFileSync(configFile, JSON.stringify(f.config));
      const out = cp.execFileSync(process.execPath, [path.resolve(__dirname, '../../scripts/deploy-auto.js'), '--config', configFile, '--once'], { encoding: 'utf8' }); assert.equal(JSON.parse(out).status, 'current'); assert.equal(f.calls().length, 1);
      assert.equal(f.state().notices.filter(n => n.kind === 'updated').length, 1);
    });
    await check('missing pending and red verification never deploy and queue one notice', async () => {
      const f = fixture('red'); for (const state of [null, 'pending', 'failure', 'error', 'failure']) { f.status(state); assert.equal((await cycle(f.config)).status, 'unverified'); }
      assert.equal(f.calls().length, 0); assert.equal(f.state().notices.length, 1);
    });
    await check('lease admission races defer and retry the same verification receipt', async () => {
      for (const mode of ['lease-busy','lease-owned']) {
        const f=fixture(mode);f.control(mode);
        assert.equal((await cycle(f.config)).status,'deferred');
        assert.deepEqual(f.state().failed,{});assert.equal(f.state().notices?.length||0,0);
        f.control('ready');assert.equal((await cycle(f.config)).status,'deployed');assert.equal(f.calls().length,2);
      }
    });
    await check('busy defers quietly then deploys when idle', async () => {
      const f = fixture('busy'); f.control('busy'); assert.equal((await cycle(f.config)).status, 'deferred'); assert.equal(f.state().notices.length, 0);
      f.control('ready'); assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal(f.calls().length, 2);
    });
    await check('failed attempt is not looped until new verification arrives', async () => {
      const f = fixture('failed'); f.control('failed'); assert.equal((await cycle(f.config)).status, 'failed'); assert.equal((await cycle(f.config)).status, 'failed'); assert.equal(f.calls().length, 1);
      f.control('ready'); f.status('success', 2); assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal(f.calls().length, 2);
    });
    await check('documentation-only main is acknowledged without relabelling the running build', async () => {
      const f = fixture('docs', 'docs/handoff.md'); assert.equal((await cycle(f.config)).status, 'source_equivalent'); assert.equal(f.calls().length, 0); assert.equal(f.state().acknowledged_commit, f.commit); assert.equal(JSON.parse(fs.readFileSync(f.productionFile)).deployed.commit, f.before);
    });
    await check('root agent instructions do not rebuild or relabel production', async () => {
      for (const file of ['AGENTS.md', 'CLAUDE.md']) {
        const f = fixture('rules-' + file, file);
        assert.equal((await cycle(f.config)).status, 'source_equivalent', file);
        assert.equal(f.calls().length, 0, file);
        assert.equal(f.state().acknowledged_commit, f.commit, file);
        assert.equal(JSON.parse(fs.readFileSync(f.productionFile)).deployed.commit, f.before, file);
      }
    });
    await check('nested instruction-named runtime inputs still deploy', async () => {
      for (const file of ['extension/AGENTS.md', 'daemon/CLAUDE.md']) {
        const f = fixture('runtime-' + file.replace('/', '-'), file);
        assert.equal((await cycle(f.config)).status, 'deployed', file);
        assert.equal(f.calls().length, 1, file);
      }
    });
    await check('changed brand inputs are not mistaken for documentation-only', async () => {
      const f = fixture('brand', 'docs/design/brand/mark.svg'); assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal(f.calls().length, 1);
    });
    await check('a mismatched running identity is repaired rather than skipped', async () => {
      const f = fixture('mismatch'); const value = f.installed(f.commit); value.running.build = f.before.slice(0, 12); fs.writeFileSync(f.productionFile, JSON.stringify(value));
      assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal(f.calls().length, 1);
    });
    await check('rollback hold prevents the next poll reversing the owner action', async () => {
      const f = fixture('rollback'); const value = f.installed(f.before); value.deployed.rollback_of = f.commit.slice(0, 12); fs.writeFileSync(f.productionFile, JSON.stringify(value));
      assert.equal((await cycle(f.config)).status, 'held'); assert.equal((await cycle(f.config)).status, 'held'); assert.equal(f.calls().length, 0);
    });
    await check('concurrent pollers do not admit two deployments', async () => {
      const f = fixture('concurrent'); f.control('delay'); const results = await Promise.all([cycle(f.config), cycle(f.config)]);
      assert.deepEqual(results.map(r => r.status).sort(), ['busy', 'deployed']); assert.equal(f.calls().length, 1);
    });
    await check('a completed install is recovered after interruption without another attempt', async () => {
      const f = fixture('recover'); const value = f.installed(f.commit); value.deployed.verification = { commit: f.commit, state: 'success', context: 'overseer/local-verification', status_id: 1 }; fs.writeFileSync(f.productionFile, JSON.stringify(value));
      fs.writeFileSync(f.stateFile, JSON.stringify({ schema: 1, notices: [], notified: {}, failed: {}, attempt: { commit: f.commit, status_id: 1 } }));
      assert.equal((await cycle(f.config)).status, 'deployed'); assert.equal(f.calls().length, 0); assert.equal(f.state().notices.length, 1);
    });
    await check('malformed state cannot silently reset admission history', async () => {
      const f = fixture('bad-state'); fs.writeFileSync(f.stateFile, 'broken'); await assert.rejects(cycle(f.config), /could not read updater state/i); assert.equal(f.calls().length, 0);
    });
    await check('polling cannot use a checkout outside its private state folder', async () => {
      const f = fixture('outside'); await assert.rejects(cycle({ ...f.config, repo: path.resolve(__dirname, '../..') }), /private.*repository/i); assert.equal(f.calls().length, 0);
    });
    await check('a pending attempt without a verified install receipt is not a recovered update', async () => {
      const f = fixture('unattributed'); fs.writeFileSync(f.productionFile, JSON.stringify(f.installed(f.commit)));
      fs.writeFileSync(f.stateFile, JSON.stringify({ schema: 1, notices: [], notified: {}, failed: {}, attempt: { commit: f.commit, status_id: 1 } }));
      assert.equal((await cycle(f.config)).status, 'current'); assert.equal(f.state().notices.length, 0);
    });
    await check('target arguments cannot override the private repository or verification', async () => {
      const f = fixture('bad-target'); await assert.rejects(cycle({ ...f.config, targetArgs: ['--repo', root] }), /target argument/i); assert.equal(f.calls().length, 0);
    });
    await check('a deployment deadline stops its owned process group', async () => {
      const f = fixture('deadline'); f.control('hang'); const result = await cycle({ ...f.config, deployTimeoutMs: 500 });
      assert.equal(result.status, 'failed'); assert.equal(result.reason, 'deployment_timeout');
      const pid = Number(fs.readFileSync(path.join(f.config.home, 'nested.pid'))); assert.ok(pid > 1);
      assert.throws(() => process.kill(pid, 0), error => error.code === 'ESRCH');
    });
    await check('an alternate target home never inherits caller XDG data paths', async () => {
      const f = fixture('target-home'); await cycle(f.config); const env = JSON.parse(fs.readFileSync(path.join(f.config.home, 'environment.json')));
      const home = fs.realpathSync(f.config.home); assert.equal(env.home, home); for(const key of ['data','config','cache']) assert.ok(env[key]?.startsWith(home + path.sep), key + ' must stay in target home');
    });
    await check('unreadable production state defers without poisoning the verified commit', async () => {
      const f = fixture('unavailable'); f.control('unavailable'); assert.equal((await cycle(f.config)).status, 'deferred'); assert.equal(f.state().notices.length, 0);
      f.control('ready'); assert.equal((await cycle(f.config)).status, 'deployed');
    });
    await check('a changed repository identity refuses before fetching its new remote', async () => {
      const f = fixture('remote-changed'); cp.execFileSync('git', ['remote','set-url','origin',path.join(root,'not-a-remote')], {cwd:f.config.repo});
      await assert.rejects(cycle(f.config), /repository identity changed/i); assert.equal(f.calls().length, 0);
    });
    await check('main changing during preparation quietly defers the old candidate', async () => {
      const f = fixture('main-moved'); f.control('main_changed'); const result=await cycle(f.config); assert.equal(result.status,'deferred'); assert.equal(result.reason,'main_changed'); assert.equal(f.state().notices.length,0);
    });
    await check('an uncertain earlier attempt requires newer verification before retry', async () => {
      const f = fixture('uncertain'); fs.writeFileSync(f.stateFile,JSON.stringify({schema:1,notices:[],notified:{},failed:{},attempt:{commit:f.commit,status_id:2}}));
      const result=await cycle(f.config); assert.equal(result.status,'uncertain'); assert.equal(f.calls().length,0);
      f.status('success',3); assert.equal((await cycle(f.config)).status,'deployed'); assert.equal(f.calls().length,1);
    });
    await check('timeout also reaps a TERM-ignoring descendant after its leader exits', async () => {
      const f = fixture('orphan'); f.control('orphan');
      const kill = process.kill;
      let groupProbes = 0, result;
      process.kill = (pid, signal) => {
        if (pid < 0 && signal === 0 && ++groupProbes === 2) {
          throw Object.assign(new Error('transient process group probe failure'), {code:'EPERM'});
        }
        return kill(pid, signal);
      };
      try { result = await cycle({...f.config,deployTimeoutMs:500}); }
      finally { process.kill = kill; }
      assert.ok(groupProbes > 2, 'must recheck the process group after EPERM');
      assert.equal(result.status,'failed');
      const pid=Number(fs.readFileSync(path.join(f.config.home,'nested.pid'))); assert.ok(pid>1); assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH');
    });
    await check('a private worktree cannot fetch into Git storage outside the updater', async () => {
      const f=fixture('external-git'), external=path.join(f.config.home,'other-checkout'), linked=path.join(f.config.stateDir,'linked');
      cp.execFileSync('git',['clone','-q',f.config.repo,external]);
      const git=(...args)=>cp.execFileSync('git',args,{cwd:external,stdio:['ignore','pipe','pipe']});
      git('remote','set-url','origin','https://github.com/fixture/overseer.git'); git('config',`url.${path.join(f.config.home,'remote.git')}.insteadOf`,'https://github.com/fixture/overseer.git');
      git('worktree','add','-q','-b','linked-test',linked,'HEAD');
      const fetch=path.join(external,'.git/FETCH_HEAD'); fs.writeFileSync(fetch,'preserved private fixture sentinel');
      await assert.rejects(cycle({...f.config,repo:linked}),/private Git storage/i);
      assert.equal(fs.readFileSync(fetch,'utf8'),'preserved private fixture sentinel'); assert.equal(f.calls().length,0);
    });
    process.exitCode = failures ? 1 : 0;
  } finally {
    for(const f of fixtures){const file=path.join(f.config.home,'nested.pid');if(fs.existsSync(file)){try{process.kill(Number(fs.readFileSync(file)),'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}}
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
