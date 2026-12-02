// Only the explicitly approved one visible isolated Reset check may enter this mode.
const assert=require('assert'),fs=require('fs'),path=require('path');
function readUnlockedReceipt(input,{now=Date.now,consume=false}={}){
 assert(typeof input==='string'&&path.isAbsolute(input),'root-provided unlocked GUI receipt required before any child');
 const file=path.resolve(input);assert(['/private/tmp','/tmp'].includes(path.dirname(file))&&/^[A-Za-z0-9_.-]+\.json$/.test(path.basename(file)),'unlock receipt must be a direct private temporary JSON before filesystem access');
 const stat=fs.lstatSync(file);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.uid===process.getuid()&&stat.size<=4096,'unlock receipt must be bounded regular own-user metadata');
 const real=fs.realpathSync(file);assert(path.dirname(real)==='/private/tmp','unlock receipt cannot redirect to an owner directory');
 const value=JSON.parse(fs.readFileSync(real,'utf8'));assert.deepStrictEqual(Object.keys(value).sort(),['authorization','capturedAt','guiResponsive','screenLocked'],'unlock receipt contains only explicit root observation metadata');
 const at=Date.parse(value.capturedAt),age=now()-at;assert(Number.isFinite(at)&&age>=0&&age<=30000,'unlock and responsive GUI must be freshly observed within30s');
 assert(value.screenLocked===false&&value.guiResponsive===true&&value.authorization==='one-visible-isolated-reset','unknown/locked/nonresponsive GUI does not authorize a visible child');
 if(consume){const fd=fs.openSync(real+'.consumed','wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,capturedAt:value.capturedAt,consumedAt:new Date(now()).toISOString()})+'\n');}finally{fs.closeSync(fd);}}
 return{...value,file:real};
}
function visibleResetMode(env){
 assert(env.OVERSEER_UI_FOREGROUND==='1'&&env.OVERSEER_UI_REQUIRE_HIDDEN!=='1'&&env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS!=='1','visible Reset refuses hidden/native-emulation modes');
 const build=env.OVERSEER_STANDALONE_TEST_BUILD||env.OVERSEER_STANDALONE_ROOT;assert(typeof build==='string'&&path.isAbsolute(build),'explicit private native candidate required');
 if(env.OVERSEER_STANDALONE_TEST_BUILD&&env.OVERSEER_STANDALONE_ROOT)assert.strictEqual(path.resolve(env.OVERSEER_STANDALONE_TEST_BUILD),path.resolve(env.OVERSEER_STANDALONE_ROOT),'native candidate flags disagree');
 const lexical=path.resolve(build);assert(lexical.startsWith('/private/tmp/standalone-')||lexical.startsWith('/tmp/standalone-'),'visible candidate must be private before filesystem access');
 const canonical=fs.realpathSync(lexical);assert.strictEqual(canonical,lexical.replace(/^\/tmp\//,'/private/tmp/'),'visible candidate cannot redirect outside literal temporary root');
 for(const key of ['NODE_OPTIONS','VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','BASH_ENV','ENV'])assert(!env[key],'visible driver entry refuses inherited startup/IPC hooks');
 return{build:canonical,receipt:readUnlockedReceipt(env.OVERSEER_RESET11_UNLOCKED_RECEIPT)};
}
function bootstrapVisibleEnvironment(mode,inherited){
 const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:'/var/empty',ZDOTDIR:'/var/empty',XDG_CONFIG_HOME:'/var/empty',XDG_CACHE_HOME:'/var/empty',XDG_DATA_HOME:'/var/empty',BASH_ENV:'',ENV:'',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',OVERSEER_STANDALONE_TEST_BUILD:mode.build,OVERSEER_STANDALONE_ROOT:mode.build,OVERSEER_UI_FOREGROUND:'1',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'0',OVERSEER_UI_REQUIRE_HIDDEN:'0'};
 for(const key of ['LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(typeof inherited[key]==='string')env[key]=inherited[key];
 return env;
}
/** Waits for exactly one owned native window holding `role`, in the observed window, within a shared deadline. */
async function waitOwnedRole(getList,role,expectedId,until,deadline,now=Date.now){
 assert(Number.isSafeInteger(expectedId)&&expectedId>0,'observed native window identity required');
 const remaining=deadline-now();assert(remaining>0,'actual native role binding exceeded shared15s detach deadline');
 const values=await until(getList,list=>list.filter(w=>w.role===role).length===1&&list.find(w=>w.role===role)?.id===expectedId,remaining);
 assert(now()<=deadline,'actual native role binding exceeded shared15s detach deadline');
 const matches=values.filter(w=>w.role===role);assert(matches.length===1&&matches[0].id===expectedId,'exactly one actual owned role in its observed native window is required');return matches[0];
}
function replaceEnvironment(value){for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,value);}
module.exports={readUnlockedReceipt,visibleResetMode,bootstrapVisibleEnvironment,replaceEnvironment,waitOwnedRole};
