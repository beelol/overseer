// Native support component: activate the unchanged real extension, never manipulate its views.
const fs=require('fs'),path=require('path'),os=require('os'),net=require('net');
function descriptor(){
 const file=process.env.OVERSEER_NATIVE_BRIDGE;
 if(typeof file!=='string'||!path.isAbsolute(file)||path.basename(file)!=='bridge.json'||!new RegExp('^overseer-windows-'+process.getuid()+'-[a-f0-9]{16}$').test(path.basename(path.dirname(file))))return;
 const dir=path.dirname(file);if(fs.realpathSync(path.dirname(dir))!==fs.realpathSync(os.tmpdir()))return;
 const stat=fs.lstatSync(file),parent=fs.lstatSync(dir);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o600||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o777)!==0o700)return;
 const value=JSON.parse(fs.readFileSync(file,'utf8'));if(value.socket!==path.join(dir,'native.sock')||!/^[a-f0-9]{64}$/.test(value.token||''))return;return value;
}
function claim(value){return new Promise(resolve=>{
 let done=false,text='';const socket=net.createConnection(value.socket);
 const finish=result=>{if(done)return;done=true;socket.destroy();resolve(result);};socket.setEncoding('utf8');socket.setTimeout(1000,()=>finish(false));socket.on('error',()=>finish(false));socket.on('end',()=>finish(false));
 socket.on('connect',()=>socket.write(JSON.stringify({method:'startup.claim',token:value.token})+'\n'));
 socket.on('data',chunk=>{text+=chunk;if(text.length>2048)return finish(false);if(!text.includes('\n'))return;try{finish(JSON.parse(text.slice(0,text.indexOf('\n'))).result?.activate===true);}catch{finish(false);}});
});}
async function activate(){
 if(process.env.OVERSEER_NATIVE_EARLY_ACTIVATION!=='1')return;
 const vscode=require('vscode');
 if(!['Overseer','Overseer Dev'].includes(vscode.env?.appName)||typeof vscode.env.sessionId!=='string'||!vscode.env.sessionId||vscode.env.remoteName||!vscode.workspace||vscode.workspace.workspaceFile||vscode.workspace.workspaceFolders?.length||!Array.isArray(vscode.workspace.textDocuments)||vscode.workspace.textDocuments.some(d=>d.isDirty)||!Array.isArray(vscode.window?.tabGroups?.all)||vscode.window.tabGroups.all.some(g=>!Array.isArray(g.tabs)||g.tabs.length))return;
 let value;try{value=descriptor();}catch{return;}if(!value||!await claim(value))return;
 const extension=vscode.extensions.getExtension('beelol.overseer');if(extension&&!extension.isActive)await extension.activate();
}
module.exports={activate};
