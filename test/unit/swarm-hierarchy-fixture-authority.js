// The hierarchy helper must never write through foreign ownership or linked data.
const fs=require('fs'),path=require('path'),assert=require('assert');
const {privateDatabase}=require('../ui/swarm-hierarchy-fixture');
const root=fs.mkdtempSync('/private/tmp/ovs-ui-'),home=path.join(root,'home'),marker=path.join(root,'.ovs-test-run');
try{
 fs.mkdirSync(home);const db=path.join(home,'overseer.sqlite');fs.writeFileSync(db,'private fixture');
 assert.throws(()=>privateDatabase(home),'an unmarked directory has no write authority');
 fs.writeFileSync(marker,JSON.stringify({pid:process.pid+1}));assert.throws(()=>privateDatabase(home),/current fixture owner/);
 fs.writeFileSync(marker,JSON.stringify({pid:process.pid}));assert.equal(privateDatabase(home),db);
 fs.symlinkSync(home,path.join(root,'home-link'));assert.throws(()=>privateDatabase(path.join(root,'home-link')),/cannot redirect/);
 fs.linkSync(db,path.join(root,'linked-db'));assert.throws(()=>privateDatabase(home),/private regular file/);fs.unlinkSync(path.join(root,'linked-db'));
 fs.linkSync(marker,path.join(root,'linked-marker'));assert.throws(()=>privateDatabase(home),/private regular file/);fs.unlinkSync(path.join(root,'linked-marker'));
 assert.equal(privateDatabase(home),db);assert.equal(fs.readFileSync(db,'utf8'),'private fixture');
 console.log('Hierarchy SQL fixture authority rejects unmarked/foreign/symlink/hardlink paths PASS');
}finally{fs.rmSync(root,{recursive:true,force:true})}
