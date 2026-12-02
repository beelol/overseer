const test=require('node:test'),assert=require('node:assert/strict'),{compare}=require('../../scripts/test-inventory');
const fs=require('fs');const binary=fs.realpathSync(process.execPath);
const suite=items=>({'rust-suites':{sample:{status:'listed','binary-id':'sample','binary-path':binary,testcases:items}}});
const item=(ignored=false,matches=true)=>({ignored,'filter-match':{status:matches?'matches':'mismatch'}});
const all=suite({a:item(),b:item(),parked:item(true)}),ordinary=suite({a:item(),b:item(false,false),parked:item(true)}),exclusive=suite({a:item(false,false),b:item(),parked:item(true)});
const cargo=['a','b','parked'].map((n,i)=>JSON.stringify([binary,n,i===2]));
test('case, ignored and partition inventories match without executing tests',()=>assert.deepEqual(compare(cargo,all,ordinary,exclusive),{all:3,runnable:2,ignored:1,ordinary:1,exclusive:1}));
test('missing case, changed ignore status, omitted partition and duplicate partition fail closed',()=>{
 assert.throws(()=>compare(cargo.slice(1),all,ordinary,exclusive),/inventory mismatch/);
 assert.throws(()=>compare(cargo,suite({a:item(true),b:item(),parked:item(true)}),ordinary,exclusive),/inventory mismatch/);
 assert.throws(()=>compare(cargo,all,ordinary,suite({})),/inventory mismatch/);
 assert.throws(()=>compare(cargo,all,ordinary,all),/inventory mismatch/);
 assert.throws(()=>compare(cargo,{'rust-suites':{sample:{status:'skipped'}}},ordinary,exclusive),/Unlisted/);
});

test('legitimate filtered suites still require a complete disjoint partition',()=>{const filtered={...ordinary,'rust-suites':{...ordinary['rust-suites'],filtered:{status:'skipped-default-filter'}}};assert.equal(compare(cargo,all,filtered,exclusive).runnable,2)});

const {stableCases}=require('../../scripts/test-inventory');
test('stable Rust IDs bind binary identity and exact ignored/partition selection without absolute cache paths',()=>{
 assert.deepEqual(stableCases(all),{runnable:['sample a','sample b'],ignored:['sample parked']});
 assert.deepEqual(stableCases(ordinary,true),{runnable:['sample a'],ignored:[]});
 assert.deepEqual(stableCases(exclusive,true),{runnable:['sample b'],ignored:[]});
 assert.throws(()=>stableCases({'rust-suites':{sample:{status:'skipped'}}}),/Unlisted/);
});

const {cargoCases,parseLibtest}=require('../../scripts/test-inventory');
const immediate=()=>new Promise(resolve=>setImmediate(resolve));
test('parallel read-only listings keep the worker cap, both calls and deterministic binary order',async()=>{
 const calls=[],pending=new Map();let active=0,peak=0;
 const list=(binary,ignored)=>new Promise(resolve=>{const id=binary+':'+ignored;calls.push(id);active++;peak=Math.max(peak,active);pending.set(id,names=>{active--;resolve(names);});});
 const result=cargoCases(['a','b','c'],{workers:2,list});
 assert.deepEqual(calls,['a:false','b:false']);
 for(const id of ['b:false','b:true','c:false','c:true','a:false','a:true']){
  assert(pending.has(id),'the expected independent listing is active: '+id);
  const [name,ignored]=id.split(':');pending.get(id)(ignored==='true'?[name+'-ignored']:[name+'-normal',name+'-ignored']);await immediate();
 }
 assert.equal(peak,2);assert.equal(active,0);assert.equal(calls.length,6);
 assert.deepEqual((await result).map(JSON.parse),['a','b','c'].flatMap(name=>[[name,name+'-normal',false],[name,name+'-ignored',true]]));
});
test('listing failure joins active calls before rejecting and starts no further commands',async()=>{
 const calls=[];let finishActive,rejected=false;
 const result=cargoCases(['failed','active','not-started'],{workers:2,list:(binary,ignored)=>{
  calls.push([binary,ignored]);return binary==='failed'?Promise.reject(Error('fixture listing failed')):new Promise(resolve=>{finishActive=resolve;});
 }});
 const terminal=result.then(()=>assert.fail('a partial inventory cannot succeed'),error=>{rejected=true;assert.match(error.message,/fixture listing failed/);});
 await immediate();assert.equal(rejected,false,'the failed inventory still owns its in-flight listing');assert.deepEqual(calls,[['failed',false],['active',false]]);
 finishActive(['present']);await terminal;
 assert.deepEqual(calls,[['failed',false],['active',false]],'no ignored/new binary call starts after observed failure');
});
test('same libtest parser and ignored-subset guard reject incomplete or malformed listings',async()=>{
 assert.deepEqual(parseLibtest('alpha: test\nβ: benchmark\n\n','fixture'),['alpha','β']);
 assert.throws(()=>parseLibtest('unexpected output\n','fixture'),/Unrecognized libtest inventory/);
 await assert.rejects(cargoCases(['fixture'],{list:async(_binary,ignored)=>ignored?['missing']:['present']}),/Ignored case absent/);
 await assert.rejects(cargoCases(['fixture'],{workers:0}),/workers must be/);
});
test('actual asynchronous subprocess path lists twice, preserves ignored cases and rejects failed exits',async t=>{
 const path=require('node:path'),os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'libtest-inventory-fixture-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const fixture=path.join(dir,'listing.js');
 fs.writeFileSync(fixture,'#!'+process.execPath+'\nconst assert=require("node:assert/strict"),args=process.argv.slice(2);assert.deepEqual(args.slice(0,3),["--list","--format","terse"]);assert(args.length===3||args.length===4&&args[3]==="--ignored");process.stdout.write(args.includes("--ignored")?"parked: test\\n":"ordinary: test\\nparked: test\\n");\n',{mode:0o700});
 assert.deepEqual((await cargoCases([fixture])).map(JSON.parse),[[fixture,'ordinary',false],[fixture,'parked',true]]);
 const failed=path.join(dir,'failed.js');fs.writeFileSync(failed,'#!'+process.execPath+'\nprocess.stderr.write("fixture refused listing");process.exit(3);\n',{mode:0o700});
 await assert.rejects(cargoCases([failed]),/inventory command failed: 3[\s\S]*fixture refused listing/);
});

test('read-only listing defaults cap at sixteen and never execute a test body',async()=>{
 let active=0,peak=0;const calls=[];
 const list=async(binary,ignored)=>{active++;peak=Math.max(peak,active);calls.push([binary,ignored]);await immediate();active--;return ignored?[]:[binary];};
 const rows=await cargoCases(Array.from({length:40},(_,i)=>String(i)),{list});
 assert.equal(peak,16);assert.equal(calls.length,80);assert.equal(rows.length,40);assert.equal(active,0);
 await assert.rejects(cargoCases(['fixture'],{workers:17,list}),/workers must be/);
});


const cache=require('../../scripts/test-inventory-cache');
function cacheFixture(t){
 const path=require('node:path'),os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'case-catalog-cache-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const executable=path.join(dir,'executable');fs.writeFileSync(executable,'same binary bytes');
 const binding={source:'a'.repeat(40),tool:'fixed-tool',config:'fixed-config',binaries:cache.binaryInputs([{id:'sample',file:executable}])};
 const receipt={source:binding.source,binary_count:1,all:2,runnable:1,ignored:1,ordinary:1,exclusive:0,
  cases:[JSON.stringify([executable,'ordinary',false]),JSON.stringify([executable,'parked',true])],
  stable:{runnable:['sample ordinary'],ignored:['sample parked'],partitions:{ordinary:['sample ordinary'],exclusive:[]}}};
 return{dir,executable,binding,receipt,store:path.join(dir,'private-cache')};
}
test('catalog reuse requires exact source, tools, config, metadata and executable contents',t=>{
 const f=cacheFixture(t);cache.write(f.store,f.binding,f.receipt);
 assert.deepEqual(cache.read(f.store,f.binding).receipt,f.receipt);
 for(const key of ['source','tool','config','metadata'])assert.equal(cache.read(f.store,{...f.binding,[key]:'changed'}),null);
 const stat=fs.statSync(f.executable);fs.writeFileSync(f.executable,'same binary byteX');fs.utimesSync(f.executable,stat.atime,stat.mtime);
 const changed={...f.binding,binaries:cache.binaryInputs([{id:'sample',file:f.executable}])};
 assert.notEqual(changed.binaries[0].sha256,f.binding.binaries[0].sha256);
 assert.equal(cache.read(f.store,changed),null,'same-size/time executable replacement must not reuse inventory');
});
test('catalog corruption, omitted/duplicate partitions and mismatched stable case identity are refused',t=>{
 const f=cacheFixture(t),saved=cache.write(f.store,f.binding,f.receipt),raw=JSON.parse(fs.readFileSync(saved.file));
 raw.receipt.cases.pop();fs.writeFileSync(saved.file,JSON.stringify(raw));assert.equal(cache.read(f.store,f.binding),null);
 for(const value of [null,{schema:1,key:saved.key},{schema:1,key:saved.key,receipt:null}]){fs.writeFileSync(saved.file,JSON.stringify(value));assert.equal(cache.read(f.store,f.binding),null,'malformed cache falls back to actual comparison');}
 for(const change of [r=>r.stable.partitions.ordinary=[],r=>r.stable.partitions.exclusive=['sample ordinary'],r=>r.stable.runnable=['sample wrong'],r=>r.cases.push(r.cases[0])]){
  const r=structuredClone(f.receipt);change(r);assert.throws(()=>cache.write(f.store,f.binding,r),/incomplete case comparison/);
 }
});
test('catalog cannot follow an external symlink or use a shared cache directory',t=>{
 const f=cacheFixture(t),saved=cache.write(f.store,f.binding,f.receipt),external=require('node:path').join(f.dir,'external');
 fs.renameSync(saved.file,external);fs.symlinkSync(external,saved.file);assert.equal(cache.read(f.store,f.binding),null);
 assert(fs.readFileSync(external,'utf8').includes('ordinary'),'external input retained');
 fs.chmodSync(f.store,0o755);assert.throws(()=>cache.read(f.store,f.binding),/owned private directory/);
});
test('actual inventory command reuses only its catalog and rechecks Cargo selection and bytes',t=>{
 const path=require('node:path'),cp=require('node:child_process'),os=require('node:os'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'catalog-command-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const bin=path.join(dir,'bin');fs.mkdirSync(bin);fs.mkdirSync(path.join(dir,'.config'));fs.writeFileSync(path.join(dir,'.config/nextest.toml'),'fixed configuration');
 const quote=x=>"'"+x.replace(/'/g,"'\\''")+"'",write=(name,body)=>{const file=path.join(bin,name);fs.writeFileSync(file,'#!/bin/sh\n'+body+'\n',{mode:0o700});return file;};
 const listing=path.join(dir,'listings'),cargoCalls=path.join(dir,'cargo-calls');
 const executable=write('fixture',`printf '%s\\n' listing >> ${quote(listing)}
case "$*" in *--ignored*) printf '%s\\n' 'parked: test';; *) printf '%s\\n' 'ordinary: test' 'parked: test';; esac`);
 const metadata=path.join(dir,'binaries.json');fs.writeFileSync(metadata,JSON.stringify({'rust-binaries':{sample:{'binary-id':'sample','binary-path':executable}}}));
 const item=(ignored,matches)=>({ignored,'filter-match':{status:matches?'matches':'mismatch'}});
 const catalog=(ordinary,parked)=>({'rust-suites':{sample:{status:'listed','binary-id':'sample','binary-path':executable,testcases:{ordinary:item(false,ordinary),parked:item(true,parked)}}}});
 for(const [name,value]of [['all',catalog(true,true)],['ordinary',catalog(true,false)],['exclusive',catalog(false,false)]])fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(value));
 const artifact=path.join(dir,'artifact.json');fs.writeFileSync(artifact,JSON.stringify({reason:'compiler-artifact',profile:{test:true},executable})+'\n');
 write('git',`printf '%s\\n' ${quote('a'.repeat(40))}`);write('rustc',"printf '%s\\n' 'rustc fixture'");
 write('cargo',`if [ "$1" = test ]; then printf '%s\\n' selection >> ${quote(cargoCalls)}; exec /bin/cat ${quote(artifact)}; fi
shift; exec ${quote(path.join(bin,'cargo-nextest'))} "$@"`);
 const nextest=write('cargo-nextest',`if [ "$1" = --version ]; then printf '%s\\n' 'cargo-nextest fixture'; exit; fi
printf '%s\\n' nextest-list >> ${quote(listing)}
case "$*" in *'not default()'*) exec /bin/cat ${quote(path.join(dir,'ordinary.json'))};; *--ignore-default-filter*) exec /bin/cat ${quote(path.join(dir,'all.json'))};; *) exec /bin/cat ${quote(path.join(dir,'exclusive.json'))};; esac`);
 const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,CARGO_HOME:path.join(dir,'cargo-home')},script=path.resolve(__dirname,'../../scripts/test-inventory.js');
 const invoke=n=>{const output=path.join(dir,'receipt'+n+'.json'),r=cp.spawnSync(process.execPath,[script,metadata,output],{cwd:dir,env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return JSON.parse(fs.readFileSync(output));};
 const cold=invoke(1);assert.equal(cold.all,2);assert.equal(cold.preparation_reuse,undefined);
 assert.equal(fs.readFileSync(listing,'utf8').trim().split('\n').length,5,'both libtest listings and three Nextest catalogs executed');
 fs.writeFileSync(listing,'');const warm=invoke(2);assert.equal(warm.preparation_reuse.test_verdicts_reused,false);assert.equal(fs.readFileSync(listing,'utf8'),'');
 assert.equal(fs.readFileSync(cargoCalls,'utf8').trim().split('\n').length,2,'Cargo target selection runs even on a catalog hit');
 fs.appendFileSync(nextest,'# tool changed, same reported version\n');invoke(3);assert.equal(fs.readFileSync(listing,'utf8').trim().split('\n').length,5,'actual tool bytes invalidate reuse');
});
