// The standalone app is always the Overseer window: Workspace shows the Overseer layout in place and
// never closes or reopens its folder, and the status bar offers Workspace, never Close Workspace.
const assert=require('assert'),Module=require('module'),fs=require('fs'),path=require('path');
const executed=[];
const vscode={commands:{executeCommand:async(...args)=>{executed.push(args);}}};
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?vscode:load.call(this,name,...args);};
let OverseerWindow;try{({OverseerWindow}=require('../../extension/src/overseer-window'));}finally{Module._load=load;}
(async()=>{
 const homes=[];
 const win=Object.assign(Object.create(OverseerWindow.prototype),{log(){},home:async()=>{homes.push(true);}});
 assert.equal(win.active,true,'the standalone app is the Overseer window');
 assert.equal(typeof OverseerWindow.prototype.leave,'undefined','there is no other layout to leave to');
 await win.toggle();
 assert.deepEqual(homes,[true],'Workspace shows the Overseer layout in place');
 assert.deepEqual(executed,[],'the standalone app never closes or reopens its folder');
 const src=fs.readFileSync(path.join(__dirname,'../../extension/src/extension.js'),'utf8');
 assert(src.includes("workspaceButton.text = '$(layout) Workspace';"),'the status button is Workspace');
 assert(!src.includes("'overseer.closeWorkspace'"),'there is no Close Workspace command');
 const manifest=fs.readFileSync(path.join(__dirname,'../../extension/package.json'),'utf8');
 assert(!manifest.includes('overseer.closeWorkspace'),'nor a menu entry or command for it');
 console.log('standalone Workspace never closes the folder: PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
