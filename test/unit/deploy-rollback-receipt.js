// Real common deploy CLI: a notification must never roll back a deployment
// other than the history pair the owner clicked, even after lock admission.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),crypto=require('crypto');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-rollback-receipt-')));
try{
 const home=path.join(root,'home'),data=path.join(home,process.platform==='darwin'?'Library/Application Support/Overseer':'.local/share/overseer');fs.mkdirSync(path.join(data,'deploys'),{recursive:true});
 const history=[{commit:'a'.repeat(40),build:'a'.repeat(12),previous:null,vsix:'deploys/missing.vsix',home_version:'v-a'},{commit:'b'.repeat(40),build:'b'.repeat(12),previous:0}];
 const file=path.join(data,'deploys/history.json');fs.writeFileSync(file,JSON.stringify(history));
 const env={...process.env,HOME:home,XDG_DATA_HOME:path.join(home,'.local/share'),OVERSEER_CODE:'/usr/bin/true'};
 const run=receipt=>cp.spawnSync(process.execPath,[path.resolve(__dirname,'../../scripts/deploy'),'--rollback','--yes','--no-wait','--json','--rollback-receipt',receipt],{env,encoding:'utf8',timeout:10000});
 const bad=run('0'.repeat(64));assert.equal(bad.status,1,bad.stderr);assert.equal(JSON.parse(bad.stderr).error.code,'deployment_changed');assert.deepEqual(JSON.parse(fs.readFileSync(file)),history);
 const receipt=crypto.createHash('sha256').update(JSON.stringify([history[1],history[0]])).digest('hex');
 const exact=run(receipt);assert.equal(exact.status,1);assert.match(exact.stderr,/kept VSIX.*missing/);assert.deepEqual(JSON.parse(fs.readFileSync(file)),history);
 console.log('PASS bound rollback receipt is rechecked inside the common installer lock before reading an artifact');
}finally{fs.rmSync(root,{recursive:true,force:true});}
