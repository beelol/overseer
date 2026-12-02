// Exercise the actual scenario helper with mocks; no browser, account or process starts. The
// Accounts side bar is the one accounts tree (a webview view): an account's
// menu opens from its own row's "More actions" button, once that exact row is there, and the
// helper waits for the menu itself before going on.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(path.join(__dirname,'../ui/scenario-accounts.js'),'utf8');
const start=source.indexOf('    const openAccountMenu ='),end=source.indexOf('    const menuEntries =',start);
assert(start>=0&&end>start);
(async()=>{
 const calls=[];
 const af={waitFor:async(probe,timeout,label)=>{calls.push({kind:'wait',probe,label});assert.equal(timeout,10000);return true;},eval:async code=>{calls.push({kind:'eval',code});return true;}};
 const helper=vm.runInNewContext(`(()=>{${source.slice(start,end)};return openAccountMenu})()`,{af,JSON,Math});
 await helper('Work ChatGPT');
 assert.equal(calls[0].kind,'wait'); assert(calls[0].probe.includes('"Work ChatGPT"') && calls[0].probe.includes('.atree-row.atree-account'),'the exact account row first');
 assert.equal(calls[1].kind,'eval'); assert(calls[1].code.includes(".querySelector('.atree-more').click()") && calls[1].code.includes('"Work ChatGPT"'),'its own More actions button');
 assert(calls[2].label.startsWith('account menu'),'the menu itself must show');
 const original=af.waitFor;af.waitFor=async(probe,timeout,label)=>{if(label.startsWith('account Work'))throw Error('no row');return original(probe,timeout,label);};
 const before=calls.filter(c=>c.kind==='eval').length;
 await assert.rejects(()=>helper('Work ChatGPT'),/no row/);
 assert.equal(calls.filter(c=>c.kind==='eval').length,before,'no row: no menu is opened');
 console.log('Accounts menu helper opens the exact row\'s own menu in the one accounts tree PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
