// Actual visible driver entry/order and cleanup; all child/GUI/system calls are inert test doubles.
const assert=require('assert'),fs=require('fs'),path=require('path'),Module=require('module');
const support=require('../standalone/visible-reset-support'),{standalonePaths}=require('../../extension/src/standalone');
const candidate=fs.mkdtempSync('/private/tmp/standalone-visible-entry-unit-'),app=path.join(candidate,'Overseer Dev.app');fs.mkdirSync(app);const receipt='/private/tmp/overseer-visible-entry-unit-'+process.pid+'-'+Date.now()+'.json';
const saved={...process.env},load=Module._load,stop=Error('stop-before-visible-child'),seen=[],roots=[];
Module._load=function(name,parent,...args){
 if(parent?.filename.endsWith('/standalone/scenario-reset-visible.js')&&name==='../../standalone/shell')return{INSTANCE:'dev-standalone-shell12',manifest(root){assert.strictEqual(root,candidate);assert.strictEqual(process.env.HOME,'/var/empty');return{app,connection:'isolated',distribution:'development',overseerCommit:'inert',vsixSha256:'inert'};}};
 if(parent?.filename.endsWith('/standalone/scenario-reset-visible.js')&&name==='./visible-launch')return{installVisibleSession(s){seen.push('adapter');assert.strictEqual(s.baseEnv().HOME,s.standalone.systemHome);s.launch=function(){seen.push('visible-launch');assert(lastSettings);assert.strictEqual(this.baseEnv().HOME,this.standalone.systemHome);assert.strictEqual(process.env.HOME,this.standalone.systemHome);assert(!this.baseEnv().VSCODE_IPC_HOOK_CLI&&!this.baseEnv().NODE_OPTIONS);throw stop;};s.quit=async()=>{seen.push('quit');};}};
 if(parent?.filename.endsWith('/standalone/scenario-reset-visible.js')&&name==='./checked-processes')return{countOwned(root,env){assert(env.HOME.startsWith(root+'/'));seen.push('checked-zero');return 0;}};
 if(parent?.filename.endsWith('/standalone/scenario-reset-visible.js')&&name==='../ui/harness'){
  seen.push('harness-import');assert.strictEqual(process.env.HOME,'/var/empty');assert(!process.env.OPENAI_API_KEY&&!process.env.VSCODE_IPC_HOOK_CLI);assert(fs.existsSync(receipt+'.consumed'),'root one-check receipt must be consumed before any harness/Git path');
  return{Session:class{
   constructor(name){seen.push('session');this.name=name;this.root=fs.mkdtempSync('/private/tmp/ovs-ui-visible-entry-unit-');roots.push(this.root);fs.writeFileSync(path.join(this.root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));this.profile=path.join(this.root,'profile');this.extensions=path.join(this.root,'extensions');this.standalone=standalonePaths(path.join(this.profile,'User/globalStorage/beelol.overseer'));this.home=this.standalone.home;this.evidence=path.join(this.root,'evidence');fs.mkdirSync(this.evidence);}
   baseEnv(){throw Error('legacy inherited environment must not run');}
   settings(value){seen.push('settings');lastSettings=value;assert.strictEqual(value['terminal.integrated.inheritEnv'],false);assert.strictEqual(value['terminal.integrated.shellIntegration.enabled'],false);assert.deepStrictEqual(value['terminal.integrated.profiles.osx']['Native Qualification'].args,['-f']);}
   install(){seen.push('install');assert(lastSettings);assert.strictEqual(this.baseEnv().HOME,this.standalone.systemHome);}
   launch(){throw Error('legacy foreground launch must not run');}async connect(){throw Error('legacy emulating connect must not run');}stopDaemon(){seen.push('stop-daemon');}writeLog(){}
  },makeRepo(dir){seen.push('repo');assert(process.env.HOME.includes('/empty-system-home'));fs.mkdirSync(dir);return dir;},latestVsix:()=>'/inert-vsix',until:async(get,predicate)=>{const value=await get();assert(predicate(value));return value;}};
 }
 return load.call(this,name,parent,...args);
};
let lastSettings;const {run}=require('../standalone/scenario-reset-visible');
function env(){for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,{OVERSEER_STANDALONE_TEST_BUILD:candidate,OVERSEER_UI_FOREGROUND:'1',OVERSEER_RESET11_UNLOCKED_RECEIPT:receipt,OPENAI_API_KEY:'synthetic-must-disappear'});}
(async()=>{try{
 fs.writeFileSync(receipt,JSON.stringify({authorization:'one-visible-isolated-reset',capturedAt:new Date().toISOString(),screenLocked:null,guiResponsive:true}));env();await assert.rejects(()=>run(),/does not authorize/);assert.strictEqual(seen.length,0);assert(!fs.existsSync(receipt+'.consumed'));
 fs.writeFileSync(receipt,JSON.stringify({authorization:'one-visible-isolated-reset',capturedAt:new Date().toISOString(),screenLocked:false,guiResponsive:true}));env();process.env.VSCODE_IPC_HOOK_CLI='/synthetic-hook';await assert.rejects(()=>run(),/inherited startup/);assert.strictEqual(seen.length,0);
 env();await assert.rejects(()=>run(),error=>error===stop);assert.deepStrictEqual(seen,['harness-import','session','adapter','repo','settings','install','visible-launch','quit','stop-daemon','checked-zero']);
 const result=JSON.parse(fs.readFileSync(path.join(roots[0],'evidence/result.json')));assert.strictEqual(result.fullVerify,false);assert.strictEqual(result.failures[0].stage,'body');assert.strictEqual(result.failures[0].message,stop.message);
 console.log('actual visible Reset entry refuses unknown lock, consumes once and guards every child before source-only stop: PASS');
}finally{Module._load=load;for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,saved);for(const root of roots)fs.rmSync(root,{recursive:true,force:true});fs.rmSync(candidate,{recursive:true,force:true});fs.rmSync(receipt,{force:true});fs.rmSync(receipt+'.consumed',{force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
