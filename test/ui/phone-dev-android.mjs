// Opt-in AC210 disposable Android coordinator. All external operations happen only
// when createPrivateAndroid is called by the proof driver, never on module import.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import cp from 'node:child_process';
import crypto from 'node:crypto';
// Source and arm64 binary audit covers these exact installed ADB bytes.
const AUDITED_ADB_SHA256='9fdf861259dc807937b13afdd5f053c7fda9f3b7726933fe0e0f45130ecb8dc7';
import { androidTarget, privateAdbServerArgs } from '../../phone/scripts/lib/android-target.mjs';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const run=(program,args,env,options={})=>{const output=cp.execFileSync(program,args,{env,encoding:'utf8',timeout:15000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],...options});return Buffer.isBuffer(output)?output:output.trim();};
const decode=s=>s.replaceAll('&quot;','"').replaceAll('&apos;',"'").replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
export function nativeNodes(xml){
 return [...xml.matchAll(/<node\b([^>]*)>/g)].map(match=>Object.fromEntries([...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(a=>[a[1],decode(a[2])])));
}
export function nodeForId(nodes,id){return nodes.find(n=>n['resource-id']===id||n['resource-id']?.endsWith('/'+id));}
export function pointForNode(node){
 const m=/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/.exec(node?.bounds||'');
 if(!m||node.enabled==='false'||Number(m[3])<=Number(m[1])||Number(m[4])<=Number(m[2]))throw Error('Native UI target is not enabled with positive bounds');
 return {x:Math.floor((Number(m[1])+Number(m[3]))/2),y:Math.floor((Number(m[2])+Number(m[4]))/2)};
}
export async function waitNative(label,get,timeout=90000){
 const end=Date.now()+timeout;let last;
 while(Date.now()<end){try{last=await get();if(last)return last;}catch(error){last=error.message;}await delay(200);}
 throw Error(`${label} did not become ready: ${typeof last==='string'?last:'not visible'}`);
}
// cp -cR preserves symlinks. Rebase links into the source tree onto the
// private clone and reject every external link before running any copied tool.
export function rebaseCloneLinks(source,destination){
 const original=fs.realpathSync(source),copy=fs.realpathSync(destination),stack=[copy];let visited=0;
 while(stack.length){const folder=stack.pop();for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
  if(++visited>250000)throw Error('Private clone metadata exceeds bounded entry count');
  const target=path.join(folder,entry.name);
  if(entry.isSymbolicLink()){
   const old=path.join(original,path.relative(copy,target)),real=fs.realpathSync(old);
   if(real!==original&&!real.startsWith(original+path.sep))throw Error('External symlink refused in private Android tool/cache clone');
   const mapped=path.join(copy,path.relative(original,real));fs.unlinkSync(target);fs.symlinkSync(path.relative(path.dirname(target),mapped),target);
  }else if(entry.isDirectory())stack.push(target);
 }}
}
async function freePort(){const server=net.createServer();await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function consolePort(){
 for(let port=5586;port<=5680;port+=2){const servers=[];try{for(const p of [port,port+1]){const server=net.createServer();servers.push(server);await new Promise((resolve,reject)=>server.once('error',reject).listen(p,'127.0.0.1',resolve));}return port;}catch{}finally{for(const server of servers)await new Promise(resolve=>server.close(()=>resolve()));}}
 throw Error('No private emulator console/ADB port pair available');
}
// Publish ownership before starting anything. A rejected inner cleanup remains
// visible to the outer cleanup, which must retain private state on uncertainty.
export async function startRegisteredAndroid(resource,onResource,start){
 if(typeof onResource!=='function')throw Error('Android resource registration callback is required');
 onResource(resource);
 try{await start();return resource;}catch(error){
  try{await resource.cleanup();}catch(cleanup){throw new AggregateError([error,cleanup],'Android startup and owned cleanup failed');}
  throw error;
 }
}
export async function createPrivateAndroid({root,env,name,note,evidence,onResource}){
 for(const key of ['ANDROID_HOME','JAVA_HOME'])if(!env[key])throw Error(`Explicit ${key} is required; no tool discovery fallback`);
 if(fs.realpathSync(env.ANDROID_HOME)!=='/opt/homebrew/share/android-commandlinetools')throw Error('Qualification must copy the original installed SDK, never a prepared wrapper SDK');
 for(const dir of ['android-user','avd','gradle','m2','prefs'])fs.mkdirSync(path.join(root,dir),{recursive:true});
 const sdk=path.join(root,'sdk');
 // APFS clone-on-write makes build metadata private without changing the source SDK.
 run('/bin/cp',['-cR',env.ANDROID_HOME,sdk],env,{timeout:60000});rebaseCloneLinks(env.ANDROID_HOME,sdk);
 if(env.OVERSEER_ANDROID_GRADLE_SEED){for(const part of ['caches','wrapper']){const source=path.join(env.OVERSEER_ANDROID_GRADLE_SEED,part);if(fs.existsSync(source)){const destination=path.join(root,'gradle',part);run('/bin/cp',['-cR',source,destination],env,{timeout:60000});rebaseCloneLinks(source,destination);}}}
 const port=await consolePort();let serverPort=await freePort();
 while([5037,port,port+1].includes(serverPort))serverPort=await freePort();
 const selected={...env,ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk,ANDROID_SERIAL:`emulator-${port}`,OVERSEER_ANDROID_QUALIFICATION_ROOT:root,OVERSEER_ANDROID_AVD:name,OVERSEER_ANDROID_SERIAL:`emulator-${port}`,
  ANDROID_USER_HOME:path.join(root,'android-user'),ANDROID_EMULATOR_HOME:path.join(root,'android-user'),ANDROID_AVD_HOME:path.join(root,'avd'),GRADLE_USER_HOME:path.join(root,'gradle'),
  ANDROID_ADB_SERVER_ADDRESS:'127.0.0.1',ANDROID_ADB_SERVER_PORT:String(serverPort),ADB_SERVER_SOCKET:`tcp:127.0.0.1:${serverPort}`,ADB_USB:'0',ADB_MDNS:'0',ADB_MDNS_AUTO_CONNECT:'0',ADB_LOCAL_TRANSPORT_MAX_PORT:'0',
  PATH:`${env.JAVA_HOME}/bin:${sdk}/platform-tools:${env.PATH}`,EXPO_OFFLINE:'1',EXPO_NO_TELEMETRY:'1',npm_config_offline:'true',CI:'1'};
 fs.writeFileSync(path.join(root,'android-target.json'),JSON.stringify({v:1,root,avd:name,serial:selected.OVERSEER_ANDROID_SERIAL,serverPort}),{mode:0o600});
 selected.JAVA_TOOL_OPTIONS=`-Duser.home=${selected.HOME} -Dmaven.repo.local=${root}/m2 -Djava.util.prefs.userRoot=${root}/prefs`;
 const target=androidTarget(selected),children=[],logs=[];
 const adbSha256=crypto.createHash('sha256').update(fs.readFileSync(target.adb)).digest('hex');
 if(adbSha256!==AUDITED_ADB_SHA256)throw Error('Private Android qualification requires the exact safety-audited ADB bytes');
 const emulatorPins={'emulator/emulator':'c12c8d72da94cb5abd7f9d2578923d05ff94ea827f0ee593c6e563c96edc0d42','emulator/qemu/darwin-aarch64/qemu-system-aarch64':'8c92acf48adc8e231f1ce90aae4b02464f43dd43a7de0005d74b77c7419ddc48'};
 for(const [relative,expected]of Object.entries(emulatorPins))if(crypto.createHash('sha256').update(fs.readFileSync(path.join(sdk,relative))).digest('hex')!==expected)throw Error('Private Android qualification requires the exact port-audited emulator bytes');
 const spawn=(program,args,label)=>{const log=fs.openSync(path.join(evidence,label+'.log'),'a');logs.push(log);const child=cp.spawn(program,args,{env:selected,detached:true,stdio:['ignore',log,log]});child.once('error',error=>{child.spawnFailure=error;});if(!child.pid)throw Error(`Private ${label} did not spawn`);children.push({child,program,label});fs.writeFileSync(path.join(root,'android-resources.json'),JSON.stringify(children.map(c=>({pid:c.child.pid,processGroup:c.child.pid,program:c.program,label:c.label})),null,2),{mode:0o600});return child;};
 const adb=(args,options)=>run(target.adb,target.args(args),selected,options);
 const proof={adbSha256,emulatorPins,disposable:true,name,serial:target.serial,serverPort,root,resourceBounds:{cores:2,memoryMiB:2048},serverControls:{oneDevice:target.serial,usbEnabled:false,mdnsEnabled:false,mdnsAutoConnect:'0',localTransportMaxPort:0}};
 let cleanupPending;
 const cleanup=()=>cleanupPending||(cleanupPending=performCleanup());
 async function performCleanup(){
  const errors=[];
  // Exact serial command only. An absent/failed device never triggers a global fallback.
  try{if(children.some(c=>c.label==='private-adb-server'&&c.child.exitCode===null&&c.child.signalCode===null)&&children.some(c=>c.label==='private-emulator')&&adb(['emu','avd','name']).split('\n')[0].trim()===name)adb(['emu','kill']);}catch(error){note('private emulator shutdown unavailable',error.message);}
  for(const {child,label} of children.slice().reverse()){
   try{if(child.exitCode===null&&child.signalCode===null){process.kill(-child.pid,'SIGTERM');await waitNative(label+' exit',()=>child.exitCode!==null||child.signalCode!==null,5000);}}
   catch(error){if(child.exitCode===null&&child.signalCode===null){try{process.kill(-child.pid,'SIGKILL');}catch(kill){if(kill.code!=='ESRCH')errors.push(kill);}try{await waitNative(label+' killed',()=>child.exitCode!==null||child.signalCode!==null,5000);}catch(end){errors.push(end);}}}
  }
  for(const {child,label} of children){try{process.kill(-child.pid,0);errors.push(Error(`${label} process group remains`));}catch(error){if(error.code!=='ESRCH')errors.push(error);}}
  for(const fd of logs)try{fs.closeSync(fd);}catch(error){errors.push(error);}
  if(errors.length)throw new AggregateError(errors,'Private Android processes did not cleanly stop');
 }
 const resource={env:selected,target,proof,adb,cleanup};
 return startRegisteredAndroid(resource,onResource,async()=>{
  // Help cannot start a server; unsupported isolation controls fail before startup.
  const help=run(target.adb,['help'],selected);
  const serverArgs=privateAdbServerArgs(target,help);
  fs.writeFileSync(path.join(evidence,'adb-isolation-help.txt'),help);
  run(path.join(selected.ANDROID_HOME,'cmdline-tools/latest/bin/avdmanager'),['create','avd','--name',name,'--package','system-images;android-35;google_apis;arm64-v8a','--device','pixel_7'],selected,{input:'no\n',timeout:30000});
  const server=spawn(target.adb,serverArgs,'private-adb-server');proof.serverPid=server.pid;proof.serverCommand={program:target.adb,args:serverArgs};
  await waitNative('private ADB listener',()=>new Promise(resolve=>{if(server.exitCode!==null)return resolve(false);const socket=net.createConnection({host:'127.0.0.1',port:serverPort});socket.once('connect',()=>{socket.destroy();resolve(true);});socket.once('error',()=>resolve(false));}),10000);
  const emulator=spawn(path.join(selected.ANDROID_HOME,'emulator/emulator'),['-avd',name,'-port',String(port),'-no-window','-no-audio','-no-boot-anim','-no-snapshot','-cores','2','-memory','2048','-gpu','swiftshader'],'private-emulator');proof.emulatorPid=emulator.pid;
  await waitNative('owned Android boot',()=>adb(['emu','avd','name']).split('\n')[0].trim()===name&&adb(['shell','getprop','sys.boot_completed'])==='1',180000);
  note('private Android booted',proof);
 });
}
export async function pairAndroidUi({android,code,name,devRun,standardRuns,evidence,note}){
 const {adb}=android;
 const tree=()=>{adb(['shell','uiautomator','dump','/sdcard/overseer-ac210.xml']);return nativeNodes(adb(['exec-out','cat','/sdcard/overseer-ac210.xml']));};
 const visible=id=>nodeForId(tree(),id);
 const tap=async id=>{const node=await waitNative('native '+id,()=>visible(id));const p=pointForNode(node);adb(['shell','input','tap',String(p.x),String(p.y)]);};
 const text=value=>{if(!/^[A-Za-z0-9 -]+$/.test(value))throw Error('Only synthetic safe pairing input is permitted');adb(['shell','input','text',value.replaceAll(' ','%s')]);};
 await tap('pair.name');adb(['shell','input','keyevent','KEYCODE_MOVE_END',...Array(40).fill('KEYCODE_DEL')]);text(name);
 await tap('pair.code');text(code);await tap('pair.submit');
 await waitNative('actual native agents screen',async()=>{const nodes=tree();if(nodeForId(nodes,'pair.notifications.reason')){await tap('pair.notifications.later');return false;}return nodeForId(nodes,'agents.screen');});
 const nodes=tree();
 if(!nodeForId(nodes,`agents.row.${devRun}`))throw Error('Dev A agent is not rendered in Android UI');
 for(const id of standardRuns)if(nodeForId(nodes,`agents.row.${id}`))throw Error('Standard daemon agent leaked into Android UI');
 pointForNode(nodeForId(nodes,`agents.row.${devRun}`));
 const displayedRuns=nodes.map(n=>/agents\.row\.(.+)$/.exec(n['resource-id']||'')?.[1]).filter(Boolean);
 const xml=nodes.filter(n=>n['resource-id']?.startsWith('agents.')).map(n=>({id:n['resource-id'],bounds:n.bounds}));
 fs.writeFileSync(path.join(evidence,'android-agents-ui.json'),JSON.stringify(xml,null,2));
 fs.writeFileSync(path.join(evidence,'dev-a-only-while-standard-code-open.png'),Buffer.from(adb(['exec-out','screencap','-p'],{encoding:null,maxBuffer:64*1024*1024})));
 note('actual Android pairing and A-only rendered agents passed',{devRun,standardAbsent:standardRuns});
 return {status:0,signal:null,stdout:'actual A-only Android native UI passed',stderr:'',displayedRuns};
}
