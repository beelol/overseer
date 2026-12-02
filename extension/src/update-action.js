// A native update action resolves only against the owner's installed private
// updater. The URL supplies a random capability, never a command or path.
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
async function invoke(token,{home=os.homedir()}={}){
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw Error('invalid rollback action');
 home=fs.realpathSync(home);
 const stateDir=path.join(home,'Library/Application Support/Overseer/deploys/auto'),file=path.join(stateDir,'config.json');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let config;
 try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>65536)throw Error('invalid private updater configuration');config=JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}
 if(config.schema!==1||config.home!==home||config.stateDir!==stateDir||fs.realpathSync(stateDir)!==stateDir||typeof config.node!=='string'||!path.isAbsolute(config.node)||typeof config.deployScript!=='string')throw Error('invalid private updater configuration');
 const runner=fs.realpathSync(path.dirname(config.deployScript));
 if(path.dirname(runner)!==path.join(stateDir,'runner')||!/^[a-f0-9]{64}$/.test(path.basename(runner)))throw Error('invalid private updater controller');
 const script=path.join(runner,'deploy-auto-action.js');if(!fs.lstatSync(script).isFile()||fs.lstatSync(script).isSymbolicLink())throw Error('invalid private updater controller');
 const env={...process.env,...config.environment,HOME:home};delete env.ELECTRON_RUN_AS_NODE;
 return new Promise((resolve,reject)=>cp.execFile(config.node,[script,'--config',file,'--rollback',token],{env,encoding:'utf8',timeout:610000,maxBuffer:65536},(error,out,err)=>{
  if(error)return reject(Error(String(err||error.message).slice(0,2048)));
  try{resolve(JSON.parse(out));}catch{reject(Error('invalid rollback controller response'));}
 }));
}
module.exports={invoke};
