const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {artifactInput}=require('./artifact-input');
const {load}=require('../../standalone/shared-receipt-reader');
const {INSTANCE}=require('../../standalone/shell');
const sharedRoot=process.env.OVERSEER_SHARED_SOURCE_ROOT;
const {api}=load(sharedRoot);
const yazl=require(path.join(sharedRoot,'extension/tooling/vsce/node_modules/yazl'));
async function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'standalone-artifact-input-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const app=path.join(root,'Fixture.app'),runtime=path.join(app,'Contents/Resources/app');
  const bundled=path.join(runtime,'extensions/overseer');fs.mkdirSync(path.join(bundled,'bin'),{recursive:true});
  fs.mkdirSync(path.join(app,'Contents/MacOS'),{recursive:true});
  fs.writeFileSync(path.join(app,'Contents/MacOS/Fixture'),'fixture executable');
  fs.writeFileSync(path.join(runtime,'package.json'),'{}');
  fs.writeFileSync(path.join(runtime,'product.json'),JSON.stringify({commit:'b'.repeat(40)}));
  fs.writeFileSync(path.join(bundled,'package.json'),'{}');
  fs.writeFileSync(path.join(bundled,'standalone.json'),'{"mode":"isolated"}\n');
  fs.writeFileSync(path.join(bundled,'bin/overseer-dev-instance'),INSTANCE+'\n');
  const vsix=path.join(root,'fixture.vsix'),zip=new yazl.ZipFile();
  zip.addBuffer(Buffer.from('{}'),'extension/package.json',{mode:0o100644});
  await new Promise((resolve,reject)=>{const out=fs.createWriteStream(vsix,{flags:'wx'});out.on('close',resolve);out.on('error',reject);zip.outputStream.on('error',reject);zip.outputStream.pipe(out);zip.end();});
  const built={app,appName:'Fixture',connection:'isolated',distribution:'development',overseerCommit:'a'.repeat(40),recipeCommit:'a'.repeat(40),executableSha256:api.sha('fixture executable'),vsixSha256:api.sha(fs.readFileSync(vsix)),base:{codeOssCommit:'b'.repeat(40),sha256:'c'.repeat(64)}};
  return{root,built,bundled,env:{OVERSEER_SHARED_SOURCE_ROOT:sharedRoot,OVERSEER_TEST_UI_VSIX:vsix,OVERSEER_NATIVE_DEVELOPMENT_CHECK:'1'}};
}
test('explicit isolated development input binds actual bytes without claiming release qualification',async t=>{
  const f=await fixture(t),value=await artifactInput(f.built,f.env);
  assert.equal(value.artifact.releaseQualified,false);assert.equal(value.artifact.kind,'isolated-development-artifact');
  assert.equal(value.observedPayload.files.length,1);assert.equal(value.artifact.binding.runtime.upstream.executableSha256,f.built.executableSha256);
});
test('default still requires full qualification; shared/release and mixed modes are refused',async t=>{
  const f=await fixture(t);
  const plain={...f.env};delete plain.OVERSEER_NATIVE_DEVELOPMENT_CHECK;
  await assert.rejects(()=>artifactInput(f.built,plain),/qualified journal/);
  for(const change of [{connection:'shared'},{distribution:'release'}])await assert.rejects(()=>artifactInput({...f.built,...change},f.env),/isolated development/);
  await assert.rejects(()=>artifactInput(f.built,{...f.env,OVERSEER_SHARED_GATE_RECEIPT:'/not/consumed'}),/mix development/);
  await assert.rejects(()=>artifactInput(f.built,{...f.env,OVERSEER_NATIVE_DEVELOPMENT_CHECK:'true'}),/explicitly/);
});
test('changed VSIX, installed payload, executable and upstream identity fail closed',async t=>{
  const f=await fixture(t),bin=path.join(f.built.app,'Contents/MacOS/Fixture');
  fs.writeFileSync(bin,'changed');await assert.rejects(()=>artifactInput(f.built,f.env),/executable differs/);fs.writeFileSync(bin,'fixture executable');
  fs.writeFileSync(path.join(f.bundled,'package.json'),'tampered');await assert.rejects(()=>artifactInput(f.built,f.env),/bytes differ/);fs.writeFileSync(path.join(f.bundled,'package.json'),'{}');
  fs.writeFileSync(path.join(f.built.app,'Contents/Resources/app/product.json'),'{"commit":"changed"}');await assert.rejects(()=>artifactInput(f.built,f.env),/upstream commit differs/);
  fs.appendFileSync(f.env.OVERSEER_TEST_UI_VSIX,'changed');await assert.rejects(()=>artifactInput(f.built,f.env));
});
