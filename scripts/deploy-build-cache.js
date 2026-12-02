'use strict';
// Opt-in isolated deploy-fixture cache. A hit replaces only successful build work;
// the deploy still verifies the daemon stamp and performs its real installation.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const digest=value=>hash(JSON.stringify(value));
function regular(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o022))throw Error('Unsafe cache input: '+file);return{sha256:hash(fs.readFileSync(file)),mode:s.mode&0o777,size:s.size};}
function directory(dir){fs.mkdirSync(dir,{recursive:true,mode:0o700});const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o777)!==0o700||fs.realpathSync(dir)!==path.resolve(dir))throw Error('Private canonical cache required: '+dir);}
function exec(cmd,args,cwd,env){return cp.execFileSync(cmd,args,{cwd,env,encoding:'utf8',maxBuffer:64*1024*1024}).trim();}
function optional(file){try{const s=fs.lstatSync(file);if(!s.isFile())throw Error('Nonregular build configuration: '+file);return hash(fs.readFileSync(file));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function buildEnvironment(env){
 const effective={};for(const key of Object.keys(env).sort()){
   // Executor request identity is bookkeeping, never a build input. Keep every
   // other CODEX_* key: no broad prefix normalization is justified.
   if(key==='CODEX_TOOL_CALL_ID'||key.startsWith('OVERSEER_')||['_','SHLVL','PWD','OLDPWD','TMPDIR','TMP','TEMP'].includes(key))continue;
   effective[key]=key==='HOME'?'<isolated-home>':env[key];
 }
 return effective;
}
function identity(repo,env){
 const provenance=require('../extension/scripts/package-provenance').capture(repo);
 if(provenance.dirty)throw Error('Build cache requires clean tracked source');
 const tools={};
 const commands=['node','npm','cargo','rustc',...(process.platform==='darwin'?['swiftc','lipo','codesign','sips','iconutil','xcrun']:[])];
 for(const command of commands){const resolved=exec('/usr/bin/which',[command],repo,env),real=fs.realpathSync(resolved);tools[command]={path:real,sha256:hash(fs.readFileSync(real))};}
 for(const command of ['cargo','rustc','npm',...(process.platform==='darwin'?['swiftc']:[])])tools[command].version=exec(command,['--version'],repo,env);
 // Cargo/rustc may be rustup proxies: include the selected real compiler too.
 const compiler=exec('rustc',['--print','sysroot'],repo,env);tools.compiler={sysroot:compiler,binary:hash(fs.readFileSync(path.join(compiler,'bin/rustc')))};
 const effective=buildEnvironment(env);
 const configFiles=[path.join(env.CARGO_HOME||path.join(env.HOME,'.cargo'),'config'),path.join(env.CARGO_HOME||path.join(env.HOME,'.cargo'),'config.toml')];
 // Cargo searches ancestors of the actual build working directory too. These
 // may be outside the tracked checkout and must not be inferred from HEAD.
 for(let parent=path.resolve(repo);;parent=path.dirname(parent)){
   for(const name of ['config','config.toml'])configFiles.push(path.join(parent,'.cargo',name));
   if(path.dirname(parent)===parent)break;
 }
 // Ask the actual npm executable so uppercase overrides and global config are
 // covered as well as the isolated HOME's default user config.
 for(const name of ['userconfig','globalconfig'])configFiles.push(exec('npm',['config','get',name],repo,env));
 const config=configFiles.map((file,i)=>[i,optional(file)]);
 if(process.platform==='darwin'){
   const sdk=exec('xcrun',['--show-sdk-path'],repo,env);tools.sdk={path:sdk,version:exec('xcrun',['--show-sdk-version'],repo,env),settings:optional(path.join(sdk,'SDKSettings.json'))||optional(path.join(sdk,'SDKSettings.plist'))};
   for(const file of ['module.modulemap','bridging.modulemap'])config.push([file,optional('/Library/Developer/CommandLineTools/usr/include/swift/'+file)]);
 }
 return{schema:1,source:provenance,platform:process.platform,arch:process.arch,node:{version:process.version,path:process.execPath,sha256:hash(fs.readFileSync(process.execPath))},tools,environment:effective,config,driver:hash(fs.readFileSync(path.join(__dirname,'deploy'))),helper:hash(fs.readFileSync(__filename))};
}
// An entry is the VSIX, plus (when the producer made one) production's binaries as one tar
// (scripts/deploy: the daemon and its helpers, built from their own outputs, not from the VSIX).
function read(root,key){
 try{directory(root);const dir=path.join(root,key);directory(dir);const manifestFile=path.join(dir,'receipt.json'),vsix=path.join(dir,'artifact.vsix'),binaries=path.join(dir,'binaries.tar');regular(manifestFile);const receipt=JSON.parse(fs.readFileSync(manifestFile));if(receipt.schema!==1||receipt.key!==key||receipt.success!==true||!Array.isArray(receipt.commands)||!Number.isFinite(receipt.buildMs)||JSON.stringify(regular(vsix))!==JSON.stringify(receipt.artifact))return null;if(receipt.binaries&&JSON.stringify(regular(binaries))!==JSON.stringify(receipt.binaries))return null;return{vsix,binaries:receipt.binaries?binaries:undefined,receipt};}catch{return null;}
}
const result=(vsix,binaries)=>binaries===undefined?vsix:{vsix,binaries};
function build({root,input,produce,note=()=>{}}){
 const start=Date.now(),key=digest(input);directory(root);const hit=read(root,key);
 if(hit){note({kind:'build-cache-hit',key,elapsedMs:Date.now()-start,originalBuildMs:hit.receipt.buildMs,actualCommands:[]});return result(hit.vsix,hit.binaries);}
 const started=Date.now(),commands=[];const produced=produce(commands);const vsix=typeof produced==='string'?produced:produced.vsix,tar=typeof produced==='string'?undefined:produced.binaries;
 // No failed build can reach publication. Recheck input identity in the caller.
 const original=regular(vsix),staging=fs.mkdtempSync(path.join(root,'.partial-'));fs.chmodSync(staging,0o700);
 try{
   const artifact=path.join(staging,'artifact.vsix');fs.copyFileSync(vsix,artifact,fs.constants.COPYFILE_EXCL);fs.chmodSync(artifact,0o600);
   let binaries;if(tar!==undefined){regular(tar);const kept=path.join(staging,'binaries.tar');fs.copyFileSync(tar,kept,fs.constants.COPYFILE_EXCL);fs.chmodSync(kept,0o600);binaries=regular(kept);}
   const receipt={schema:1,key,success:true,buildMs:Date.now()-started,commands,sourceMode:original.mode,artifact:regular(artifact),...(binaries?{binaries}:{})};
   fs.writeFileSync(path.join(staging,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
   const destination=path.join(root,key);if(fs.existsSync(destination)){const existing=read(root,key);if(!existing)fs.rmSync(destination,{recursive:true,force:true});}
   if(!fs.existsSync(destination))fs.renameSync(staging,destination);
   note({kind:'build-cache-miss',key,elapsedMs:Date.now()-start,buildMs:receipt.buildMs,actualCommands:commands});return result(vsix,tar);
 }finally{fs.rmSync(staging,{recursive:true,force:true});}
}
// Package tools may leave a progress/cursor prefix without a terminating newline.
// The exact marker still starts our JSON record; malformed records must fail.
function receiptLines(stderr){
 const marker='deploy build receipt ',records=[];
 for(const line of String(stderr||'').split('\n')){
   const index=line.indexOf(marker);if(index<0)continue;
   const json=line.slice(index+marker.length).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').trim();
   records.push(JSON.parse(json));
 }
 return records;
}
module.exports={identity,build,read,digest,receiptLines,buildEnvironment};
