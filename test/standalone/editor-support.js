// Native qualification only: explicit public artifact and this process's marked temporary Session.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const pin=require('./yaml-language-pin.json'),{startupMode}=require('./startup-support');
function editorMode(env){
 const mode=startupMode(env);
 if(!env.OVERSEER_EDITOR03_LANGUAGE_VSIX)throw Error('Supply the explicit registry-pinned local YAML VSIX before any Session.');
 return{...mode,languageVsix:env.OVERSEER_EDITOR03_LANGUAGE_VSIX};
}
function temporaryFile(input){
 assert(typeof input==='string'&&path.isAbsolute(input),'absolute private artifact required before filesystem access');
 const lexical=path.resolve(input);assert(lexical.startsWith('/private/tmp/')||lexical.startsWith('/tmp/'),'private artifact required before filesystem access');
 const real=fs.realpathSync(lexical);assert(real.startsWith('/private/tmp/'),'artifact cannot resolve to an owner location');
 assert(!fs.lstatSync(lexical).isSymbolicLink()&&fs.statSync(real).isFile(),'regular nonsymlink artifact required');return real;
}
function verifyLanguageArtifact(input){
 const file=temporaryFile(input),stat=fs.statSync(file);assert.strictEqual(stat.size,pin.bytes,'exact registry artifact size required');
 assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),pin.sha256,'exact registry artifact digest required before app/profile creation');
 return{file,...pin};
}
function privateDirectory(root,target){
 const absolute=path.resolve(target);assert(absolute.startsWith(root+path.sep),'directory must belong to the exact fixture before filesystem writes');
 let ancestor=absolute;
 for(;;){try{const entry=fs.lstatSync(ancestor);assert(!entry.isSymbolicLink()&&entry.isDirectory(),'private directory ancestor must be a real directory');break;}catch(error){if(error.code!=='ENOENT')throw error;ancestor=path.dirname(ancestor);}}
 const real=fs.realpathSync(ancestor);assert(real===ancestor&&(real===root||real.startsWith(root+path.sep)),'existing directory ancestor cannot redirect outside the fixture');
 fs.mkdirSync(absolute,{recursive:true});assert(fs.realpathSync(absolute)===absolute,'private directory cannot redirect');return absolute;
}
function fixtureAuthority(s,{official=false}={}){
 if(official){assert(!s.standalone,'official reference refuses a native Session');require('./permission-support').permissionEnvironment(s,{});const root=fs.realpathSync(s.root);for(const dir of [s.profile,s.extensions])privateDirectory(root,dir);return root;}
 const root=fs.realpathSync(s.root);
 assert(root===path.resolve(s.root)&&path.dirname(root)===fs.realpathSync('/tmp')&&/^ovs-ui-[A-Za-z0-9-]+$/.test(path.basename(root)),'actual canonical marked UI fixture required');
 const mark=JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'),'utf8'));assert.strictEqual(mark.pid,process.pid,'this process must own its fresh fixture');
 for(const name of ['profile','extensions']){assert.strictEqual(path.resolve(s[name]),path.join(root,name),'profile/extensions must belong to this exact fixture');privateDirectory(root,s[name]);}
 const expected=require('../../extension/src/standalone').standalonePaths(path.join(root,'profile/User/globalStorage/beelol.overseer'));
 assert(s.standalone&&s.home===expected.home&&s.standalone.systemHome===expected.systemHome&&s.standalone.socket===expected.socket,'exact isolated fixture home/socket authority required');
 return root;
}
function privateEnvironment(s,inherited){
 const root=fixtureAuthority(s),home=path.resolve(s.standalone.systemHome);
 // Do not forward CLI IPC hooks, account keys/tokens, agent config paths, NODE_OPTIONS or shell RC
 // hooks. Keep only ordinary OS launching metadata; daemon authority is reconstructed explicitly.
 const env={};
 for(const key of ['PATH','LANG','LC_ALL','LC_CTYPE','USER','LOGNAME','__CF_USER_TEXT_ENCODING'])if(typeof inherited[key]==='string')env[key]=inherited[key];
 Object.assign(env,{TMPDIR:require('os').tmpdir(),HOME:home,ZDOTDIR:path.join(home,'zsh-empty'),XDG_CONFIG_HOME:path.join(home,'config'),XDG_CACHE_HOME:path.join(home,'cache'),XDG_DATA_HOME:path.join(home,'data'),BASH_ENV:'',ENV:'',SHELL:'/bin/zsh',
  OVERSEER_HOME:s.home,OVERSEER_INSTANCE:require('../../standalone/shell').INSTANCE,OVERSEER_SOCKET:s.standalone.socket,OVERSEER_TEST_SYSTEM_HOME:home,
  OVERSEER_CLAUDE_PATH:'/nonexistent/fixture-disabled',OVERSEER_CODEX_PATH:'/nonexistent/fixture-disabled',OVERSEER_OPENCODE_PATH:'/nonexistent/fixture-disabled',OVERSEER_GATEWAY_MDNS:'off',OVERSEER_CONTINUITY_PROBES:'off',OVERSEER_OLLAMA_URL:'http://127.0.0.1:9'});
 for(const directory of [home,env.ZDOTDIR,env.XDG_CONFIG_HOME,env.XDG_CACHE_HOME,env.XDG_DATA_HOME])privateDirectory(root,directory);
 return env;
}
function terminalSettings(s,{official=false}={}){
 const env=official?require('./permission-support').permissionEnvironment(s,{}):privateEnvironment(s,{});
 return{'terminal.integrated.defaultProfile.osx':'Native Qualification','terminal.integrated.profiles.osx':{'Native Qualification':{path:'/bin/zsh',args:['-f'],env:{HOME:env.HOME,ZDOTDIR:env.ZDOTDIR,BASH_ENV:'',ENV:''}}},'terminal.integrated.automationProfile.osx':{path:'/bin/zsh',args:['-f']},'terminal.integrated.env.osx':{HOME:env.HOME,ZDOTDIR:env.ZDOTDIR,BASH_ENV:'',ENV:''},'terminal.integrated.inheritEnv':false,'terminal.integrated.shellIntegration.enabled':false};
}
function installTarget(s,built,{official=false}={}){
 const root=fixtureAuthority(s,{official});
 if(official){
  const app='/Applications/Visual Studio Code.app';assert(built.officialReference===true&&built.app===app&&fs.realpathSync(app)===app,'explicit actual official reference required');
  const cli=path.join(app,'Contents/Resources/app/bin/code');assert(fs.realpathSync(cli).startsWith(app+path.sep),'official CLI must belong to actual Code');
  return{root,app,cli,env:require('./permission-support').permissionEnvironment(s,s.baseEnv())};
 }
 assert(built.connection==='isolated'&&built.distribution==='development','private installer refuses shared/release artifacts');
 // The candidate is the development app inside the isolated build root the run was given (its
 // manifest validated: standalone- root, development identity, marked daemon), wherever that root
 // lives; never an installed app.
 const app=fs.realpathSync(built.app),build=process.env.OVERSEER_STANDALONE_TEST_BUILD||process.env.OVERSEER_STANDALONE_ROOT;
 const ownBuild=!!build&&app.startsWith(fs.realpathSync(build)+path.sep)&&fs.realpathSync(require('../../standalone/shell').manifest(build).app)===app;
 assert((app.startsWith('/private/tmp/standalone-')||ownBuild)&&path.basename(app)==='Overseer Dev.app','explicit isolated candidate only');
 const cli=path.join(app,'Contents/Resources/app/bin/overseer');assert(fs.realpathSync(cli).startsWith(app+path.sep),'candidate CLI must belong to that app');
 return{root,app,cli,env:privateEnvironment(s,s.baseEnv())};
}
function installLanguage(s,built,artifact,options={}){
 const {app,cli,env}=installTarget(s,built,options);
 const verified=verifyLanguageArtifact(artifact);
 const codePackage=JSON.parse(fs.readFileSync(path.join(app,'Contents/Resources/app/package.json'),'utf8'));
 assert(require('../../extension/tooling/vsce/node_modules/semver').satisfies(codePackage.version,pin.engines.vscode),'language engine must support this actual candidate Code OSS version');
 const args=['--user-data-dir',s.profile,'--shared-data-dir',path.join(s.profile,'shared-data'),'--extensions-dir',s.extensions,'--use-inmemory-secretstorage','--install-extension',verified.file,'--force'];
 const out=cp.execFileSync(cli,args,{env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024*1024});
 const installed=fs.readdirSync(s.extensions).flatMap(name=>{const file=path.join(s.extensions,name,'package.json');if(!fs.existsSync(file))return[];assert(fs.realpathSync(file).startsWith(s.extensions+path.sep),'installed extension must remain in the private fixture');const manifest=JSON.parse(fs.readFileSync(file,'utf8'));return manifest.publisher+'.'+manifest.name===pin.id?[{directory:name,manifest}]:[];});
 assert.strictEqual(installed.length,1,'exact one private language installation required');
 const manifest=installed[0].manifest;assert(manifest.version===pin.version&&manifest.license===pin.license&&!manifest.extensionDependencies?.length&&!manifest.extensionPack?.length,'installed language identity/license/dependency contract changed');
 return{pin:verified,installed:true,codeVersion:codePackage.version,extensionDirectory:installed[0].directory,stdout:out};
}
module.exports={editorMode,privateDirectory,verifyLanguageArtifact,fixtureAuthority,privateEnvironment,terminalSettings,installLanguage,installTarget};
