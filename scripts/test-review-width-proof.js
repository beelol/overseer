'use strict';
// Consume renderer evidence, not a successful process/marker alone.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),receipt=require('./release-receipt');
const {requireSame}=require('./test-inventory');
const map=require('../test/browser/review-width-map.json');
const {evaluateAudits}=require('../test/ui/review-width-contract');
const STAGE='Browser review width (B02)',ID='Review width B02 (6 predicates)';
const ASSETS=require('../test/browser/review-width').ASSETS;
const relative='browser-review-width/review-width-result.json',binding='browser-review-width/stage-proof.json';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function replacement(names,options,only=[]){return options.jobs>1&&!options.serial&&!only.length&&['review-width',...map.nativeCompanions].every(n=>names.includes(n));}
function validateLegacySource(root){
 for(const [name,expected] of [['test/ui/scenario-review-width.js',map.nativeSourceSha256],['test/ui/review-width-contract.js',map.sharedOracleSha256]]) {
  const file=path.join(root,name),stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||sha(fs.readFileSync(file))!==expected)throw Error('B02 original oracle changed: update the assertion migration map before replacing its native window');
 }
 return true;
}
function assetHashes(artifact){
 if(!artifact?.containerSha256||!Array.isArray(artifact.members))throw Error('B02 actual VSIX member manifest unavailable');
 return Object.fromEntries(ASSETS.map(name=>{const rows=artifact.members.filter(m=>m.path==='extension/'+name);if(rows.length!==1)throw Error('B02 actual VSIX member missing/duplicated: '+name);return[name,rows[0].sha256];}));
}
function validateObserved(observed,assets){
 const expected=map.records.map(r=>r.id);
 const geometry=row=>JSON.stringify([row.theme,row.window,row.width,row.height]);
 requireSame((observed?.audits||[]).map(geometry),map.geometry.map(r=>geometry({theme:r.theme,window:r.window,width:r.pane,height:r.height})),'B02 six exact native pane sizes');
 const computed=evaluateAudits(observed.audits);
 if(computed.length!==6||computed.some(r=>r.ok!==true))throw Error('B02 original geometry predicates failed');

 if(observed?.contexts!==2||observed.cleanup?.contextsClosed!==true||!Array.isArray(observed.errors)||observed.errors.length)throw Error('B02 browser contexts/errors incomplete');
 requireSame(observed.results?.map(r=>r.id)||[],expected,'B02 actual six predicates');
 requireSame(observed.negatives?.map(r=>r.id)||[],expected,'B02 actual six negative oracles');
 if(observed.results.some(r=>r.ok!==true)||observed.negatives.some(r=>r.detected!==true))throw Error('B02 failed predicate or negative oracle');
 requireSame(Object.keys(observed.assets||{}),ASSETS,'B02 actual asset inventory');
 for(const name of ASSETS)if(observed.assets[name]!==assets[name])throw Error('B02 consumed asset differs from actual VSIX: '+name);
 return observed;
}
function bind({runDir,runId,sourceCommit,artifact,startedMs,finishedMs}){
 if(!runId||!sourceCommit||!Number.isFinite(startedMs)||!Number.isFinite(finishedMs))throw Error('B02 fresh source/run/time identity missing');
 const file=path.join(runDir,relative),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.mtimeMs<startedMs||stat.mtimeMs>finishedMs+1)throw Error('B02 renderer receipt is not a fresh regular file');
 const bytes=fs.readFileSync(file),observed=validateObserved(JSON.parse(bytes),assetHashes(artifact));
 const proof={schema:1,runId,sourceCommit,artifactSha256:artifact.containerSha256,startedMs,finishedMs,receipt:{path:relative,sha256:sha(bytes),bytes:bytes.length}};
 fs.writeFileSync(path.join(runDir,binding),JSON.stringify(proof,null,2)+'\n',{flag:'wx',mode:0o600});
 return observed;
}
function consume({runDir,runId,sourceCommit,artifact,stageStartedMs,stageFinishedMs}){
 const file=path.join(runDir,binding),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('B02 binding is not a regular file');
 const proof=JSON.parse(fs.readFileSync(file,'utf8'));
 if(proof.schema!==1||proof.runId!==runId||proof.sourceCommit!==sourceCommit||proof.artifactSha256!==artifact?.containerSha256||proof.receipt?.path!==relative)throw Error('B02 source/run/VSIX binding mismatch');
 if(!Number.isFinite(stageStartedMs)||!Number.isFinite(stageFinishedMs))throw Error('B02 stage time boundary unavailable');
 if(!Number.isFinite(proof.startedMs)||!Number.isFinite(proof.finishedMs)||proof.finishedMs<proof.startedMs||proof.startedMs<stageStartedMs||proof.finishedMs>stageFinishedMs)throw Error('B02 binding is not inside this stage');
 return validateObserved(JSON.parse(receipt.readRef(runDir,proof.receipt)),assetHashes(artifact));
}
module.exports={STAGE,ID,ASSETS,relative,binding,MARKER:map.requiredMarker,replacement,validateLegacySource,assetHashes,validateObserved,bind,consume};
