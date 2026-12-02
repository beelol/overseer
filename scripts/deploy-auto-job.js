'use strict';
// launchd lifecycle only. Importing this file never installs or starts a job.
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),crypto=require('crypto');
const LABEL='dev.overseer.autodeploy';
const FILES=['deploy','deploy-auto.js','deploy-verify.js','deploy-lock.js','deploy-lease.js','deploy-auto-job.js','deploy-auto-job-entry.js','deploy-auto-action.js'];
function run(program,args,options={}){return cp.execFileSync(program,args,{encoding:'utf8',timeout:30000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],...options}).trim();}
function atomic(file,value){const temp=file+'.'+crypto.randomBytes(8).toString('hex');fs.writeFileSync(temp,value,{flag:'wx',mode:0o600});try{fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}}
function privateDir(home,relative){let current=home;for(const name of relative.split('/')){current=path.join(current,name);try{const stat=fs.lstatSync(current);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('updater directory must not be a link or file');}catch(error){if(error.code!=='ENOENT')throw error;fs.mkdirSync(current,{mode:0o700});}}return current;}
function context(options={},mutating=false){
 const platform=options.platform||process.platform;if(platform!=='darwin')throw Error('automatic deployment scheduling currently requires macOS');
 const home=fs.realpathSync(options.home||os.homedir()),actual=fs.realpathSync(os.userInfo().homedir);
 const launchctl=options.launchctl||'/bin/launchctl';
 if(mutating&&home!==actual&&(!options.launchctl||path.resolve(launchctl)==='/bin/launchctl'||fs.existsSync('/bin/launchctl')&&fs.realpathSync(launchctl)===fs.realpathSync('/bin/launchctl')))throw Error('alternate HOME cannot install a job into the owner session; use a private home and fixture launchctl');
 const data=path.join(home,'Library/Application Support/Overseer/deploys/auto'),plist=path.join(home,'Library/LaunchAgents',LABEL+'.plist');
 return {home,data,plist,config:path.join(data,'config.json'),launchctl,uid:options.uid??process.getuid(),target:`gui/${options.uid??process.getuid()}/${LABEL}`};
}
function readConfig(file){let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>65536)throw Error('invalid updater job configuration');const config=JSON.parse(fs.readFileSync(fd,'utf8'));if(config.schema!==1)throw Error('invalid updater job configuration');return config;}catch(error){if(error.code==='ENOENT')return null;throw error;}finally{if(fd!==undefined)fs.closeSync(fd);}}
function readConfigError(file){let fd;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>8192)throw Error('invalid updater error record');return JSON.parse(fs.readFileSync(fd,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}finally{if(fd!==undefined)fs.closeSync(fd);}}
function status(options={}){const c=context(options),config=readConfig(c.config);const lastError=readConfigError(path.join(c.data,'last-error.json'));return {lastError,enabled:config?.enabled===true&&fs.existsSync(c.plist),config:c.config,plist:c.plist,arguments:config?.jobArguments||null,interval:config?.interval||300};}
function bundle(stateDir,read){
 const contents=FILES.map(name=>[name,read(name)]),id=crypto.createHash('sha256').update(contents.map(([name,bytes])=>name+'\0'+bytes).join('\0')).digest('hex');
 const versions=privateDir(stateDir,'runner'),directory=path.join(versions,id);
 if(!fs.existsSync(directory)){
  const stage=fs.mkdtempSync(path.join(versions,'.stage-'));
  try{for(const [name,bytes]of contents)fs.writeFileSync(path.join(stage,name),bytes,{flag:'wx',mode:0o600});fs.renameSync(stage,directory);}finally{fs.rmSync(stage,{recursive:true,force:true});}
 }
 if(fs.lstatSync(directory).isSymbolicLink())throw Error('updater runner cannot be a link');
 return path.join(directory,'deploy');
}
const xml=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function definition(c,args){return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array>${args.map(arg=>`<string>${xml(arg)}</string>`).join('')}</array><key>EnvironmentVariables</key><dict>${Object.entries(c.environment).map(([key,value])=>`<key>${xml(key)}</key><string>${xml(value)}</string>`).join('')}</dict><key>RunAtLoad</key><true/><key>StartInterval</key><integer>300</integer><key>Nice</key><integer>19</integer><key>ProcessType</key><string>Background</string><key>LowPriorityIO</key><true/><key>StandardOutPath</key><string>/dev/null</string><key>StandardErrorPath</key><string>/dev/null</string></dict></plist>\n`;}
function tool(name,provided){const file=provided||run('/usr/bin/which',[name]);if(!path.isAbsolute(file))throw Error('updater tools must use absolute paths');fs.accessSync(file,fs.constants.X_OK);return file;}
function releaseHold(stateDir){
 const release=require('./deploy-lock').acquire(path.join(stateDir,'poll.lock'));if(!release)throw Error('automatic update check is busy; try enabling again when it finishes');
 try{const file=path.join(stateDir,'state.json'),auto=require('./deploy-auto'),state=auto.readState(file);if(state.rollback_hold){state.rollback_override=state.rollback_hold;auto.save(file,state);}}finally{release();}
}
function githubTool(provided){
 const candidates=provided?[provided]:[...(process.env.PATH||'').split(path.delimiter).filter(path.isAbsolute).map(dir=>path.join(dir,'gh')),'/opt/homebrew/bin/gh','/usr/local/bin/gh'];
 for(const file of new Set(candidates)){
  try{if(!path.isAbsolute(file))continue;fs.accessSync(file,fs.constants.X_OK);if(cp.spawnSync(file,['api','--help'],{stdio:'ignore',timeout:5000}).status===0)return file;}catch{}
 }
 throw Error('GitHub CLI with api support is required for automatic updates');
}
function installUnlocked(options={}){
 const c=context(options,true),existing=status(options);if(existing.enabled){releaseHold(c.data);return existing;}
 if(!options.repo||!path.isAbsolute(options.repo))throw Error('automatic deployment needs an absolute source repository');
 const tools={node:tool('node',options.tools?.node||process.execPath),git:tool('git',options.tools?.git),gh:githubTool(options.tools?.gh),npm:tool('npm',options.tools?.npm),cargo:tool('cargo',options.tools?.cargo),rustc:tool('rustc',options.tools?.rustc)};
 const githubRepo=require('./deploy-verify').githubRepository(options.repo,tools.git);
 privateDir(c.home,'Library/Application Support/Overseer/deploys/auto');privateDir(c.home,'Library/LaunchAgents');
 const repository=path.join(c.data,'repository');
 if(!fs.existsSync(repository)){run(tools.git,['clone','--no-checkout','--no-hardlinks','--dissociate',options.repo,repository]);run(tools.git,['remote','set-url','origin',`https://github.com/${githubRepo}.git`],{cwd:repository});}
 else if(fs.lstatSync(repository).isSymbolicLink()||require('./deploy-verify').githubRepository(repository,tools.git)!==githubRepo)throw Error('installed updater repository identity changed');
 const deployScript=bundle(c.data,name=>{const file=path.join(__dirname,name);if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('invalid updater source');return fs.readFileSync(file,'utf8');});
 const entry=path.join(c.data,'job-entry.js');atomic(entry,`'use strict';
const fs=require('fs'),path=require('path');
try {
 const file=path.join(__dirname,'config.json');
 if(process.argv[2]!=='--config'||process.argv[3]!==file||process.argv[4]!=='--once'||process.argv.length!==5)throw Error('invalid updater invocation');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let config;
 try{if(!fs.fstatSync(fd).isFile()||fs.fstatSync(fd).size>65536)throw Error('invalid updater config');config=JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
 const runner=fs.realpathSync(path.dirname(config.deployScript));
 if(!runner.startsWith(fs.realpathSync(__dirname)+path.sep+'runner'+path.sep))throw Error('updater runner escaped');
 require(path.join(runner,'deploy-auto-job-entry.js'));
}catch(error){console.error(error.message);process.exitCode=1;}
`);
 const args=[tools.node,entry,'--config',c.config,'--once'];
 const config={schema:1,enabled:true,home:c.home,stateDir:c.data,repo:repository,deployScript,githubRepo,git:tools.git,gh:tools.gh,node:tools.node,launchctl:c.launchctl,target:c.target,jobArguments:args,interval:300};
 c.searchPath=[...new Set(Object.values(tools).filter(Boolean).flatMap(file=>[path.dirname(file),path.dirname(fs.realpathSync(file))])) ,'/usr/bin','/bin'].join(path.delimiter);
 c.environment={HOME:c.home,PATH:c.searchPath,CARGO_HOME:process.env.CARGO_HOME||path.join(os.userInfo().homedir,'.cargo'),RUSTUP_HOME:process.env.RUSTUP_HOME||path.join(os.userInfo().homedir,'.rustup')};
 if(process.env.DEVELOPER_DIR)c.environment.DEVELOPER_DIR=process.env.DEVELOPER_DIR;
 config.environment=c.environment;
 atomic(c.config,JSON.stringify(config,null,2)+'\n');atomic(c.plist,definition(c,args));
 try{let loaded='';try{loaded=run(c.launchctl,['print',c.target]);}catch{}
  run(c.launchctl,['enable',c.target]);if(!loaded)run(c.launchctl,['bootstrap',`gui/${c.uid}`,c.plist]);}
 catch(error){config.enabled=false;atomic(c.config,JSON.stringify(config,null,2)+'\n');fs.rmSync(c.plist,{force:true});throw error;}
 releaseHold(c.data);return status(options);
}
function removeUnlocked(options={}){
 const c=context(options,true),config=readConfig(c.config);if(!config)return {enabled:false};
 config.enabled=false;atomic(c.config,JSON.stringify(config,null,2)+'\n');run(c.launchctl,['disable',c.target]);
 let printed='';try{printed=run(c.launchctl,['print',c.target]);}catch{}
 // Never terminate an installer. A running finite entry removes its disabled job after cleanup.
 const running=/\bpid\s*=\s*[1-9]\d*/.test(printed);
 if(!running){try{run(c.launchctl,['bootout',c.target]);}catch(error){if(printed)throw error;}}
 fs.rmSync(c.plist,{force:true});return {enabled:false,pendingCleanup:running};
}
function refreshUnlocked(config,commit){
 if(!/^[a-f0-9]{40}$/.test(commit))throw Error('invalid deployed updater commit');
 const script=bundle(config.stateDir,name=>cp.execFileSync(config.git,['show',`${commit}:scripts/${name}`],{cwd:config.repo,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']}));
 const current=readConfig(path.join(config.stateDir,'config.json'));if(!current||current.enabled!==true)return;
 current.deployScript=script;current.controllerCommit=commit;atomic(path.join(config.stateDir,'config.json'),JSON.stringify(current,null,2)+'\n');
}
function withLock(options,work){const c=context(options,true);privateDir(c.home,'Library/Application Support/Overseer/deploys/auto');const release=require('./deploy-lock').acquire(path.join(c.data,'job.lock'));if(!release)throw Object.assign(Error('automatic-update configuration is busy'),{exitCode:4});try{return work();}finally{release();}}
function install(options={}){return withLock(options,()=>installUnlocked(options));}
function remove(options={}){return withLock(options,()=>removeUnlocked(options));}
function refresh(config,commit){return withLock({home:config.home,launchctl:config.launchctl},()=>refreshUnlocked(config,commit));}
module.exports={install,remove,status,refresh};
