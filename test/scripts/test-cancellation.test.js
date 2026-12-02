'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {cancel,descendants}=require('../../scripts/test-cancellation');
const processRow=(pid,ppid,extra={})=>({pid,ppid,start:10000,...extra});
const before={baseline:new Set([1,9,10]),since:10000};
test('only fresh nonbaseline runner descendants belong to cancellation',()=>{
 const found=descendants([processRow(10,9),processRow(11,10),processRow(12,11),processRow(13,9),processRow(14,10,{start:1000}),processRow(1,10)],{pid:10,...before});
 assert.deepEqual(found.map(p=>p.pid),[11,12]);
});
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cancel-census-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let live=[processRow(10,9),processRow(11,10),processRow(12,11)],orphans=[processRow(20,1,{root:'/tmp/ours'}),processRow(21,1,{root:'/tmp/foreign'}),processRow(22,1,{root:'/tmp/deleted'}),processRow(23,1,{cwd:dir}),processRow(24,1,{cwd:dir+'-other'})];
 const killed=[];const processes={list:()=>live,cwds:()=>new Map([[10,dir]]),folderMark:r=>r==='/tmp/ours'?{run:'ta-10-own'}:r==='/tmp/foreign'?{run:'ta-999-other'}:null,
 leftovers:()=>({ours:orphans,others:[processRow(999,1)]}),stop:rows=>{killed.push(...rows.map(p=>p.pid));live=live.filter(p=>!rows.some(r=>r.pid===p.pid));orphans=orphans.filter(p=>!rows.some(r=>r.pid===p.pid));}};
 return{processes,killed,options:{processes,before,pid:10,run:'ta-10-own',checkout:dir,signal:'SIGINT',output:path.join(dir,'cleanup.json')}};
}
test('cancel reaps descendants and exactly marked orphans; preserves foreign/deleted unknown roots',t=>{
 const f=fixture(t),report=cancel(f.options);assert.equal(report.complete,false);assert.deepEqual(report.uncertain.map(p=>p.pid),[21,22,24]);assert.deepEqual(f.killed.sort((a,b)=>a-b),[11,12,20,23]);assert.deepEqual(report.ownedProcesses,[]);assert.equal(JSON.parse(fs.readFileSync(f.options.output)).signal,'SIGINT');
});
test('missing ps/lsof census remains unqualified and kills nothing',t=>{
 const f=fixture(t);f.processes.cwds=()=>{throw Error('lsof denied')};const result=cancel(f.options);assert.equal(result.complete,false);assert.match(result.error,/lsof denied/);assert.deepEqual(f.killed,[]);
});
test('signal before baseline never enumerates or stops another run',t=>{
 const f=fixture(t);f.processes.list=()=>{throw Error('must not enumerate')};const result=cancel({...f.options,before:undefined});assert.equal(result.beforeBaseline,true);assert.equal(result.complete,false);assert.deepEqual(f.killed,[]);
});
test('survivors and census self-observation failure cannot become successful cleanup',t=>{
 const f=fixture(t);f.processes.stop=()=>{};assert.equal(cancel(f.options).complete,false);
 f.processes.list=()=>[processRow(11,1)];assert.match(cancel(f.options).error,/did not observe/);
});
test('fresh identified descendants remain owned after reparenting; reused identities are excluded',t=>{
 const f=fixture(t);let n=0;f.processes.list=()=>++n===1?[processRow(10,9),processRow(50,10,{cmd:'child'})]:[processRow(10,9),processRow(50,1,{cmd:'child'})];
 f.processes.leftovers=()=>({ours:[],others:[]});f.processes.stop=()=>{};
 const report=cancel(f.options);assert.equal(report.complete,false);assert.deepEqual(report.ownedProcesses.map(p=>p.pid),[50]);assert(report.censuses.every(c=>c.ps.selfObserved&&c.lsof.selfObserved));
 n=0;f.processes.list=()=>++n===1?[processRow(10,9),processRow(50,10,{cmd:'child'})]:[processRow(10,9),processRow(50,1,{cmd:'owner reused pid',start:20000})];
 assert.equal(cancel(f.options).complete,true);
});

test('deleted Rust TempDir with exact checkout cwd remains uncertain without marker proof',t=>{
 const f=fixture(t);f.processes.list=()=>[processRow(10,9)];f.processes.leftovers=()=>({ours:[processRow(31,1,{root:'/private/tmp/ovs-rust-deleted',cwd:f.options.checkout,cmd:'/private/tmp/shared-target/overseerd shim /private/tmp/ovs-rust-deleted'})],others:[]});
 const result=cancel(f.options);assert.equal(result.complete,false);assert.deepEqual(result.ownedProcesses,[]);assert.deepEqual(result.uncertain.map(p=>p.pid),[31]);assert.deepEqual(f.killed,[]);
});

test('classifier-certified source-owned root is reaped while unknown root remains uncertain',t=>{
 const f=fixture(t);let remaining=[processRow(70,1,{root:'/tmp/ovs-deleted',cwd:'/outside',sourceOwned:true}),processRow(71,1,{root:'/tmp/ovs-unknown',cwd:f.options.checkout})];
 f.processes.list=()=>[processRow(10,9)];f.processes.leftovers=()=>({ours:remaining,others:[]});f.processes.stop=rows=>{f.killed.push(...rows.map(p=>p.pid));remaining=remaining.filter(p=>!rows.some(r=>r.pid===p.pid));};
 const report=cancel(f.options);assert.deepEqual(f.killed,[70]);assert.equal(report.complete,false);assert.deepEqual(report.uncertain.map(p=>p.pid),[71]);
});
