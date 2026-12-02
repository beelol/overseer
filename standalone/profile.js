// Explicit opt-in copies. No account homes, global storage, secrets or daemon data are imported.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const inside=(root,file)=>file===root||file.startsWith(root+path.sep);
function canonical(file){let base=path.resolve(file),tail=[];while(!fs.existsSync(base)&&path.dirname(base)!==base){tail.unshift(path.basename(base));base=path.dirname(base);}return path.join(fs.realpathSync(base),...tail);}
function jsonc(text){
 let out='',string=false,escape=false,line=false,block=false;
 for(let i=0;i<text.length;i++){
  const c=text[i],n=text[i+1];
  if(line){if(c==='\n'){line=false;out+='\n';}else out+=' ';continue;}
  if(block){if(c==='*'&&n==='/'){block=false;out+='  ';i++;}else out+=c==='\n'?'\n':' ';continue;}
  if(string){out+=c;if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')string=false;continue;}
  if(c==='"'){string=true;out+=c;continue;}
  if(c==='/'&&n==='/'){line=true;out+='  ';i++;continue;}
  if(c==='/'&&n==='*'){block=true;out+='  ';i++;continue;}
  out+=c;
 }
 // Remove trailing commas only outside strings.
 let clean='';string=false;escape=false;
 for(let i=0;i<out.length;i++){const c=out[i];if(string){clean+=c;if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')string=false;continue;}if(c==='"'){string=true;clean+=c;continue;}if(c===','){let next=i+1;while(/\s/.test(out[next]||'')&&next<out.length)next++;if(/[}\]]/.test(out[next]||''))continue;}clean+=c;}
 return JSON.parse(clean);
}
const blocked=key=>! /^(editor|workbench|files|search)\./.test(key)||/token|secret|password|credential|auth|proxy|sync\.|remote\.|daemon(Path|Socket)|devInstance|chat\.account/i.test(key);
const extensionFolder=name=>typeof name==='string'&&name!=='.'&&name!=='..'&&name.length>0&&path.basename(name)===name;
const compatible=license=>/^(MIT|ISC|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|MPL-2\.0)$/.test(license||'');
function preview({sourceUser,targetProfile,settings=[],keybindings=false,sourceExtensions,extensions=[]}){
 sourceUser=fs.realpathSync(sourceUser);targetProfile=canonical(targetProfile);
 if(inside(sourceUser,targetProfile)||inside(targetProfile,sourceUser))throw Error('Import must copy between separate editor profiles.');
 const plan={schema:1,sourceUser,targetProfile,settings:{},keybindings:null,extensions:[],skipped:[]};
 const sourceFile=path.join(sourceUser,'settings.json');
 const values=fs.existsSync(sourceFile)?jsonc(fs.readFileSync(sourceFile,'utf8')):{};
 for(const name of settings){if(blocked(name)){plan.skipped.push({item:name,reason:'Account, daemon, credential and connection settings are never imported.'});continue;}if(Object.hasOwn(values,name))plan.settings[name]=values[name];else plan.skipped.push({item:name,reason:'Setting not present.'});}
 if(keybindings){const file=path.join(sourceUser,'keybindings.json');if(fs.existsSync(file))plan.keybindings=jsonc(fs.readFileSync(file,'utf8'));}
 if(sourceExtensions){
  const root=fs.realpathSync(sourceExtensions);
  for(const directory of extensions){
   if(!extensionFolder(directory)){plan.skipped.push({item:directory,reason:'Unsafe extension path.'});continue;}
   const folder=path.resolve(root,directory);
   const stat=fs.lstatSync(folder,{throwIfNoEntry:false});
   if(!stat){plan.skipped.push({item:directory,reason:'Extension is no longer installed. Review the remaining selections.'});continue;}
   if(!inside(root,folder)||folder===root||stat.isSymbolicLink()||!stat.isDirectory()){plan.skipped.push({item:directory,reason:'Unsafe extension path.'});continue;}
   const entry=JSON.parse(fs.readFileSync(path.join(folder,'package.json'),'utf8'));
   if(!compatible(entry.license)||entry.__metadata?.targetPlatform==='win32-x64'){plan.skipped.push({item:directory,reason:'License or platform compatibility is not qualified; install a reviewed local VSIX instead.'});continue;}
   plan.extensions.push({directory,source:folder,license:entry.license,version:entry.version,id:[entry.publisher,entry.name].filter(Boolean).join('.'),manifestSha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(folder,'package.json'))).digest('hex')});
  }
 }
 plan.confirmation=hash(plan);return plan;
}
// Every symbolic link inside a selected extension must stay inside it. Checked before any write.
function internalLinks(base){
 const links=[];
 const walk=relative=>{
  for(const name of fs.readdirSync(path.join(base,relative)).sort()){
   const child=path.join(relative,name),file=path.join(base,child),stat=fs.lstatSync(file);
   if(stat.isSymbolicLink()){
    let resolved;try{resolved=fs.realpathSync(file);}catch{throw Error('An extension symlink escapes its selected directory.');}
    if(!inside(base,resolved))throw Error('An extension symlink escapes its selected directory.');
    links.push({relative:child,resolved:path.relative(base,resolved)});
   }else if(stat.isDirectory())walk(child);
  }
 };
 walk('');return links;
}
// Stage an independent copy. Node's default cp rewrites relative links into absolute
// links back to the source profile; preserve/rebase internal links into the new copy.
function stageExtension(source,copy){
 const base=fs.realpathSync(source),links=internalLinks(base);
 fs.cpSync(base,copy,{recursive:true,dereference:false,verbatimSymlinks:true});
 for(const link of links){
  const file=path.join(copy,link.relative),destination=path.join(copy,link.resolved);
  fs.unlinkSync(file);fs.symlinkSync(path.relative(path.dirname(file),destination)||'.',file);
 }
 for(const link of links)if(!inside(copy,fs.realpathSync(path.join(copy,link.relative))))throw Error('An imported extension still references its source profile.');
}
// Accepted imports are all-or-nothing. Everything is read, validated and staged first; the commit
// is a short series of renames that is undone if any step fails, so a failed or interrupted
// import leaves the standalone profile byte-identical. `faults` is a test-only fault injector.
function apply(plan,confirmation,{faults}={}){
 const {confirmation:recorded,...body}=plan;
 if(confirmation!==recorded||hash(body)!==recorded)throw Error('The import preview changed. Review a fresh preview.');
 if(!plan.settings||typeof plan.settings!=='object'||Array.isArray(plan.settings)||Object.keys(plan.settings).some(blocked))throw Error('Private or connection settings cannot be imported.');
 for(const item of plan.extensions){
  if(!extensionFolder(item.directory)||fs.lstatSync(item.source).isSymbolicLink()||canonical(item.source)!==item.source)throw Error('A selected extension path changed after its preview.');
  const raw=fs.readFileSync(path.join(item.source,'package.json'));if(crypto.createHash('sha256').update(raw).digest('hex')!==item.manifestSha256||!compatible(JSON.parse(raw).license))throw Error('A selected extension changed after its preview. Review a new preview.');}
 const user=path.join(plan.targetProfile,'User');
 const file=path.join(user,'settings.json');
 const keyfile=path.join(user,'keybindings.json');
 const destination=path.join(path.dirname(plan.targetProfile),'extensions');
 for(const item of [plan.targetProfile,user,file,keyfile,destination]){
  if(canonical(item)!==item||(fs.lstatSync(item,{throwIfNoEntry:false})?.isSymbolicLink()))throw Error('Import cannot write through a profile symbolic link.');
 }
 const writeSettings=Object.keys(plan.settings).length>0;
 const existing=writeSettings&&fs.existsSync(file)?jsonc(fs.readFileSync(file,'utf8')):{};
 if(!existing||typeof existing!=='object'||Array.isArray(existing))throw Error('Settings must be an object.');
 const currentKeys=plan.keybindings&&fs.existsSync(keyfile)?jsonc(fs.readFileSync(keyfile,'utf8')):[];
 if(plan.keybindings&&(!Array.isArray(currentKeys)||!Array.isArray(plan.keybindings)))throw Error('Keybindings must be a list.');
 for(const item of plan.extensions)internalLinks(fs.realpathSync(item.source));
 // Once the editor has run, it loads only the extensions recorded in its registry; an imported
 // folder is registered in the same all-or-nothing commit. Before a first run there is no registry
 // and the editor scans the folder itself.
 const registryFile=path.join(destination,'extensions.json');
 if(canonical(registryFile)!==registryFile||fs.lstatSync(registryFile,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Import cannot write through a profile symbolic link.');
 const registry=fs.existsSync(registryFile)?JSON.parse(fs.readFileSync(registryFile,'utf8')):null;
 if(registry!==null&&!Array.isArray(registry))throw Error('The standalone extension registry must be a list.');
 const registered=new Set((registry||[]).map(entry=>String(entry?.identifier?.id||'').toLowerCase()));
 const extensions=[],skipped=[...plan.skipped],selected=[];
 for(const item of plan.extensions){
  if(fs.lstatSync(path.join(destination,item.directory),{throwIfNoEntry:false})||registered.has(item.id.toLowerCase()))skipped.push({item:item.directory,reason:'An extension already exists in this standalone profile.'});
  else selected.push({...item});
 }
 const installedTimestamp=Date.now();
 const files=[...(writeSettings?[{file,text:JSON.stringify({...existing,...plan.settings},null,2)+'\n'}]:[]),
  ...(plan.keybindings?[{file:keyfile,text:JSON.stringify([...currentKeys,...plan.keybindings],null,2)+'\n'}]:[]),
  ...(registry&&selected.length?[{file:registryFile,text:JSON.stringify([...registry,...selected.map(item=>{const location=path.join(destination,item.directory);
   return {identifier:{id:item.id},version:item.version,location:{$mid:1,fsPath:location,external:require('url').pathToFileURL(location).href,path:location,scheme:'file'},relativeLocation:item.directory,metadata:{installedTimestamp,source:'resource'}};})])}]:[])];
 if(!files.length&&!selected.length)return {status:'imported',settings:[],extensions,skipped};
 // Directories this import creates are removed again if it does not complete.
 const created=[];
 const ensure=dir=>{const missing=[];for(let d=dir;!fs.existsSync(d);d=path.dirname(d))missing.unshift(d);for(const d of missing){fs.mkdirSync(d);created.push(d);}};
 const committed=[];let stage;
 try{
  ensure(user);if(selected.length)ensure(destination);
  stage=fs.mkdtempSync(path.join(plan.targetProfile,'overseer-import-'));
  faults?.('staging');
  for(const [index,entry] of files.entries()){
   entry.staged=path.join(stage,'file-'+index);fs.writeFileSync(entry.staged,entry.text);
   const stat=fs.statSync(entry.file,{throwIfNoEntry:false});
   if(stat){entry.backup=path.join(stage,'backup-'+index);fs.copyFileSync(entry.file,entry.backup);fs.chmodSync(entry.staged,stat.mode&0o7777);}
  }
  for(const [index,item] of selected.entries()){item.staged=path.join(stage,'extension-'+index);stageExtension(item.source,item.staged);faults?.('staged-extension');}
  faults?.('commit');
  for(const item of selected){
   const target=path.join(destination,item.directory);
   if(fs.lstatSync(target,{throwIfNoEntry:false}))throw Error('An extension appeared during import. Nothing was imported.');
   fs.renameSync(item.staged,target);committed.push({extension:target});extensions.push(item.id);faults?.('committed-extension');
  }
  for(const entry of files){fs.renameSync(entry.staged,entry.file);committed.push(entry);faults?.('committed-file');}
 }catch(error){
  for(const step of committed.reverse()){
   if(step.extension)fs.rmSync(step.extension,{recursive:true,force:true});
   else if(step.backup)fs.renameSync(step.backup,step.file);
   else fs.rmSync(step.file,{force:true});
  }
  if(stage)fs.rmSync(stage,{recursive:true,force:true});
  for(const dir of created.reverse())try{fs.rmdirSync(dir);}catch{}
  throw error;
 }
 fs.rmSync(stage,{recursive:true,force:true});
 return {status:'imported',settings:writeSettings?Object.keys(plan.settings):[],extensions,skipped};
}
// An isolated development app keeps its private daemon's data inside its editor profile. Removing
// that profile must never delete run history, accounts or worktrees on the way: that data has its
// own preview and separate confirmation (preview-data-removal / remove-data), and worktree
// folders are never removed for the user.
const DURABLE=['overseer.sqlite','overseer.sqlite-wal','overseer.sqlite-shm','overseer.sqlite.learning','overseer.sqlite.learning-wal','overseer.sqlite.learning-shm','runs','profiles','worktrees','mods'];
// Empty folder skeletons (for example a repository's worktree folder after its runs were moved) hold no data.
const holdsFiles=dir=>fs.readdirSync(dir,{withFileTypes:true}).some(entry=>!entry.isDirectory()||holdsFiles(path.join(dir,entry.name)));
function heldData(profile){
 const home=require('../extension/src/standalone').standalonePaths(path.join(profile,'User/globalStorage/beelol.overseer')).home;
 return DURABLE.filter(name=>{
  const file=path.join(home,name),stat=fs.lstatSync(file,{throwIfNoEntry:false});
  return !!stat&&(!stat.isDirectory()||holdsFiles(file));
 }).map(name=>path.join(home,name));
}
function assertNoHeldData(profiles){
 const held=profiles.flatMap(heldData);
 if(held.length)throw Error('This standalone profile still holds Overseer data: '+held.map(file=>path.basename(file)).join(', ')+'. Review and remove run history and accounts separately with preview-data-removal and remove-data, and move any worktree folders you want to keep. Nothing was removed.');
}
function removalPreview(built,root,{removeProfile=false}={}){
 root=fs.realpathSync(root);
 const selected=[built.app,...(removeProfile?[built.profile,path.join(root,'extensions')]:[])];
 for(const item of selected)if(fs.existsSync(item)&&fs.lstatSync(item).isSymbolicLink())throw Error('Removal cannot follow a symbolic link.');
 const paths=selected.map(canonical);
 for(const item of paths)if(!inside(root,item)||item===root)throw Error('Removal is restricted to this standalone app and its private editor profile.');
 const profiles=removeProfile?[paths[1]]:[];
 assertNoHeldData(profiles);
 const plan={schema:1,kind:'remove-standalone',root,paths,profiles,preserves:'VS Code profiles, daemon database, accounts, runs, worktrees and all CLI logins'};plan.confirmation=hash(plan);return plan;
}
function remove(plan,confirmation,{isRunning}){
 const {confirmation:recorded,...body}=plan;if(recorded!==confirmation||hash(body)!==recorded)throw Error('Review the exact removal preview before confirming.');
 if(isRunning())throw Error('Close this standalone application before removing it. Daemon and agent runs stay active.');
 for(const file of plan.paths){
  if(!inside(plan.root,path.resolve(file))||file===plan.root||canonical(file)!==file||fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Unsafe removal path. Review a fresh removal preview.');
 }
 if(!Array.isArray(plan.profiles??[])||(plan.profiles??[]).some(file=>!plan.paths.includes(file)))throw Error('Unsafe removal path. Review a fresh removal preview.');
 assertNoHeldData(plan.profiles??[]);
 for(const file of plan.paths)fs.rmSync(file,{recursive:true,force:true});
 return {status:'removed',preserved:plan.preserves};
}
module.exports={jsonc,blocked,compatible,preview,apply,removalPreview,remove,heldData};
