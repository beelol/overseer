// Evidence-only consumer. Never builds, runs tests or launches a native app.
const fs=require('fs'),path=require('path');
const shell=require('./shell'),consumer=require('./full-receipt');
async function main(argv=process.argv.slice(2)){
 const value=flag=>{const at=argv.indexOf(flag);return at>=0?argv[at+1]:undefined;};
 if(!argv.includes('--full')||!value('--shared-gate-receipt')||!value('--shared-source-root')||!value('--vsix')||!value('--root'))throw Error('Evidence validation requires --full, --root, --shared-gate-receipt, --shared-source-root and --vsix. No checks or app were launched.');
 const built=shell.manifest(value('--root')),driverSourceRoot=path.resolve(value('--native-source-root')||path.resolve(__dirname,'..'));
 const mapPath=path.resolve(value('--native-map')||path.join(__dirname,'native-receipt-map.js'));
 const inputs={qualificationPath:path.resolve(value('--shared-gate-receipt')),sharedSourceRoot:path.resolve(value('--shared-source-root')),vsix:path.resolve(value('--vsix')),driverSourceRoot,mapPath,hostProofs:argv.flatMap((arg,index)=>arg==='--host-receipt'?[path.resolve(argv[index+1])]:[])};
 // Maps are source, not PR prose. The chosen map must belong to the explicit native source root.
 if(!mapPath.startsWith(driverSourceRoot+path.sep)||fs.realpathSync(mapPath)!==mapPath)throw Error('Native coverage map must be a regular source path inside its explicit native checkout.');
 const map=consumer.readMap(mapPath);
 const evidence=await consumer.preflight({...inputs,map,built});
 const report={sourceCommit:built.recipeCommit||built.overseerCommit,payloadSourceCommit:evidence.sharedGate.identity.sourceCommit,codeOssCommit:built.base.codeOssCommit,artifactVsixSha256:built.vsixSha256,
  complete:false,eligibleForRelease:false,fullParityVerified:false,gateAdoptionClaimed:false,fixturePhasePassed:true,validationInputs:inputs,sharedAndNativeEvidence:evidence,
  externalEvidenceRequired:['All standalone AC01–14 Verify clauses, including exact performance report','Actual Developer ID/notarization/OS trust on the signed candidate','Physical display/Mac restart and accessibility observations','Any remaining authorized personal-account step'],
  qualificationScope:'Recorded complete canonical shared gate plus explicit current native coverage only; no tests rerun, no owner/platform criterion inferred.'};
 const output=path.resolve(value('--output')||path.join(value('--root'),'qualification'));
 fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'qualification.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
 console.log('Canonical gate and exact native host evidence validated. Full release remains ineligible until every remaining standalone Verify obligation is separately evidenced.');return report;
}
module.exports={main};if(require.main===module)main().catch(error=>{console.error(error.message);process.exitCode=1;});
