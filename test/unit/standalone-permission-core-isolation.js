// Entry refuses unsupported artifacts/source drift before any Session or daemon can exist.
const assert=require('assert'),Module=require('module'),cp=require('child_process');
const saved=process.env.OVERSEER_STANDALONE_TEST_BUILD,load=Module._load,stop=Error('stop at marked private Session');
let sessions=0,mode='isolated',distribution='development',matching=true;
const source='a'.repeat(40);
Module._load=function(name,parent,...args){
 if(parent?.filename.endsWith('/standalone/scenario-permission-core.js')){
  if(name==='../../standalone/shell')return{manifest:()=>({connection:mode,distribution,overseerCommit:source})};
  if(name==='./artifact-input')return{artifactInput:async()=>({})};
  if(name==='child_process')return{...cp,execFileSync:(_file,args)=>args[1]==='HEAD:daemon'||matching?'same-tree\n':'different-tree\n'};
  if(name==='../ui/harness')return{Session:class{constructor(){sessions++;throw stop;}}};
 }
 return load.call(this,name,parent,...args);
};
const {run}=require('../standalone/scenario-permission-core');
(async()=>{
 try{
  delete process.env.OVERSEER_STANDALONE_TEST_BUILD;await assert.rejects(()=>run(),/explicit isolated/);assert.equal(sessions,0);
  process.env.OVERSEER_STANDALONE_TEST_BUILD='/synthetic-unopened-build';
  mode='shared';await assert.rejects(()=>run(),/isolated development/);assert.equal(sessions,0);
  mode='isolated';distribution='release';await assert.rejects(()=>run(),/isolated development/);assert.equal(sessions,0);distribution='development';
  mode='isolated';matching=false;await assert.rejects(()=>run(),/exactly match current daemon tree/);assert.equal(sessions,0);
  matching=true;await assert.rejects(()=>run(),e=>e===stop);assert.equal(sessions,1,'matching explicit input reaches only its marked private Session');
  console.log('permission core missing/shared/drift refusal precedes fixture creation: PASS');
 }finally{Module._load=load;if(saved===undefined)delete process.env.OVERSEER_STANDALONE_TEST_BUILD;else process.env.OVERSEER_STANDALONE_TEST_BUILD=saved;}
})().catch(e=>{console.error(e);process.exitCode=1;});
