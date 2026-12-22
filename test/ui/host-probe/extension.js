'use strict';
// Test-only sidecar installed beside the unchanged packaged Overseer extension.
// No eval endpoint, TCP listener, credential access or production installation.
const fs=require('fs'),path=require('path'),net=require('net');
// Command ids the probe may run: Overseer's own and the workbench's (cdp.command resolves palette
// titles to these), and the few a test fires as another extension would (an extension's page, a
// preview, a default-placement open, Release Notes) and the editor's own typing (a hidden window
// gets no keyboard input). Anything else is refused. An argument
// { $file: '/absolute/path' } is passed as that file's Uri.
const COMMAND=/^((overseer|workbench|notifications)\.[A-Za-z0-9._-]+|vscode\.(open|diff)|markdown\.showPreview|extension\.open|git\.showOutput|update\.showCurrentReleaseNotes|cursorBottom|type)$/;
const uris=(vscode,args)=>args.map(arg=>arg&&typeof arg==='object'&&typeof arg.$file==='string'&&arg.$file.startsWith('/')?vscode.Uri.file(arg.$file):arg);
function start(vscode,config){
 const root=fs.realpathSync(config.root),mark=JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'),'utf8'));
 if(!/^\/private\/tmp\/ovs-ui-[A-Za-z0-9]+$/.test(root)||mark.pid!==config.ownerPid||mark.run!==config.run||!/^([a-f0-9]{48})$/.test(config.auth)||path.dirname(config.socket)!==root)throw Error('Host probe requires its owned isolated UI fixture');
 try{process.kill(config.ownerPid,0)}catch{throw Error('Host probe fixture owner is not alive')}
 const jobs=new Map(),connections=new Set();let next=0;
 // The palette's commands as contributed by every installed extension (titles resolve to ids in
 // the test driver). A command its manifest hides from the palette (`when: false`) is marked.
 const contributed=()=>{
  const text=value=>typeof value==='string'?value:value&&typeof value.value==='string'?value.value:'';
  const rows=[];
  for(const extension of vscode.extensions.all){
   const contributes=extension.packageJSON?.contributes||{};
   const hidden=new Set((contributes.menus?.commandPalette||[]).filter(entry=>entry?.when==='false').map(entry=>entry.command));
   for(const command of [].concat(contributes.commands||[])){
    if(!command||typeof command.command!=='string')continue;
    rows.push({id:command.command,title:text(command.title),category:text(command.category),hidden:hidden.has(command.command),extension:extension.id});
   }
  }
  return rows;
 };
 // Counts for test/perf/agent-events.js: Overseer's daemon requests by method (its own client,
 // counted from the first call on) and the extension host's live timers. Nothing of the caller runs.
 const requests={};let counted=false;
 const countRequests=()=>{
  if(counted)return true;
  const overseer=vscode.extensions.all.find(extension=>extension.id==='beelol.overseer'&&extension.extensionPath);
  if(!overseer)return false;
  const {DaemonClient}=require(path.join(overseer.extensionPath,'src','daemon-client.js'));
  const request=DaemonClient.prototype.request;
  DaemonClient.prototype.request=function(method,...rest){requests[method]=(requests[method]||0)+1;return request.call(this,method,...rest);};
  return counted=true;
 };
 const dispatch=async message=>{
  if(message.auth!==config.auth)throw Error('Host probe authorization refused');
  if(message.method==='ping')return{ready:true};
  if(message.method==='counts'){
   const counting=countRequests(),seen={...requests};
   if(message.reset)for(const method of Object.keys(requests))delete requests[method];
   return{counting,requests:seen,timers:process.getActiveResourcesInfo().filter(name=>name==='Timeout').length};
  }
  if(message.method==='begin'){
   if(typeof message.command!=='string'||!COMMAND.test(message.command)||!Array.isArray(message.args))throw Error('Unsupported host probe command');
   const ticket=String(++next),job={state:'pending'};jobs.set(ticket,job);
   // Reload can start the new extension host before the old one disposes its probe.
   // Release the listener now so the successor is not mistaken for a second window.
   // The accepted connection still returns its ticket (CDP verifies the new document).
   if(message.command==='workbench.action.reloadWindow' && listening){
    listening=false;
    server.close();
   }
   Promise.resolve().then(()=>vscode.commands.executeCommand(message.command,...uris(vscode,message.args))).then(()=>{job.state='done'},error=>{job.state='failed';job.error=String(error?.message||error).slice(0,500)});
   return{ticket};
  }
  if(message.method==='result'){
   const job=jobs.get(message.ticket);if(!job)throw Error('Unknown host probe ticket');
   const result={...job};if(job.state!=='pending')jobs.delete(message.ticket);return result;
  }
  if(message.method==='commands')return{contributed:contributed(),registered:await vscode.commands.getCommands(true)};
  if(message.method==='tabs')return vscode.window.tabGroups.all.flatMap(group=>group.tabs.map(tab=>({label:tab.label,active:tab.isActive,groupActive:group.isActive,dirty:tab.isDirty,pinned:tab.isPinned,preview:tab.isPreview,column:group.viewColumn,uri:tab.input?.uri?.toString(),viewType:tab.input?.viewType})));
  // The standalone app has no tab strip to click a close button on: close the text editors whose label matches.
  if(message.method==='closeEditors'){const re=new RegExp(String(message.pattern||'^$'));const tabs=vscode.window.tabGroups.all.flatMap(g=>g.tabs).filter(t=>re.test(t.label)&&(message.any||t.input instanceof vscode.TabInputText));if(tabs.length)await vscode.window.tabGroups.close(tabs);return tabs.length;}
  // No tab strip to click in the standalone app: bring an editor forward by its label, as a click on its tab would.
  if(message.method==='reveal'){const re=new RegExp(String(message.pattern||'^$'));for(const g of vscode.window.tabGroups.all){const i=g.tabs.findIndex(t=>re.test(t.label));if(i<0)continue;const names=['First','Second','Third','Fourth','Fifth','Sixth','Seventh','Eighth'];if(g.viewColumn>=1&&g.viewColumn<=8)await vscode.commands.executeCommand(`workbench.action.focus${names[g.viewColumn-1]}EditorGroup`);await vscode.commands.executeCommand('workbench.action.openEditorAtIndex',i);return g.tabs[i].label;}return null;}
  throw Error('Unsupported host probe method');
 };
 const server=net.createServer(socket=>{
  connections.add(socket);socket.setEncoding('utf8');socket.setTimeout(15000,()=>socket.destroy());let data='',answered=false;
  socket.on('close',()=>connections.delete(socket));socket.on('error',()=>{});
  socket.on('data',chunk=>{
   if(answered)return;data+=chunk;if(data.length>65536){answered=true;socket.end(JSON.stringify({error:'Host probe request too large'})+'\n');return}
   const newline=data.indexOf('\n');if(newline<0)return;answered=true;
   Promise.resolve().then(()=>dispatch(JSON.parse(data.slice(0,newline)))).then(result=>socket.end(JSON.stringify({result})+'\n'),error=>socket.end(JSON.stringify({error:String(error.message)})+'\n'));
  });
 });
 // One app can open several windows of the same profile (File: New Window), each with its own
 // extension host and so its own probe. The first window's probe owns the socket; a later window's
 // probe stays idle rather than take it over. A socket left by a host that died is reclaimed.
 let listening=false;
 const live=()=>new Promise(resolve=>{const probe=net.createConnection(config.socket);probe.once('connect',()=>{probe.destroy();resolve(true)});probe.once('error',()=>resolve(false))});
 const listen=()=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.socket,()=>{server.removeListener('error',reject);listening=true;fs.chmodSync(config.socket,0o600);resolve()})});
 const ready=listen().catch(async error=>{
  if(error.code!=='EADDRINUSE')throw error;
  if(await live())return;
  fs.rmSync(config.socket,{force:true});
  return listen();
 });
 return{ready,dispose(){for(const socket of connections)socket.destroy();jobs.clear();return listening?new Promise(resolve=>server.close(resolve)):Promise.resolve()}};
}
function activate(context){const probe=start(require('vscode'),JSON.parse(fs.readFileSync(path.join(__dirname,'fixture.json'),'utf8')));context.subscriptions.push({dispose:()=>probe.dispose()});return probe.ready;}
module.exports={activate,start};
