#!/usr/bin/env node
// Compare Cargo's real libtest listing with Nextest on the same prepared executables.
const fs=require('fs'),path=require('path'),cp=require('child_process');
function requireSame(actual,expected,label){
 const left=new Set(actual),right=new Set(expected);
 const missing=[...right].filter(x=>!left.has(x)),extra=[...left].filter(x=>!right.has(x));
 if(left.size!==actual.length||right.size!==expected.length||missing.length||extra.length)throw Error(label+': inventory mismatch '+JSON.stringify({missing,extra,duplicates:left.size!==actual.length||right.size!==expected.length}));
}
function cases(list,selected=false){
 const result=[];
 for(const suite of Object.values(list['rust-suites']||{})){
  if(suite.status!=='listed'){
   if(selected&&['skipped','skipped-default-filter'].includes(suite.status))continue;
   throw Error('Unlisted Nextest suite '+suite['binary-id']);
  }
  for(const [name,item]of Object.entries(suite.testcases||{})){
   if(selected&&(item.ignored||item['filter-match']?.status!=='matches'))continue;
   result.push(JSON.stringify([fs.realpathSync(suite['binary-path']),name,!!item.ignored]));
  }
 }
 return result.sort();
}
function compare(cargo,nextest,ordinary,exclusive){
 requireSame(cases(nextest),cargo,'Cargo versus Nextest');
 const expected=cases(nextest).filter(x=>JSON.parse(x)[2]===false);
 const partitions=[...cases(ordinary,true),...cases(exclusive,true)];
 requireSame(partitions,expected,'Ordinary plus exclusive Nextest partitions');
 return {all:cargo.length,runnable:expected.length,ignored:cargo.length-expected.length,ordinary:cases(ordinary,true).length,exclusive:cases(exclusive,true).length};
}
function run(command,args){
 const result=cp.spawnSync(command,args,{encoding:'utf8',maxBuffer:256*1024*1024});
 if(result.error||result.status!==0||result.signal)throw Error(command+' inventory command failed: '+(result.error?.message||result.signal||result.status)+'\n'+(result.stderr||'').slice(-2000));
 return result.stdout;
}
function parseLibtest(out,binary){
 const names=[];
 for(const line of out.split('\n')){
  if(!line.trim())continue;
  const match=/^(.*): (?:test|benchmark)$/.exec(line);
  if(!match)throw Error('Unrecognized libtest inventory from '+binary+': '+line);
  names.push(match[1]);
 }
 return names;
}
// Listing is read-only: do not run test bodies, or overlap Cargo/Nextest commands.
function libtest(binary,ignored){
 return new Promise((resolve,reject)=>{
  cp.execFile(binary,['--list','--format','terse',...(ignored?['--ignored']:[])],{encoding:'utf8',maxBuffer:256*1024*1024},(error,stdout,stderr)=>{
   if(error){reject(Error(binary+' inventory command failed: '+(error.signal||error.code||error.message)+'\n'+(stderr||'').slice(-2000)));return;}
   try{resolve(parseLibtest(stdout,binary));}catch(error){reject(error);}
  });
 });
}
async function cargoCases(binaries,{workers=16,list=libtest}={}){
 if(!Number.isSafeInteger(workers)||workers<1||workers>16)throw Error('libtest inventory workers must be between one and sixteen');
 const rows=new Array(binaries.length);let next=0,failure;
 const worker=async()=>{
  while(!failure&&next<binaries.length){
   const index=next++,binary=binaries[index];
   try{
    const all=await list(binary,false);
    if(failure)return; // Never start a new listing after another worker failed.
    const ignored=new Set(await list(binary,true));
    for(const name of ignored)if(!all.includes(name))throw Error('Ignored case absent from full Cargo listing');
    rows[index]=all.map(name=>JSON.stringify([binary,name,ignored.has(name)]));
   }catch(error){failure??=error;}
  }
 };
 // Join every active listing even on failure. No partial receipt or child is abandoned.
 await Promise.all(Array.from({length:Math.min(workers,binaries.length)},worker));
 if(failure)throw failure;
 return rows.flat();
}
function stableCases(list,selected=false){
 const out={runnable:[],ignored:[]};
 for(const suite of Object.values(list['rust-suites']||{})){
  if(suite.status!=='listed'){if(selected&&['skipped','skipped-default-filter'].includes(suite.status))continue;throw Error('Unlisted stable Nextest suite '+suite['binary-id']);}
  for(const[name,item]of Object.entries(suite.testcases||{})){
   if(selected&&(item.ignored||item['filter-match']?.status!=='matches'))continue;
   out[item.ignored?'ignored':'runnable'].push(suite['binary-id']+' '+name);
  }
 }
 out.runnable.sort();out.ignored.sort();return out;
}
async function main(){
 const metadata=process.argv[2],output=process.argv[3];
 if(!metadata||!output)throw Error('Usage: node scripts/test-inventory.js PREPARED_BINARIES.json RECEIPT.json');
 const source=run('git',['rev-parse','HEAD']).trim(),started=Date.now();
 const artifacts=run('cargo',['test','--workspace','--no-run','--message-format=json']).split('\n').filter(Boolean).map(line=>JSON.parse(line));
 const binaries=[...new Set(artifacts.filter(a=>a.reason==='compiler-artifact'&&a.profile?.test&&a.executable).map(a=>fs.realpathSync(a.executable)))].sort();
 if(!binaries.length)throw Error('Cargo listed no workspace test binaries');
 const snapshots=new Map(binaries.map(binary=>{const s=fs.statSync(binary);return[binary,[s.size,s.mtimeMs]]}));
 const cache=require('./test-inventory-cache');
 const prepared=JSON.parse(fs.readFileSync(metadata));
 const entries=Object.values(prepared['rust-binaries']||{}).map(b=>({file:fs.realpathSync(b['binary-path']),id:b['binary-id']})).sort((a,b)=>a.file.localeCompare(b.file));
 requireSame(entries.map(b=>b.file),binaries,'Prepared metadata versus current Cargo binary selection');
 const toolchain=run('rustc',['--version']).trim(),nextestVersion=run('cargo',['nextest','--version']).trim();
 const optional=file=>fs.existsSync(file)?{file:fs.realpathSync(file),sha256:cache.fileHash(fs.realpathSync(file))}:null;
 const configs=[];
 for(let parent=process.cwd();;parent=path.dirname(parent)){
  for(const name of ['config','config.toml'])configs.push(optional(path.join(parent,'.cargo',name)));
  if(path.dirname(parent)===parent)break;
 }
 const cargoHome=process.env.CARGO_HOME||path.join(require('node:os').homedir(),'.cargo');
 for(const name of ['config','config.toml'])configs.push(optional(path.join(cargoHome,name)));
 const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:CARGO_|NEXTEST_|RUSTUP_|RUSTFLAGS$)/.test(key)).sort(([a],[b])=>a.localeCompare(b)));
 const binding={source,toolchain,nextestVersion,tool:cache.executable('cargo-nextest'),node:{version:process.version,file:fs.realpathSync(process.execPath),sha256:cache.fileHash(fs.realpathSync(process.execPath))},
  reader:cache.fileHash(__filename),cacheReader:cache.fileHash(path.join(__dirname,'test-inventory-cache.js')),
  metadata:cache.fileHash(metadata),config:optional(path.join(process.cwd(),'.config/nextest.toml')),configs,
  environmentSha256:cache.digest(environment),binaries:cache.binaryInputs(entries)};
 const cacheDirectory=path.join(process.cwd(),'.test-all-logs','rust-inventory-cache'),hit=cache.read(cacheDirectory,binding);
 const unchanged=()=>{
  if(run('git',['rev-parse','HEAD']).trim()!==source||JSON.stringify(cache.binaryInputs(entries))!==JSON.stringify(binding.binaries))throw Error('Source or executable bytes changed during inventory');
 };
 if(hit){
  unchanged();
  const receipt={...hit.receipt,elapsed_seconds:(Date.now()-started)/1000,
   preparation_reuse:{kind:'exact-input-case-catalog',key:hit.key,file:hit.file,sha256:hit.sha256,original_elapsed_seconds:hit.receipt.elapsed_seconds,test_verdicts_reused:false}};
  fs.writeFileSync(output,JSON.stringify(receipt,null,2)+'\n');
  console.log('Rust inventory matched: '+receipt.all+' cases ('+receipt.runnable+' runnable, '+receipt.ignored+' ignored), '+binaries.length+' binaries; partitions '+receipt.ordinary+' + '+receipt.exclusive+'; exact-input catalog reused, every test body remains required');
  return;
 }

 const cargo=await cargoCases(binaries);
 const list=extra=>JSON.parse(run('cargo',['nextest','list','--binaries-metadata',metadata,'--message-format','json',...extra]));
 const nextest=list(['--ignore-default-filter']);
 requireSame(Object.values(nextest['rust-suites']||{}).map(s=>fs.realpathSync(s['binary-path'])),binaries,'Cargo versus Nextest binary selection');
 const ordinary=list(['--profile','release-exclusive','--ignore-default-filter','-E','not default()']),exclusive=list(['--profile','release-exclusive']);
 const counts=compare(cargo,nextest,ordinary,exclusive);
 const stable={...stableCases(nextest),partitions:{ordinary:stableCases(ordinary,true).runnable,exclusive:stableCases(exclusive,true).runnable}};
 requireSame([...stable.partitions.ordinary,...stable.partitions.exclusive],stable.runnable,'Stable Rust partition IDs');
 if(run('git',['rev-parse','HEAD']).trim()!==source)throw Error('Source revision changed during inventory');
 for(const [binary,before]of snapshots){const s=fs.statSync(binary);if(s.size!==before[0]||s.mtimeMs!==before[1])throw Error('Prepared executable changed during inventory: '+binary)}
 const receipt={source,compiled_inputs:binding,toolchain,nextest:nextestVersion,binary_count:binaries.length,...counts,stable,elapsed_seconds:(Date.now()-started)/1000,cases:cargo.sort(),quality:'Cargo and Nextest case/ignored inventories match; ordinary/exclusive partition has no omissions or duplicates. Doctests remain a separate required Cargo stage.'};
 unchanged();receipt.elapsed_seconds=(Date.now()-started)/1000;cache.write(cacheDirectory,binding,receipt);
 fs.writeFileSync(output,JSON.stringify(receipt,null,2)+'\n');
 console.log('Rust inventory matched: '+counts.all+' cases ('+counts.runnable+' runnable, '+counts.ignored+' ignored), '+binaries.length+' binaries; partitions '+counts.ordinary+' + '+counts.exclusive);
}
module.exports={compare,requireSame,stableCases,cargoCases,parseLibtest};
if(require.main===module)main().catch(error=>{console.error(error.stack);process.exitCode=1});
