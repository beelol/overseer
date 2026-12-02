// Actual guarded driver entry/order only. All app/daemon/CLI/Git operations are inert test doubles.
const assert=require('assert'),fs=require('fs'),path=require('path'),cp=require('child_process'),Module=require('module');
const support=require('../standalone/editor-support'),shell=require('../../standalone/shell'),{standalonePaths}=require('../../extension/src/standalone');
const candidate=fs.mkdtempSync('/private/tmp/standalone-editor-entry-unit-'),app=path.join(candidate,'Overseer Dev.app');fs.mkdirSync(app);
const saved={...process.env},load=Module._load,exec=cp.execFileSync,stop=Error('stop-before-native-runtime'),roots=[],seen=[];let lastSettings,failLogs=false,preRead=false;const logError=Error('writeLog failed');
const artifact='/private/tmp/overseer-native-editor03-openvsx-2.0.0/redhat.vscode-yaml-2.0.0.vsix';
Module._load=function(name,parent,...args){
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='../../standalone/shell')return{...shell,manifest(root){assert.strictEqual(root,candidate);if(process.env.HOME!=='/var/empty'){assert(!preRead,'only the verified-input manifest read precedes the private environment; harness discovery must not inherit owner home');preRead=true;}return{app,connection:'isolated',distribution:'development',overseerCommit:'unit',vsixSha256:'unit'};}};
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='./artifact-input')return{async artifactInput(built,env){assert(preRead,'the verified input is read from the candidate manifest');preRead=false;assert.strictEqual(built.app,app);return{artifact:{file:'/inert-built-in.vsix'}};}};
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='./editor-support')return{...support,installLanguage(s,built,file){seen.push('language');assert.strictEqual(file,artifact);assert.strictEqual(s.baseEnv().HOME,s.standalone.systemHome);assert.strictEqual(process.env.HOME,s.standalone.systemHome);return{installed:true,pin:{sha256:support.verifyLanguageArtifact(file).sha256},codeVersion:'1.143.1'};}};
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='./observer-install')return{async installObserver(s){seen.push('observer');assert.strictEqual(s.baseEnv().HOME,s.standalone.systemHome);assert.strictEqual(process.env.HOME,s.standalone.systemHome);return{profileRegistered:true};}};
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='./checked-processes')return{countOwned(root,env){assert(env.HOME.startsWith(root+'/'));return 0;}};
 if(parent?.filename.endsWith('/standalone/scenario-editor.js')&&name==='../ui/harness'){
  seen.push('harness-import');assert.strictEqual(process.env.HOME,'/var/empty');assert(!process.env.OPENAI_API_KEY&&!process.env.VSCODE_IPC_HOOK_CLI);
  return{Session:class{
   constructor(name){seen.push('session');this.name=name;this.root=fs.realpathSync(fs.mkdtempSync('/tmp/ovs-ui-'));roots.push(this.root);fs.writeFileSync(path.join(this.root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));this.profile=path.join(this.root,'profile');this.extensions=path.join(this.root,'extensions');this.standalone=standalonePaths(path.join(this.profile,'User/globalStorage/beelol.overseer'));this.home=this.standalone.home;this.evidence=path.join(this.root,'evidence');fs.mkdirSync(this.evidence);}
   baseEnv(){throw Error('old inherited environment must never be used');}
   settings(value){seen.push('settings');lastSettings=value;assert.strictEqual(this.baseEnv().HOME,this.standalone.systemHome);assert.strictEqual(value['terminal.integrated.inheritEnv'],false);assert.strictEqual(value['terminal.integrated.shellIntegration.enabled'],false);}
   install(){seen.push('builtin');assert(lastSettings);assert.strictEqual(this.baseEnv().HOME,this.standalone.systemHome);}
   launch(){seen.push('launch');assert.deepStrictEqual(lastSettings['terminal.integrated.automationProfile.osx'].args,['-f']);assert.strictEqual(process.env.HOME,this.standalone.systemHome);assert(!this.baseEnv().NODE_OPTIONS&&!this.baseEnv().VSCODE_IPC_HOOK_CLI);throw stop;}
   async quit(){seen.push('quit');}stopDaemon(){seen.push('stop-daemon');}writeLog(){if(failLogs)throw logError;}
  },makeRepo(dir){fs.mkdirSync(dir,{recursive:true});return dir;},latestVsix:()=>'/inert-built-in.vsix',until:async(fn,predicate)=>{const value=await fn();assert(predicate(value));return value;}};
 }
 return load.call(this,name,parent,...args);
};
cp.execFileSync=(file,args,options)=>{assert.strictEqual(file,'/usr/bin/git');assert(options.env.HOME.includes('/empty-system-home'));assert(!options.env.OPENAI_API_KEY&&!options.env.VSCODE_IPC_HOOK_CLI);return'';};
const {run}=require('../standalone/scenario-editor');
(async()=>{try{
 for(const key of Object.keys(process.env))delete process.env[key];process.env.OVERSEER_STANDALONE_TEST_BUILD=candidate;process.env.OVERSEER_EDITOR03_LANGUAGE_VSIX=artifact;process.env.VSCODE_IPC_HOOK_CLI='/synthetic-forbidden';await assert.rejects(()=>run(),/controlled driver entry/);assert.strictEqual(seen.length,0,'startup hook refusal precedes harness/Session');
 delete process.env.VSCODE_IPC_HOOK_CLI;process.env.OPENAI_API_KEY='synthetic-must-not-forward';await assert.rejects(()=>run(),error=>error===stop);assert.deepStrictEqual(seen,['harness-import','session','settings','builtin','language','observer','launch','quit','stop-daemon']);
 const causes=error=>[error,...(error.errors||[]).flatMap(causes)];
 seen.length=0;failLogs=true;await assert.rejects(()=>run(),error=>causes(error).includes(stop)&&causes(error).includes(logError));assert(seen.includes('stop-daemon'),'log failure cannot skip daemon shutdown');failLogs=false;
 const write=fs.writeFileSync,reportError=Error('result write failed');seen.length=0;fs.writeFileSync=function(file,...args){if(path.basename(String(file))==='result.json')throw reportError;return write.call(this,file,...args);};
 try{await assert.rejects(()=>run(),error=>causes(error).includes(stop)&&causes(error).includes(reportError));assert(seen.includes('quit')&&seen.includes('stop-daemon'),'body reporting failure cannot skip app/daemon shutdown');}finally{fs.writeFileSync=write;}
 console.log('actual editor driver clears entry hooks and binds private environment/settings before every launch/install: PASS');
}finally{Module._load=load;cp.execFileSync=exec;for(const key of Object.keys(process.env))delete process.env[key];Object.assign(process.env,saved);for(const root of roots)fs.rmSync(root,{recursive:true,force:true});fs.rmSync(candidate,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
