'use strict';
const fs=require('fs'),path=require('path');
const defaultMap=require('./native-receipt-map');
const {load}=require('./shared-receipt-reader');
// External coverage is declarative data, never executable code from a proof/PR.
function readMap(file){
 const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>2*1024*1024)throw Error('A bounded regular native coverage map is required.');
 let raw=fs.readFileSync(file,'utf8').trim();
 if(path.extname(file)==='.js'){
  raw=raw.replace(/^(?:\/\/[^\n]*\n)+/,'').trim();
  if(!raw.startsWith('module.exports='))throw Error('Native map must be a literal JSON module, never executable source.');
  raw=raw.slice('module.exports='.length).trim().replace(/;$/,'');
 }
 return JSON.parse(raw);
}
function createConsumer(sharedSourceRoot){
const {api:shared,binding:readerBinding}=load(sharedSourceRoot);
const fail=message=>{throw Error('Standalone full qualification: '+message);};
const equal=(a,b)=>shared.canonical(a)===shared.canonical(b);
function coverageMap(map,gate){
 if(map?.schema!==1||map.review?.status!=='approved'||!Array.isArray(map.review.evidence)||!map.review.evidence.length||map.review.evidence.some(e=>typeof e!=='string'||!e))fail('native assertion map is not reviewed: '+(map?.gaps||[]).join(' '));
 const ids=map.requiredHostIds;if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||!Array.isArray(map.hosts)||!equal([...map.hosts.map(h=>h.id)].sort(),[...ids].sort()))fail('every native host obligation needs an explicit reviewed mapping');
 const required=[...gate.identity.inventory.cases.ui.map(id=>'ui:'+id),...gate.identity.inventory.cases.browser.map(id=>'browser:'+id)].sort();
 const mapped=map.caseMappings;if(!Array.isArray(mapped)||!equal(mapped.map(m=>m.id).sort(),required))fail('UI/browser adapter coverage is missing/extra/duplicated');
 for(const m of mapped){if(m.kind==='shared'){if(!Array.isArray(m.nativeBoundaries)||m.nativeBoundaries.length||typeof m.reason!=='string'||!m.reason)fail('shared case must explicitly have no native boundary');}else if(m.kind==='native'){if(!Array.isArray(m.hostIds)||!m.hostIds.length||m.hostIds.some(id=>!ids.includes(id)))fail('native case lacks a known host obligation');}else fail('unknown adapter mapping treatment');}
 if((map.gaps||[]).length||map.hosts.some(host=>typeof host.remaining==='string'&&host.remaining.trim()))fail('native coverage retains unresolved obligations');
 for(const host of map.hosts)if(!Array.isArray(host.requiredChecks)||!host.requiredChecks.length||new Set(host.requiredChecks).size!==host.requiredChecks.length||!Array.isArray(host.nativePaths)||!Array.isArray(host.vsixMembers)||(!host.nativePaths.length&&!host.vsixMembers.length)||!Array.isArray(host.driverPaths)||!host.driverPaths.length)fail('incomplete explicit native host/source/check contract '+host.id);
 return map;
}
// Verify installed bytes, not build.json's claimed package identity. Native assembly adds
// two declared isolation files; it may not rewrite any original extension member.
function bundledPayload(built,artifact){
 const shell=require('./shell'),target=path.join(built.app,'Contents/Resources/app/extensions/overseer');
 if(fs.lstatSync(target).isSymbolicLink())fail('bundled extension root is a symlink');
 const root=fs.realpathSync(target);
 const expected=new Map(),observed=[],additions=[];
 for(const member of artifact.members){
  if(!member.path.startsWith('extension/')||member.path.endsWith('/'))continue;
  const relative=member.path.slice('extension/'.length);
  if(member.creator===3&&(member.mode&0o170000)!==0o100000)fail('qualified bundled member is not regular');
  if(!relative||relative.split('/').some(p=>!p||p==='.'||p==='..')||relative.includes('\\'))fail('unsafe bundled member');
  if(expected.has(relative))fail('duplicate bundled member');expected.set(relative,member);
 }
 if(!expected.has('package.json'))fail('qualified extension manifest absent');
 const allowed=new Map([['standalone.json',JSON.stringify({mode:built.connection})+'\n']]);
 if(built.connection==='isolated')allowed.set('bin/'+shell.DEV_MARKER,shell.INSTANCE+'\n');
 function visit(dir,prefix=''){
  for(const name of fs.readdirSync(dir).sort()){
   const relative=prefix+name,file=path.join(dir,name),stat=fs.lstatSync(file);
   if(stat.isSymbolicLink())fail('bundled extension symlink is not qualified: '+relative);
   if(stat.isDirectory()){visit(file,relative+'/');continue;}
   if(!stat.isFile())fail('bundled extension is not regular: '+relative);
   const bytes=fs.readFileSync(file),row={path:'extension/'+relative,bytes:bytes.length,sha256:shared.sha(bytes),mode:stat.mode&0o777};
   const original=expected.get(relative);
   if(original){
    if(row.bytes!==original.bytes||row.sha256!==original.sha256)fail('bundled extension bytes differ: '+relative);
    // UNIX ZIP entries define ordinary permission bits; non-UNIX entries define only
    // DOS attributes, so require the normal extracted regular-file executable class.
    const expectedMode=original.creator===3?(original.mode&0o777):0o644;
    if(row.mode!==expectedMode)fail('bundled extension mode differs: '+relative);
    expected.delete(relative);observed.push(row);
   }else if(allowed.has(relative)){
    if(!bytes.equals(Buffer.from(allowed.get(relative)))||(row.mode&0o111))fail('invalid declared native isolation addition: '+relative);
    additions.push({...row,reason:'explicit native isolation metadata; not an original VSIX member'});allowed.delete(relative);
   }else fail('unqualified extra bundled extension file: '+relative);
  }
 }
 visit(root);if(expected.size)fail('missing bundled extension member: '+expected.keys().next().value);
 // Both isolation files must exist, whether original exact members or declared additions.
 for(const relative of ['standalone.json',...(built.connection==='isolated'?['bin/'+shell.DEV_MARKER]:[])]){
  const stat=fs.lstatSync(path.join(root,relative));if(!stat.isFile()||stat.isSymbolicLink()||!fs.readFileSync(path.join(root,relative)).equals(Buffer.from(relative==='standalone.json'?JSON.stringify({mode:built.connection})+'\n':shell.INSTANCE+'\n')))fail('native isolation metadata missing/mismatched');
 }
 return{kind:'observed-bundled-vsix-payload',root,files:observed,sha256:shared.digest(observed),declaredAdditions:additions};
}
function binding(built,artifact,host,sourceRoot){
 const payload=bundledPayload(built,artifact),root=path.join(built.app,'Contents/Resources/app');
 const executable=path.join(built.app,'Contents/MacOS',built.appName),executableStat=fs.lstatSync(executable);
 if(!executableStat.isFile()||executableStat.isSymbolicLink()||shared.sha(fs.readFileSync(executable))!==built.executableSha256)fail('actual native executable differs from its assembly');
 const product=shared.readJson(path.join(root,'product.json'));if(product.commit!==built.base.codeOssCommit)fail('actual upstream commit differs from its accepted pin');
 const members=host.vsixMembers.map(name=>{const entry=artifact.members.find(m=>m.path===name);if(!entry)fail('required VSIX member absent '+name);const observed=payload.files.find(m=>m.path===name);if(!observed)fail('required bundled member absent '+name);return{...entry,observedSha256:observed.sha256,observedMode:observed.mode};}).sort((a,b)=>a.path.localeCompare(b.path));
 return{runtime:{native:host.nativePaths.length?shared.fingerprintFiles(root,host.nativePaths):null,vsixMembers:members,completeBundledPayload:{sha256:payload.sha256,files:payload.files,declaredAdditions:payload.declaredAdditions},upstream:{codeOssCommit:built.base.codeOssCommit,archiveSha256:built.base.sha256,executableSha256:built.executableSha256,productSha256:shared.sha(fs.readFileSync(path.join(root,'product.json')))}},driver:shared.fingerprintFiles(sourceRoot,host.driverPaths)};
}
async function validateHostProof(file,{built,artifact,host,sourceRoot}){
 const root=path.dirname(fs.realpathSync(file)),proof=shared.readJson(file),expected=binding(built,artifact,host,sourceRoot);
 if(!Number.isSafeInteger(proof.startedMs)||!Number.isSafeInteger(proof.finishedMs)||proof.finishedMs<proof.startedMs||proof.captureComplete!==true||proof.attempts!==1)fail('complete single-attempt native timing/capture required');
 if(proof.schema!==1||proof.kind!=='standalone-host-proof'||proof.id!==host.id||!/^[a-f0-9]{40,64}$/.test(proof.sourceCommit||'')||!/^[a-f0-9]{64}$/.test(proof.vsixContainerSha256||''))fail('typed artifact-bound native host proof required');
 if(!equal(proof.runtime,expected.runtime))fail('native dependency input mismatch '+host.id);shared.validateInput(proof.driver);
 if(!equal(proof.driver,expected.driver)&&!(host.acceptedDriverFingerprints||[]).includes(proof.driver.sha256))fail('driver input equivalence was not reviewed '+host.id);
 const terminal=JSON.parse(shared.readRef(root,proof.process));
 if(terminal.status!==0||terminal.signal||terminal.error||terminal.spawn_error)fail('native process did not complete successfully '+host.id);
 const result=JSON.parse(shared.readRef(root,proof.result));
 if((result.source||result.sourceCommit)!==proof.sourceCommit||(result.vsixSha256||result.artifactVsixSha256)!==proof.vsixContainerSha256||result.failure||result.error||result.cancelled===true||result.cleanupFailures?.length||!Array.isArray(result.checks)||result.checks.some(c=>!shared.successfulCheck(c)))fail('native result identity/failure mismatch '+host.id);
 for(const name of host.requiredChecks)if(result.checks.filter(c=>c.name===name&&shared.successfulCheck(c)).length!==1)fail('required observed native check missing/failed '+host.id+': '+name);
 if(!Array.isArray(proof.logs)||!proof.logs.length)fail('native raw logs required');for(const ref of proof.logs)shared.readRef(root,ref);
 shared.validateCleanup(root,proof.cleanup,{startedMs:proof.startedMs},proof.finishedMs);
 return{id:host.id,path:fs.realpathSync(file),sha256:shared.sha(fs.readFileSync(file)),runtime:expected.runtime,driver:proof.driver};
}
function mappingScope(map,gate,sharedSourceRoot,driverSourceRoot,mapPath){
 if(!sharedSourceRoot||!driverSourceRoot)fail('explicit qualified shared source and native driver roots required');
 // Native-only mapping does not consume shared runner work. Recheck every actual
 // shared runtime/test input instead of forcing its unchanged suite to run again.
 for(const kind of ['runtime','test']){
  const expected=gate.identity.inputs[kind];shared.validateInput(expected);
  if(!equal(shared.fingerprintFiles(sharedSourceRoot,expected.files.map(f=>f.path)),expected))fail('qualified shared consumed input changed: '+kind);
 }
 const relative=path.relative(fs.realpathSync(driverSourceRoot),fs.realpathSync(mapPath));
 if(relative.startsWith('..')||path.isAbsolute(relative))fail('native map must belong to this reviewed source');
 const paths=map.review.sourcePaths;
 const required=[relative,...map.hosts.flatMap(h=>h.driverPaths)];
 if(!Array.isArray(paths)||new Set(paths).size!==paths.length||required.some(name=>!paths.includes(name)))fail('native mapping source scope is incomplete');
 return{kind:'reviewed-native-only-mapping',consumer:shared.fingerprintFiles(path.resolve(__dirname,'..'),['standalone/full-receipt.js','standalone/shared-receipt-reader.js']),reader:readerBinding,review:map.review,inputs:shared.fingerprintFiles(driverSourceRoot,paths),sharedSourceRoot:fs.realpathSync(sharedSourceRoot),driverSourceRoot:fs.realpathSync(driverSourceRoot),sharedInputsUnchanged:true};
}
async function qualifiedArtifact(qualificationPath,sharedSourceRoot){
 if(!qualificationPath||!sharedSourceRoot)fail('qualified journal and immutable shared source root required before native work');
 const gate=await shared.validateQualification(qualificationPath);
 for(const kind of ['runtime','test']){
  const expected=gate.identity.inputs[kind];shared.validateInput(expected);
  if(!equal(shared.fingerprintFiles(sharedSourceRoot,expected.files.map(f=>f.path)),expected))fail('qualified shared consumed input changed: '+kind);
 }
 const last=gate.runs.at(-1),file=fs.realpathSync(path.join(path.dirname(last.file),last.run.artifact.file.path));
 if(shared.sha(fs.readFileSync(file))!==last.run.artifact.containerSha256)fail('qualified journal artifact changed');
 return{file,containerSha256:last.run.artifact.containerSha256,payloadSha256:gate.identity.artifactPayloadSha256,members:last.run.artifact.members,sourceCommit:gate.identity.sourceCommit,qualificationPath:fs.realpathSync(qualificationPath),qualificationSha256:shared.sha(fs.readFileSync(qualificationPath))};
}
async function preflight({qualificationPath,vsix,built,hostProofs=[],sharedSourceRoot,driverSourceRoot=path.resolve(__dirname,'..'),map=defaultMap,mapPath=path.join(__dirname,'native-receipt-map.js')}){
 if(!qualificationPath||!vsix||!sharedSourceRoot)fail('--shared-gate-receipt, --shared-source-root and --vsix are required; no suite was launched');
 if(fs.realpathSync(sharedSourceRoot)!==path.dirname(path.dirname(readerBinding.file)))fail('reader/source root mismatch');
 const artifact=await shared.artifact(vsix);if(artifact.containerSha256!==built.vsixSha256)fail('target VSIX differs from the actual standalone build');
 const gate=await shared.validateQualification(qualificationPath,{expected:{artifactPayloadSha256:artifact.payloadSha256}});coverageMap(map,gate);
 const nativeMapping=mappingScope(map,gate,sharedSourceRoot,driverSourceRoot,mapPath);
 const indexed=new Map();for(const file of hostProofs){const p=shared.readJson(file);if(indexed.has(p.id))fail('duplicate native host receipt '+p.id);indexed.set(p.id,file);}
 if(indexed.size!==map.hosts.length||map.hosts.some(host=>!indexed.has(host.id)))fail('complete native host receipts required before work: '+map.hosts.filter(h=>!indexed.has(h.id)).map(h=>h.id).join(', '));
 const hosts=[];for(const host of map.hosts)hosts.push(await validateHostProof(indexed.get(host.id),{built,artifact,host,sourceRoot:driverSourceRoot}));
 return{schema:1,gateAdoptionClaimed:false,reader:readerBinding,sharedGate:{path:fs.realpathSync(qualificationPath),sha256:shared.sha(fs.readFileSync(qualificationPath)),identity:gate.identity},targetArtifact:{file:fs.realpathSync(vsix),containerSha256:artifact.containerSha256,payloadSha256:artifact.payloadSha256,recipeCommit:built.recipeCommit||built.overseerCommit,payloadSourceCommit:gate.identity.sourceCommit},nativeMapping,hosts,completeSharedAndNativeEvidence:true};
}
return{preflight,validateHostProof,binding,coverageMap,mappingScope,qualifiedArtifact,bundledPayload};
}
module.exports={readMap,createConsumer,preflight:options=>createConsumer(options.sharedSourceRoot).preflight(options),qualifiedArtifact:(file,root)=>createConsumer(root).qualifiedArtifact(file,root),bundledPayload:(built,artifact,root)=>createConsumer(root).bundledPayload(built,artifact)};
