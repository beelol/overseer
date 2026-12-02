// Explicit disposable-device boundary shared by the launcher and native proof tools.
// Normal launches retain their existing SDK/AVD behavior. A partial qualification
// descriptor fails before any ADB command, never falling back to the global server.
import fs from 'node:fs';
import path from 'node:path';

function fail(message) { throw new Error(`Private Android target: ${message}`); }
function integer(value, label) {
  if (!/^[0-9]+$/.test(value || '')) fail(`${label} is required`);
  const n=Number(value);
  if (!Number.isInteger(n)||n<1024||n>65534) fail(`${label} is outside the allowed port range`);
  return n;
}
export function androidTarget(env=process.env, fallbackSdk=null) {
  const sdk=env.ANDROID_HOME||fallbackSdk;
  const adb=sdk?path.join(sdk,'platform-tools','adb'):'adb';
  const avd=env.OVERSEER_ANDROID_AVD||'Overseer_API_35';
  const strict=!!(env.OVERSEER_ANDROID_QUALIFICATION_ROOT||env.OVERSEER_ANDROID_SERIAL);
  if(!strict)return {strict:false,adb,avd,args:args=>args.slice()};
  const root=env.OVERSEER_ANDROID_QUALIFICATION_ROOT;
  if(!root||!path.isAbsolute(root)||!sdk||!path.isAbsolute(sdk))fail('absolute private root and SDK are required');
  const realRoot=fs.realpathSync(root),stat=fs.statSync(realRoot);
  if(path.dirname(realRoot)!=='/private/tmp'||!path.basename(realRoot).startsWith('ovs-android-ac210-')||realRoot!==path.resolve(root)||!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)fail('root must be an owned private canonical directory');
  if(!fs.realpathSync(sdk).startsWith(realRoot+path.sep))fail('qualification SDK must be a private copy');
  if(!/^Overseer_AC210_[a-f0-9]{8,16}$/.test(avd))fail('disposable AVD name is required');
  const serial=env.OVERSEER_ANDROID_SERIAL,match=/^emulator-([0-9]+)$/.exec(serial||'');
  if(!match)fail('exact emulator serial is required');
  if(env.ANDROID_SERIAL!==serial)fail('ANDROID_SERIAL must match the private serial');
  if(env.ANDROID_SDK_ROOT!==sdk)fail('ANDROID_SDK_ROOT must match the private SDK');
  const consolePort=integer(match[1],'emulator console port');
  if(consolePort%2!==0)fail('emulator console port must be even');
  const serverPort=integer(env.ANDROID_ADB_SERVER_PORT,'private ADB port');
  if(serverPort===5037||serverPort===consolePort||serverPort===consolePort+1)fail('ADB port must be private and distinct');
  if(env.ANDROID_ADB_SERVER_ADDRESS!=='127.0.0.1'||env.ADB_SERVER_SOCKET!==`tcp:127.0.0.1:${serverPort}`)fail('ADB endpoint must be the explicit private loopback socket');
  if(env.ADB_USB!=='0'||env.ADB_MDNS!=='0'||env.ADB_MDNS_AUTO_CONNECT!=='0'||env.ADB_LOCAL_TRANSPORT_MAX_PORT!=='0')fail('ADB automatic network device connections must be disabled');
  for(const key of ['HOME','ANDROID_USER_HOME','ANDROID_EMULATOR_HOME','ANDROID_AVD_HOME','GRADLE_USER_HOME']){
    if(!env[key]||!path.isAbsolute(env[key]))fail(`${key} is required`);
    const real=fs.realpathSync(env[key]);
    if(real!==path.resolve(env[key])||!real.startsWith(realRoot+path.sep)||!fs.statSync(real).isDirectory())fail(`${key} must remain inside the private root`);
  }
  for(const name of ['m2','prefs']){const dir=path.join(realRoot,name);if(fs.realpathSync(dir)!==dir||!fs.statSync(dir).isDirectory())fail('private JVM state directories must remain inside the owned root');}
  if(env.JAVA_TOOL_OPTIONS!==`-Duser.home=${env.HOME} -Dmaven.repo.local=${realRoot}/m2 -Djava.util.prefs.userRoot=${realRoot}/prefs`)fail('controlled private JVM properties are required');
  if(!env.JAVA_HOME||!path.isAbsolute(env.JAVA_HOME)||!fs.existsSync(path.join(env.JAVA_HOME,'bin','java')))fail('explicit JDK is required');
  const release=fs.readFileSync(path.join(env.JAVA_HOME,'release'),'utf8');
  if(!/^JAVA_VERSION="17\./m.test(release))fail('explicit JDK17 is required');
  const marker=path.join(realRoot,'android-target.json');
  const meta=fs.lstatSync(marker);
  if(!meta.isFile()||meta.size>4096)fail('bounded private ownership marker is required');
  const owned=JSON.parse(fs.readFileSync(marker,'utf8'));
  if(owned.v!==1||owned.root!==realRoot||owned.avd!==avd||owned.serial!==serial||owned.serverPort!==serverPort)fail('ownership marker does not match the target');
  return {strict:true,adb,avd,serial,serverPort,consolePort,root:realRoot,args(args){
    const copy=args.slice();
    if(copy[0]==='-s'){
      if(copy[1]!==serial)fail('foreign serial refused');
      copy.splice(0,2);
    }
    if(copy.some(a=>['-s','-d','-e','-t','-H','-P','-L'].includes(a)))fail('nested target overrides refused');
    if(['devices','connect','disconnect','start-server','kill-server','server'].includes(copy[0]))fail('device helper cannot manage or enumerate servers');
    return ['-H','127.0.0.1','-P',String(serverPort),'-s',serial,...copy];
  }};
}

// Only the coordinator may start a server. The installed help is inspected before
// startup; no unsupported option may silently expose a normal/default ADB server.
export function privateAdbServerArgs(target, help) {
  if(!target.strict||!help.includes('--one-device')||!help.includes('ADB_MDNS_AUTO_CONNECT')||!help.includes('ADB_LOCAL_TRANSPORT_MAX_PORT'))fail('installed ADB isolation controls are unavailable');
  return ['-L',`tcp:localhost:${target.serverPort}`,'--one-device',target.serial,'server','nodaemon'];
}

export function qualificationEnvironment(env=process.env) {
  const target=androidTarget(env);
  if(!target.strict)return undefined;
  const keys=['OVERSEER_ANDROID_QUALIFICATION_ROOT','OVERSEER_ANDROID_AVD','OVERSEER_ANDROID_SERIAL','OVERSEER_ANDROID_PREBUILT_RECEIPT','ANDROID_HOME','ANDROID_SDK_ROOT','ANDROID_SERIAL','JAVA_HOME','JAVA_TOOL_OPTIONS','HOME','ANDROID_USER_HOME','ANDROID_EMULATOR_HOME','ANDROID_AVD_HOME','GRADLE_USER_HOME','ANDROID_ADB_SERVER_ADDRESS','ANDROID_ADB_SERVER_PORT','ADB_SERVER_SOCKET','ADB_USB','ADB_MDNS','ADB_MDNS_AUTO_CONNECT','ADB_LOCAL_TRANSPORT_MAX_PORT','PATH'];
  return Object.freeze(Object.fromEntries(keys.filter(key=>env[key]!==undefined).map(key=>[key,env[key]])));
}
