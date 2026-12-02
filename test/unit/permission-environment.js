// Real environment builder, inert marked fixtures only. Never reads owner homes or starts an app.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {permissionEnvironment}=require('../standalone/permission-support');
const root=fs.realpathSync(fs.mkdtempSync(path.join('/tmp','ovs-ui-permission-env-')));
const s={root,home:path.join(root,'overseer-home'),profile:path.join(root,'profile'),extensions:path.join(root,'extensions')};
const inherited={PATH:'/usr/bin:/bin',HOME:'/synthetic-owner',CODEX_HOME:'/synthetic-owner/codex',CLAUDE_CONFIG_DIR:'/synthetic-owner/claude',API_TOKEN:'private',NODE_OPTIONS:'private',VSCODE_IPC_HOOK_CLI:'private',OVERSEER_SOCKET:'/synthetic-owner/socket'};
try{
 fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));
 const env=permissionEnvironment(s,inherited);
 assert.equal(env.HOME,path.join(root,'empty-system-home'));assert.equal(env.OVERSEER_HOME,s.home);assert.equal(env.OVERSEER_SOCKET,path.join(root,'reference.sock'));
 assert.equal(env.OVERSEER_INSTANCE,'dev-permission-reference');assert.equal(env.OVERSEER_GATEWAY_MDNS,'off');
 for(const key of ['CODEX_HOME','CLAUDE_CONFIG_DIR','API_TOKEN','NODE_OPTIONS','VSCODE_IPC_HOOK_CLI'])assert(!Object.hasOwn(env,key),'never inherit '+key);
 for(const key of ['HOME','ZDOTDIR','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'])assert(fs.realpathSync(env[key]).startsWith(root+path.sep));
 assert.throws(()=>permissionEnvironment({...s,home:'/synthetic-owner'},inherited),/paths must stay private/);
 fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid+999999}));assert.throws(()=>permissionEnvironment(s,inherited),/own the permission fixture/);
 console.log('permission reference home/socket/account/IPC isolation and foreign authority refusal: PASS');
}finally{fs.rmSync(root,{recursive:true,force:true});}
