// Actual receipt/bootstrap gates; own temporary metadata only, no child/GUI/system inspection.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {readUnlockedReceipt,visibleResetMode,bootstrapVisibleEnvironment}=require('../standalone/visible-reset-support');
const build=fs.mkdtempSync('/private/tmp/standalone-visible-receipt-'),file='/private/tmp/overseer-visible-unit-'+process.pid+'-'+Date.now()+'.json',now=Date.now(),valid={authorization:'one-visible-isolated-reset',capturedAt:new Date(now).toISOString(),screenLocked:false,guiResponsive:true};
const write=value=>fs.writeFileSync(file,JSON.stringify(value));
try{
 write(valid);assert.strictEqual(readUnlockedReceipt(file,{now:()=>now}).screenLocked,false);
 for(const value of [{...valid,screenLocked:null},{...valid,screenLocked:true},{...valid,guiResponsive:null},{...valid,guiResponsive:false},{...valid,capturedAt:new Date(now-30001).toISOString()},{...valid,capturedAt:new Date(now+1).toISOString()},{...valid,authorization:'other'},{...valid,privateOwnerData:{}}]){write(value);assert.throws(()=>readUnlockedReceipt(file,{now:()=>now}));assert(!fs.existsSync(file+'.consumed'));}
 write(valid);readUnlockedReceipt(file,{now:()=>now,consume:true});assert.throws(()=>readUnlockedReceipt(file,{now:()=>now,consume:true}),/EEXIST/);assert.strictEqual(JSON.parse(fs.readFileSync(file+'.consumed')).pid,process.pid);
 const env={OVERSEER_STANDALONE_TEST_BUILD:build,OVERSEER_UI_FOREGROUND:'1',OVERSEER_RESET11_UNLOCKED_RECEIPT:file};assert.strictEqual(visibleResetMode(env).build,build);
 for(const delta of [{OVERSEER_UI_FOREGROUND:'0'},{OVERSEER_UI_REQUIRE_HIDDEN:'1'},{OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'},{VSCODE_IPC_HOOK_CLI:'/synthetic-hook'},{NODE_OPTIONS:'--synthetic-hook'}])assert.throws(()=>visibleResetMode({...env,...delta}));
 const guarded=bootstrapVisibleEnvironment({build},{HOME:'/synthetic-owner',ZDOTDIR:'/synthetic-owner-rc',OPENAI_API_KEY:'synthetic',VSCODE_IPC_HOOK_CLI:'synthetic',PATH:'/synthetic-owner/bin',LANG:'C'});assert.strictEqual(guarded.HOME,'/var/empty');assert.strictEqual(guarded.PATH,'/usr/bin:/bin:/usr/sbin:/sbin');assert(!guarded.OPENAI_API_KEY&&!guarded.VSCODE_IPC_HOOK_CLI);assert.strictEqual(guarded.OVERSEER_UI_FOREGROUND,'1');
 let reads=0,old=fs.lstatSync;fs.lstatSync=()=>{reads++;throw Error('must not read owner path');};try{assert.throws(()=>readUnlockedReceipt('/tmp/../../Users/synthetic-owner/private.json'),/before filesystem/);assert.strictEqual(reads,0);}finally{fs.lstatSync=old;}
 console.log('actual visible receipt requires fresh explicit unlocked+GUI metadata, one consumption, and private bootstrap: PASS');
}finally{for(const p of [file,file+'.consumed'])fs.rmSync(p,{force:true});fs.rmSync(build,{recursive:true,force:true});}
