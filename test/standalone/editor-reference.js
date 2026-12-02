// Explicit official comparison only. Never a fallback for the native entry.
const assert=require('assert'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function referenceInput(env){
 assert(!env.OVERSEER_STANDALONE_TEST_BUILD&&!env.OVERSEER_STANDALONE_ROOT,'official editor entry refuses a standalone artifact');
 assert(env.OVERSEER_UI_FOREGROUND!=='1'&&env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS!=='1','official editor reference requires the hidden fixture');
 const app='/Applications/Visual Studio Code.app',code=path.join(app,'Contents/Resources/app/bin/code');
 assert(!env.OVERSEER_CODE||env.OVERSEER_CODE===code,'actual official Code required');
 const file=env.OVERSEER_EDITOR03_REFERENCE_VSIX,digest=env.OVERSEER_EDITOR03_REFERENCE_SHA256,source=env.OVERSEER_EDITOR03_REFERENCE_SOURCE;
 assert(typeof file==='string'&&path.isAbsolute(file)&&file.startsWith('/private/tmp/')&&/^[a-f0-9]{64}$/.test(digest||'')&&/^[a-f0-9]{40}$/.test(source||''),'explicit private reference VSIX, digest and source required');
 assert(fs.realpathSync(file)===file&&fs.lstatSync(file).isFile()&&!fs.lstatSync(file).isSymbolicLink(),'reference artifact must be a canonical private file');
 assert.strictEqual(sha(file),digest,'reference VSIX digest differs before Session');
 const artifact=await require('../../standalone/shared-receipt-reader').load(env.OVERSEER_SHARED_SOURCE_ROOT).api.artifact(file);
 assert.strictEqual(artifact.containerSha256,digest,'reference reader digest differs');
 const product=path.join(app,'Contents/Resources/app/product.json'),pkg=path.join(app,'Contents/Resources/app/package.json');
 return{vsix:file,code,artifact,built:{officialReference:true,app,overseerCommit:source,vsixSha256:digest},editor:{version:JSON.parse(fs.readFileSync(pkg)).version,commit:JSON.parse(fs.readFileSync(product)).commit,hashes:{package:sha(pkg),product:sha(product)}}};
}
function bindInstalled(s,artifact){
 const folders=fs.readdirSync(s.extensions).filter(name=>name.startsWith('beelol.overseer-'));assert.strictEqual(folders.length,1,'one exact private reference extension required');
 const installed=path.join(s.extensions,folders[0]);assert(fs.realpathSync(installed)===installed,'installed reference cannot redirect');
 return ['src/command-center.js','src/primary-editor.js','src/arrangement.js','src/review.js','src/daemon-client.js','media/conversation.js','media/run-panel.js','bin/overseerd-darwin-arm64'].map(file=>{
  const expected=artifact.members.find(member=>member.path==='extension/'+file),observed=sha(path.join(installed,file));assert(expected&&observed===expected.sha256,'installed official reference differs: '+file);return{path:file,sha256:observed};
 });
}
function diagnosticIdentity(owner,observerPid,official){
 assert(Number.isSafeInteger(observerPid)&&observerPid>1,'actual fixture observer PID required');
 assert(official?owner==='':/^[a-f0-9]{24}$/.test(owner||''),'actual host-specific primary marker required');
 return{owner,observerPid,...(official?{client:'official-vscode'}:{})};
}
module.exports={referenceInput,bindInstalled,diagnosticIdentity};
