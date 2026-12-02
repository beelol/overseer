'use strict';
// Consume renderer evidence, not a successful process/marker alone.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),receipt=require('./release-receipt');
const {requireSame}=require('./test-inventory');
const map=require('../test/browser/agent-notices-map.json');
const STAGE='Browser Agent notices (B01)',ID='Agent notices B01 (7 predicates)',SMOKE='B01 native Grid embeds the real Agent and hides the controlled comparison notice in Audit';
const ASSETS=['branch-diff/review/panel.js','branch-diff/dist/review.js','src/webview-html.js','src/command-center.js','src/agent-surface-panel.js','media/agent-grid.js','media/agent-grid-state.js','media/dashboard.js'];
const relative='browser-agent-notices/agent-notices-result.json',binding='browser-agent-notices/stage-proof.json';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function replacement(names,options,only=[]){return options.jobs>1&&!options.serial&&!only.length&&names.includes('agent-notices')&&names.includes('agent-grid');}
function validateLegacySource(root){
 const file=path.join(root,'test/ui/scenario-agent-notices.js'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||sha(fs.readFileSync(file))!==map.oldNativeSha256)throw Error('B01 legacy scenario changed: update the assertion migration map before replacing its native window');
 return true;
}
function assetHashes(artifact){
 if(!artifact?.containerSha256||!Array.isArray(artifact.members))throw Error('B01 actual VSIX member manifest unavailable');
 return Object.fromEntries(ASSETS.map(name=>{const rows=artifact.members.filter(m=>m.path==='extension/'+name);if(rows.length!==1)throw Error('B01 actual VSIX member missing/duplicated: '+name);return[name,rows[0].sha256];}));
}
function validateObserved(observed,assets){
 const expected=map.records.map(r=>r.id);
 if(observed?.contexts!==2||observed.cleanup?.contextsClosed!==true||!Array.isArray(observed.errors)||observed.errors.length)throw Error('B01 browser contexts/errors incomplete');
 requireSame(observed.results?.map(r=>r.id)||[],expected,'B01 actual seven predicates');
 requireSame(observed.negatives?.map(r=>r.id)||[],expected,'B01 actual seven negative oracles');
 if(observed.results.some(r=>r.ok!==true)||observed.negatives.some(r=>r.detected!==true))throw Error('B01 failed predicate or negative oracle');
 requireSame(Object.keys(observed.assets||{}),ASSETS,'B01 actual asset inventory');
 for(const name of ASSETS)if(observed.assets[name]!==assets[name])throw Error('B01 consumed asset differs from actual VSIX: '+name);
 return observed;
}
function bind({runDir,runId,sourceCommit,artifact,startedMs,finishedMs}){
 if(!runId||!sourceCommit||!Number.isFinite(startedMs)||!Number.isFinite(finishedMs))throw Error('B01 fresh source/run/time identity missing');
 const file=path.join(runDir,relative),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.mtimeMs<startedMs||stat.mtimeMs>finishedMs+1)throw Error('B01 renderer receipt is not a fresh regular file');
 const bytes=fs.readFileSync(file),observed=validateObserved(JSON.parse(bytes),assetHashes(artifact));
 const proof={schema:1,runId,sourceCommit,artifactSha256:artifact.containerSha256,startedMs,finishedMs,receipt:{path:relative,sha256:sha(bytes),bytes:bytes.length}};
 fs.writeFileSync(path.join(runDir,binding),JSON.stringify(proof,null,2)+'\n',{flag:'wx',mode:0o600});
 return observed;
}
function consume({runDir,runId,sourceCommit,artifact,stageStartedMs,stageFinishedMs}){
 const file=path.join(runDir,binding),stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('B01 binding is not a regular file');
 const proof=JSON.parse(fs.readFileSync(file,'utf8'));
 if(proof.schema!==1||proof.runId!==runId||proof.sourceCommit!==sourceCommit||proof.artifactSha256!==artifact?.containerSha256||proof.receipt?.path!==relative)throw Error('B01 source/run/VSIX binding mismatch');
 if(!Number.isFinite(stageStartedMs)||!Number.isFinite(stageFinishedMs))throw Error('B01 stage time boundary unavailable');
 if(!Number.isFinite(proof.startedMs)||!Number.isFinite(proof.finishedMs)||proof.finishedMs<proof.startedMs||proof.startedMs<stageStartedMs||proof.finishedMs>stageFinishedMs)throw Error('B01 binding is not inside this stage');
 return validateObserved(JSON.parse(receipt.readRef(runDir,proof.receipt)),assetHashes(artifact));
}
module.exports={STAGE,ID,SMOKE,ASSETS,relative,binding,MARKER:map.requiredMarker,replacement,validateLegacySource,assetHashes,validateObserved,bind,consume};
