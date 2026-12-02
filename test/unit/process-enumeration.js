// Release cleanup must fail when the OS census is unavailable or incomplete.
const assert=require('assert'),Module=require('module');
const original=Module._load;let answer;
Module._load=function(name,...args){return name==='child_process'?{spawnSync:()=>answer}:original.call(this,name,...args)};
const processes=require('../processes');Module._load=original;
const own=`${process.pid} 1 ${process.pid} ${process.getuid()} S Thu Nov  5 10:30:00 2026 node fixture\n`;
const cwd=`p${process.pid}\nn/private/tmp/fixture\n`;
for(const [label,reply] of [
 ['missing executable',{error:Error('ENOENT'),status:null,stdout:''}],
 ['permission failure',{status:1,stdout:''}],
 ['partial failed output',{status:1,stdout:own+cwd}],
 ['signal',{status:null,signal:'SIGTERM',stdout:own+cwd}],
 ['empty successful output',{status:0,stdout:''}],
 ['unrecognized successful output',{status:0,stdout:'not a process census\n'}],
]){
 answer=reply;assert.throws(()=>processes.list(),/Cannot verify test-process cleanup/,label+' ps');
 assert.throws(()=>processes.cwds(),/Cannot verify test-process cleanup/,label+' lsof');
 assert.throws(()=>processes.leftovers({baseline:new Set(),since:0,run:'fixture',checkout:'/private/tmp/fixture'}),/Cannot verify test-process cleanup/,label+' must not report zero leftovers');
}
answer={status:0,stdout:own};assert.equal(processes.list()[0].pid,process.pid);
answer={status:0,stdout:cwd};assert.equal(processes.cwds().get(process.pid),'/private/tmp/fixture');
console.log('Process cleanup fails closed on unavailable, partial, signalled, empty and unparsable OS enumeration PASS');

const zombie=`999991 1 999991 ${process.getuid()} Z+ Thu Nov  5 10:30:00 2026 /private/tmp/overseerd shim /fixture\n`;
const namedDefunct=`999992 1 999992 ${process.getuid()} S Thu Nov  5 10:30:00 2026 <defunct>\n`;
answer={status:0,stdout:own+zombie+namedDefunct};
assert.deepStrictEqual(processes.list().map(p=>p.pid),[process.pid,999992]);
assert.strictEqual(processes.list()[1].state,'S','command text alone must never erase live work');
answer={status:0,stdout:own.replace(' S Thu',' Z Thu')};
assert.throws(()=>processes.list(),/did not enumerate this process/,'impossible dead self cannot satisfy strict live self observation');
console.log('Process census excludes only OS-state zombies and retains live processes named defunct PASS');

const originalKill=process.kill;let calls=0;
try {process.kill=()=>{calls++;};assert.deepStrictEqual(processes.stop([{pid:999991,state:'Z+'}],0),[]);assert.strictEqual(calls,0,'stop never signals a certified zombie');}
finally{process.kill=originalKill;}
