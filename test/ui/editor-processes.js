// Private editor-window cleanup is narrower than final fixture cleanup.
// A native daemon's home lives inside the profile: matching the profile alone
// also finds live supervisors and must never authorize interrupting those runs.
const assert=require('assert'),fs=require('fs'),path=require('path');
function editorProcessIds({root,profile,app,env}){
 assert(typeof root==='string'&&fs.realpathSync(root)===root&&/^\/private\/tmp\/ovs-ui-[A-Za-z0-9]+$/.test(root),'editor cleanup requires its canonical private fixture');
 assert.equal(JSON.parse(fs.readFileSync(path.join(root,'.ovs-test-run'),'utf8')).pid,process.pid,'editor cleanup requires the current fixture owner');
 assert.equal(profile,path.join(root,'profile'),'editor profile must belong to this exact fixture');
 assert(typeof app==='string'&&path.isAbsolute(app)&&app.endsWith('.app')&&fs.realpathSync(app)===app,'editor application must be canonical');
 const mac=app+'/Contents/MacOS/',frameworks=app+'/Contents/Frameworks/';
 return require('../standalone/checked-processes').ownedProcesses(root,env).filter(p=>p.pid!==process.pid&&typeof p.cmd==='string'&&(p.cmd.startsWith(mac)||p.cmd.startsWith(frameworks))).map(p=>p.pid);
}
module.exports={editorProcessIds};
