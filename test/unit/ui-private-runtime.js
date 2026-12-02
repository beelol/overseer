// Actual Session guards with inert child launches; no app, daemon or owner state touched.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process');
const {Session}=require('../ui/harness'),quiet=require('../ui/quiet-launch');
const hostApi=require('../ui/host-api');
const env={...process.env},spawn=cp.spawn,execFileSync=cp.execFileSync,installHost=hostApi.install,wanted=quiet.wanted,launchQuiet=quiet.launchQuiet;let calls=[];let s;
try{
 // This unit constructs inert Sessions under the Unit stage. It has no native UI
 // result to register; the actual UI stage still requires its strict manifest.
 delete process.env.OVERSEER_TEST_STAGE_MANIFEST;
 assert.throws(()=>new Session('never-created',{ownerDaemon:true,privateRuntime:true}),/cannot use an owner/);
 process.env.OVERSEER_UI_FOREGROUND='1';assert.throws(()=>new Session('never-created',{privateRuntime:true}),/hidden fixture/);delete process.env.OVERSEER_UI_FOREGROUND;
 process.env.OPENAI_API_KEY='synthetic-must-not-forward';process.env.VSCODE_IPC_HOOK_CLI='/synthetic-owner-ipc';process.env.HOME='/synthetic-owner';
 // The mods catalog's stand-ins are given (baseEnv then builds none): building them runs overseerd mod-lock, which a unit test must not need.
 process.env.OVERSEER_TEST_GITHUB_BASE='/synthetic-catalog/github';
 s=new Session('ui-private-runtime-unit',{privateRuntime:true});const guarded=s.baseEnv();
 assert(guarded.HOME.startsWith(s.root+'/'));assert.strictEqual(guarded.OVERSEER_HOME,s.home);assert.strictEqual(guarded.OVERSEER_UI_REQUIRE_HIDDEN,'1');assert(!guarded.OPENAI_API_KEY&&!guarded.VSCODE_IPC_HOOK_CLI);assert(s.temporarySecrets);
 s.customDialogs=()=>{};quiet.wanted=()=>false;cp.spawn=(bin,args,options)=>{calls.push({args,options});return{kill(){}};};
 assert.throws(()=>s.launch('/fixture/repo',{OVERSEER_CLAUDE_PATH:'/fixture/fake-harness'}),/requires a hidden/);assert.strictEqual(calls.length,0,'strict private launch cannot fall back to an unverified visible process');
 quiet.wanted=()=>true;quiet.launchQuiet=options=>{calls.push({args:options.args,options:{env:options.env}});return{close(){}}};
 s.launch('/fixture/repo',{OVERSEER_CLAUDE_PATH:'/fixture/fake-harness'});assert.strictEqual(calls.length,1);assert(calls[0].args.includes('--use-inmemory-secretstorage'));assert.strictEqual(calls[0].options.env.HOME,guarded.HOME);assert(!calls[0].options.env.OPENAI_API_KEY);
 let installed=0;hostApi.install=()=>({vsix:'/fixture/host-api.vsix'});cp.execFileSync=(file,args,options)=>{installed++;assert(args.includes('/fixture/host-api.vsix'));assert.strictEqual(options.env.HOME,guarded.HOME);assert(!options.env.OPENAI_API_KEY&&!options.env.VSCODE_IPC_HOOK_CLI);return'isolated host probe'};s.enableHostProbe();assert.strictEqual(installed,1,'host probe installation keeps the private runtime environment');
 assert.throws(()=>s.launch('/fixture/repo',{HOME:'/synthetic-owner'}),/private fixture/);assert.strictEqual(calls.length,1);
 assert.throws(()=>s.launch('/fixture/repo',{OVERSEER_UI_REQUIRE_HIDDEN:'0'}),/cannot enable/);assert.strictEqual(calls.length,1);
 assert.throws(()=>s.launch('/fixture/repo',{OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'}),/cannot enable/);assert.strictEqual(calls.length,1);
 const quietCalls=[];quiet.wanted=()=>true;quiet.launchQuiet=options=>{quietCalls.push(options);return{close(){}};};
 s.launch('/fixture/repo',{OVERSEER_CLAUDE_PATH:'/fixture/fake-harness'});
 assert.strictEqual(quietCalls.length,1);assert.strictEqual(quietCalls[0].verifyHome,true,'private runtime must verify actual Electron HOME before upstream starts');
 assert.strictEqual(typeof quietCalls[0].phase,'function','private startup stages must be retained');assert.strictEqual(quietCalls[0].env.HOME,guarded.HOME);
 quietCalls[0].phase('fixture-phase',{status:0});assert(s.log.some(line=>line.includes('hidden startup fixture-phase')));
 console.log('actual opt-in Session runtime sanitizes private HOME/IPC/accounts and refuses owner/visible launches: PASS');
}finally{
 cp.spawn=spawn;cp.execFileSync=execFileSync;hostApi.install=installHost;quiet.wanted=wanted;quiet.launchQuiet=launchQuiet;for(const k of Object.keys(process.env))delete process.env[k];Object.assign(process.env,env);
 if(s){fs.rmSync(s.root,{recursive:true,force:true});fs.rmSync(s.evidence,{recursive:true,force:true});}
}
