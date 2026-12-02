// Local read-only observer uses the REAL private CLI, so Code OSS registers it in the profile.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const {installTarget}=require('./editor-support');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function profileEntries(s){
 const file=path.join(s.extensions,'extensions.json'),stat=fs.lstatSync(file);
 assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size<=1024*1024,'only bounded regular private profile extension index may be read');
 const value=JSON.parse(fs.readFileSync(file,'utf8'));assert(Array.isArray(value),'profile extension registration must be an array');return value;
}
function assertObserverLocation(location,destination){
 assert(location&&typeof location==='object'&&!Array.isArray(location)&&location.scheme==='file'&&location.path===destination,'observer registration requires its exact private file URI path');
 for(const field of ['authority','query','fragment'])assert(location[field]===undefined||location[field]==='', 'observer file URI cannot name a remote authority or query/fragment');
 if(location.$mid!==undefined)assert.strictEqual(location.$mid,1,'observer URI transport marker must be valid');
 if(location.fsPath!==undefined)assert.strictEqual(location.fsPath,destination,'optional observer fsPath cache must agree with its path');
 if(location.external!==undefined){const url=new URL(location.external);assert(url.protocol==='file:'&&!url.hostname&&!url.search&&!url.hash&&!url.username&&!url.password&&require('url').fileURLToPath(url)===destination,'optional observer external URI must agree with its path');}
}
async function installObserver(s,built,options={}){
 const {root,env,cli}=installTarget(s,built,options);
 assert.strictEqual(process.env.HOME,env.HOME,'private process environment must be applied before packaging');
 assert(!process.env.NODE_OPTIONS&&!process.env.BASH_ENV&&!process.env.ENV&&!process.env.VSCODE_IPC_HOOK_CLI,'packaging refuses inherited startup/IPC hooks');
 const source=path.resolve(__dirname,'../../fixtures/native-editor-proof');assert(fs.realpathSync(source)===source,'fixture source cannot redirect');
 assert.deepStrictEqual(fs.readdirSync(source).sort(),['extension.js','package.json'],'only the reviewed two observer source files may be packaged');
 const files=['package.json','extension.js'];for(const name of files){const stat=fs.lstatSync(path.join(source,name));assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1,'observer source must be regular and nonlinked');}
 const manifest=JSON.parse(fs.readFileSync(path.join(source,'package.json'),'utf8')),id=manifest.publisher+'.'+manifest.name;
 assert(id==='overseer-fixture.native-editor-proof'&&manifest.version==='0.0.1'&&manifest.main==='./extension.js'&&manifest.private===true&&!manifest.scripts&&!manifest.dependencies&&!manifest.extensionDependencies&&!manifest.extensionPack,'observer fixture packaging contract changed');
 const expected=new Map(files.map(name=>[name,sha(path.join(source,name))]));
 const artifact=path.join(root,'native-editor-proof.vsix');assert(!fs.existsSync(artifact),'observer artifact must be new');
 const tool=path.resolve(__dirname,'../../extension/tooling/vsce'),installed=JSON.parse(fs.readFileSync(path.join(tool,'node_modules/@vscode/vsce/package.json'),'utf8')),required=JSON.parse(fs.readFileSync(path.join(tool,'package.json'),'utf8')).devDependencies['@vscode/vsce'];
 assert.strictEqual(installed.version,required,'only the existing pinned local packager may be used');
 await require(path.join(tool,'node_modules/@vscode/vsce')).createVSIX({cwd:source,packagePath:artifact,dependencies:false,allowMissingRepository:true,skipLicense:true});
 for(const[name,digest]of expected)assert.strictEqual(sha(path.join(source,name)),digest,'packaging cannot change observer source');
 const stat=fs.lstatSync(artifact);assert(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size>0&&stat.size<10*1024*1024,'only a bounded regular new local observer VSIX can be installed');
 const artifactSha256=sha(artifact);
 const args=['--user-data-dir',s.profile,'--shared-data-dir',path.join(s.profile,'shared-data'),'--extensions-dir',s.extensions,'--use-inmemory-secretstorage','--install-extension',artifact,'--force'];
 cp.execFileSync(cli,args,{env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:30000,maxBuffer:1024*1024});
 assert.strictEqual(sha(artifact),artifactSha256,'installed local artifact must retain its exact bytes');
 const entries=profileEntries(s).filter(item=>item.identifier?.id===id),directory=id+'-'+manifest.version;
 assert(entries.length===1&&entries[0].version===manifest.version&&entries[0].relativeLocation===directory,'real CLI must register the exact observer in this private profile');
 const destination=path.join(s.extensions,directory);assertObserverLocation(entries[0].location,destination);assert(fs.realpathSync(destination)===destination,'installed observer cannot redirect outside its fixture');
 for(const[name,digest]of expected){const file=path.join(destination,name),entry=fs.lstatSync(file);assert(entry.isFile()&&!entry.isSymbolicLink()&&entry.nlink===1,'installed observer files must be regular and nonlinked');
  if(name==='package.json'){const actual=JSON.parse(fs.readFileSync(file,'utf8'));delete actual.__metadata;assert.deepStrictEqual(actual,manifest,'installed observer definition must match source except Code OSS generated metadata');}
  else assert.strictEqual(sha(file),digest,'installed observer code bytes must match reviewed source');
 }
 return{id,version:manifest.version,profileRegistered:true,artifactSha256,sourceSha256:Object.fromEntries(expected)};
}
module.exports={installObserver,assertObserverLocation};
