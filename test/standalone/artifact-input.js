// Functional native checks can precede release qualification only with explicit dev inputs.
// This never creates a release receipt or marks an unqualified build as a release.
const assert=require('assert'),fs=require('fs'),path=require('path');
const shell=require('../../standalone/shell');
const reader=require('../../standalone/shared-receipt-reader');
const receipts=require('../../standalone/full-receipt');

async function artifactInput(built,env){
  const mode=env.OVERSEER_NATIVE_DEVELOPMENT_CHECK;
  assert(mode===undefined||mode==='1','Development verification must be explicitly set to1 or omitted.');
  const sharedRoot=env.OVERSEER_SHARED_SOURCE_ROOT;
  const {api}=reader.load(sharedRoot),consumer=receipts.createConsumer(sharedRoot);
  let artifact;
  if(mode==='1'){
    assert(!env.OVERSEER_SHARED_GATE_RECEIPT,'Do not mix development-only checks with a qualified release receipt.');
    assert(built.connection==='isolated'&&built.distribution==='development','Development checks require an isolated development app.');
    shell.assertStandaloneRoot(path.dirname(built.app));
    assert(fs.realpathSync(built.app)===built.app,'Development app cannot redirect through a symlink.');
    const file=env.OVERSEER_TEST_UI_VSIX;
    assert(typeof file==='string'&&path.isAbsolute(file)&&fs.realpathSync(file)===file,'Supply an explicit canonical development VSIX.');
    const observed=await api.artifact(file);
    assert(observed.containerSha256===built.vsixSha256,'Development VSIX differs from the assembled app.');
    const sourceCommit=built.recipeCommit||built.overseerCommit;
    assert(/^[a-f0-9]{40}$/.test(sourceCommit||''),'Development assembly needs its exact recipe commit.');
    // Recheck the complete installed payload, executable and actual upstream identity.
    const binding=consumer.binding(built,observed,{
      nativePaths:['package.json','product.json'],vsixMembers:['extension/package.json'],
      driverPaths:['test/standalone/artifact-input.js'],
    },path.resolve(__dirname,'../..'));
    artifact={...observed,file,sourceCommit,recipeSourceCommit:sourceCommit,payloadSourceStatus:built.payloadProvenance?.status||'unqualified',kind:'isolated-development-artifact',releaseQualified:false,binding};
  }else{
    artifact=await consumer.qualifiedArtifact(env.OVERSEER_SHARED_GATE_RECEIPT,sharedRoot);
    artifact={...artifact,kind:'qualified-release-artifact',releaseQualified:true};
  }
  assert(env.OVERSEER_TEST_UI_VSIX&&fs.realpathSync(env.OVERSEER_TEST_UI_VSIX)===artifact.file&&built.vsixSha256===artifact.containerSha256&&built.overseerCommit===artifact.sourceCommit,'Exact artifact/source must be the native build input.');
  return{artifact,observedPayload:consumer.bundledPayload(built,artifact),shared:api};
}
module.exports={artifactInput};
