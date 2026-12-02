'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),{syncBuiltinESMExports}=require('node:module');
const moduleUrl=require('node:url').pathToFileURL(path.resolve(__dirname,'../../phone/scripts/rule-check-runner.mjs')).href;
async function fixture(t,spawn){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'rule-runner-contract-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const original={spawn:cp.spawnSync,exit:process.exit,code:process.exitCode,log:console.log,error:console.error},logs=[];
 cp.spawnSync=spawn;syncBuiltinESMExports();console.log=(...args)=>logs.push(args.join(' '));console.error=(...args)=>logs.push(args.join(' '));
 t.after(()=>{cp.spawnSync=original.spawn;syncBuiltinESMExports();process.exit=original.exit;process.exitCode=original.code;console.log=original.log;console.error=original.error;});
 const api=await import(moduleUrl);return{root,logs,...api};
}
function suite(root,name,extra={}){const dir=path.join(root,name);return{label:name,probeRoots:[dir],seed:own=>{own(dir);fs.writeFileSync(path.join(dir,'probe'),'owned');},checkSeeded:result=>assert.equal(result.status,1),finish:problems=>assert.deepEqual(problems,[]),...extra};}
test('real runner shares two original lint calls and cleans both suites before their clean assertions',async t=>{
 let calls=0,finished=0;const roots=[];
 const f=await fixture(t,(cmd,args)=>{assert.equal(cmd,'npm');assert.deepEqual(args,['run','lint','--silent','--','--format','json']);calls++;assert(roots.every(dir=>fs.existsSync(dir)===(calls===1)));return{status:calls===1?1:0,stdout:'[]',stderr:''};});
 const suites=['platform','tokens'].map(name=>suite(f.root,name,{finish:problems=>{assert.deepEqual(problems,[]);finished++;}}));roots.push(...suites.flatMap(s=>s.probeRoots));
 const listeners=process.listenerCount('SIGINT');assert.equal(await f.runRuleChecks(suites),true);assert.equal(calls,2);assert.equal(finished,2);assert.equal(process.listenerCount('SIGINT'),listeners);
});
test('spawn errors, invalid JSON and interrupted lint cannot pass and leave no owned probes',async t=>{
 let reply;const f=await fixture(t,()=>reply);
 for(const value of [{error:Error('fixture spawn failed')},{status:1,stdout:'invalid JSON',stderr:''},{status:null,signal:'SIGTERM',stdout:'[]',stderr:''}]){
  reply=value;const s=suite(f.root,'probe');assert.equal(await f.runRuleChecks([s]),false);assert(!fs.existsSync(s.probeRoots[0]));
 }
});
test('partial seeding cleans only created roots while stale and replaced roots remain untouched',async t=>{
 let during;const f=await fixture(t,()=>{during?.();return{status:1,stdout:'[]',stderr:''};});
 const first=suite(f.root,'first'),second=suite(f.root,'second',{seed:own=>{own(path.join(f.root,'second'));throw Error('partial seed');}});
 assert.equal(await f.runRuleChecks([first,second]),false);assert(!fs.existsSync(first.probeRoots[0]));assert(!fs.existsSync(second.probeRoots[0]));
 const stale=suite(f.root,'stale');fs.mkdirSync(stale.probeRoots[0]);fs.writeFileSync(path.join(stale.probeRoots[0],'keep'),'existing');assert.equal(await f.runRuleChecks([stale]),false);assert.equal(fs.readFileSync(path.join(stale.probeRoots[0],'keep'),'utf8'),'existing');
 const replaced=suite(f.root,'replaced');during=()=>{fs.renameSync(replaced.probeRoots[0],path.join(f.root,'moved-owned'));fs.mkdirSync(replaced.probeRoots[0]);fs.writeFileSync(path.join(replaced.probeRoots[0],'keep'),'replacement');};
 assert.equal(await f.runRuleChecks([replaced]),false);assert.equal(fs.readFileSync(path.join(replaced.probeRoots[0],'keep'),'utf8'),'replacement');
});
test('SIGINT cleanup requests130 and removes its handler and owned roots',async t=>{
 const f=await fixture(t,()=>assert.fail('lint must not run after interruption'));let status;
 process.exit=code=>{status=code;throw Error('interrupted fixture');};
 const s=suite(f.root,'signal',{seed:own=>{own(path.join(f.root,'signal'));process.emit('SIGINT');}}),listeners=process.listenerCount('SIGINT');
 assert.equal(await f.runRuleChecks([s]),false);assert.equal(status,130);assert(!fs.existsSync(s.probeRoots[0]));assert.equal(process.listenerCount('SIGINT'),listeners);
});
test('suite and combined entry imports are inert',async()=>{
 const listeners=process.listenerCount('SIGINT'),code=process.exitCode;
 for(const name of ['check-platform-rule.mjs','check-token-rule.mjs','check-rules.mjs'])await import(require('node:url').pathToFileURL(path.resolve(__dirname,'../../phone/scripts',name)).href);
 assert.equal(process.listenerCount('SIGINT'),listeners);assert.equal(process.exitCode,code);
});
