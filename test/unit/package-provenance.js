const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process');
const provenance=require('../../extension/scripts/package-provenance'),root=fs.mkdtempSync(path.join(os.tmpdir(),'ovs-package-provenance-'));
const git=(...args)=>cp.execFileSync('git',args,{cwd:root,stdio:'pipe',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1'}});
try{
 git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.test');git('config','commit.gpgsign','false');git('config','core.hooksPath','/dev/null');
 fs.writeFileSync(path.join(root,'source.js'),'source\n');const generated=path.join(root,[...provenance.GENERATED][0]);fs.mkdirSync(path.dirname(generated),{recursive:true});fs.writeFileSync(generated,'{}\n');git('add','.');git('commit','-qm','source');
 const clean=provenance.capture(root);assert.equal(clean.dirty,false);assert.equal(provenance.assertUnchanged(root,clean),clean.head.slice(0,12));
 fs.writeFileSync(generated,'{"generated":"cache/path"}\n');assert.equal(provenance.capture(root).dirty,false);assert.equal(provenance.assertUnchanged(root,clean),clean.head.slice(0,12),'declared build output must not mark source dirty');
 fs.writeFileSync(path.join(root,'source.js'),'dirty source\n');const dirty=provenance.capture(root);assert.equal(dirty.dirty,true);assert.equal(provenance.assertUnchanged(root,dirty),dirty.head.slice(0,12)+'-dirty','genuine dirty source is retained');assert.throws(()=>provenance.assertUnchanged(root,clean),/source inputs changed/);
 fs.writeFileSync(path.join(root,'source.js'),'concurrent source\n');assert.throws(()=>provenance.assertUnchanged(root,dirty),/source inputs changed/);
 git('add','source.js');git('commit','-qm','changed head');assert.throws(()=>provenance.assertUnchanged(root,dirty),/revision changed/);
 const next=provenance.capture(root);fs.writeFileSync(path.join(root,'new-tracked.js'),'new input\n');git('add','new-tracked.js');assert.throws(()=>provenance.assertUnchanged(root,next),/source inputs changed/);
 console.log('Package provenance: clean, generated-only, genuine dirty, concurrent source/head and added-input guards PASS');
}finally{fs.rmSync(root,{recursive:true,force:true});}
