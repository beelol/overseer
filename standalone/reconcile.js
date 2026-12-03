// STANDALONE-AC-01 evidence: compare two clean assemblies with each other, with the pinned
// upstream tree and with the exact payload. Evidence only: it never builds, launches or signs.
// Every difference from the pinned upstream app must be a reported change, or the check fails.
'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process'),crypto=require('crypto');
const shell=require('./shell'),{inventory}=require('./release'),{bundledPayload}=require('./full-receipt');
const reader=require('./shared-receipt-reader');
const repo=path.resolve(__dirname,'..');
const APP_ROOT='Contents/Resources/app/';
const PAYLOAD=APP_ROOT+'extensions/overseer/';
const LEGAL=/(^|\/)(LICEN[CS]E|NOTICE|COPYING|ThirdPartyNotices)[^/]*$/i;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const same=(a,b)=>!!a&&!!b&&JSON.stringify({...a,path:''})===JSON.stringify({...b,path:''});

// Why each upstream file may change. Anything else that differs from the pinned tree is unreported.
function upstreamReason(file,executable){
 if(file==='Contents/Info.plist')return'application identity, icon, URL scheme and document type name';
 if(new RegExp(`^Contents/Frameworks/${executable} Helper[^/]*\\.app/Contents/Info\\.plist$`).test(file))return'helper name and identifier follow the renamed executable';
 if(file===APP_ROOT+'product.json')return'product identity; telemetry, update, survey, Marketplace and AI endpoints removed';
 if(file===APP_ROOT+'package.json')return'native-window-coordinator entry point (patchset)';
 if(file===APP_ROOT+'out/vs/workbench/workbench.desktop.main.js')return'file-window-tabs: one anchored edit so only the File window shows tabs (patchset)';
 if(file===APP_ROOT+'bin/codium')return'command-line launcher renamed and pointed at the renamed executable';
 if(file===`Contents/Resources/${executable}.icns`)return'upstream icon replaced by the canonical Overseer icon';
 return null;
}
// The renamed location of an upstream file in the assembled app.
// A non-release build keeps the renamed executable beside its launcher (<app>.bin; shell.js).
function renamed(file,executable,app,launcher=false){
 const helper=new RegExp(`^Contents/Frameworks/${executable} Helper([^/]*)\\.app/(.*)$`).exec(file);
 if(helper){const inner=helper[2]===`Contents/MacOS/${executable} Helper${helper[1]}`?`Contents/MacOS/${app} Helper${helper[1]}`:helper[2];return`Contents/Frameworks/${app} Helper${helper[1]}.app/${inner}`;}
 if(file===`Contents/MacOS/${executable}`)return`Contents/MacOS/${app}${launcher?'.bin':''}`;
 if(file===APP_ROOT+'bin/codium')return APP_ROOT+'bin/overseer';
 return file;
}
// A full walk of the signed bundle, signing metadata included, so two builds can be compared byte for byte.
function signedInventory(app){
 const files=[];const walk=rel=>{for(const name of fs.readdirSync(path.join(app,rel)).sort()){
  const r=rel?rel+'/'+name:name,file=path.join(app,r),stat=fs.lstatSync(file);
  if(stat.isSymbolicLink())files.push({path:r,link:fs.readlinkSync(file)});else if(stat.isDirectory())walk(r);else files.push({path:r,mode:stat.mode&0o777,sha256:shell.sha256(file)});
 }};walk('');return files;
}
function blob(root,commit,file){return cp.execFileSync('git',['-C',root,'cat-file','blob',`${commit}:${file}`],{maxBuffer:64*1024*1024});}
function textDiff(a,b,label){
 const r=cp.spawnSync('git',['diff','--no-index','--no-color','--',a,b],{encoding:'utf8',maxBuffer:64*1024*1024});
 if(r.status!==0&&r.status!==1)throw Error('git diff failed for '+label[0]);
 const lines=r.stdout.split('\n'),hunk=lines.findIndex(line=>line.startsWith('@@'));
 return hunk<0?'':[`--- upstream/${label[0]}`,`+++ assembled/${label[1]}`,...lines.slice(hunk)].join('\n');
}
function keyDiff(before,after){
 const keys=[...new Set([...Object.keys(before),...Object.keys(after)])].sort();
 return{removed:keys.filter(k=>!(k in after)),added:keys.filter(k=>!(k in before)),changed:keys.filter(k=>k in before&&k in after&&JSON.stringify(before[k])!==JSON.stringify(after[k]))};
}

async function reconcile({builds,archive,vsix,recipeSource=repo,output}){
 if(!Array.isArray(builds)||builds.length!==2||!archive||!vsix||!output)throw Error('Supply two build roots, the pinned archive, the exact VSIX and an output folder.');
 archive=path.resolve(archive);vsix=path.resolve(vsix);output=path.resolve(output);recipeSource=path.resolve(recipeSource);
 const manifests=builds.map(root=>shell.manifest(path.resolve(root)));
 const normalizedBytes=builds.map(root=>fs.readFileSync(path.join(path.resolve(root),'normalized-bundle.json')));
 const normalized=normalizedBytes.map(bytes=>JSON.parse(bytes));
 const findings=[];const fail=message=>findings.push(message);
 const archiveSha256=shell.sha256(archive),vsixSha256=shell.sha256(vsix);
 // Identity: both builds come from the same clean recipe, the same pin and the same payload.
 for(const [i,b] of manifests.entries()){
  if(b.sourceDirty!==false)fail(`build ${i} recipe source was dirty`);
  if(b.base.archiveSha256!==archiveSha256||b.base.sha256!==archiveSha256)fail(`build ${i} was not assembled from this archive`);
  if(b.vsixSha256!==vsixSha256)fail(`build ${i} was not assembled from this VSIX`);
  if(b.recipeCommit!==manifests[0].recipeCommit||b.recipeInputSha256!==manifests[0].recipeInputSha256)fail('the two builds have different recipe sources');
  if(b.distribution!==manifests[0].distribution||b.connection!==manifests[0].connection)fail('the two builds have different identities');
 }
 // 1. Two clean builds match: normalized content, actual signed executable and the whole signed bundle.
 const sets=normalized.map(n=>new Map(n.files.map(f=>[f.path,f])));
 const normalizedDiff=[...new Set([...sets[0].keys(),...sets[1].keys()])].filter(p=>JSON.stringify(sets[0].get(p))!==JSON.stringify(sets[1].get(p))).sort();
 if(normalizedDiff.length||JSON.stringify(normalized[0].source)!==JSON.stringify(normalized[1].source))fail('normalized bundles differ: '+normalizedDiff.slice(0,20).join(', '));
 const executables=manifests.map(b=>shell.sha256(path.join(b.app,'Contents/MacOS',b.appName)));
 executables.forEach((x,i)=>{if(x!==manifests[i].executableSha256)fail(`build ${i} executable changed after assembly`);});
 if(executables[0]!==executables[1])fail('signed executables differ');
 const signed=manifests.map(b=>new Map(signedInventory(b.app).map(f=>[f.path,f])));
 const signedDiff=[...new Set([...signed[0].keys(),...signed[1].keys()])].filter(p=>JSON.stringify(signed[0].get(p))!==JSON.stringify(signed[1].get(p))).sort();
 const signingOnly=p=>/(^|\/)_CodeSignature\//.test(p);
 const unsignedDiff=signedDiff.filter(p=>!signingOnly(p));
 if(unsignedDiff.length)fail('signed bundles differ outside signing metadata: '+unsignedDiff.slice(0,20).join(', '));
 // 2. The pinned upstream tree against the assembled tree (normalized, before ad-hoc signing).
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'standalone-reconcile-'));
 try{
  // Extract exactly as the builder does: the archive's own permission bits, not the caller's umask.
  const mask=process.umask(0);try{cp.execFileSync('ditto',['-x','-k',archive,temp]);}finally{process.umask(mask);}
  const upstreamApp=fs.readdirSync(temp).map(n=>path.join(temp,n)).find(p=>p.endsWith('.app'));
  if(!upstreamApp)throw Error('The archive contains no .app bundle.');
  const upstreamInfo=JSON.parse(cp.execFileSync('plutil',['-convert','json','-o','-',path.join(upstreamApp,'Contents/Info.plist')],{encoding:'utf8'}));
  const upstreamProduct=JSON.parse(fs.readFileSync(path.join(upstreamApp,APP_ROOT,'product.json'),'utf8'));
  const executable=upstreamInfo.CFBundleExecutable,app=manifests[0].appName;
  const upstream=inventory(upstreamApp);
  const after=sets[0],claimed=new Set();
  const upstreamChanges=[],legal=[];
  let unchanged=0,renamedEqual=0;
  for(const file of upstream){
   const target=renamed(file.path,executable,app,after.has(`Contents/MacOS/${app}.bin`)),built=after.get(target);claimed.add(target);
   const equal=same(file,built);
   if(LEGAL.test(file.path))legal.push({path:file.path,unchanged:equal&&target===file.path});
   if(equal&&target===file.path){unchanged++;continue;}
   if(equal){renamedEqual++;upstreamChanges.push({path:file.path,change:'renamed',to:target,reason:'Electron derives helper and executable names from the application name'});continue;}
   const reason=upstreamReason(file.path,executable);
   const change=built?(target===file.path?'modified':'renamed and modified'):'removed';
   if(!reason)fail(`unreported upstream change: ${change} ${file.path}`);
   upstreamChanges.push({path:file.path,change,...(target!==file.path&&built?{to:target}:{}),reason:reason||'UNREPORTED',before:file.sha256||file.link,after:built?(built.sha256||built.link):null});
  }
  for(const row of legal)if(!row.unchanged)fail('upstream legal notice changed: '+row.path);
  // The builder's own report must name every upstream file it changed.
  const builderChanged=new Set(manifests[0].changedUpstreamFiles||[]);
  const changedPaths=new Set(upstreamChanges.map(c=>c.path));
  for(const p of changedPaths)if(!builderChanged.has(p))fail('builder report omits changed upstream file '+p);
  for(const p of builderChanged)if(!changedPaths.has(p))fail('builder report names an unchanged upstream file '+p);
  // 3. The exact payload: VSIX members against the installed extension, with the canonical digests.
  const shared=reader.load(repo).api;
  const artifact=await shared.artifact(vsix);
  const payloads=manifests.map((b,i)=>{try{return bundledPayload(b,artifact,repo);}catch(error){fail(`build ${i} payload: ${error.message}`);return{sha256:null,files:[],declaredAdditions:[]};}});
  if(payloads[0].sha256!==payloads[1].sha256)fail('installed payloads differ between builds');
  // 4. Every other added file: the builder must declare it, and its bytes must equal the recipe commit's source.
  const declared=new Map((manifests[0].downstreamFiles||[]).map(f=>[f.path,f]));
  const patchsetFiles=new Map(manifests[0].downstreamPatchsets.flatMap(p=>p.files.map(f=>[APP_ROOT+f,p.name])));
  const added=[],untraced=[];
  for(const [p,file] of after){
   if(claimed.has(p)||p.startsWith(PAYLOAD))continue;
   const entry=declared.get(p),row={path:p,patchset:patchsetFiles.get(p)||null,sha256:file.sha256||null};
   if(!entry){fail('added file not reported by the builder: '+p);added.push({...row,source:'UNREPORTED'});continue;}
   if(entry.source){
    let bytes;try{bytes=blob(recipeSource,manifests[0].recipeCommit,entry.source);}catch{fail(`declared source ${entry.source} is absent at ${manifests[0].recipeCommit}`);}
    if(bytes&&sha(bytes)!==file.sha256){fail(`${p} does not equal ${entry.source} at the recipe commit`);untraced.push(p);}
    added.push({...row,source:entry.source,sourceMatches:!!bytes&&sha(bytes)===file.sha256});
   }else added.push({...row,generated:entry.generated});
  }
  // Every assembled file is accounted for exactly once: upstream (same or renamed), payload or added.
  const payloadCount=[...after.keys()].filter(p=>p.startsWith(PAYLOAD)).length;
  const present=upstream.length-upstreamChanges.filter(c=>c.change==='removed').length;
  const accounting={upstreamFiles:upstream.length,removed:upstream.length-present,upstreamPresent:present,payloadFiles:payloadCount,addedFiles:added.length,assembledFiles:after.size,balanced:present+payloadCount+added.length===after.size};
  if(!accounting.balanced)fail('assembled files are not fully accounted for');
  for(const p of declared.keys())if(!after.has(p))fail('builder declared a file that is not in the app: '+p);
  for(const p of patchsetFiles.keys())if(!after.has(p))fail('patchset file missing from the app: '+p);
  // Bundled components carry their own license; upstream notices stay byte-identical.
  const licenses=['extensions/overseer','extensions/overseer-native-startup'].map(dir=>({component:dir,license:[...after.keys()].filter(p=>p.startsWith(APP_ROOT+dir+'/')&&/^LICEN[CS]E/i.test(path.basename(p))&&path.dirname(p)===APP_ROOT+dir).map(p=>p.slice(APP_ROOT.length))}));
  for(const l of licenses)if(!l.license.length)fail('bundled component has no license: '+l.component);
  // Readable diffs of every modified upstream text file (the renamed binaries are byte-equal).
  const builtApp=manifests[0].app,diffs=[];
  for(const c of upstreamChanges.filter(c=>c.change.includes('modified'))){
   const target=c.to||c.path,a=path.join(upstreamApp,c.path),b=path.join(builtApp,target);
   if(shell.sha256(b)!==after.get(target).sha256)fail('assembled file changed after normalization: '+target);
   if(/\.plist$/.test(c.path)){
    const xa=path.join(temp,'a.plist'),xb=path.join(temp,'b.plist');
    cp.execFileSync('plutil',['-convert','xml1','-o',xa,a]);cp.execFileSync('plutil',['-convert','xml1','-o',xb,b]);
    diffs.push(textDiff(xa,xb,[c.path,target]));
   }else diffs.push(textDiff(a,b,[c.path,target]));
  }
  // The daemon carries a 12-character build stamp: reported to relate payload and recipe, never as source proof.
  const daemon=fs.readdirSync(path.join(builtApp,PAYLOAD,'bin')).find(n=>n.startsWith('overseerd-'));
  const daemonStamp=daemon&&fs.readFileSync(path.join(builtApp,PAYLOAD,'bin',daemon)).includes(Buffer.from(manifests[0].recipeCommit.slice(0,12)));
  const builtProduct=JSON.parse(fs.readFileSync(path.join(builtApp,APP_ROOT,'product.json'),'utf8'));
  const upstreamPackage=JSON.parse(fs.readFileSync(path.join(upstreamApp,APP_ROOT,'package.json'),'utf8'));
  const builtPackage=JSON.parse(fs.readFileSync(path.join(builtApp,APP_ROOT,'package.json'),'utf8'));
  const report={
   schema:1,criterion:'STANDALONE-AC-01',
   recipe:{commit:manifests[0].recipeCommit,clean:manifests.every(b=>b.sourceDirty===false),inputSha256:manifests[0].recipeInputSha256},
   upstream:{release:manifests[0].base.release,codeOssCommit:manifests[0].base.codeOssCommit,productCommit:upstreamProduct.commit,archiveSha256,platform:manifests[0].base.platform},
   payload:{vsix:path.basename(vsix),containerSha256:artifact.containerSha256,members:artifact.members.length,
    payloadSha256:artifact.payloadSha256,payloadDigest:'scripts/release-receipt.js artifact(): the digest a release-gate run records as artifactPayloadSha256',
    installedPayloadSha256:payloads[0].sha256,daemonStampMatchesRecipeCommit:!!daemonStamp,installedFiles:payloads[0].files.length,declaredAdditions:payloads[0].declaredAdditions.map(a=>a.path)},
   builds:manifests.map((b,i)=>({root:path.dirname(b.app),normalizedSha256:sha(normalizedBytes[i]),executableSha256:executables[i],normalizedFiles:normalized[i].files.length})),
   reproducible:{normalizedEqual:!normalizedDiff.length,normalizedDifferences:normalizedDiff,executablesEqual:executables[0]===executables[1],
    signedBundleDifferences:signedDiff,signedDifferencesOutsideSigningMetadata:unsignedDiff},
   upstreamTree:{files:upstream.length,unchanged,renamedEqual,changes:upstreamChanges,legalNotices:{count:legal.length,unchanged:legal.filter(l=>l.unchanged).length}},
   productJson:keyDiff(upstreamProduct,builtProduct),packageJson:keyDiff(upstreamPackage,builtPackage),
   accounting,
   downstream:{patchsets:manifests[0].downstreamPatchsets,added,untraced,bundledLicenses:licenses},
   findings,complete:findings.length===0,
   notCovered:['Developer ID signing and notarization (owner-gated; signatures are the documented excluded metadata)','release-gate qualification of this payload digest (needs a qualified run envelope; scripts/standalone qualify checks artifactPayloadSha256)'],
  };
  fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,'reconcile.json'),JSON.stringify(report,null,2)+'\n');
  fs.writeFileSync(path.join(output,'upstream-changes.diff'),diffs.join(''));
  return report;
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
module.exports={reconcile,renamed,upstreamReason};
