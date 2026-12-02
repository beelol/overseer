// Durable intent + atomic app publication. Call only under the required idle lease.
// Recovery may finalize a backup, but never removes or renames the live app path.
const fs=require('fs'),path=require('path'),cp=require('child_process');
const JOURNAL='.standalone-app-swap.json';
const identity=file=>{try{const s=fs.lstatSync(file,{bigint:true});return s.isDirectory()&&!s.isSymbolicLink()?`${s.dev}:${s.ino}`:undefined;}catch(error){if(error.code==='ENOENT')return undefined;throw error;}};
const sync=dir=>{const fd=fs.openSync(dir,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
function directory(root,file){
 if(typeof file!=='string'||!path.isAbsolute(file)||file!==path.resolve(file)||!file.startsWith(root+path.sep)||!file.endsWith('.app'))throw Error('Invalid atomic application path.');
 if(fs.existsSync(file)&&(!identity(file)||fs.realpathSync(file)!==file))throw Error('Atomic application paths cannot be aliases or non-directories.');
 // Check the parent even for a currently absent backup name.
 if(fs.realpathSync(path.dirname(file))!==path.dirname(file))throw Error('Atomic application parents cannot be aliases.');
}
function check(record,root){
 if(record?.schema!==1||record.root!==root||!['install','rollback','restore','undo-rollback'].includes(record.kind))throw Error('Unknown application swap receipt.');
 for(const key of ['app','incoming','backup'])directory(root,record[key]);
 if(path.dirname(record.app)!==root||['previous.app','failed-update.app'].includes(path.basename(record.app))||
   record.backup!==path.join(root,['install','undo-rollback'].includes(record.kind)?'previous.app':'failed-update.app')||
   new Set([record.app,record.incoming,record.backup]).size!==3||
   [record.app,record.backup].some(parent=>record.incoming.startsWith(parent+path.sep))||
   record.app.startsWith(record.incoming+path.sep)||record.backup.startsWith(record.incoming+path.sep)||
   record.old===record.next||record.retired===record.old||record.retired===record.next||
   !/^\d+:\d+$/.test(record.old||'')||!/^\d+:\d+$/.test(record.next||'')||
   (record.retired!==null&&!/^\d+:\d+$/.test(record.retired||'')))throw Error('Unsafe application swap receipt.');
}
function pending(root){return fs.existsSync(path.join(root,JOURNAL));}
function clear(root){fs.unlinkSync(path.join(root,JOURNAL));sync(root);}
function recover(root){
 root=fs.realpathSync(root);const file=path.join(root,JOURNAL);if(!fs.existsSync(file))return{status:'none'};
 if(fs.lstatSync(file).isSymbolicLink()||!fs.lstatSync(file).isFile()||fs.statSync(file).size>32768)throw Error('Unsafe application swap journal.');
 const record=JSON.parse(fs.readFileSync(file,'utf8'));check(record,root);
 const app=identity(record.app),incoming=identity(record.incoming),backup=identity(record.backup);
 if(app===record.old&&incoming===record.next){clear(root);return{status:'not-swapped'};}
 if(app!==record.next)throw Error('Application identity changed during swap recovery. All remaining builds were retained.');
 if(incoming===record.old){
  if(backup!==undefined&&backup!==record.retired)throw Error('Backup identity changed during swap recovery. Both builds were retained.');
  fs.rmSync(record.backup,{recursive:true,force:true});
  fs.renameSync(record.incoming,record.backup);sync(path.dirname(record.incoming));sync(root);
 }else if(incoming!==undefined||backup!==record.old)throw Error('The retained application cannot be identified. No build was removed.');
 clear(root);return{status:'recovered',kind:record.kind};
}
// macOS's built-in JXA bridge exposes the same kernel primitive without a
// separately signed executable. No Apple Events or application automation occur.
const EXCHANGE_JXA = 'function run(args) { ObjC.import("stdio"); ObjC.import("unistd"); if (args.length !== 3) throw Error("Application paths and updater identity required"); var held = $.dup(3); if (held < 0) throw Error("The deployment lease was not inherited"); try { if ($.getppid() !== Number(args[2])) throw Error("The updater exited before publication"); if ($.renamex_np(args[0], args[1], 2) !== 0) throw Error("Atomic application exchange failed"); return "swapped"; } finally { $.close(held); } }';
function exchange(first,second,{leaseFd}={}){
 if(process.platform!=='darwin')throw Error('Atomic application updates require macOS.');
 if(!Number.isInteger(leaseFd)||leaseFd<0)throw Error('Atomic application exchange requires an inherited deployment lease.');
 if(!identity(first)||!identity(second)||fs.realpathSync(first)!==first||fs.realpathSync(second)!==second||fs.statSync(first).dev!==fs.statSync(second).dev)throw Error('Atomic exchange requires canonical app directories on one filesystem.');
 const result=cp.execFileSync('/usr/bin/osascript',['-l','JavaScript','-e',EXCHANGE_JXA,first,second,String(process.pid)],{encoding:'utf8',stdio:['ignore','pipe','pipe',leaseFd],timeout:10000});
 if(result.trim()!=='swapped')throw Error('The system did not acknowledge atomic application exchange.');
 sync(path.dirname(first));sync(path.dirname(second));
}
function swap({root,app,incoming,backup,kind},{exchange:perform=exchange,checkpoint=()=>{},leaseFd}={}){
 root=fs.realpathSync(root);if(pending(root))throw Error('Recover the preceding application transaction before replacing another build.');
 const record={schema:1,root,app,incoming,backup,kind,old:identity(app),next:identity(incoming),retired:identity(backup)||null};check(record,root);
 const temporary=path.join(root,`${JOURNAL}.${process.pid}.${require('crypto').randomUUID()}.tmp`),journal=path.join(root,JOURNAL);
 let fd;
 try{
  fd=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  fs.linkSync(temporary,journal);fs.unlinkSync(temporary);sync(root);
 }finally{if(fd!==undefined)fs.closeSync(fd);fs.rmSync(temporary,{force:true});}
 checkpoint('prepared');
 perform(app,incoming,{leaseFd});checkpoint('exchanged');
 // If the system bridge exited after exchange but before reporting completion, the same
 // identity-based recovery safely finalizes it on this or the next invocation.
 recover(root);checkpoint('finalized');
}
module.exports={swap,recover,pending,exchange,identity};
