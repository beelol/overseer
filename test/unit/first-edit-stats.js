const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto');
const {summarize,validSample,validGlyphSample,verifyArtifact,cleanExit}=require('../ui/first-edit-stats');
const sample=lagMs=>({lagMs,writtenMs:1000,shownMs:1000+lagMs,runId:'fixture-run',vsixSha256:'a'.repeat(64),targetBound:true,fileHasExpectedContent:true,layoutValid:true,prerequisites:true,childOk:true,glyphRequested:false});
const fast=Array.from({length:10},(_,i)=>sample(100+i));
assert.equal(summarize(fast).p95Ms,109);assert(summarize(fast).passed,'arrangement needs no glyph screenshot');
assert.equal(summarize(fast).measurement,'file_write_to_review_chat_arrangement');
assert.equal(summarize(fast).glyph.outcome,'not_requested');
assert.equal(summarize([...fast.slice(0,9),sample(900)]).p95Ms,900,'one slow arrangement observation must not be trimmed');
assert(!summarize([...fast.slice(0,9),sample(900)]).passed);
assert(!summarize([...fast.slice(0,9),sample(400)]).passed,'strictly under400ms');
assert.equal(summarize(fast.slice(1)).p95Ms,null,'incomplete batch cannot produce a passing p95');
assert(!summarize([...fast,sample(1)]).passed,'exactly ten samples required');
for(const mutate of [s=>s.lagMs=-1,s=>s.lagMs=1,s=>s.shownMs=null,s=>s.targetBound=false,s=>s.fileHasExpectedContent=false,s=>s.layoutValid=false,s=>s.prerequisites=false,s=>s.childOk=false,s=>s.runId='',s=>s.vsixSha256='c'.repeat(64)]){
 const bad=sample(100);mutate(bad);assert(!summarize([...fast.slice(0,9),bad]).passed,'invalid identity/content/layout/time/package/exit cannot pass');
}
const observation=()=>({runId:'fixture-run',path:'perm.txt',text:'allowed',hitInside:true,rect:{left:10,top:20,width:50,height:18}});
const withGlyph=(s,bound)=>({...s,glyphRequested:true,artifactVerified:true,glyphBound:{kind:'screenshot_capture_complete_upper_bound',runId:s.runId,path:'perm.txt',text:'allowed',before:observation(),after:observation(),frameVisible:true,frameVisibleAfter:true,captureStartedMs:1001,captureCompletedMs:1000+bound,upperBoundMs:bound,screenshot:{path:'first-edit-glyph-bound.png',sha256:'b'.repeat(64),bytes:100}}});
const glyphFast=fast.map(s=>withGlyph(s,200));
assert(summarize(glyphFast).passed);assert.equal(summarize(glyphFast).glyph.outcome,'bound_met');
assert(summarize(glyphFast).glyph.requiresVisualInspection,'artifact hash alone is not pixel proof');
const glyphSlow=fast.map(s=>withGlyph(s,700));
assert(summarize(glyphSlow).passed,'slow optional glyph bound cannot replace the RFC arrangement gate');
assert.equal(summarize(glyphSlow).p95Ms,109);assert.equal(summarize(glyphSlow).glyph.p95UpperBoundMs,700);assert.equal(summarize(glyphSlow).glyph.outcome,'inconclusive_for_precise_first_paint');
for(const mutate of [s=>delete s.glyphBound,s=>s.artifactVerified=false,s=>s.glyphBound.kind='first_paint',s=>s.glyphBound.before.runId='other',s=>s.glyphBound.after.path='other.txt',s=>s.glyphBound.after.text='stale',s=>s.glyphBound.before.hitInside=false,s=>s.glyphBound.after.rect.width=0,s=>s.glyphBound.frameVisibleAfter=false,s=>s.glyphBound.upperBoundMs=1,s=>s.glyphBound.upperBoundMs=-1,s=>s.glyphBound.captureCompletedMs=s.glyphBound.captureStartedMs-1,s=>s.glyphBound.screenshot.path='../outside.png',s=>s.glyphBound.screenshot.sha256=null]){
 const bad=withGlyph(sample(100),200);mutate(bad);assert(validSample(bad));assert(!validGlyphSample(bad));
 const result=summarize([...glyphFast.slice(0,9),bad]);assert(result.passed);assert.equal(result.glyph.outcome,'incomplete');
}
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ovs-glyph-artifact-'));
try{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAioAAAAASUVORK5CYII=','base64');
 const s=withGlyph(sample(100),200),file=path.join(dir,s.glyphBound.screenshot.path);
 s.glyphBound.screenshot={path:'first-edit-glyph-bound.png',bytes:png.length,sha256:crypto.createHash('sha256').update(png).digest('hex')};
 assert(!verifyArtifact(s,dir));fs.writeFileSync(file,png);assert(verifyArtifact(s,dir));
 fs.writeFileSync(file,Buffer.concat([png,Buffer.from('changed')]));assert(!verifyArtifact(s,dir));
 fs.unlinkSync(file);fs.symlinkSync('/nonexistent',file);assert(!verifyArtifact(s,dir));
}finally{fs.rmSync(dir,{recursive:true,force:true});}
const proof={checks:[{ok:true}]};assert(cleanExit({status:0,signal:null},proof));
for(const run of [{status:1},{status:0,signal:'SIGTERM'},{status:0,error:'ETIMEDOUT'}])assert(!cleanExit(run,proof));
assert(!cleanExit({status:0},{checks:[{ok:false}]}));assert(!cleanExit({status:0},{checks:[]}));assert(!cleanExit({status:0},{...proof,error:'cleanup failure'}));
console.log('RFC arrangement ten-sample p95, exact package/content/exit gates and separate optional glyph diagnostics PASS');
