// Fresh empty profiles only. Restored/unknown state always keeps normal deferred activation.
const fs=require('fs'),path=require('path');
const FLAG='OVERSEER_NATIVE_EARLY_ACTIVATION';
const IDENTITIES=new Map([['overseer-dev-app','com.beelol.overseer.dev'],['overseer-app','com.beelol.overseer.desktop'],['overseer-desktop','com.beelol.overseer.standalone']]);
function freshProfile({profile,explicitProfile,identity,argv=[],files=fs}){
 try{
  if(explicitProfile!==true||!path.isAbsolute(profile)||files.realpathSync(profile)!==path.resolve(profile)||!identity||!IDENTITIES.has(identity.applicationName)||IDENTITIES.get(identity.applicationName)!==identity.bundleIdentifier)return false;
  const declared=[];for(let i=0;i<argv.length;i++){if(argv[i].startsWith('--user-data-dir='))declared.push(argv[i].slice('--user-data-dir='.length));else if(argv[i]==='--user-data-dir')declared.push(argv[i+1]);}if(declared.length!==1||declared[0]!==profile)return false;
  const skip=new Set();for(let i=0;i<argv.length;i++)if(['--user-data-dir','--shared-data-dir','--extensions-dir'].includes(argv[i]))skip.add(++i);
  if(argv.some((value,index)=>!skip.has(index)&&!value.startsWith('-')))return false;
  const directory=file=>{const s=files.lstatSync(file);return s.isDirectory()&&!s.isSymbolicLink();};
  if(!directory(profile)||!directory(path.join(profile,'User')))return false;
  if(JSON.stringify(files.readdirSync(profile).sort())!==JSON.stringify(['User'])||JSON.stringify(files.readdirSync(path.join(profile,'User')).sort())!==JSON.stringify(['settings.json']))return false;
  const settings=files.lstatSync(path.join(profile,'User/settings.json'));return settings.isFile()&&!settings.isSymbolicLink();
 }catch{return false;}
}
function createGate(options){
 const fresh=freshProfile(options);let claimed=false,first,ambiguous=false;const seen=new Set();
 return{
  get eligible(){return fresh&&!claimed&&!ambiguous;},
  windowCreated(id){if(!Number.isSafeInteger(id)||id<=0){ambiguous=true;return;}seen.add(id);if(first===undefined)first=id;if(seen.size!==1)ambiguous=true;},
  claim(){
   if(!fresh||claimed||ambiguous)return false;claimed=true;
   try{const windows=options.windows();return windows.length===1&&windows[0].id===first&&!windows[0].overseerOwner&&options.isWorkbench(windows[0]);}catch{return false;}
  },
 };
}
module.exports={FLAG,freshProfile,createGate};
