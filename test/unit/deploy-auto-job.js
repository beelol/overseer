// Actual generated job entry, private Git/HOME and fake launchctl/verification metadata.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
const {install,remove,status,refresh}=require('../../scripts/deploy-auto-job');
const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-auto-job-'));
const home=path.join(root,'home'),repo=path.join(root,'source'),remote=path.join(root,'remote.git'),bin=path.join(root,'bin');
const git=(cwd,...args)=>cp.execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const executable=(name,body,interpreter=process.execPath)=>{const file=path.join(bin,name);fs.writeFileSync(file,'#!'+interpreter+'\n'+body,{mode:0o700});return file;};
(async()=>{try{
 fs.mkdirSync(home);fs.mkdirSync(repo);fs.mkdirSync(bin);git(repo,'init','-q','-b','main');git(repo,'config','user.name','Fixture');git(repo,'config','user.email','fixture@localhost');git(repo,'config','commit.gpgsign','false');fs.writeFileSync(path.join(repo,'README.md'),'fixture');git(repo,'add','.');git(repo,'commit','-qm','fixture');git(repo,'init','-q','--bare',remote);git(repo,'remote','add','origin','https://github.com/fixture/overseer.git');git(repo,'config',`url.${remote}.insteadOf`,'https://github.com/fixture/overseer.git');git(repo,'push','-q','origin','main');const commit=git(repo,'rev-parse','HEAD');
 const shared=path.join(root,'shared-source');
 git(root,'clone','-q','--shared',repo,shared);
 git(shared,'remote','set-url','origin','https://github.com/fixture/overseer.git');
 const active=path.join(root,'active');
 const calls=path.join(root,'launchctl.jsonl');const launchctl=executable('launchctl',`require('fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify(process.argv.slice(2))+'\\n');if(process.argv[2]==='print'&&require('fs').existsSync(${JSON.stringify(active)}))console.log('pid = 99999');if(process.argv[2]==='bootstrap'&&require('fs').existsSync(${JSON.stringify(active)})){console.error('already loaded');process.exit(1);}`);
 const statusFile=path.join(root,'status.json');fs.writeFileSync(statusFile,JSON.stringify({sha:commit,statuses:[]}));
 // Keep real API probing/job execution without starting V8 for an inert file responder.
 const shellQuote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";
 const gh=executable('gh',`exec /bin/cat ${shellQuote(statusFile)}`, '/bin/sh');
 const code=executable('code',`throw Error('unverified job must never install');`);
 const opts={home,repo:shared,launchctl,platform:'darwin',uid:12345,tools:{node:process.execPath,git:cp.execFileSync('which',['git'],{encoding:'utf8'}).trim(),gh,code}};
 const unrelated=path.join(home,'Library/LaunchAgents/unrelated.plist');fs.mkdirSync(path.dirname(unrelated),{recursive:true});fs.writeFileSync(unrelated,'keep');
 assert.equal(status(opts).enabled,false);
 const cli=cp.spawnSync(process.execPath,[path.resolve(__dirname,'../../scripts/deploy'),'--auto','status','--json'],{encoding:'utf8',env:{...process.env,HOME:home}});if(process.platform==='darwin'){assert.equal(cli.status,0,cli.stderr);assert.equal(JSON.parse(cli.stdout).enabled,false);}else{assert.equal(cli.status,1);assert.match(cli.stderr,/macOS/);}
 const job=install(opts);assert.equal(status(opts).enabled,true);assert.ok(fs.existsSync(job.plist));assert.ok(path.isAbsolute(job.arguments[0]));assert.equal(job.interval,300);
 assert.ok(job.arguments.every(value=>!value.includes(repo)),'job cannot depend on source checkout');
 // Fixture transport rewrite is private; the installed job still checks the captured GitHub identity.
 const config=JSON.parse(fs.readFileSync(job.config));
 const sourceObjects=path.join(repo,'.git','objects'), retiredObjects=sourceObjects+'.retired';
 fs.renameSync(sourceObjects,retiredObjects);
 try {
  assert.equal(fs.existsSync(path.join(config.repo,'.git','objects','info','alternates')),false);
  assert.equal(git(config.repo,'rev-parse','HEAD'),commit);
  git(config.repo,'fsck','--connectivity-only');
 } finally { fs.renameSync(retiredObjects,sourceObjects); }
 git(config.repo,'config',`url.${remote}.insteadOf`,'https://github.com/fixture/overseer.git');
 const scheduledPath=fs.readFileSync(job.plist,'utf8').match(/<key>PATH<\/key><string>([^<]*)<\/string>/)[1];
 const buildEnv={HOME:home,PATH:scheduledPath,RUSTUP_HOME:process.env.RUSTUP_HOME||path.join(require('os').userInfo().homedir,'.rustup'),CARGO_HOME:process.env.CARGO_HOME||path.join(require('os').userInfo().homedir,'.cargo')};
 for(const name of ['npm','cargo','rustc']){const version=cp.spawnSync(name,['--version'],{encoding:'utf8',env:buildEnv});assert.equal(version.status,0,`generated launchd environment must resolve ${name}: ${version.error||version.stderr}`);}
 fs.writeFileSync(config.deployScript,'console.log(JSON.stringify({deployed:null,running:null}));');
 const first=cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(first.status,0,first.stderr);assert.equal(JSON.parse(first.stdout).status,'unverified');
 // A commit nobody has verified yet only waits: no "update needs attention" notice.
 const state=JSON.parse(fs.readFileSync(path.join(config.stateDir,'state.json')));assert.equal(state.last_result.reason,'verification_missing');assert.equal(state.notices.length,0);
 git(config.repo,'remote','set-url','origin','https://github.com/fixture/changed.git');
 const failed=cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(failed.status,1);assert.match(fs.readFileSync(path.join(config.stateDir,'last-error.json'),'utf8'),/identity changed/);git(config.repo,'remote','set-url','origin','https://github.com/fixture/overseer.git');
 const outside=path.join(root,'escaped');fs.mkdirSync(path.join(outside,'runner/owned'),{recursive:true});const witness=path.join(outside,'executed');fs.writeFileSync(path.join(outside,'runner/owned/deploy-auto.js'),`module.exports.cycle=async()=>{require('fs').writeFileSync(${JSON.stringify(witness)},'bad');return {status:'current'}};`);fs.writeFileSync(path.join(outside,'config.json'),JSON.stringify({...config,deployScript:path.join(outside,'runner/owned/deploy')}));
 fs.renameSync(job.config,job.config+'.saved');fs.symlinkSync(path.join(outside,'config.json'),job.config);
 const escaped=cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});assert.notEqual(escaped.status,0,'config symlink must refuse');assert.equal(fs.existsSync(witness),false,'symlink cannot choose an outside runner');fs.unlinkSync(job.config);fs.renameSync(job.config+'.saved',job.config);
 const stateFile=path.join(config.stateDir,'state.json'),held=JSON.parse(fs.readFileSync(stateFile));held.rollback_hold=commit;held.rollback_override=null;fs.writeFileSync(stateFile,JSON.stringify(held));
 assert.equal(install(opts).config,job.config,'repeated on is idempotent');
 assert.equal(JSON.parse(fs.readFileSync(stateFile)).rollback_override,commit,'explicit on overrides only the held commit');
 const sourceScripts=path.resolve(__dirname,'../../scripts');fs.mkdirSync(path.join(repo,'scripts'));for(const name of fs.readdirSync(sourceScripts).filter(name=>name.startsWith('deploy')))fs.copyFileSync(path.join(sourceScripts,name),path.join(repo,'scripts',name));fs.appendFileSync(path.join(repo,'scripts/deploy-auto.js'),'\n// next verified controller fixture\n');git(repo,'add','.');git(repo,'commit','-qm','next controller');git(repo,'push','-q','origin','main');const next=git(repo,'rev-parse','HEAD');git(config.repo,'fetch','-q','origin','main');
 refresh(config,next);const updated=JSON.parse(fs.readFileSync(job.config));assert.notEqual(updated.deployScript,config.deployScript);assert.equal(updated.controllerCommit,next);fs.writeFileSync(statusFile,JSON.stringify({sha:next,statuses:[]}));
 const refreshed=cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(refreshed.status,0,refreshed.stderr);assert.equal(JSON.parse(refreshed.stdout).status,'unverified','stable entry executes the new immutable controller bundle');

 const installed={deployed:{commit:next,build:next.slice(0,12)},running:{pid:1,build:next.slice(0,12)},installed:`overseerd (build ${next.slice(0,12)})`};
 const missed={...updated,deployScript:config.deployScript,controllerCommit:null};fs.writeFileSync(job.config,JSON.stringify(missed));fs.writeFileSync(statusFile,JSON.stringify({sha:next,statuses:[{id:2,context:'overseer/local-verification',state:'success'}]}));
 const current=()=>cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});
 fs.writeFileSync(config.deployScript,'console.log('+JSON.stringify(JSON.stringify(installed))+');');let recovered=current();assert.equal(recovered.status,0,recovered.stderr);assert.equal(JSON.parse(recovered.stdout).status,'current');assert.equal(JSON.parse(fs.readFileSync(job.config)).controllerCommit,null,'current without a deployment receipt cannot update executable code');
 installed.deployed.verification={commit:next,context:'overseer/local-verification',state:'success',status_id:2};fs.writeFileSync(config.deployScript,'console.log('+JSON.stringify(JSON.stringify(installed))+');');recovered=current();assert.equal(recovered.status,0,recovered.stderr);assert.equal(JSON.parse(recovered.stdout).status,'current');assert.equal(JSON.parse(fs.readFileSync(job.config)).controllerCommit,next,'recover a missed refresh or verified manual deployment even with no pending attempt');
 fs.writeFileSync(statusFile,JSON.stringify({sha:next,statuses:[]}));
 fs.writeFileSync(active,'running');fs.writeFileSync(calls,'');const off=remove(opts);assert.equal(off.pendingCleanup,true);assert.equal(fs.readFileSync(calls,'utf8').includes('bootout'),false,'off must not terminate an in-progress installer');
 const resumed=install(opts);assert.equal(resumed.enabled,true,'on while finite entry is still loaded resumes scheduling');assert.equal(fs.readFileSync(calls,'utf8').includes('bootstrap'),false,'re-enable must not bootstrap or terminate the loaded job');remove(opts);
 const disabled=cp.spawnSync(job.arguments[0],job.arguments.slice(1),{encoding:'utf8',env:{...process.env,HOME:home}});assert.equal(disabled.status,0,disabled.stderr);assert.equal(JSON.parse(disabled.stdout).status,'disabled');assert.ok(fs.readFileSync(calls,'utf8').includes('bootout'),'finite entry removes itself after it is disabled');fs.unlinkSync(active);
 assert.equal(status(opts).enabled,false);remove(opts);assert.equal(fs.readFileSync(unrelated,'utf8'),'keep');assert.ok(fs.existsSync(config.repo),'off preserves repository/history for diagnosis');
 assert.throws(()=>install({...opts,launchctl:'/bin/launchctl'}),/alternate HOME|private home/i,'alternate HOME must never bootstrap a job into the real owner session');
 console.log('PASS generated finite job execution, missing-verification refusal, idempotent on/off and HOME/unrelated-file safety');
}finally{fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1});
