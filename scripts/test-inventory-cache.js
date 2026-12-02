'use strict';
// Cache only a derived case catalog. Never stores or reuses test verdicts.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fileHash(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{
  const before=fs.fstatSync(fd);if(!before.isFile())throw Error('Inventory input is not a regular file');
  const h=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);let n;
  while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,n));
  const after=fs.fstatSync(fd);
  if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Inventory input changed while hashing');
  return h.digest('hex');
 }finally{fs.closeSync(fd);}
}
function executable(name,environment=process.env){
 for(const dir of (environment.PATH||'').split(path.delimiter).filter(Boolean)){
  const candidate=path.join(dir,name);
  try{fs.accessSync(candidate,fs.constants.X_OK);}catch{continue;}
  const file=fs.realpathSync(candidate);if(fs.statSync(file).isFile())return{file,sha256:fileHash(file)};
 }
 throw Error('Cannot bind inventory tool '+name);
}
function binaryInputs(entries){return entries.map(({file,id})=>({file,id,mode:fs.statSync(file).mode&0o777,sha256:fileHash(file)}));}
function privateDirectory(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const s=fs.lstatSync(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)||(process.getuid&&s.uid!==process.getuid()))throw Error('Inventory cache must be an owned private directory');
}
function validReceipt(receipt,binding){
 if(!receipt||receipt.source!==binding.source||receipt.binary_count!==binding.binaries.length||!Array.isArray(receipt.cases)||!receipt.stable||!Array.isArray(receipt.stable.runnable)||!Array.isArray(receipt.stable.ignored))return false;
 const rows=receipt.cases;let parsed;
 try{parsed=rows.map(r=>JSON.parse(r));}catch{return false;}
 const paths=new Set(binding.binaries.map(b=>b.file)),ids=new Map(binding.binaries.map(b=>[b.file,b.id]));
 if(ids.size!==binding.binaries.length||new Set(binding.binaries.map(b=>b.id)).size!==binding.binaries.length||binding.binaries.some(b=>typeof b.id!=='string'))return false;
 if(new Set(rows).size!==rows.length||parsed.some(r=>!Array.isArray(r)||r.length!==3||!paths.has(r[0])||typeof r[1]!=='string'||typeof r[2]!=='boolean'))return false;
 const runnable=parsed.filter(r=>!r[2]).length,ignored=parsed.length-runnable;
 const stable=receipt.stable,parts=stable.partitions;
 for(const [key,ignoredCase]of [['runnable',false],['ignored',true]])if(JSON.stringify([...stable[key]].sort())!==JSON.stringify(parsed.filter(r=>r[2]===ignoredCase).map(r=>ids.get(r[0])+' '+r[1]).sort()))return false;
 if(receipt.all!==rows.length||receipt.runnable!==runnable||receipt.ignored!==ignored||stable.runnable.length!==runnable||stable.ignored.length!==ignored||new Set([...stable.runnable,...stable.ignored]).size!==rows.length)return false;
 if(!parts||!Array.isArray(parts.ordinary)||!Array.isArray(parts.exclusive)||parts.ordinary.length!==receipt.ordinary||parts.exclusive.length!==receipt.exclusive)return false;
 const partition=[...parts.ordinary,...parts.exclusive].sort();
 return new Set(partition).size===runnable&&JSON.stringify(partition)===JSON.stringify([...stable.runnable].sort());
}
function read(dir,binding){
 privateDirectory(dir);const key=digest(binding),file=path.join(dir,key+'.json');let fd;
 try{
  fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o077)||stat.size>16*1024*1024||(process.getuid&&stat.uid!==process.getuid()))return null;
  const value=JSON.parse(fs.readFileSync(fd,'utf8'));
  if(!value||typeof value!=='object'||value.schema!==1||value.key!==key||!value.receipt||typeof value.receipt!=='object'||value.receiptSha256!==digest(value.receipt)||!validReceipt(value.receipt,binding))return null;
  return{receipt:value.receipt,key,file,sha256:fileHash(file)};
 }catch(error){if(error.code==='ENOENT'||error.code==='ELOOP'||error instanceof SyntaxError)return null;throw error;}
 finally{if(fd!==undefined)fs.closeSync(fd);}
}
function write(dir,binding,receipt){
 privateDirectory(dir);if(!validReceipt(receipt,binding))throw Error('Cannot cache an incomplete case comparison');
 const key=digest(binding),file=path.join(dir,key+'.json'),temporary=path.join(dir,'.inventory-'+crypto.randomBytes(12).toString('hex'));
 try{fs.writeFileSync(temporary,JSON.stringify({schema:1,key,receiptSha256:digest(receipt),receipt})+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}
 finally{fs.rmSync(temporary,{force:true});}
 return{key,file};
}
module.exports={digest,fileHash,executable,binaryInputs,read,write,validReceipt};
