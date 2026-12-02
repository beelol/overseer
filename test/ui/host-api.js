'use strict';
const fs=require('fs'),path=require('path'),net=require('net'),crypto=require('crypto'),cp=require('child_process');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function install({root,extensions,ownerDaemon=false}){
 if(ownerDaemon)throw Error('Host probe cannot use the owner daemon');
 root=fs.realpathSync(root);const mark=JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'),'utf8'));
 if(!/^\/private\/tmp\/ovs-ui-[A-Za-z0-9]+$/.test(root)||mark.pid!==process.pid)throw Error('Host probe requires the current isolated fixture owner');
 const destination=path.resolve(extensions);if(!destination.startsWith(root+path.sep))throw Error('Host probe installation escaped its private fixture');
 let ancestor=destination;while(!fs.existsSync(ancestor))ancestor=path.dirname(ancestor);if(!fs.realpathSync(ancestor).startsWith(root+path.sep)&&fs.realpathSync(ancestor)!==root)throw Error('Host probe installation crosses a symlink outside the fixture');
 const config={root,ownerPid:process.pid,run:mark.run,auth:crypto.randomBytes(24).toString('hex'),socket:path.join(root,'host-probe-'+crypto.randomBytes(4).toString('hex')+'.sock')};
 const staging=fs.mkdtempSync(path.join(root,'host-api-')),dir=path.join(staging,'extension');fs.mkdirSync(dir,{mode:0o700});
 fs.copyFileSync(path.join(__dirname,'host-probe/extension.js'),path.join(dir,'extension.js'));
 fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'native-host-probe',publisher:'overseer-fixture',version:'0.0.1',engines:{vscode:'^1.90.0'},main:'extension.js',activationEvents:['onStartupFinished'],extensionKind:['workspace'],capabilities:{untrustedWorkspaces:{supported:true},virtualWorkspaces:true}}));
 fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify(config),{mode:0o600});
 fs.writeFileSync(path.join(staging,'extension.vsixmanifest'),`<?xml version="1.0" encoding="utf-8"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="native-host-probe" Version="0.0.1" Publisher="overseer-fixture"/><DisplayName>Overseer native test probe</DisplayName><Description xml:space="preserve">Private fixture command completion and tab identity</Description><Tags/><Categories>Other</Categories><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.90.0"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>`);
 fs.writeFileSync(path.join(staging,'[Content_Types].xml'),'<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>');
 const vsix=path.join(staging,'native-host-probe.vsix');cp.execFileSync('zip',['-q','-r',vsix,'extension','extension.vsixmanifest','[Content_Types].xml'],{cwd:staging});
 return {...client(config),vsix,fixture:path.join(dir,'fixture.json')};
}
function client(config){
 let ready;
 function call(method,params={}){return new Promise((resolve,reject)=>{
  const socket=net.createConnection(config.socket);let data='',done=false;const finish=(error,value)=>{if(done)return;done=true;socket.destroy();error?reject(error):resolve(value)};
  socket.setEncoding('utf8');socket.setTimeout(15000,()=>finish(Error('Host probe RPC timed out')));socket.once('connect',()=>socket.write(JSON.stringify({...params,auth:config.auth,method})+'\n'));
  socket.on('data',chunk=>{data+=chunk;const newline=data.indexOf('\n');if(newline<0)return;try{const message=JSON.parse(data.slice(0,newline));message.error?finish(Error(message.error)):finish(null,message.result)}catch(error){finish(error)}});
  socket.once('error',error=>finish(error));socket.once('end',()=>{if(!done)finish(Error('Host probe closed without a response'))});
 })}
 // The socket is absent while its extension host restarts (a window reload): wait for it again.
 // Never a replay: a command is only sent once the channel answers.
 const waitReady=()=>ready||=(async()=>{const end=Date.now()+15000;while(true){try{return await call('ping')}catch(error){if(!['ENOENT','ECONNREFUSED'].includes(error.code)||Date.now()>=end){ready=undefined;if(['ENOENT','ECONNREFUSED'].includes(error.code))error.message='The host probe did not answer in 15 s (is its extension running in this window?): '+error.message;throw error}await delay(25)}}})();
 async function begin(command,args=[]){await waitReady();return(await call('begin',{command,args})).ticket}
 async function finish(ticket,ms=15000){const end=Date.now()+ms;while(true){const result=await call('result',{ticket});if(result.state==='failed')throw Error(result.error);if(result.state==='done')return;if(Date.now()>=end)throw Error('Host command did not finish inside its existing observation budget');await delay(25)}}
 return{call,ready:waitReady,reset(){ready=undefined},begin,finish,async command(command,args=[],ms=15000){return finish(await begin(command,args),ms)},async tabs(){await waitReady();return call('tabs')},async closeEditors(pattern,any=false){await waitReady();return call('closeEditors',{pattern,any})},async reveal(pattern){await waitReady();return call('reveal',{pattern})},async commands(){await waitReady();return call('commands')}};
}
module.exports={install,client};
