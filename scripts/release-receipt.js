'use strict';
// Durable local release evidence. This validates recorded source contracts and reporter output,
// not arbitrary test logic. Only the runner decides the required inventory before execution.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const SCHEMA=1,HEX=/^[a-f0-9]{64}$/,COMMIT=/^[a-f0-9]{40,64}$/;
const KINDS=['rust','rustIgnored','unit','ui','browser'];
const fail=message=>{throw Error('Release receipt: '+message);};
const canonical=value=>JSON.stringify(value,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const equal=(a,b)=>canonical(a)===canonical(b);
const digest=value=>sha(Buffer.from(canonical(value)));
function regular(file,max=256*1024*1024){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>max)fail('expected bounded regular evidence file: '+file);return fs.readFileSync(file);}
function json(file){return JSON.parse(regular(file,32*1024*1024));}
function relative(value){if(typeof value!=='string'||!value||value.includes('\\')||value.includes('\0')||path.posix.isAbsolute(value)||value.split('/').some(p=>p==='..'||p==='.'||!p))fail('unsafe relative member/input path');return value;}
function privateDir(dir){fs.mkdirSync(dir,{recursive:true,mode:0o700});const stat=fs.lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o777)!==0o700||(process.getuid&&stat.uid!==process.getuid()))fail('private owned receipt directory required');return fs.realpathSync(dir);}
function write(file,value){fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});}
function list(values,label){if(!Array.isArray(values)||values.some(v=>typeof v!=='string'||!v)||new Set(values).size!==values.length)fail('unique '+label+' inventory required');return [...values].sort();}
function fingerprintFiles(root,files){
 root=fs.realpathSync(root);const entries=list(files,'input').map(name=>{relative(name);const file=path.join(root,name),stat=fs.lstatSync(file);if(stat.isSymbolicLink())return{path:name,type:'symlink',target:fs.readlinkSync(file),mode:stat.mode&0o777};if(!stat.isFile())fail('input is not regular: '+name);return{path:name,type:'file',mode:stat.mode&0o777,sha256:sha(fs.readFileSync(file))};});
 if(!entries.length)fail('empty consumed input fingerprint');return{files:entries,sha256:digest(entries)};
}
function input(value){if(!value||!Array.isArray(value.files)||!value.files.length||value.sha256!==digest(value.files))fail('invalid consumed input manifest');list(value.files.map(f=>f.path),'input');for(const f of value.files){relative(f.path);if(!Number.isInteger(f.mode)||f.mode<0||f.mode>0o777||!['file','symlink'].includes(f.type)||(f.type==='file'&&!HEX.test(f.sha256))||(f.type==='symlink'&&typeof f.target!=='string'))fail('incomplete consumed input entry');}return value;}
function inventory(value){
 if(!value||!value.cases||!value.partitions)fail('required stage/case/partition inventories missing');
 const out={stages:list(value.stages,'stage'),contracts:value.contracts,cases:{},partitions:{ordinary:list(value.partitions.ordinary,'ordinary Rust'),exclusive:list(value.partitions.exclusive,'exclusive Rust')}};
 if(!out.stages.length||!out.contracts||!equal(Object.keys(out.contracts).sort(),out.stages))fail('complete upfront stage contracts required');for(const id of out.stages){const c=out.contracts[id];if(!c||!Array.isArray(c.sourcePaths)||!c.sourcePaths.length)fail('pinned source entrypoints required for '+id);c.sourcePaths.forEach(relative);if(c.exitOnly!==true&&(!c.marker||!['stdout','stderr','combined'].includes(c.marker.stream)||typeof c.marker.includes!=='string'||!c.marker.includes))fail('upfront actual output marker required for '+id);}for(const kind of KINDS)out.cases[kind]=list(value.cases[kind],kind);
 for(const kind of ['rust','unit','ui','browser'])if(!out.cases[kind].length)fail('normal full run requires reported '+kind+' cases');
 const union=list([...out.partitions.ordinary,...out.partitions.exclusive],'Rust partition union');if(!equal(union,out.cases.rust))fail('Rust partitions do not exactly cover runnable inventory');
 if(out.cases.rust.some(id=>out.cases.rustIgnored.includes(id)))fail('runnable/ignored Rust overlap');return out;
}
function configuration(value){
 if(!value||value.mode!=='release-full'||value.full!==true||value.scoped!==false||value.noUi!==false||value.cancelled!==false||value.retries!==0||!Array.isArray(value.only)||value.only.length||value.live!==false||value.perf!==false)fail('normal full, unscoped, zero-retry configuration required');
 return value;
}
function toolchain(value){for(const key of ['node','rustc','cargo','nextest','platform','arch'])if(typeof value?.[key]!=='string'||!value[key])fail('missing toolchain fingerprint '+key);return value;}
function copyRef(source,dir,name){const bytes=regular(source),file=path.join(dir,name);fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});return{path:name,sha256:sha(bytes),bytes:bytes.length};}
function readRef(root,ref){if(!ref||!HEX.test(ref.sha256)||!Number.isSafeInteger(ref.bytes)||ref.bytes<0)fail('incomplete evidence reference');const bytes=regular(path.join(root,relative(ref.path)));if(bytes.length!==ref.bytes||sha(bytes)!==ref.sha256)fail('tampered/missing evidence '+ref.path);return bytes;}
async function artifact(file){
 const bytes=regular(file,512*1024*1024),yauzl=require('../extension/tooling/vsce/node_modules/yauzl');
 const zip=await yauzl.fromBufferPromise(bytes,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true});
 const members=[],seen=new Set();let total=0;
 try{for await(const entry of zip.eachEntry()){
  const name=entry.fileName.endsWith('/')?entry.fileName.slice(0,-1):entry.fileName;relative(name);if(seen.has(entry.fileName)||members.length>=50000)fail('duplicate or excessive ZIP members');seen.add(entry.fileName);
  if(entry.generalPurposeBitFlag&1)fail('encrypted ZIP member');if(entry.uncompressedSize>256*1024*1024||(total+=entry.uncompressedSize)>1024*1024*1024)fail('unbounded ZIP payload');
  const hash=crypto.createHash('sha256');let size=0;const stream=await zip.openReadStreamPromise(entry);for await(const chunk of stream){size+=chunk.length;if(size>entry.uncompressedSize)fail('ZIP member size mismatch');hash.update(chunk);}if(size!==entry.uncompressedSize)fail('ZIP member size mismatch');
  members.push({path:entry.fileName,bytes:size,sha256:hash.digest('hex'),mode:entry.externalFileAttributes>>>16,attributes:entry.externalFileAttributes>>>0,creator:entry.versionMadeBy>>>8});
 }}finally{zip.close();}
 members.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);if(!members.some(m=>m.path==='extension/package.json'))fail('artifact is not a VSIX');
 return{containerSha256:sha(bytes),containerBytes:bytes.length,members,payloadSha256:digest(members)};
}
function contract(start){
 if(start.schema!==SCHEMA||!COMMIT.test(start.sourceCommit)||!Number.isSafeInteger(start.startedMs))fail('invalid run start');configuration(start.config);inventory(start.inventory);toolchain(start.toolchain);input(start.inputs?.runtime);input(start.inputs?.test);
 const paths=new Set([...start.inputs.runtime.files,...start.inputs.test.files].map(f=>f.path));for(const c of Object.values(start.inventory.contracts))for(const name of c.sourcePaths)if(!paths.has(name))fail('stage source entrypoint absent from consumed inputs: '+name);
 return{sourceCommit:start.sourceCommit,inputs:start.inputs,toolchain:start.toolchain,config:start.config,inventory:inventory(start.inventory)};
}
function successfulCheck(value){const has=key=>Object.prototype.hasOwnProperty.call(value||{},key);return value&&typeof value.name==='string'&&!!value.name&&(has('passed')||has('ok'))&&(!has('passed')||value.passed===true)&&(!has('ok')||value.ok===true);}
function stage(root,record,start){
 const result=JSON.parse(readRef(root,record.result)),stdout=readRef(root,record.stdout),stderr=readRef(root,record.stderr),coverage=JSON.parse(readRef(root,record.coverage));
 if(result.stage!==record.id||result.status!==0||result.signal||result.spawn_error||result.capture_complete!==true||result.stdout_bytes!==stdout.length||result.stderr_bytes!==stderr.length)fail('failed/incomplete raw stage '+record.id);
 if(!Number.isSafeInteger(result.started_ms)||!Number.isSafeInteger(result.finished_ms)||result.started_ms<start.startedMs||result.finished_ms<result.started_ms)fail('invalid stage timing');
 if(coverage.schema!==SCHEMA||coverage.stageId!==record.id||coverage.sourceCommit!==start.sourceCommit||!Array.isArray(coverage.cases))fail('missing reporter/source contract '+record.id);
 const expected=start.inventory.contracts[record.id];
 if(expected.exitOnly===true){if(coverage.cases.length)fail('case-bearing stage cannot use exit-only contract');}
 else{const marker=expected.marker,text=(marker.stream==='stdout'?stdout:marker.stream==='stderr'?stderr:Buffer.concat([stdout,stderr])).toString();if(!text.includes(marker.includes))fail('raw success marker absent '+record.id);}
 const cases=coverage.cases.map(c=>{if(!KINDS.includes(c.kind)||typeof c.id!=='string'||!c.id||c.attempts!==(c.kind==='rustIgnored'?0:1)||c.status!==(c.kind==='rustIgnored'?'ignored':'passed'))fail('failed/retried/invalid reported case');if(c.kind==='rust'){if(!['ordinary','exclusive'].includes(c.partition)||!start.inventory.partitions[c.partition].includes(c.id))fail('Rust partition mismatch');}return{kind:c.kind,id:c.id};});
 list(cases.map(c=>c.kind+':'+c.id),'stage case');
 if(expected.requireChecks===true&&!(record.checks||[]).length)fail('required observed checks JSON absent '+record.id);
 const checks=(record.checks||[]).map(ref=>{const value=JSON.parse(readRef(root,ref));if(!Array.isArray(value.checks)||!value.checks.length||value.checks.some(c=>!successfulCheck(c)))fail('failed/incomplete observed checks JSON');return ref.sha256;});
 return{cases,finishedMs:result.finished_ms,checks};
}
function cleanup(root,ref,start,finishedMs){const value=JSON.parse(readRef(root,ref));if(value.schema!==SCHEMA||value.kind!=='checked-process-census'||value.ps?.status!==0||value.lsof?.status!==0||value.ps.selfObserved!==true||value.lsof.selfObserved!==true||value.ps.captureComplete!==true||value.lsof.captureComplete!==true||!Array.isArray(value.ownedProcesses)||value.ownedProcesses.length||!Number.isSafeInteger(value.checkedAtMs)||value.checkedAtMs<start.startedMs||value.checkedAtMs>finishedMs)fail('actual successful zero-process cleanup census required');return value;}
function historyEntries(dir){return fs.readdirSync(dir).filter(n=>/^\d{8}$/.test(n)).sort();}
function reserve({historyDir,sourceRoot,sourceCommit,inputs,config,startedMs=Date.now()}){
 const history=privateDir(historyDir);if(!COMMIT.test(sourceCommit)||!Number.isSafeInteger(startedMs))fail('invalid reservation identity/time');configuration(config);input(inputs?.runtime);input(inputs?.test);
 const source=fs.realpathSync(sourceRoot);for(const kind of ['runtime','test'])if(!equal(fingerprintFiles(source,inputs[kind].files.map(f=>f.path)),inputs[kind]))fail('actual reservation input mismatch: '+kind);
 const entries=historyEntries(history),sequence=entries.length?Number(entries.at(-1))+1:1,dir=path.join(history,String(sequence).padStart(8,'0'));fs.mkdirSync(dir,{mode:0o700});
 const pending={schema:SCHEMA,kind:'pending-release-run',historyDir:history,sourceRoot:source,sourceCommit,inputs,config,startedMs,sequence,dir};write(path.join(dir,'pending.json'),pending);return pending;
}
function start(options){
 const reserved=options.reserved||((options.dir&&options.sequence)?options:reserve(options));
 const history=fs.realpathSync(reserved.historyDir),dir=path.join(history,String(reserved.sequence).padStart(8,'0'));
 if(fs.realpathSync(reserved.dir)!==dir)fail('reservation escaped its history');const pending=json(path.join(dir,'pending.json'));
 for(const key of ['historyDir','sourceRoot','sourceCommit','inputs','config','startedMs','sequence','dir'])if(!equal(reserved[key],pending[key])||(options[key]!==undefined&&!equal(options[key],pending[key])))fail('reservation '+key+' changed');
 if(pending.kind!=='pending-release-run'||pending.schema!==SCHEMA)fail('pending run reservation required');
 const initial={schema:SCHEMA,sourceRoot:pending.sourceRoot,sourceCommit:pending.sourceCommit,inputs:pending.inputs,toolchain:options.toolchain,config:pending.config,inventory:inventory(options.inventory),startedMs:pending.startedMs,sequence:pending.sequence};contract(initial);
 for(const kind of ['runtime','test'])if(!equal(fingerprintFiles(initial.sourceRoot,initial.inputs[kind].files.map(f=>f.path)),initial.inputs[kind]))fail('actual start input mismatch: '+kind);write(path.join(dir,'start.json'),initial);
 const startedMs=initial.startedMs;
 const stages=[];let consumed,closed=false;
 return{dir,sequence:initial.sequence,
  async recordArtifact(file){if(closed||consumed)fail('artifact already recorded or run finalized');const normalized=await artifact(file);consumed={...normalized,file:copyRef(file,dir,'artifact.vsix')};return consumed;},
  recordStage({id,resultPath,coveragePath,checkPaths=[]}){if(closed||!initial.inventory.stages.includes(id)||stages.some(s=>s.id===id))fail('unknown/duplicate stage or finalized run');const prefix='stage-'+String(stages.length+1).padStart(4,'0')+'-';const source=path.dirname(resultPath);const recorded={id,result:copyRef(resultPath,dir,prefix+'result.json'),stdout:copyRef(path.join(source,'stdout.log'),dir,prefix+'stdout.log'),stderr:copyRef(path.join(source,'stderr.log'),dir,prefix+'stderr.log'),coverage:copyRef(coveragePath,dir,prefix+'coverage.json'),checks:checkPaths.map((file,index)=>copyRef(file,dir,prefix+'checks-'+index+'.json'))};stages.push(recorded);return recorded;},
  finalize({finishedMs,exitCode,cleanupPath,cancelled=false}){if(closed)fail('run already finalized');closed=true;const inputsFinished={};let inputError;try{for(const kind of ['runtime','test'])inputsFinished[kind]=fingerprintFiles(initial.sourceRoot,initial.inputs[kind].files.map(f=>f.path));}catch(error){inputError=error.message;}const explicitFinished=finishedMs;finishedMs=finishedMs??Date.now();const result={schema:SCHEMA,inputsFinished,inputError:inputError||null,start:copyRef(path.join(dir,'start.json'),dir,'start.snapshot.json'),artifact:consumed,stages,finishedMs,wallSeconds:(finishedMs-startedMs)/1000,exitCode,cancelled,cleanup:cleanupPath?copyRef(cleanupPath,dir,'cleanup.json'):null};let error;try{validateRunData(dir,result);}catch(e){error=e.message;}result.completeGreen=!error;result.failure=error||null;if(explicitFinished===undefined){result.finishedMs=Date.now();result.wallSeconds=(result.finishedMs-startedMs)/1000;}const file=path.join(dir,'run.json');write(file,result);return{path:file,completeGreen:!error,failure:error};},
 };
}
function validateRunData(root,run){
 if(run.schema!==SCHEMA||run.exitCode!==0||run.cancelled!==false||!Number.isSafeInteger(run.finishedMs)||!Number.isFinite(run.wallSeconds)||run.wallSeconds<0)fail('failed/cancelled/incomplete run');const initial=JSON.parse(readRef(root,run.start)),identity=contract(initial);if(run.inputError||!equal(run.inputsFinished,initial.inputs))fail('consumed source inputs changed or could not be rechecked');
 if(run.wallSeconds!==(run.finishedMs-initial.startedMs)/1000)fail('wall time does not include full run');
 if(!run.artifact||run.artifact.payloadSha256!==digest(run.artifact.members)||!HEX.test(run.artifact.containerSha256))fail('missing artifact member manifest');const raw=readRef(root,run.artifact.file);if(sha(raw)!==run.artifact.containerSha256||raw.length!==run.artifact.containerBytes)fail('artifact container changed');
 if(!Array.isArray(run.stages)||!equal(list(run.stages.map(s=>s.id),'observed stage'),initial.inventory.stages))fail('required stage missing or extra');
 const observed=Object.fromEntries(KINDS.map(kind=>[kind,[]]));for(const record of run.stages){const proof=stage(root,record,initial);if(proof.finishedMs>run.finishedMs)fail('stage finished outside measured wall time');for(const c of proof.cases)observed[c.kind].push(c.id);}
 for(const kind of KINDS)if(!equal(list(observed[kind],'observed '+kind),initial.inventory.cases[kind]))fail('required '+kind+' case missing/extra/duplicated');cleanup(root,run.cleanup,initial,run.finishedMs);
 return{run,initial,identity:{...identity,artifactPayloadSha256:run.artifact.payloadSha256}};
}
async function validateRun(file,{expected}={}){const root=path.dirname(fs.realpathSync(file)),run=json(file),validated=validateRunData(root,run);if(run.completeGreen!==true||run.failure)fail('run was not finalized green');const actual=await artifact(path.join(root,run.artifact.file.path));if(!equal(actual.members,run.artifact.members)||actual.payloadSha256!==run.artifact.payloadSha256)fail('artifact members changed');if(expected)for(const [key,value]of Object.entries(expected))if(!equal(validated.identity[key],value))fail('expected '+key+' mismatch');return{...validated,file:fs.realpathSync(file)};}
async function qualify({historyDir,output}){
 const history=fs.realpathSync(historyDir),entries=historyEntries(history);if(entries.length<3)fail('three consecutive full green runs required');const names=entries.slice(-3),runs=[];for(const name of names)runs.push(await validateRun(path.join(history,name,'run.json')));
 for(let index=0;index<3;index++){const current=runs[index];if(index&&(!equal(current.identity,runs[0].identity)||current.initial.sequence!==runs[index-1].initial.sequence+1||current.initial.startedMs<runs[index-1].run.finishedMs))fail('consecutive run identities/order differ');}
 const result={schema:SCHEMA,kind:'qualified-release-gate',historyDir:history,lastSequence:runs.at(-1).initial.sequence,identity:runs[0].identity,runs:runs.map(r=>({path:r.file,sha256:sha(regular(r.file))}))};write(output,result);return result;
}
async function validateQualification(file,{expected}={}){
 const envelope=json(file);if(envelope.schema!==SCHEMA||envelope.kind!=='qualified-release-gate'||!Array.isArray(envelope.runs)||envelope.runs.length!==3)fail('qualified three-run envelope required');
 if(!Number.isSafeInteger(envelope.lastSequence)||envelope.lastSequence<3)fail('invalid qualified sequence');const names=Array.from({length:3},(_,i)=>String(envelope.lastSequence-2+i).padStart(8,'0'));for(const name of names)if(!historyEntries(envelope.historyDir).includes(name))fail('qualified consecutive history entry missing');
 const runs=[];for(let i=0;i<3;i++){const ref=envelope.runs[i],required=path.join(fs.realpathSync(envelope.historyDir),names[i],'run.json');if(fs.realpathSync(ref.path)!==required||sha(regular(required))!==ref.sha256)fail('qualification run reference changed');runs.push(await validateRun(required,{expected}));}
 for(let i=0;i<3;i++){if(!equal(runs[i].identity,envelope.identity)||(i&&(runs[i].initial.sequence!==runs[i-1].initial.sequence+1||runs[i].initial.startedMs<runs[i-1].run.finishedMs)))fail('qualification identity/timing/order changed');}
 return{envelope,runs,identity:envelope.identity};
}
module.exports={SCHEMA,canonical,digest,sha,fingerprintFiles,artifact,reserve,start,validateRun,qualify,validateQualification,inventory,readRef,readJson:json,validateInput:input,validateCleanup:cleanup,successfulCheck};
