// The standalone entrypoint routes only explicit data-removal requests to its bundled daemon.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const shell=require('../../standalone/shell');
const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'standalone-data-removal-cli-')));
try{
 const app=path.join(root,'Overseer Dev.app'),profile=path.join(root,'profile'),bin=path.join(app,'Contents/Resources/app/extensions/overseer/bin');
 fs.mkdirSync(bin,{recursive:true});fs.writeFileSync(path.join(bin,shell.DEV_MARKER),shell.INSTANCE);
 const identity=shell.identityFor('development');
 fs.writeFileSync(path.join(root,'build.json'),JSON.stringify({app,profile,connection:'isolated',instance:shell.INSTANCE,distribution:'development',bundleIdentifier:identity.BUNDLE_ID,applicationName:identity.APPLICATION,urlScheme:identity.URL_SCHEME}));
 const binary=path.join(bin,`overseerd-${process.platform}-${process.arch}`);
 fs.writeFileSync(binary,`#!${process.execPath}\nconsole.log(JSON.stringify({request:process.argv.slice(2)}));\n`,{mode:0o700});
 const invoke=(...args)=>cp.spawnSync(process.execPath,[path.resolve(__dirname,'../../scripts/standalone'),...args],{encoding:'utf8'});
 const preview=invoke('preview-data-removal','--root',root,'--data-home','/synthetic-home');
 assert.strictEqual(preview.status,0,preview.stderr);assert.deepStrictEqual(JSON.parse(preview.stdout).request,['data-removal','preview','/synthetic-home']);
 const confirm=invoke('remove-data','--root',root,'--plan','/synthetic-preview.json','--confirm','explicit-digest');
 assert.strictEqual(confirm.status,0,confirm.stderr);assert.deepStrictEqual(JSON.parse(confirm.stdout).request,['data-removal','confirm','/synthetic-preview.json','explicit-digest']);
 assert.strictEqual(invoke('remove-data','--root',root,'--plan','/synthetic-preview.json').status,1,'confirmation is never inferred');
 assert.strictEqual(invoke('preview-data-removal','--root',root).status,1,'data home is never inferred');
 fs.renameSync(binary,binary+'-saved');fs.symlinkSync(binary+'-saved',binary);
 assert.strictEqual(invoke('preview-data-removal','--root',root,'--data-home','/synthetic-home').status,1,'redirected binary is refused');
 console.log('standalone data-removal commands require explicit scope/confirmation and use only the bundled daemon: PASS');
}finally{fs.rmSync(root,{recursive:true,force:true});}
