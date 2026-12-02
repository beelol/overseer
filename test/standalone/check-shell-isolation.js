// Selective qualification ONLY after an explicit parent lease: no app, daemon, CLI or models.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {standalonePaths}=require('../../extension/src/standalone'),processes=require('../processes');
const {privateEnvironment,terminalSettings}=require('./editor-support'),{countOwned}=require('./checked-processes');
function run(){
 const root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-ui-'));processes.markFolder(root);
 const profile=path.join(root,'profile'),standalone=standalonePaths(path.join(profile,'User/globalStorage/beelol.overseer'));
 const s={root,profile,extensions:path.join(root,'extensions'),standalone,home:standalone.home};
 let receipt,guarded;
 try{
  const env=privateEnvironment(s,{PATH:'/usr/bin:/bin',HOME:'/synthetic-not-used',BASH_ENV:'/synthetic-not-read',ENV:'/synthetic-not-read',VSCODE_IPC_HOOK_CLI:'/synthetic-not-connected',NODE_OPTIONS:'synthetic-not-forwarded'});
  guarded=env;
  const settings=terminalSettings(s),selected=settings['terminal.integrated.profiles.osx'][settings['terminal.integrated.defaultProfile.osx']];
  assert.strictEqual(selected.path,'/bin/zsh');assert.deepStrictEqual(selected.args,['-f']);assert.strictEqual(settings['terminal.integrated.shellIntegration.enabled'],false);
  const marker=path.join(root,'rc-was-read');
  for(const directory of [env.HOME,env.ZDOTDIR])for(const name of ['.zshenv','.zprofile','.zshrc','.zlogin','.profile'])fs.writeFileSync(path.join(directory,name),'print -r -- PRIVATE_RC_WAS_READ >> "$NATIVE_FIXTURE_RC_MARKER"\n');
  const script='printf "%s\\n" "HOME=$HOME" "ZDOTDIR=$ZDOTDIR" "RCS=${options[rcs]}" "BASH_ENV=${BASH_ENV-}" "ENV=${ENV-}" "IPC=${+VSCODE_IPC_HOOK_CLI}" "NODE_HOOK=${+NODE_OPTIONS}"';
  const child=cp.spawnSync(selected.path,[...selected.args,'-c',script],{cwd:root,env:{...env,...selected.env,NATIVE_FIXTURE_RC_MARKER:marker},encoding:'utf8',timeout:5000,maxBuffer:65536});
  assert.strictEqual(child.status,0,'controlled shell probe must exit successfully');
  const observed=Object.fromEntries(child.stdout.trim().split('\n').map(line=>{const at=line.indexOf('=');assert(at>0,'unexpected shell output');return[line.slice(0,at),line.slice(at+1)];}));
  assert.deepStrictEqual(Object.keys(observed).sort(),['HOME','ZDOTDIR','RCS','BASH_ENV','ENV','IPC','NODE_HOOK'].sort());
  assert.strictEqual(observed.HOME,env.HOME);assert.strictEqual(observed.ZDOTDIR,env.ZDOTDIR);assert.strictEqual(observed.RCS,'off');assert.strictEqual(observed.BASH_ENV,'');assert.strictEqual(observed.ENV,'');assert.strictEqual(observed.IPC,'0');assert.strictEqual(observed.NODE_HOOK,'0');assert(!fs.existsSync(marker),'no private startup canary may execute');
  let retired=false;try{process.kill(child.pid,0);}catch(error){if(error.code==='ESRCH')retired=true;else throw error;}assert(retired,'probe shell must already be retired');
  assert.strictEqual(countOwned(root,env),0,'selective shell proof must leave no child process');
  receipt={scope:'direct controlled shell settings/environment only; not native PTY, private CLI or AC03 full Verify',shell:'/bin/zsh',args:['-f'],childExit:0,childRetired:retired,privateHomeVerified:true,privateZdotdirVerified:true,rcs:observed.RCS,privateStartupCanariesExecuted:false,shellHooksEmpty:true,ipcAndNodeHooksAbsent:true,fixtureProcessCount:0,fixture:root,guardSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'editor-support.js'))).digest('hex')};
 }finally{
  if(receipt){
   assert.strictEqual(processes.folderMark(root)?.pid,process.pid,'remove only this process’s marked fixture');
   assert.strictEqual(countOwned(root,guarded),0,'preserve fixture if a child remains');fs.rmSync(root,{recursive:true});
  }else{console.error('Selective proof incomplete; preserve this exact marked fixture: '+root);}
 }
 receipt.fixtureRemoved=!fs.existsSync(root);assert(receipt.fixtureRemoved);return receipt;
}
module.exports={run};if(require.main===module)try{console.log(JSON.stringify(run(),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
