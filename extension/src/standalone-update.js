const vscode=require('vscode'),fs=require('fs'),path=require('path'),cp=require('child_process');
function registerUpdates(context,client,log){
 const native=process.env.OVERSEER_NATIVE_ROOT||path.resolve(context.extensionPath,'../..','overseer-native');
 const configFile=path.join(native,'update.json');
 const invoke=async rollback=>{
  if(!fs.existsSync(configFile))throw Error('This private build has no configured signed update channel.');
  const config=JSON.parse(fs.readFileSync(configFile,'utf8'));
  const app=path.resolve(native,'../../../..');
  const root=path.dirname(app), updater=require(path.join(native,'update.cjs'));
  const key=fs.readFileSync(path.join(native,'update-key.pem'));
  const hello=await client.request('hello');
  if(!Number.isSafeInteger(hello.data_schema_version))throw Error('Update requires a daemon that reports its data version.');
  let plan;
  if(rollback){
    if(!fs.existsSync(path.join(root,'previous.app')))throw Error('There is no previous standalone application.');
    // The host re-verifies the last signed release before attempting a compatible rollback.
    const pending=path.join(root,'pending-update.json');if(!fs.existsSync(pending))throw Error('The signed update record is missing.');
    plan=JSON.parse(fs.readFileSync(pending,'utf8'));
  }else{
    const envelope=await updater.fetchManifest(config.feed,key,{bundleIdentifier:config.bundleIdentifier,platform:config.platform,dataVersion:hello.data_schema_version});
    if(envelope.release.version===config.version){require('./notice-center').center.say('Overseer is up to date.');return;}
    const compare=v=>v.split(/[.+-]/).slice(0,3).map(Number);
    const before=compare(config.version),after=compare(envelope.release.version);
    if(!after.some((n,i)=>n>before[i]&&after.slice(0,i).every((v,k)=>v===before[k])))throw Error('The update feed does not offer a newer version.');
    const yes=await vscode.window.showInformationMessage(`Overseer ${envelope.release.version} is available. Download and prepare it?`,'Prepare Update');if(yes!=='Prepare Update')return;
    plan=await updater.stage({envelope,key,root,app,expected:{bundleIdentifier:config.bundleIdentifier,platform:config.platform,dataVersion:hello.data_schema_version}});
    plan.envelope=envelope;
    fs.writeFileSync(plan.planFile,JSON.stringify(plan,null,2)+'\n',{mode:0o600});
    fs.writeFileSync(path.join(root,'pending-update.json'),JSON.stringify(plan,null,2)+'\n',{mode:0o600});
  }
  const choice=await vscode.window.showInformationMessage(rollback?'Close Overseer and restore the previous compatible application?':'Update prepared. Close Overseer to install it when agents are idle?','Close and Continue');
  if(choice!=='Close and Continue')return;
  const socket=client.socketPath();
  const child=cp.spawn(process.execPath,[path.join(native,'update-host.cjs'),'--plan',plan.planFile,'--profile',path.resolve(context.globalStorageUri.fsPath,'../../..'),'--socket',socket,...(rollback?['--rollback']:[])],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},detached:true,stdio:'ignore'});child.unref();
  // This ordinary workbench command honors hot-exit, dirty buffers and cancelled shutdown.
  await vscode.commands.executeCommand('workbench.action.quit');
 };
 for(const [name,rollback]of[['checkUpdates',false],['rollback',true]])context.subscriptions.push(vscode.commands.registerCommand('overseer.standalone.'+name,()=>invoke(rollback).catch(error=>{log(error.message);require('./notice-center').center.say(require('../media/plain-words.js').failure(error,rollback?'Overseer was not rolled back. Try again.':'The update did not work. Try again.'),{error:true});})));
}
module.exports={registerUpdates};
