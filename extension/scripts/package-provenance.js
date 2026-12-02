// Capture source provenance before build outputs are generated. Only this declared output is excluded.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const GENERATED=new Set(['extension/branch-diff/tooling/review/bundle-inputs.json']);
function git(repo,args){return cp.execFileSync('git',args,{cwd:repo,encoding:'utf8',maxBuffer:64*1024*1024});}
function capture(repo){
 const head=git(repo,['rev-parse','--verify','HEAD']).trim();
 if(!/^[a-f0-9]{40,64}$/.test(head))throw Error('Cannot establish the package source revision.');
 const files=git(repo,['ls-files','-z']).split('\0').filter(Boolean).filter(name=>!GENERATED.has(name)).sort();
 const inputs=files.map(name=>{
  const target=path.join(repo,name);let stat;
  try{stat=fs.lstatSync(target);}catch(error){if(error.code==='ENOENT')return[name,'missing'];throw error;}
  if(stat.isSymbolicLink())return[name,'link',fs.readlinkSync(target)];
  if(!stat.isFile())throw Error('Tracked package input is not a regular file or symbolic link: '+name);
  return[name,'file',stat.mode&0o111,crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')];
 });
 const dirty=git(repo,['diff','--name-only','-z','HEAD','--']).split('\0').filter(name=>name&&!GENERATED.has(name)).length>0;
 if(git(repo,['rev-parse','--verify','HEAD']).trim()!==head)throw Error('Source revision changed while package provenance was captured.');
 return{head,dirty,inputs};
}
function assertUnchanged(repo,before){
 const after=capture(repo);
 if(after.head!==before.head)throw Error('Source revision changed during the package build. No package is qualified.');
 if(JSON.stringify(after.inputs)!==JSON.stringify(before.inputs)||after.dirty!==before.dirty)throw Error('Tracked source inputs changed during the package build. No package is qualified.');
 return before.head.slice(0,12)+(before.dirty?'-dirty':'');
}
module.exports={capture,assertUnchanged,GENERATED};
