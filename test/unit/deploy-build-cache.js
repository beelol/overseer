// Cache boundaries only: inert bytes are never installed or claimed as a VSIX.
const assert=require('assert'),fs=require('fs'),path=require('path'),os=require('os');
const cache=require('../../scripts/deploy-build-cache');
const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ovs-build-cache-')));fs.chmodSync(tmp,0o700);
let builds=0;const events=[];
const input={source:'a'.repeat(40),toolchain:'rust-a',profile:'release',lock:'lock-a',mode:0o755,helper:'one'};
const root=path.join(tmp,'cache'),artifact=path.join(tmp,'fixture.bytes');fs.writeFileSync(artifact,'inert cache unit bytes',{mode:0o600});
const run=(value=input)=>cache.build({root,input:value,note:event=>events.push(event),produce:commands=>{builds++;commands.push({command:'unit-producer',args:[]});return artifact;}});
try{
 const environment={HOME:'/isolated-home',PATH:'/tools',CODEX_TOOL_CALL_ID:'request-one',CODEX_OTHER_SETTING:'retained',RUSTFLAGS:'-C debuginfo=0',CARGO_PROFILE_RELEASE_OPT_LEVEL:'3'};
 const normalized=cache.buildEnvironment(environment),environmentKey=value=>cache.digest(cache.buildEnvironment(value));
 assert(!('CODEX_TOOL_CALL_ID' in normalized));assert.equal(normalized.CODEX_OTHER_SETTING,'retained');
 assert.equal(environmentKey(environment),environmentKey({...environment,CODEX_TOOL_CALL_ID:'request-two'}),'executor request identity must not force a rebuild');
 for(const [key,value] of [['RUSTFLAGS','-C debuginfo=1'],['CARGO_PROFILE_RELEASE_OPT_LEVEL','0'],['CODEX_OTHER_SETTING','different']])assert.notEqual(environmentKey(environment),environmentKey({...environment,[key]:value}),key+' remains a consumed identity input');
 run();assert.equal(builds,1);run();assert.equal(builds,1,'identical successful inputs reuse bytes');
 assert.equal(events[1].kind,'build-cache-hit');assert.deepEqual(events[1].actualCommands,[]);
 for(const field of ['source','toolchain','profile','lock','mode','helper'])run({...input,[field]:'changed'});
 assert.equal(builds,7,'every consumed identity dimension invalidates');
 const dir=path.join(root,cache.digest(input)),cached=path.join(dir,'artifact.vsix');
 fs.appendFileSync(cached,'corrupt');run();assert.equal(builds,8,'changed bytes rebuild');
 fs.chmodSync(cached,0o400);run();assert.equal(builds,9,'changed mode rebuilds');
 fs.unlinkSync(cached);fs.symlinkSync(artifact,cached);run();assert.equal(builds,10,'symlink cannot be reused');
 fs.unlinkSync(cached);const linked=path.join(tmp,'linked.bytes');fs.copyFileSync(artifact,linked);fs.linkSync(linked,cached);run();assert.equal(builds,11,'hardlink cannot be reused');
 const receipt=path.join(dir,'receipt.json');const data=JSON.parse(fs.readFileSync(receipt));data.schema=99;fs.writeFileSync(receipt,JSON.stringify(data));run();assert.equal(builds,12,'unknown receipts rebuild');
 const failure={...input,source:'failed'};assert.throws(()=>cache.build({root,input:failure,produce:()=>{throw Error('real build failed');}}),/real build failed/);
 assert.equal(cache.read(root,cache.digest(failure)),null,'failed build never qualifies');
 assert.equal(fs.readdirSync(root).filter(n=>n.startsWith('.partial-')).length,0,'atomic publication leaves no staging files');
 const logged={kind:'build-cache-miss',key:'a'.repeat(64),actualCommands:[{command:'npm',args:['ci']}]};
 assert.deepEqual(cache.receiptLines('packaged progress\r\x1b[?25hdeploy build receipt '+JSON.stringify(logged)+'\x1b[0m\n'),[logged],'progress/cursor prefix retains actual record');
 assert.deepEqual(cache.receiptLines('ordinary package output\n'),[]);
 assert.throws(()=>cache.receiptLines('progress deploy build receipt {invalid}\n'),SyntaxError,'malformed marker fails rather than silently skipping');
 const unsafe=path.join(tmp,'unsafe');fs.symlinkSync(root,unsafe);assert.throws(()=>cache.build({root:unsafe,input,produce:()=>artifact}),/Private canonical/);
 assert.equal(JSON.parse(fs.readFileSync(receipt)).commands[0].command,'unit-producer');
 // Production's binaries travel beside the VSIX as one tar (scripts/deploy), checked the same way.
 const tarInput={...input,source:'with-binaries'},tar=path.join(tmp,'binaries.bytes');fs.writeFileSync(tar,'inert binaries tar',{mode:0o600});let tarBuilds=0;
 const both=()=>cache.build({root,input:tarInput,produce:()=>{tarBuilds++;return{vsix:artifact,binaries:tar};}});
 const first=both(),second=both();assert.equal(tarBuilds,1,'a hit reuses both artifacts');assert.equal(fs.readFileSync(second.binaries,'utf8'),'inert binaries tar');assert.equal(fs.readFileSync(second.vsix,'utf8'),'inert cache unit bytes');assert.equal(first.binaries,tar);
 fs.appendFileSync(second.binaries,'corrupt');both();assert.equal(tarBuilds,2,'changed binaries rebuild');
 console.log('ok deploy exact build cache: successful reuse, all identity dimensions, bytes/modes, links, schema, failure and atomic cleanup');
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
