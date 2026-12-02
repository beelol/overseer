'use strict';
// Native notices carry only a random local capability. The capability is bound
// to both history entries, and the installer rechecks that receipt under its
// own installation lock. No URL data becomes a command, flag or filesystem path.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {configuration,readState,save,environment,execute}=require('./deploy-auto');
const {acquire}=require('./deploy-lock');
const validToken=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function read(file,max=2*1024*1024){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>max)throw Error('invalid updater record');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}}
function historyPath(config){return path.join(config.home,process.platform==='darwin'?'Library/Application Support/Overseer':'.local/share/overseer','deploys/history.json');}
function pair(config){const history=read(historyPath(config));if(!Array.isArray(history)||!history.length)throw Error('deployment history unavailable');const current=history.at(-1),i=current.previous;if(!Number.isInteger(i)||i<0||i>=history.length-1)throw Error('no prior deployment');const previous=history[i];if(!/^[a-f0-9]{40}$/.test(current.commit||'')||(previous.commit!==null&&!/^[a-f0-9]{40}$/.test(previous.commit||''))||!/^[a-f0-9]{12,40}$/.test(previous.build||''))throw Error('invalid deployment identity');return {current,previous,receipt:crypto.createHash('sha256').update(JSON.stringify([current,previous])).digest('hex')};}
function actionDir(config){const dir=path.join(config.stateDir,'actions');try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('invalid updater actions directory');return dir;}
function capability(config,notice){
 let deployment;try{deployment=pair(config);}catch{return undefined;}
 if(deployment.current.commit!==notice.commit)return undefined;
 const token=crypto.randomBytes(32).toString('hex'),file=path.join(actionDir(config),token+'.json');
 save(file,{schema:1,commit:notice.commit,receipt:deployment.receipt,previous_commit:deployment.previous.commit,previous_build:deployment.previous.build,expires_at:Date.now()+7*24*60*60*1000});return token;
}
// Clicks open the Overseer app (its URL scheme); the notifier also accepts VS Code's.
const APP_SCHEME='overseer-desktop';
async function postNative(config,notice,token){
 const env=environment(config);
 // A temporary production (the deploy tests) never posts an owner-visible notice.
 if((config.targetArgs||[]).includes('--skip-notifier-registration'))throw Error('installed notifier not used by a test production');
 // Production's own home (scripts/deploy), never the VS Code extension's copy.
 const app=path.join(path.dirname(historyPath(config)),'..','bin','Overseer Notifier.app');
 if(!fs.statSync(path.join(app,'Contents/MacOS/notifier')).isFile())throw Error('installed notifier unavailable');
 const updated=notice.kind==='updated',body=updated?`Updated to ${notice.commit.slice(0,12)}.`:`Update ${notice.commit.slice(0,12)} was not installed. ${typeof notice.detail==='string'?notice.detail:'Check the update log.'}`;
 const resultFile=path.join(config.stateDir,'notice-'+crypto.randomBytes(8).toString('hex')+'.result');
 const flags=['--title',updated?'Overseer updated':'Overseer update needs attention','--body',body,'--open',APP_SCHEME+'://beelol.overseer/open-center','--thread','overseer-updates','--result',resultFile];
 if(token)flags.push('--rollback',APP_SCHEME+'://beelol.overseer/rollback-update?action='+token);
 try{
  await new Promise((resolve,reject)=>cp.execFile('/usr/bin/open',['-W','-n','-a',app,'--args',...flags],{env,timeout:25000,maxBuffer:65536},error=>error?reject(error):resolve()));
  const fd=fs.openSync(resultFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>4096)throw Error('invalid notifier result');const match=/^(\d+) (.*)/.exec(fs.readFileSync(fd,'utf8'));if(!match)throw Error('missing notifier result');return {code:Number(match[1]),message:match[2]};}finally{fs.closeSync(fd);}
 }finally{fs.rmSync(resultFile,{force:true});}
}
async function deliver(input,post=postNative){
 const config=configuration(input),release=acquire(path.join(config.stateDir,'poll.lock'));if(!release)return {status:'busy'};
 try{
  const file=path.join(config.stateDir,'state.json'),state=readState(file);
  for(const notice of state.notices.filter(n=>!n.delivery).slice(-8)){
   const token=notice.kind==='updated'?capability(config,notice):undefined;
   // Persist attempted delivery first: a crash or denied permission must not
   // reopen a prompt on every poll. Delivery failures remain locally visible.
   notice.delivery={code:null,attempted_at:new Date().toISOString()};if(token)notice.action=token;save(file,state);
   try{notice.delivery={...notice.delivery,...await post(config,notice,token)};}catch(e){notice.delivery={...notice.delivery,code:4,message:String(e.message).slice(0,2048)};}
   save(file,state);
  }
  return {status:'delivered'};
 }finally{release();}
}
async function rollback(input,token){
 if(!validToken(token))throw Error('invalid rollback action');
 const config=configuration(input),release=acquire(path.join(config.stateDir,'poll.lock'));if(!release)return {status:'deferred',reason:'updater_busy'};
 try{
  const file=path.join(actionDir(config),token+'.json'),action=read(file,8192);
  if(action.schema!==1||!validToken(action.receipt)||!/^[a-f0-9]{40}$/.test(action.commit||'')||(action.previous_commit!==null&&!/^[a-f0-9]{40}$/.test(action.previous_commit||''))||!/^[a-f0-9]{12,40}$/.test(action.previous_build||''))throw Error('invalid rollback action record');
  if(action.used_at)return {status:'already_used'};
  if(!Number.isSafeInteger(action.expires_at)||Date.now()>action.expires_at)throw Error('rollback action expired');
  if(pair(config).receipt!==action.receipt)throw Error('deployment has changed since this notification');
  const stateFile=path.join(config.stateDir,'state.json'),state=readState(stateFile);
  state.rollback_hold=action.commit;state.rollback_override=null;save(stateFile,state);
  const result=await execute(config,['--rollback','--yes','--no-wait','--json','--rollback-receipt',action.receipt]);
  let code;for(const line of result.stderr.split('\n')){try{code=JSON.parse(line).error?.code||code;}catch{}}
  if(result.code===3||result.code===4||['production_busy','deployment_in_progress','production_state_unavailable'].includes(code))return {status:'deferred',reason:'production_busy'};
  if(result.code!==0)throw Error('rollback failed; see local deployment history');
  const history=read(historyPath(config)),current=history.at(-1);
  if(current?.commit!==action.previous_commit||current?.build!==action.previous_build||current?.rollback_of!==action.commit.slice(0,12))throw Error('rollback completion did not match its recorded target');
  action.used_at=new Date().toISOString();save(file,action);return {status:'rolled_back',commit:current.commit};
 }finally{release();}
}
if(require.main===module){
 Promise.resolve().then(async()=>{
  const args=process.argv.slice(2);if(args.length!==4||args[0]!=='--config'||args[2]!=='--rollback'||!validToken(args[3]))throw Error('invalid rollback invocation');
  const config=configuration(read(args[1],65536));if(path.resolve(args[1])!==path.join(config.stateDir,'config.json'))throw Error('invalid rollback configuration');
  console.log(JSON.stringify(await rollback(config,args[3])));
 }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={deliver,rollback};
