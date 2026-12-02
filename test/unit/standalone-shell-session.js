// Real shell routing/defaults/baseline guards, with every app/process operation disabled.
const assert=require('assert'),fs=require('fs'),path=require('path'),Module=require('module');
const {shellMode,normalizeBaseline,readBaseline,assertBaselineUnchanged,presentationDefaults,visiblePrimary,assertSameLayout}=require('../standalone/shell-support');
assert.throws(()=>shellMode({}),/isolated standalone/);assert.throws(()=>shellMode({OVERSEER_STANDALONE_ROOT:'/candidate'}),/before baseline/);
assert.throws(()=>shellMode({OVERSEER_STANDALONE_ROOT:'/a',OVERSEER_STANDALONE_TEST_BUILD:'/b'}),/disagree/);
assert.throws(()=>shellMode({OVERSEER_STANDALONE_ROOT:'/a',OVERSEER_UI_FOREGROUND:'1'}),/hidden/);
const baseline={capturedAt:'2026-10-30T10:00:00Z',productionDaemon:{pid:1234,build:'a'.repeat(12)},vscodeUser:{settings:{exists:true,sha256:'a'.repeat(64),path:'/owner/never-read'},keybindings:{exists:false,sha256:null}}};
assert.throws(()=>normalizeBaseline({...baseline,productionDaemon:{pid:1234,build:{commit:'fixture'}}}),/12hex/);
assert.strictEqual(visiblePrimary([{src:'vscode-webview://home/index.html',visible:false}],'vscode-webview://home'),false,'retained hidden home is not first/restart visible home');
assert.strictEqual(visiblePrimary([{src:'vscode-webview://home/index.html',visible:true}],'vscode-webview://home'),true);
assert.strictEqual(visiblePrimary([{src:'vscode-webview://other/index.html',visible:true}],'vscode-webview://home'),false);
const geometry=[{x:10,y:20,width:600,height:500}];assertSameLayout(geometry,[{...geometry[0]}]);assert.throws(()=>assertSameLayout(geometry,[]),/group count/);assert.throws(()=>assertSameLayout(geometry,[{...geometry[0],width:620}]),/layout changed/);
const after=JSON.parse(JSON.stringify(baseline));after.capturedAt='2026-10-30T10:01:00Z';assertBaselineUnchanged(baseline,after);assert(!Object.hasOwn(normalizeBaseline(baseline).vscodeUser.settings,'path'),'owner paths are never copied/read');
let changed=JSON.parse(JSON.stringify(after));changed.productionDaemon.pid++;assert.throws(()=>assertBaselineUnchanged(baseline,changed),/PID/);
changed=JSON.parse(JSON.stringify(after));changed.vscodeUser.settings.sha256='b'.repeat(64);assert.throws(()=>assertBaselineUnchanged(baseline,changed),/metadata changed/);
const originalRead=fs.realpathSync,originalLstat=fs.lstatSync;let reads=0;fs.realpathSync=()=>{reads++;throw Error('must not access owner paths');};
fs.lstatSync=()=>{reads++;throw Error('must not access owner paths');};
try{assert.throws(()=>readBaseline('/tmp/../../Users/owner/settings.json'),/before filesystem/);assert.throws(()=>readBaseline('/owner/settings.json'),/before filesystem/);assert.strictEqual(reads,0);}finally{fs.realpathSync=originalRead;fs.lstatSync=originalLstat;}
const root=fs.mkdtempSync('/private/tmp/standalone-shell-session-unit-'),profile=path.join(root,'profile'),evidence=path.join(root,'evidence');fs.mkdirSync(path.join(profile,'User'),{recursive:true});fs.mkdirSync(evidence);
const before=path.join(root,'before.json');fs.writeFileSync(before,JSON.stringify(baseline));
fs.writeFileSync(path.join(profile,'User/settings.json'),JSON.stringify({'workbench.editor.showTabs':'none','breadcrumbs.enabled':false,'workbench.activityBar.location':'hidden','overseer.daemonSocket':'/owner/socket','terminal.integrated.env.osx':{SECRET:'not copied'}}));
const actual=readBaseline(before);assert.strictEqual(actual.productionDaemon.pid,1234);
const defaults=presentationDefaults({profile},root);assert.deepStrictEqual(defaults,{'workbench.editor.showTabs':'none','breadcrumbs.enabled':false,'workbench.activityBar.location':'hidden'});
assert.throws(()=>presentationDefaults({profile:'/owner/profile'},root),/before filesystem/);
const saved=Object.fromEntries(['OVERSEER_STANDALONE_TEST_BUILD','OVERSEER_STANDALONE_ROOT','OVERSEER_SHELL12_BASELINE_BEFORE','OVERSEER_UI_FOREGROUND'].map(key=>[key,process.env[key]]));
const load=Module._load,stop=Error('stop before app creation'),seen=[];
Module._load=function(name,parent,...args){
 if(parent?.filename.endsWith('/standalone/scenario-shell.js')&&name==='../../standalone/shell')return{manifest:()=>({connection:'isolated',distribution:'development',profile,overseerCommit:'fixture',vsixSha256:'fixture'})};
 if(parent?.filename.endsWith('/standalone/scenario-shell.js')&&name==='./artifact-input')return{artifactInput:async()=>({artifact:{file:'/candidate.vsix'}})};
 if(parent?.filename.endsWith('/standalone/scenario-shell.js')&&name==='../ui/harness')return{Session:class{constructor(name,options){assert.strictEqual(options.privateRuntime,true);seen.push(name);this.root=root;this.evidence=evidence;}settings(value){assert.deepStrictEqual(value,defaults);}install(file){assert.strictEqual(file,'/candidate.vsix');}launch(folder,env){assert.strictEqual(folder,undefined);assert.strictEqual(env.OVERSEER_UI_REQUIRE_HIDDEN,'1');assert.strictEqual(env.OVERSEER_CLAUDE_PATH,'/nonexistent/fixture-disabled');throw stop;}async quit(){}stopDaemon(){}writeLog(){}},makeRepo:dir=>{fs.mkdirSync(dir,{recursive:true});return dir;},latestVsix:()=>'/candidate.vsix'};
 return load.call(this,name,parent,...args);
};
const {run}=require('../standalone/scenario-shell');
(async()=>{try{
 for(const key of Object.keys(saved))delete process.env[key];await assert.rejects(()=>run(),/isolated standalone/);assert.strictEqual(seen.length,0);
 process.env.OVERSEER_STANDALONE_TEST_BUILD=root;process.env.OVERSEER_SHELL12_BASELINE_BEFORE=before;
 await assert.rejects(()=>run(),error=>error===stop);assert.deepStrictEqual(seen,['standalone-shell12']);
 console.log('actual shell starts no-folder via fresh Session; seed/baseline/owner-path guards PASS');
}finally{Module._load=load;for(const [key,value]of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}fs.rmSync(root,{recursive:true,force:true});}})().catch(error=>{console.error(error);process.exitCode=1;});
