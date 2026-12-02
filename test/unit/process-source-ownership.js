// Real leftover classifier against checked synthetic ps/lsof; no actual process census or kills.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const checkout='/private/tmp/overseer-release-capacity16.woXNkg',since=Date.parse('Thu Nov  5 10:00:00 2026');
const own=process.pid,baseline=new Set([own,1,900]);
const rows=[
 [34893,1,34893,'/private/tmp/shared/target/debug/overseerd shim /var/folders/fixture/T/.tmpWS9VA4/runs/r1/p1',checkout+'/tui'],
 [34914,34893,34914,'/bin/sh -c echo ready; while read l; do echo echo; done','/private/var/folders/fixture/T/.tmpWS9VA4/worktrees/agent'],
 [53492,1,53492,'/private/tmp/shared/target/debug/overseerd shim /var/folders/fixture/T/.tmp4AP437/runs/r2/p1',checkout+'/tui'],
 [53494,53492,53494,'/bin/sh -c while read l; do echo got; done','/private/var/folders/fixture/T/.tmp4AP437/worktrees/agent'],
 [800,1,800,'/Applications/Overseer.app/overseerd-darwin-arm64 serve','/Users/owner'],
 [900,1,900,'/private/tmp/shared/target/debug/overseerd serve',checkout],
 [901,1,901,'/bin/sh -c /private/tmp/overseerd shim /unmarked',checkout],
 [902,1,902,'/private/tmp/shared/target/debug/overseerd serve',checkout+'-other'],
 [903,1,903,'/private/tmp/shared/target/debug/overseerd shim /private/tmp/ovs-foreign/runs/x',checkout],
 [904,903,904,'/bin/sh -c foreign-child','/var/folders/unmarked'],
 [905,1,905,'/private/tmp/shared/target/debug/overseerd shim /private/tmp/ovs-unknown/runs/x',checkout],
 [906,1,906,'/Applications/overseerd shim /unmarked',checkout],
];
const ps=[[own,1,own,'node fixture',checkout],...rows].map(([pid,ppid,pgid,cmd])=>`${pid} ${ppid} ${pgid} ${process.getuid()} S Thu Nov  5 11:17:38 2026 ${cmd}`).join('\n');
const cwd=[[own,1,own,'',checkout],...rows].map(([pid,,,,dir])=>`p${pid}\nn${dir}`).join('\n');
const sandboxExports={},context={module:{exports:sandboxExports},process,Buffer,Set,Map,Date,console,SharedArrayBuffer,Int32Array,Atomics,require:name=>name==='child_process'?{spawnSync:cmd=>({status:0,stdout:cmd==='ps'?ps:cwd})}:name==='fs'?{existsSync:()=>true,readFileSync:file=>{if(file.includes('ovs-foreign/'))return JSON.stringify({run:'other',pid:999});throw Error('no mark');}}:require(name)};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../processes.js'),'utf8'),context);
const found=context.module.exports.leftovers({baseline,since,run:'ta-own',checkout});
assert.deepStrictEqual(Array.from(found.ours,p=>p.pid).sort((a,b)=>a-b),[905,906,34893,34914,53492,53494]);
assert(found.ours.every(p=>p.sourceOwned===true),'source proof propagates to real fixture children outside checkout');
assert.deepStrictEqual(Array.from(found.others,p=>p.pid).sort((a,b)=>a-b),[903,904]);
assert(!found.ours.some(p=>[800,900,901,902,903,904].includes(p.pid)),'production, baseline, shell-text, sibling checkout and foreign marker are untouched');
console.log('Source-owned debug daemon/shim cleanup recognizes real TUI orphan shapes and preserves production/baseline/foreign processes PASS');
