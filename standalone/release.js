const fs=require('fs'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
const updater=require('./update.cjs');
const shell=require('./shell');
const run=(command,args)=>cp.execFileSync(command,args,{stdio:'inherit'});
// Exactly four named downstream patchsets (owner approved the third, overseer-first-surface, and the
// fourth, file-window-tabs, for tabs in the File window only).
const PATCHSETS=new Set(['first-paint-bootstrap','native-window-coordinator','overseer-first-surface','file-window-tabs']);
// The one upstream workbench file a patchset may edit, and only that patchset (file-window-tabs: one
// anchored edit, see native/file-window-tabs.cjs). Every other workbench file stays refused.
const WORKBENCH_EDITS={'file-window-tabs':['out/vs/workbench/workbench.desktop.main.js']};
function enforcePatchBudget(report){
  const patches=report.downstreamPatchsets||[];
  if(patches.length>PATCHSETS.size||new Set(patches.map(p=>p.name)).size!==patches.length||patches.some(p=>!PATCHSETS.has(p.name)))throw Error('The standalone four-patchset budget was exceeded. An owner architecture decision is required.');
  for(const patch of patches)for(const file of patch.files||[]){
    if(file==='package.json'||file.startsWith('overseer-native/')||/^extensions\/overseer-native-startup\/(package\.json|index\.cjs|LICENSE|icon\.png)$/.test(file))continue;
    if((WORKBENCH_EDITS[patch.name]||[]).includes(file))continue;
    throw Error(`Unreported workbench source change: ${file}`);
  }
  return true;
}
function inventory(app){
  const files=[];
  const walk=relative=>{const folder=path.join(app,relative);for(const name of fs.readdirSync(folder).sort()){
    const rel=path.join(relative,name);if(name==='_CodeSignature'||name==='.DS_Store')continue;
    const file=path.join(app,rel),stat=fs.lstatSync(file);
    if(stat.isSymbolicLink())files.push({path:rel,link:fs.readlinkSync(file)});
    else if(stat.isDirectory())walk(rel);
    else files.push({path:rel,mode:stat.mode&0o777,sha256:shell.sha256(file)});
  }};walk('');return files;
}
async function signCandidate({root,identity,notaryProfile,output,qualification}){
  const built=shell.manifest(root);
  if(built.sourceDirty!==false||!Array.isArray(built.recipeInputs)||!/^[a-f0-9]{64}$/.test(built.recipeInputSha256||''))throw Error('Release requires an assembly with captured clean source provenance.');
  if(built.distribution!=='release'||built.connection!=='shared')throw Error('Only an explicit release/shared build can become a signed candidate.');
  if(!identity||!notaryProfile||!output)throw Error('Select a signing identity, notarization Keychain profile and output directory.');
  const proof=qualification?JSON.parse(fs.readFileSync(qualification,'utf8')):{};
  if(proof.sourceCommit&&proof.sourceCommit!==built.overseerCommit)throw Error('Candidate qualification belongs to different source.');
  enforcePatchBudget(built);fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(built.app,'Contents/Resources/app/overseer-native/compatibility.html'),require('./compatibility').page(built.bundledExtensions,proof,built));
  const entitlements=path.join(__dirname,'entitlements.plist');
  run('/usr/bin/codesign',['--force','--deep','--options','runtime','--entitlements',entitlements,'--timestamp','--sign',identity,built.app]);
  run('/usr/bin/codesign',['--verify','--deep','--strict',built.app]);
  const archive=path.join(output,`Overseer-${built.version}-${built.base.platform}.zip`);
  run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',built.app,archive]);
  run('/usr/bin/xcrun',['notarytool','submit',archive,'--keychain-profile',notaryProfile,'--wait']);
  run('/usr/bin/xcrun',['stapler','staple',built.app]);
  run('/usr/sbin/spctl',['--assess','--type','execute','--verbose=2',built.app]);
  fs.rmSync(archive);run('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',built.app,archive]);
  // Signing changes the Mach-O signature bytes. Preserve the actual signed executable
  // identity for subsequent artifact-bound host evidence; never reuse the ad-hoc digest.
  built.executableSha256=shell.sha256(path.join(built.app,'Contents/MacOS',built.appName));
  const manifestFile=path.join(root,'build.json'),manifestTemp=manifestFile+'.signed.tmp';
  fs.writeFileSync(manifestTemp,JSON.stringify(built,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(manifestTemp,manifestFile);
  const candidate={archive:path.resolve(archive),sha256:await updater.digest(archive),executableSha256:built.executableSha256,sourceCommit:built.overseerCommit,codeOssCommit:built.base.codeOssCommit,vsixSha256:built.vsixSha256,notarized:true};
  fs.writeFileSync(path.join(root,'candidate.json'),JSON.stringify(candidate,null,2)+'\n');return candidate;
}
async function publish({root,privateKey,artifactUrl,output,qualification}){
  const built=shell.manifest(root);
  if(built.sourceDirty!==false||!Array.isArray(built.recipeInputs)||!/^[a-f0-9]{64}$/.test(built.recipeInputSha256||''))throw Error('Release requires an assembly with captured clean source provenance.');
  if(built.distribution!=='release'||built.connection!=='shared')throw Error('Only an explicit release/shared build can produce a release feed.');
  const proof=qualification&&JSON.parse(fs.readFileSync(qualification,'utf8'));
  if(!proof||proof.complete!==true||proof.eligibleForRelease===false||proof.fullParityVerified===false||proof.sourceCommit!==built.overseerCommit||proof.codeOssCommit!==built.base.codeOssCommit||proof.artifactVsixSha256!==built.vsixSha256)throw Error('Release requires complete exact-source/artifact qualification, including owner-only evidence.');
  for(let i=1;i<=14;i++){const record=proof.criteria?.[`STANDALONE-AC-${String(i).padStart(2,'0')}`];if(record?.verified!==true||!record.evidence?.length)throw Error(`Standalone criterion ${i} is not fully evidenced. No feed was signed.`);}
  if(!proof.validationInputs)throw Error('Release requires the canonical shared-gate and native-host evidence inputs, not completion flags alone.');
  await require('./full-receipt').preflight({...proof.validationInputs,map:require('./full-receipt').readMap(proof.validationInputs.mapPath),built});
  if(!privateKey||!output)throw Error('An explicit manifest signing key and output directory are required.');
  const candidate=JSON.parse(fs.readFileSync(path.join(root,'candidate.json'),'utf8'));
  if(candidate.sourceCommit!==built.overseerCommit||candidate.vsixSha256!==built.vsixSha256||await updater.digest(candidate.archive)!==candidate.sha256||proof.candidateSha256!==candidate.sha256)throw Error('The qualified signed candidate changed. Release was refused.');
  const release={version:built.version,codeOssCommit:built.base.codeOssCommit,overseerCommit:built.overseerCommit,
    sha256:candidate.sha256,artifactUrl,bundleIdentifier:built.bundleIdentifier,platform:built.base.platform,dataMin:built.dataMin,dataMax:built.dataMax};
  updater.validateApp(built.app,release);
  const key=crypto.createPrivateKey(fs.readFileSync(privateKey));if(key.asymmetricKeyType!=='ed25519')throw Error('The manifest signing key must use Ed25519.');
  const envelope={schema:1,release,signature:crypto.sign(null,Buffer.from(updater.canonical(release)),key).toString('base64')};
  updater.verify(envelope,fs.readFileSync(path.join(built.app,'Contents/Resources/app/overseer-native/update-key.pem')));
  fs.mkdirSync(output,{recursive:true});
  const archive=path.join(output,path.basename(candidate.archive));if(path.resolve(archive)!==path.resolve(candidate.archive))fs.copyFileSync(candidate.archive,archive);
  fs.writeFileSync(path.join(output,'latest.json'),JSON.stringify(envelope,null,2)+'\n');
  fs.writeFileSync(path.join(output,'release-report.json'),JSON.stringify({...built,artifact:path.basename(archive),artifactSha256:release.sha256,notarized:true},null,2)+'\n');
  return {artifact:archive,manifest:path.join(output,'latest.json'),sha256:release.sha256};
}
module.exports={enforcePatchBudget,inventory,signCandidate,publish};
