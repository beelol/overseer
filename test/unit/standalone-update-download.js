// Real signed envelopes, streams and files. Fetch responses are an explicit transport fixture.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const update=require('../../standalone/update.cjs');
(async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'standalone-update-download-')),original=global.fetch;
 const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519'),payload=Buffer.from('signed fixture artifact');
 const release={sha256:crypto.createHash('sha256').update(payload).digest('hex'),overseerCommit:'a'.repeat(40),codeOssCommit:'b'.repeat(40),version:'0.2.0',artifactUrl:'https://fixture.invalid/artifact.zip',dataMin:27,dataMax:27};
 const envelope={schema:1,release,signature:crypto.sign(null,Buffer.from(update.canonical(release)),privateKey).toString('base64')};
 try{
  const collision=path.join(root,'collision.zip');fs.writeFileSync(collision+'.partial','separate attempt');let requests=0;
  global.fetch=async()=>{requests++;return new Response(payload);};await assert.rejects(()=>update.download(envelope,publicKey,collision,{}),/EEXIST/);assert.strictEqual(requests,0);assert.strictEqual(fs.readFileSync(collision+'.partial','utf8'),'separate attempt');assert(!fs.existsSync(collision));
  for(const mode of ['interrupted','http-error','bad-checksum']){
   const target=path.join(root,mode+'.zip');fs.writeFileSync(target,'existing verified artifact');
   global.fetch=async()=>mode==='http-error'?new Response('unavailable',{status:503}):mode==='bad-checksum'?new Response('corrupt bytes'):new Response(new ReadableStream({start(c){c.enqueue(payload.subarray(0,4));c.error(Error('fixture connection interrupted'));}}));
   await assert.rejects(()=>update.download(envelope,publicKey,target,{}),mode==='interrupted'?/interrupted/:mode==='http-error'?/503/:/checksum/);
   assert(!fs.existsSync(target+'.partial'),mode+' left an owned partial');assert.strictEqual(fs.readFileSync(target,'utf8'),'existing verified artifact');
  }
  const good=path.join(root,'good.zip');global.fetch=async()=>new Response(payload);assert.deepStrictEqual(await update.download(envelope,publicKey,good,{}),release);assert.deepStrictEqual(fs.readFileSync(good),payload);assert(!fs.existsSync(good+'.partial'));assert.strictEqual(fs.statSync(good).mode&0o777,0o600);
  console.log('standalone signed download preserves foreign partial/existing artifacts and cleans interrupted/HTTP/checksum failures: all passed');
 }finally{global.fetch=original;fs.rmSync(root,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
