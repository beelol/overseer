// Explicit local qualification command; never runs from push/PR events.
const fs=require('fs'),path=require('path'),os=require('os'),cp=require('child_process');
const shell=require('./shell');
function validatePins(pins) {
 if(!Array.isArray(pins)||pins.length!==2)throw Error('Supply two accepted upstream release pins.');
 for(const pin of pins){
  if(!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(pin.release||'')||!/^[a-f0-9]{64}$/.test(pin.sha256||'')||!/^[a-f0-9]{40}$/.test(pin.codeOssCommit||''))throw Error('Accepted pins need a release, archive checksum and exact Code OSS commit.');
  if(new URL(pin.url).protocol!=='https:')throw Error('Accepted upstream pins require HTTPS.');
 }
 if(pins[0].release===pins[1].release||pins[0].sha256===pins[1].sha256)throw Error('Qualification requires two distinct accepted upstream releases and archives, not the same pin twice.');
 if(pins[0].platform!==pins[1].platform)throw Error('Both accepted pins must target the same platform.');
 return pins;
}
function verifyStartupReceipt(receipt, artifact) {
 // Equality is insufficient when both sides accidentally omit an artifact identity.
 const commit=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,digest=/^[a-f0-9]{64}$/;
 if(!commit.test(artifact?.overseerCommit||'')||!digest.test(artifact?.vsixSha256||'')||
    !commit.test(artifact?.base?.codeOssCommit||'')||!digest.test(artifact?.base?.archiveSha256||'')||
    receipt?.artifactSource!==artifact.overseerCommit||receipt?.vsixSha256!==artifact.vsixSha256||
    receipt?.codeOssCommit!==artifact.base.codeOssCommit||receipt?.archiveSha256!==artifact.base.archiveSha256)
  throw Error('Standalone startup evidence does not match the complete built source, upstream pin and VSIX.');
 if(receipt.criterion!=='STANDALONE-AC-02'||receipt.fixturePhasePassed!==true||
    !Array.isArray(receipt.checks)||receipt.checks.length===0||receipt.checks.some(check=>check?.passed!==true))
  throw Error('Standalone startup evidence did not pass the fixture phase.');
 return receipt.checks.length;
}
async function archive(pin,destination){
 const url=new URL(pin.url);if(url.protocol!=='https:')throw Error('Accepted upstream pins require HTTPS.');
 const result=await fetch(url,{signal:AbortSignal.timeout(120000)});if(!result.ok)throw Error('Cannot download the accepted upstream archive.');
 const {pipeline}=require('stream/promises'),{Readable}=require('stream');await pipeline(Readable.fromWeb(result.body),fs.createWriteStream(destination,{flags:'wx'}));
 if(shell.sha256(destination)!==pin.sha256)throw Error('The accepted upstream archive checksum changed.');return destination;
}
async function qualify(){
 const argv=process.argv.slice(2),value=flag=>{const at=argv.indexOf(flag);return at>=0?argv[at+1]:undefined;};
 const pins=[value('--current-pin'),value('--next-pin')];const vsix=value('--vsix'),output=value('--output');
 const localArchives=[value('--current-archive'),value('--next-archive')];
 if(!pins.every(Boolean)||!vsix||!output)throw Error('Supply current/next accepted pins, the exact source VSIX and an output report directory.');
 const descriptors=validatePins(pins.map(file=>JSON.parse(fs.readFileSync(file,'utf8'))));
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'standalone-reproducible-'));fs.mkdirSync(output,{recursive:true});
 const report={source:cp.execFileSync('git',['rev-parse','HEAD'],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'}).trim(),pins:[],checks:[]};
 try{
  for(const [index,pin] of descriptors.entries()){
   const local=localArchives[index];
   const zip=local?path.resolve(local):await archive(pin,path.join(root,`${pin.release}.zip`));
   if(local&&shell.sha256(zip)!==pin.sha256)throw Error('The supplied upstream archive does not match its pin.');
   const manifests=[];
   for(let i=0;i<2;i++){
    const buildRoot=path.join(root,`standalone-${pin.release}-${i}`);shell.build({root:buildRoot,archive:zip,vsix:path.resolve(vsix),pin});
    const normalized=fs.readFileSync(path.join(buildRoot,'normalized-bundle.json'),'utf8');
    fs.writeFileSync(path.join(output,`${pin.release}-build-${i}-normalized.json`),normalized);
    manifests.push(JSON.parse(normalized));
   }
   const identical=JSON.stringify(manifests[0])===JSON.stringify(manifests[1]);
   report.pins.push({release:pin.release,codeOssCommit:pin.codeOssCommit,archiveSha256:pin.sha256,platform:pin.platform,normalizedManifestsMatch:identical});
   if(!identical)throw Error('Two clean builds differ outside documented signing metadata.');
   const startupRoot=path.join(root,`standalone-${pin.release}-0`);
   cp.execFileSync(process.execPath,['test/standalone/scenario-startup.js'],{cwd:path.resolve(__dirname,'..'),env:{...process.env,OVERSEER_STANDALONE_ROOT:startupRoot,OVERSEER_STANDALONE_TEST_BUILD:startupRoot,OVERSEER_STANDALONE_STARTUP_VSIX:path.resolve(vsix),OVERSEER_UI_FOREGROUND:'0'},stdio:'inherit'});
   const evidence=path.join(__dirname,'../docs/verification/evidence/ui/standalone-startup02');
   const artifact=shell.manifest(startupRoot);
   const receipt=JSON.parse(fs.readFileSync(path.join(evidence,'result.json'),'utf8'));
   const startupChecks=verifyStartupReceipt(receipt,artifact);
   Object.assign(report.pins.at(-1),{startupChecks,vsixSha256:artifact.vsixSha256});
   fs.cpSync(evidence,path.join(output,pin.release+'-startup'),{recursive:true});
  }
  report.checks.push('both accepted pins apply the bounded overlay and reproduce normalized bundle/executable content');
  fs.writeFileSync(path.join(output,'reproducible-builds.json'),JSON.stringify(report,null,2)+'\n');
 }finally{fs.rmSync(root,{recursive:true,force:true});}
}
module.exports={validatePins,verifyStartupReceipt,qualify};
if(require.main===module)qualify().catch(error=>{console.error(error.message);process.exitCode=1;});
