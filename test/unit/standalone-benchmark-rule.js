// STANDALONE-AC-10: the benchmark's statistics and its 20% regression / owner-exception rule.
const assert=require('assert'),{quantiles,ownerException,regressionVerdict,REGRESSION_LIMIT}=require('../standalone/benchmark-support');
assert.strictEqual(REGRESSION_LIMIT,1.2);
// Odd count: middle sample; nearest-rank p95 of seven is the slowest.
assert.deepStrictEqual(quantiles([700,100,300,200,600,500,400]),{n:7,median:400,p95:700,min:100,max:700});
// Even count: mean of the two middle samples.
assert.strictEqual(quantiles([4,1,3,2]).median,2.5);
assert.strictEqual(quantiles(Array.from({length:20},(_,i)=>i+1)).p95,19);
assert.strictEqual(quantiles([42]).p95,42);
for(const bad of [[],[1,NaN],[1,0],[1,-2],[1,undefined],'1,2'])assert.throws(()=>quantiles(bad),/complete positive/);
const rows=(startup,rss)=>startup.map((startupMs,i)=>({startupMs,idleRssBytes:rss[i]}));
const stock=rows([1000,1000,1000,1000,1000],[100,100,100,100,100]);
// Exactly 20% slower is allowed; the rule fails only above it.
let v=regressionVerdict({overseer:rows([1200,1200,1200,1200,1200],[120,120,120,120,120]),stock});
assert.strictEqual(v.verdict,'pass');assert.deepStrictEqual(v.exceeded,[]);assert.strictEqual(v.ownerException,null);
assert.deepStrictEqual(v.comparisons.map(c=>c.metric),['startupMedianMs','startupP95Ms','idleRssMedianBytes']);
// Each metric fails on its own: median startup, p95 startup (one slow outlier), idle memory.
v=regressionVerdict({overseer:rows([1300,1300,1300,1300,1300],[100,100,100,100,100]),stock});assert.deepStrictEqual(v.exceeded,['startupMedianMs','startupP95Ms']);assert.strictEqual(v.verdict,'regression');
v=regressionVerdict({overseer:rows([1000,1000,1000,1000,1900],[100,100,100,100,100]),stock});assert.deepStrictEqual(v.exceeded,['startupP95Ms']);assert.strictEqual(v.verdict,'regression');
v=regressionVerdict({overseer:rows([900,900,900,900,900],[121,121,121,121,121]),stock});assert.deepStrictEqual(v.exceeded,['idleRssMedianBytes']);assert.strictEqual(v.verdict,'regression');
// A named owner exception reports an exception, never a pass, and only when something exceeded.
v=regressionVerdict({overseer:rows([900,900,900,900,900],[121,121,121,121,121]),stock,exception:'  Owner accepted bundled daemon memory 2026-11-09  '});
assert.strictEqual(v.verdict,'exception');assert.strictEqual(v.ownerExceptionApplied,true);assert.strictEqual(v.ownerException,'Owner accepted bundled daemon memory 2026-11-09');
v=regressionVerdict({overseer:stock,stock,exception:'Owner accepted bundled daemon memory'});assert.strictEqual(v.verdict,'pass');assert.strictEqual(v.ownerExceptionApplied,false);
assert.strictEqual(ownerException(''),null);assert.strictEqual(ownerException(undefined),null);
for(const bad of ['yes','x'.repeat(501),'two\nlines here',7])assert.throws(()=>ownerException(bad),/owner exception/);
// Fails closed on missing or unpaired measurements.
assert.throws(()=>regressionVerdict({overseer:[],stock:[]}),/paired complete/);
assert.throws(()=>regressionVerdict({overseer:rows([1000],[100]),stock}),/paired complete/);
assert.throws(()=>regressionVerdict({overseer:[{startupMs:1000},...rows([1,1,1,1],[1,1,1,1])],stock}),/idle memory/);
console.log('Standalone benchmark medians, nearest-rank p95 and the 20% regression / owner-exception rule PASS');
