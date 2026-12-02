'use strict';
// Versioned finite entry, selected by the stable private launcher.
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let root,configuration;
function read(file,max=65536){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>max)throw Error('invalid updater file');return JSON.parse(fs.readFileSync(fd,'utf8'));}finally{fs.closeSync(fd);}}
function atomic(file,value){const temp=file+'.'+crypto.randomBytes(8).toString('hex');fs.writeFileSync(temp,value,{flag:'wx',mode:0o600});try{fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}}
function record(result){
 const log=path.join(root,'checks.jsonl');let prior='';
 try{const fd=fs.openSync(log,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const stat=fs.fstatSync(fd);if(!stat.isFile())throw Error('invalid updater log');const bytes=Buffer.alloc(Math.min(stat.size,131072));fs.readSync(fd,bytes,0,bytes.length,Math.max(0,stat.size-bytes.length));prior=bytes.toString('utf8');}finally{fs.closeSync(fd);}}catch(error){if(error.code!=='ENOENT')throw error;}
 atomic(log,prior+JSON.stringify({time:new Date().toISOString(),...result})+'\n');
}
(async()=>{
 const args=process.argv.slice(2);if(args.length!==3||args[0]!=='--config'||args[2]!=='--once')throw Error('invalid updater invocation');
 const expected=path.resolve(__dirname,'../..');
 if(args[1]!==path.join(expected,'config.json'))throw Error('updater config escaped its private directory');
 const config=read(args[1]),runner=fs.realpathSync(path.dirname(config.deployScript));
 if(fs.realpathSync(config.stateDir)!==expected||!runner.startsWith(expected+path.sep+'runner'+path.sep))throw Error('updater runner escaped its private directory');
 root=expected;configuration=config;
 if(config.enabled!==true){console.log(JSON.stringify({status:'disabled'}));return;}
 const result=await require(path.join(runner,'deploy-auto.js')).cycle(config);
 if((result.status==='deployed'||result.status==='current'&&result.verified_deployment===true)
    &&read(args[1]).controllerCommit!==result.commit)require(path.join(runner,'deploy-auto-job.js')).refresh(config,result.commit);
 await require(path.join(runner,'deploy-auto-action.js')).deliver(config);
 record(result);fs.rmSync(path.join(root,'last-error.json'),{force:true});console.log(JSON.stringify(result));
})().catch(error=>{
 const result={status:'error',reason:String(error.message).slice(0,2048)};
 if(root){try{record(result);atomic(path.join(root,'last-error.json'),JSON.stringify(result)+'\n');}catch{}}
 console.error(JSON.stringify(result));process.exitCode=1;
}).finally(()=>{
 if(!configuration)return;
 // Off prevents future polls immediately, but a current installer is allowed to
 // finish. Only then does its own entry remove the disabled launchd service.
 try{if(read(path.join(root,'config.json')).enabled===false)cp.spawnSync(configuration.launchctl,['bootout',configuration.target],{stdio:'ignore',timeout:10000});}catch{}
});
