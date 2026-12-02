// RFC AC149: nearest-rank p95 over ten file-write-to-review/chat arrangement times.
// Optional glyph capture bounds are separate diagnostics. Never trim slow samples.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
function validSample(sample) {
  return !!(sample&&typeof sample.runId==='string'&&sample.runId&&digest(sample.vsixSha256)&&Number.isFinite(sample.writtenMs)&&Number.isFinite(sample.shownMs)&&sample.shownMs>=sample.writtenMs&&Number.isFinite(sample.lagMs)&&sample.lagMs>=0&&sample.lagMs===Math.round(sample.shownMs-sample.writtenMs)&&sample.targetBound&&sample.fileHasExpectedContent&&sample.layoutValid&&sample.prerequisites&&sample.childOk===true);
}
function validGlyphSample(sample) {
  const g=sample?.glyphBound;
  const observation=o=>o&&o.runId===sample.runId&&o.path==='perm.txt'&&o.text==='allowed'&&o.hitInside===true&&o.rect&&['left','top','width','height'].every(k=>Number.isFinite(o.rect[k]))&&o.rect.width>0&&o.rect.height>0;
  return !!(validSample(sample)&&sample.glyphRequested===true&&sample.artifactVerified===true&&g&&g.kind==='screenshot_capture_complete_upper_bound'&&g.runId===sample.runId&&g.path==='perm.txt'&&g.text==='allowed'&&g.frameVisible===true&&g.frameVisibleAfter===true&&observation(g.before)&&observation(g.after)&&Number.isFinite(g.captureStartedMs)&&Number.isFinite(g.captureCompletedMs)&&g.captureStartedMs>=sample.writtenMs&&g.captureCompletedMs>=g.captureStartedMs&&Number.isFinite(g.upperBoundMs)&&g.upperBoundMs>=0&&g.upperBoundMs===g.captureCompletedMs-sample.writtenMs&&g.screenshot&&g.screenshot.path==='first-edit-glyph-bound.png'&&digest(g.screenshot.sha256)&&Number.isSafeInteger(g.screenshot.bytes)&&g.screenshot.bytes>8);
}
function verifyArtifact(sample,evidenceDir) {
  try {
    const shot=sample?.glyphBound?.screenshot;
    if(shot?.path!=='first-edit-glyph-bound.png'||!digest(shot.sha256))return false;
    const file=path.join(evidenceDir,shot.path);
    if(fs.lstatSync(file).isSymbolicLink())return false;
    const bytes=fs.readFileSync(file);
    return bytes.length===shot.bytes&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&crypto.createHash('sha256').update(bytes).digest('hex')===shot.sha256;
  } catch {return false;}
}
function summarize(samples) {
  const complete=samples.length===10&&samples.every(validSample)&&new Set(samples.map(s=>s.vsixSha256)).size===1;
  const p95=values=>values.slice().sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
  const p95Ms=complete?p95(samples.map(s=>s.lagMs)):null;
  const passed=complete&&p95Ms<400;
  const glyphRequested=samples.some(s=>s?.glyphRequested===true);
  const glyphComplete=complete&&samples.every(validGlyphSample);
  const glyphP95=glyphComplete?p95(samples.map(s=>s.glyphBound.upperBoundMs)):null;
  return {count:samples.length,complete,p95Ms,thresholdMs:400,measurement:'file_write_to_review_chat_arrangement',passed,
    glyph:{requested:glyphRequested,complete:glyphComplete,p95UpperBoundMs:glyphP95,measurement:'screenshot_capture_complete_upper_bound',requiresVisualInspection:true,outcome:!glyphRequested?'not_requested':!glyphComplete?'incomplete':glyphP95<400?'bound_met':'inconclusive_for_precise_first_paint'}};
}
function cleanExit(run,proof) { return !!proof && !proof.error && run.status === 0 && !run.signal && !run.error && Array.isArray(proof.checks) && proof.checks.length > 0 && proof.checks.every(check=>check.ok === true); }
module.exports={summarize,validSample,validGlyphSample,verifyArtifact,cleanExit};
