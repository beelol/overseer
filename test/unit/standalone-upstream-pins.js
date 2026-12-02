// Repeating one accepted archive must never manufacture two-release maintenance qualification.
const assert=require('assert');
const {validatePins,verifyStartupReceipt}=require('../../standalone/qualify-builds');
const current=require('../../standalone/base.json');
// Synthetic descriptors only; no claim that this fixture represents a published next release.
const next={...current,release:'1.144.1',sha256:'b'.repeat(64),codeOssCommit:'c'.repeat(40)};
assert.throws(()=>validatePins([current,current]),/distinct accepted/);
assert.throws(()=>validatePins([current,{...next,sha256:current.sha256}]),/distinct accepted/);
assert.throws(()=>validatePins([current,{...next,release:current.release}]),/distinct accepted/);
assert.throws(()=>validatePins([current,{...next,url:'http://example.invalid/fixture.zip'}]),/HTTPS/);
assert.throws(()=>validatePins([current,{...next,release:'../../outside'}]),/release, archive checksum/);
assert.throws(()=>validatePins([current,{...next,platform:'darwin-x64'}]),/same platform/);
assert.strictEqual(validatePins([current,next])[1],next);
// A genuine upstream rebuild can have a distinct release/archive with the same core commit.
assert.strictEqual(validatePins([current,{...next,codeOssCommit:current.codeOssCommit}]).length,2);
const artifact={overseerCommit:'a'.repeat(40),vsixSha256:'b'.repeat(64),base:{codeOssCommit:'d'.repeat(40),archiveSha256:'e'.repeat(64)}};
const startup={criterion:'STANDALONE-AC-02',artifactSource:artifact.overseerCommit,codeOssCommit:artifact.base.codeOssCommit,archiveSha256:artifact.base.archiveSha256,vsixSha256:artifact.vsixSha256,fixturePhasePassed:true,checks:[{passed:true}]};
assert.equal(verifyStartupReceipt(startup,artifact),1);
assert.throws(()=>verifyStartupReceipt({...startup,artifactSource:'c'.repeat(40)},artifact),/does not match/);
assert.throws(()=>verifyStartupReceipt({...startup,vsixSha256:'c'.repeat(64)},artifact),/does not match/);
assert.throws(()=>verifyStartupReceipt({...startup,codeOssCommit:'c'.repeat(40)},artifact),/does not match/);
assert.throws(()=>verifyStartupReceipt({...startup,archiveSha256:'f'.repeat(64)},artifact),/does not match/);
assert.throws(()=>verifyStartupReceipt({...startup,checks:[]},artifact),/did not pass/);
assert.throws(()=>verifyStartupReceipt({...startup,checks:[{passed:false}]},artifact),/did not pass/);
assert.throws(()=>verifyStartupReceipt({...startup,fixturePhasePassed:false},artifact),/did not pass/);
// Equality of two absent/invalid identities must never qualify startup evidence.
for(const field of ['artifactSource','vsixSha256','codeOssCommit','archiveSha256']){
 const mutate=invalid=>{const r={...startup,[field]:invalid},a={...artifact,base:{...artifact.base}};if(field==='artifactSource')a.overseerCommit=invalid;else if(field==='vsixSha256')a.vsixSha256=invalid;else a.base[field]=invalid;return[r,a];};
 for(const invalid of [undefined,'', 'not-a-qualified-digest'])assert.throws(()=>verifyStartupReceipt(...mutate(invalid)),/does not match/,'missing or malformed '+field+' must fail even on both sides');
}
console.log('standalone upstream pin and startup receipt guards: all passed');
