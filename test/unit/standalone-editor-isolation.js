// Actual old Session environment + new guard; no app, daemon, shell, installer or network execution.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),cp=require('child_process');
const {editorMode,verifyLanguageArtifact,privateEnvironment,terminalSettings,installLanguage}=require('../standalone/editor-support');
const {standalonePaths}=require('../../extension/src/standalone'),shell=require('../../standalone/shell');
const pin=require('../standalone/yaml-language-pin.json');
const artifact='/private/tmp/overseer-native-editor03-openvsx-2.0.0/redhat.vscode-yaml-2.0.0.vsix';
assert.throws(()=>editorMode({}),/isolated/);assert.throws(()=>editorMode({OVERSEER_STANDALONE_TEST_BUILD:'/candidate'}),/explicit registry/);
const fixtureRoots=[];function session(){const root=fs.mkdtempSync('/private/tmp/ovs-ui-editor-unit-');fixtureRoots.push(root);fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));const profile=path.join(root,'profile'),standalone=standalonePaths(path.join(profile,'User/globalStorage/beelol.overseer'));return{root,profile,extensions:path.join(root,'extensions'),standalone,home:standalone.home};}
const source=fs.readFileSync(path.join(__dirname,'../ui/harness.js'),'utf8'),start=source.indexOf('  baseEnv() {'),end=source.indexOf('\n  /**',start);assert(start>=0&&end>start);
const inherited={HOME:'/synthetic-owner-home',PATH:'/usr/bin:/bin',BASH_ENV:'/synthetic-owner-hook',ENV:'/synthetic-other-hook',ZDOTDIR:'/synthetic-owner-zdot',VSCODE_IPC_HOOK_CLI:'/synthetic-owner-ipc',VSCODE_IPC_HOOK:'/synthetic-owner-main-ipc',NODE_OPTIONS:'--synthetic-option',OPENAI_API_KEY:'synthetic-key-do-not-forward',ANTHROPIC_API_KEY:'synthetic-other-key',SSH_AUTH_SOCK:'/synthetic-agent-socket'};
const context=vm.createContext({process:{env:inherited},standaloneBuild:true,require:name=>{
 // baseEnv also asks for the mods catalog's stand-ins (test/ui/mod-catalog.js): the same keys, synthetic paths, no git repositories built.
 if(name==='./mod-catalog')return{catalogEnv:()=>({OVERSEER_TEST_GITHUB_BASE:'/synthetic-catalog/github',OVERSEER_TEST_MOD_CATALOG:'/synthetic-catalog/catalog.json',OVERSEER_TEST_URL_BASE:'http://127.0.0.1:9'})};
 assert.strictEqual(name,'../../standalone/shell');return{INSTANCE:shell.INSTANCE};}});
const originalBase=vm.runInContext('({'+source.slice(start,end)+'}).baseEnv',context);
let calls=0;const originalExec=cp.execFileSync,originalReal=fs.realpathSync;
const external=fs.mkdtempSync('/private/tmp/editor-bait-unit-'),candidate=fs.mkdtempSync('/private/tmp/standalone-editor-unit-');
try{
 const s=session();s.baseEnv=()=>originalBase.call(s);
 const raw=s.baseEnv(),env=process.env.OVERSEER_EDITOR03_ENV_BASELINE==='1'?raw:privateEnvironment(s,raw);
 assert.strictEqual(env.HOME,s.standalone.systemHome,'actual forwarded HOME must be the exact private fixture home');
 assert.strictEqual(env.ZDOTDIR,path.join(s.standalone.systemHome,'zsh-empty'));assert.strictEqual(env.BASH_ENV,'');assert.strictEqual(env.ENV,'');
 for(const key of ['VSCODE_IPC_HOOK_CLI','VSCODE_IPC_HOOK','NODE_OPTIONS','OPENAI_API_KEY','ANTHROPIC_API_KEY','SSH_AUTH_SOCK'])assert(!Object.hasOwn(env,key),'inherited hook/credential must not forward: '+key);
 assert.strictEqual(env.OVERSEER_SOCKET,s.standalone.socket);assert.strictEqual(env.OVERSEER_INSTANCE,shell.INSTANCE);
 const settings=terminalSettings(s);assert.strictEqual(settings['terminal.integrated.defaultProfile.osx'],'Native Qualification');assert.deepStrictEqual(settings['terminal.integrated.profiles.osx']['Native Qualification'].args,['-f']);assert.deepStrictEqual(settings['terminal.integrated.automationProfile.osx'].args,['-f']);assert.strictEqual(settings['terminal.integrated.inheritEnv'],false);assert.strictEqual(settings['terminal.integrated.shellIntegration.enabled'],false,'fixture must not add automatic shell startup injection');assert.strictEqual(settings['terminal.integrated.env.osx'].HOME,env.HOME);
 // A symlinked private ancestor must refuse before any write at its external target.
 const redirected=session(),parent=path.dirname(redirected.standalone.root);fs.mkdirSync(parent,{recursive:true});fs.symlinkSync(external,redirected.standalone.root);
 assert.throws(()=>privateEnvironment(redirected,inherited),/real directory|redirect/);assert(!fs.existsSync(path.join(external,'empty-system-home')),'symlink rejection must precede directory creation');
 let reads=0;fs.realpathSync=()=>{reads++;throw Error('must not resolve owner paths');};
 assert.throws(()=>verifyLanguageArtifact('/tmp/../../Users/synthetic-owner/credentials'),/before filesystem/);assert.strictEqual(reads,0);fs.realpathSync=originalReal;
 assert.strictEqual(verifyLanguageArtifact(artifact).sha256,pin.sha256);
 const wrong=path.join(s.root,'wrong.vsix'),data=fs.readFileSync(artifact);data[0]^=1;fs.writeFileSync(wrong,data);assert.throws(()=>verifyLanguageArtifact(wrong),/digest/);
 const app=path.join(candidate,'Overseer Dev.app'),cli=path.join(app,'Contents/Resources/app/bin/overseer');fs.mkdirSync(path.dirname(cli),{recursive:true});fs.writeFileSync(cli,'inert test file; never executed');fs.writeFileSync(path.join(app,'Contents/Resources/app/package.json'),JSON.stringify({version:'1.143.1'}));
 cp.execFileSync=(file,args,options)=>{calls++;assert.strictEqual(file,cli);assert.strictEqual(options.env.HOME,s.standalone.systemHome);assert(!Object.hasOwn(options.env,'VSCODE_IPC_HOOK_CLI'));for(const[flag,value]of [['--user-data-dir',s.profile],['--shared-data-dir',path.join(s.profile,'shared-data')],['--extensions-dir',s.extensions],['--install-extension',artifact]])assert.strictEqual(args[args.indexOf(flag)+1],value);assert(args.includes('--use-inmemory-secretstorage'));const dir=path.join(s.extensions,pin.id+'-'+pin.version);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({publisher:'redhat',name:'vscode-yaml',version:pin.version,license:pin.license,extensionDependencies:[]}));return'installed in fixture';};
 const installed=installLanguage(s,{app,connection:'isolated',distribution:'development'},artifact);assert(installed.installed&&installed.extensionDirectory===pin.id+'-'+pin.version);assert.strictEqual(calls,1);
 assert.throws(()=>installLanguage(s,{app,connection:'shared',distribution:'development'},artifact),/refuses/);assert.throws(()=>installLanguage(s,{app,connection:'isolated',distribution:'release'},artifact),/refuses/);assert.strictEqual(calls,1,'daily/shared/release refuses before CLI');
 console.log('actual private HOME/config/no-RC/IPC guards and exact public-VSIX private installer: PASS');
}finally{cp.execFileSync=originalExec;fs.realpathSync=originalReal;for(const root of fixtureRoots)fs.rmSync(root,{recursive:true,force:true});fs.rmSync(external,{recursive:true,force:true});fs.rmSync(candidate,{recursive:true,force:true});}
