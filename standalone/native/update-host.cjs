// Separate one-shot updater. It never kills a running app, daemon or agent.
const fs=require('fs'),path=require('path'),cp=require('child_process');
const updater=require('./update.cjs'),{argumentsFor}=require('./update-launch.cjs');
const argv=process.argv.slice(2), value=name=>argv[argv.indexOf(name)+1];
const planFile=value('--plan'), profile=value('--profile'), socket=value('--socket');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
 const plan=JSON.parse(fs.readFileSync(planFile,'utf8'));
 const currentApp=path.resolve(__dirname,'../../../..');
 if(plan.app!==currentApp||fs.realpathSync(plan.root)!==path.dirname(currentApp))throw Error('The update plan belongs to another standalone application.');
 const archiveDir=path.dirname(plan.archive);
 if(path.dirname(archiveDir)!==plan.root||!path.basename(archiveDir).startsWith('standalone-update-'))throw Error('The staged artifact is outside its private update directory.');
 const config=JSON.parse(fs.readFileSync(path.join(plan.app,'Contents/Resources/app/overseer-native/update.json'),'utf8'));
 const key=fs.readFileSync(path.join(plan.app,'Contents/Resources/app/overseer-native/update-key.pem'));
 // Authenticate here; install/rollback checks the actual live schema under its required lease.
 plan.release=updater.verify(plan.envelope,key,{bundleIdentifier:config.bundleIdentifier,platform:config.platform});
 if(await updater.digest(plan.archive)!==plan.release.sha256)throw Error('The staged artifact changed. Current application retained.');
 // A prior stage can hold the retained build after an interrupted atomic swap.
 // Leave it for identity-checked recovery under install's required lease.
 if(!argv.includes('--rollback'))plan.staged=updater.unpackVerified(plan.archive,plan.root,plan.release);
 const running=app=>cp.execFileSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8'}).split('\n').some(line=>Number(line.trim().split(/\s+/,1)[0])!==process.pid&&line.includes(app+'/Contents/MacOS/'));
 // Native quit/hot-exit retains dirty buffers. A cancelled quit simply leaves the plan staged.
 const deadline=Date.now()+60000;
 while(running(plan.app)&&Date.now()<deadline)await pause(500);
 if(running(plan.app))return;
 const ready=path.join(plan.root,'standalone-update-ready.json');
 const launch=async app=>{
   fs.rmSync(ready,{force:true});
   const product=JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/app/product.json'),'utf8'));
   const release=JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/app/overseer-native/release.json'),'utf8'));
   const executable=path.join(app,'Contents/MacOS',product.nameLong);
   const env={...process.env,OVERSEER_UPDATE_READY_FILE:ready};delete env.ELECTRON_RUN_AS_NODE;
   const child=cp.spawn(executable,argumentsFor(profile,path.join(plan.root,'extensions')),{env,detached:true,stdio:'ignore'});
   // spawn reports ENOENT/EACCES asynchronously. Keep the error inside launch(), so the
   // update transaction restores the previous app and always releases its idle lease.
   let launchError;child.on('error',error=>{launchError=error;});child.unref();
   const expires=Date.now()+60000;
   while(Date.now()<expires){
     if(launchError)throw Error('The replacement application could not start: '+launchError.message);
     if(fs.existsSync(ready)){const receipt=JSON.parse(fs.readFileSync(ready,'utf8'));if(receipt.ready===true&&receipt.overseerCommit===release.overseerCommit)return;}
     try{process.kill(child.pid,0);}catch{throw Error('The replacement application exited before it was ready.');}
     await pause(250);
   }
   // Do not kill a potentially dirty live app to force rollback. Leave it and the previous build.
   throw Error('The new app has not acknowledged readiness; its previous build is retained.');
 };
 const options={socket,leaseModule:path.join(__dirname,'deploy-lease.cjs'),launch,isRunning:running};
 const result=argv.includes('--rollback')?await updater.rollback({root:plan.root,app:plan.app,currentDataVersion:config.dataMax,...options}):await updater.install(plan,options);
 fs.writeFileSync(path.join(plan.root,'update-result.json'),JSON.stringify(result)+'\n',{mode:0o600});
})().catch(error=>{if(planFile)fs.writeFileSync(path.join(path.dirname(path.dirname(planFile)),'update-error.txt'),error.message+'\n',{mode:0o600});process.exitCode=1;});
