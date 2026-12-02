// Explicit isolated benchmark CLI. It runs the one STANDALONE-AC-10 driver,
// test/standalone/scenario-benchmark.js: the same quiet native launcher and private environment
// for both applications, alternating fresh fixtures, and the 20% regression / owner-exception rule.
//   node standalone/benchmark.js --root BUILD_ROOT --stock STOCK.app --output DIR [--samples N]
const path=require('path');
const argv=process.argv.slice(2),value=flag=>{const at=argv.indexOf(flag);return at>=0?argv[at+1]:undefined;};
const root=value('--root'),stock=value('--stock'),output=value('--output'),samples=Number(value('--samples')||5);
if(!root||!stock||!output)throw Error('Supply isolated build root, same-pin stock app and report output.');
if(!Number.isSafeInteger(samples)||samples<3||samples>20)throw Error('Use 3–20 explicit cold samples.');
process.env.OVERSEER_BENCH_STOCK_APP=path.resolve(stock);delete process.env.OVERSEER_BENCH_STOCK_ARCHIVE;
require('../test/standalone/scenario-benchmark').run({build:path.resolve(root),runs:samples,output:path.resolve(output)}).then(({result,exitCode})=>{
 if(result.failure)console.error(result.failure.message);
 if(exitCode===2)console.error('A measured regression exceeds 20%; an owner-approved exception with a profile is required.');
 process.exitCode=exitCode;
},error=>{console.error(error.message);process.exitCode=1;});
