// Exact native engine rejection, without launching or installing an extension.
const assert=require('assert'),Module=require('module'),load=Module._load;
let localInstallFailure;
try{
 Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
 ({localInstallFailure}=require('../../extension/src/standalone-extensions'));
}finally{Module._load=load;}
const actual="Unable to install extension 'overseer-fixture.local-incompatible' as it is not compatible with VSCodium '1.143.17183'.";
assert.equal(localInstallFailure(new Error(actual)).message,"The extension could not install in Overseer: Unable to install extension 'overseer-fixture.local-incompatible' as it is not compatible with Overseer '1.143.17183'.");
const named="Unable to install extension 'publisher.vscodium-tools' as it is not compatible with VSCodium '1.143.17183'.";
assert(localInstallFailure(new Error(named)).message.includes("'publisher.vscodium-tools'"));
for(const message of ["Cannot read /private/fixture/VSCodium.vsix","Extension 'VSCodium.helper' failed","not compatible with VSCodium metadata","network unavailable"])assert.equal(localInstallFailure(new Error(message)).message,'The extension could not install in Overseer: '+message);
console.log('engine error uses Overseer while preserving ids paths and unrelated causes: PASS');
