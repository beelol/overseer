// Overseer's one permission mode (AC-328) on the Mac: the composer shows the daemon's mode, a
// change made on the phone reaches it at once with nothing reloaded, and after the Mac's window
// was disconnected it reads the mode again instead of the one it heard before.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const load=Module._load;Module._load=function(name,...rest){return name==='vscode'?{workspace:{isTrusted:true,getConfiguration:()=>({get:(_k,d)=>d}),onDidGrantWorkspaceTrust:()=>({dispose(){}})}}:load.call(this,name,...rest)};
const {CommandCenter}=require('../../extension/src/command-center');Module._load=load;
const turn=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
  // The daemon: one mode, set by whichever surface calls permission.task_mode, heard by all.
  let daemonMode='auto';const client=new EventEmitter();client.connected=true;
  const set=(mode,by)=>{daemonMode=mode;client.emit('event',{kind:'task_mode',source:by,payload:{mode,label:mode}});};
  client.request=async(method,params)=>{if(method!=='permission.task_mode')return {};if(params&&params.mode)set(params.mode,'user');return {mode:daemonMode};};
  const posts=[];const center=new CommandCenter({subscriptions:[]},{onDidChange(){}},{client,launcher:{client,data:async()=>({accounts:[],trusted:true,taskMode:daemonMode})}});
  center.pushOverseer=async()=>{};center.pushOverseerSoon=()=>{};center.panel={webview:{postMessage:m=>posts.push(m)}};
  const shown=()=>posts.filter(m=>m.type==='taskMode').map(m=>m.mode).at(-1);

  // The phone changes the mode: the Mac's composer shows it at once.
  set('acceptEdits','phone');
  assert.equal(shown(),'acceptEdits','the phone\'s change reaches the Mac\'s select without a reload');
  // The Mac's own select changes it with the same call; the daemon holds it.
  await center.receive({type:'taskMode',mode:'manual'});await turn();
  assert.equal(daemonMode,'manual');assert.equal(shown(),'manual');
  await center.receive({type:'composerData'});await turn();
  assert.equal(posts.filter(m=>m.type==='composerData').at(-1).data.taskMode,'manual','the composer opens on the daemon\'s mode');

  // Disconnected: the phone changes the mode and the Mac's window hears nothing. Reconnected, it
  // reads the mode again and shows the daemon's, not the one it heard last.
  client.connected=false;client.emit('disconnected');
  daemonMode='auto';
  client.connected=true;client.emit('connected');await turn();await turn();
  assert.equal(shown(),'auto','after reconnecting the Mac shows the mode the phone set while it was away');
  await center.receive({type:'composerData'});await turn();
  assert.equal(posts.filter(m=>m.type==='composerData').at(-1).data.taskMode,'auto','and its composer data is the daemon\'s too');
  // This window last showed Auto. An unavailable daemon cannot confirm that it still applies.
  const request=client.request;
  client.request=async()=>{throw Error('connection interrupted');};
  client.emit('connected');await turn();
  assert.equal(shown(),'manual','a failed reconnect asks first');
  client.request=request;
  await center.receive({type:'composerData'});await turn();
  assert.equal(posts.filter(m=>m.type==='composerData').at(-1).data.taskMode,'auto','the fallback is not a saved preference');

  // The phone changes to Ask first before a slow refresh of the old Auto value arrives.
  let release;
  client.request=()=>new Promise(resolve=>{release=resolve;});
  client.emit('connected');await turn();
  set('manual','phone');
  release({mode:'auto'});await turn();
  assert.equal(shown(),'manual','an earlier read cannot undo a live permission change');
  console.log('One permission mode on the Mac follows the phone, live and after reconnecting PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
