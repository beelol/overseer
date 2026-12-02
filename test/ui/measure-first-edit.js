// Explicit release measurement, not another ten-profile stage in every fixture suite.
const fs=require('fs'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
const {summarize,validSample,verifyArtifact,cleanExit}=require('./first-edit-stats');
const {latestVsix,repoRoot}=require('./harness');
// Recheck retained attempt outcomes without repeating the UI observations.
if(process.argv[2] === '--verify') {
  const output=path.resolve(process.argv[3]||''),raw=JSON.parse(fs.readFileSync(path.join(output,'result.json'),'utf8'));
  if(raw.attempts.length!==10 || raw.samples.length!==10)throw Error('Incomplete ten-attempt evidence');
  const samples=raw.attempts.map((attempt,i)=>{
    if(attempt.attempt!==i+1)throw Error('Attempt ordering changed');
    const proof=JSON.parse(fs.readFileSync(path.join(output,String(i+1).padStart(2,'0'),'evidence/result.json'),'utf8'));
    const {childOk,artifactVerified,...saved}=raw.samples[i];
    if(JSON.stringify(proof.firstEdit)!==JSON.stringify(saved))throw Error('Sample does not match retained native observation');
    if(saved.vsixSha256!==raw.vsixSha256)throw Error('Sample package identity changed');
    return {...saved,artifactVerified:verifyArtifact(saved,path.join(output,String(i+1).padStart(2,'0'),'evidence')),childOk:cleanExit({status:attempt.exit,signal:attempt.signal,error:attempt.error},proof)};
  });
  const summary=summarize(samples);
  fs.writeFileSync(path.join(output,'qualified.json'),JSON.stringify({...raw,samples,...summary,verification:'Saved per-attempt proof and exit outcomes rechecked; no reruns'},null,2));
  console.log(JSON.stringify(summary));process.exit(summary.passed?0:1);
}
if(process.env.KEEP_OPEN)throw Error('Measurement requires automatic fixture cleanup');
const output=fs.mkdtempSync('/private/tmp/overseer-first-edit-'),vsix=process.env.OVERSEER_FIRST_EDIT_VSIX||latestVsix();
const hash=()=>crypto.createHash('sha256').update(fs.readFileSync(vsix)).digest('hex');
const digest=hash(),samples=[],attempts=[];
const resultFile=path.join(output,'result.json');
console.log('First-edit measurement output',output);
for(let i=1;i<=10;i++) {
  if(hash()!==digest)throw Error('Package changed during measurement');
  const dir=path.join(output,String(i).padStart(2,'0'));fs.mkdirSync(dir);
  const evidence=path.join(repoRoot,'docs/verification/evidence/ui/first-edit-sample');
  fs.rmSync(evidence,{recursive:true,force:true});
  const log=fs.openSync(path.join(dir,'scenario.log'),'w');
  let run;try{run=cp.spawnSync(process.execPath,[path.join(__dirname,'scenario-arrangement.js')],{cwd:repoRoot,env:{...process.env,OVERSEER_FIRST_EDIT_SAMPLE:'1',OVERSEER_FIRST_EDIT_VSIX:vsix},stdio:['ignore',log,log],timeout:60000});}finally{fs.closeSync(log);}
  if(hash()!==digest)throw Error('Package changed during measurement');
  let proof;try{proof=JSON.parse(fs.readFileSync(path.join(evidence,'result.json'),'utf8'));fs.cpSync(evidence,path.join(dir,'evidence'),{recursive:true});}catch{}
  const sample=proof?.firstEdit ? {...proof.firstEdit,artifactVerified:verifyArtifact(proof.firstEdit,path.join(dir,'evidence')),childOk:cleanExit(run,proof)} : undefined;
  if(sample&&sample.vsixSha256!==digest)throw Error('Scenario package identity changed');
  attempts.push({attempt:i,exit:run.status,signal:run.signal,error:run.error?.code||proof?.error||null});samples.push(sample||{});
  const summary=summarize(samples);
  fs.writeFileSync(resultFile,JSON.stringify({vsixSha256:digest,sourceCommit:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),attempts,samples,...summary},null,2));
  console.log('sample',i,'arrangementLagMs',sample?.lagMs??'unavailable','optionalGlyphUpperBoundMs',sample?.glyphBound?.upperBoundMs??'not_measured','exit',run.status);
  if(!validSample(sample))break;
}
const summary=summarize(samples);console.log(JSON.stringify(summary));process.exitCode=summary.passed?0:1;
