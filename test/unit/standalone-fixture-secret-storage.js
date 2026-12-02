// Actual harness launch args: fixture-only in-memory secrets, never daily account storage.
// Every process launch is intercepted; no app, Keychain, daemon or owner path is accessed.
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),Module=require('module');
const shell=require('../../standalone/shell'),quiet=require('../ui/quiet-launch');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'standalone-secret-args-'));
const harness=require.resolve('../ui/harness'),priorModule=require.cache[harness],priorEnv=process.env.OVERSEER_STANDALONE_TEST_BUILD;
const original={manifest:shell.manifest,spawn:cp.spawn,wanted:quiet.wanted,launchQuiet:quiet.launchQuiet};
const calls=[];
function load(build){
 delete require.cache[harness];
 if(build){process.env.OVERSEER_STANDALONE_TEST_BUILD=root;shell.manifest=()=>build;}
 else delete process.env.OVERSEER_STANDALONE_TEST_BUILD;
 if(process.env.OVERSEER_HARNESS_IMPLEMENTATION){
  const candidate=new Module(harness,module);candidate.filename=harness;candidate.paths=Module._nodeModulePaths(path.dirname(harness));
  candidate._compile(fs.readFileSync(process.env.OVERSEER_HARNESS_IMPLEMENTATION,'utf8'),harness);return candidate.exports.Session;
 }
 return require('../ui/harness').Session;
}
try{
 cp.spawn=(bin,args)=>{calls.push({bin,args});return{kill(){}};};quiet.wanted=()=>true;quiet.launchQuiet=options=>{calls.push({bin:options.code,args:options.args});return{close(){}};};
 const protectedFixture=path.join(root,'unrelated-account-fixture');fs.writeFileSync(protectedFixture,'unchanged');
 for(const isolated of [false,true]){
  const Session=load(isolated?{app:path.join(root,'Fixture.app'),connection:'isolated',distribution:'development'}:null);
  const session=Object.create(Session.prototype);
  Object.assign(session,{root,profile:path.join(root,'profile'),extensions:path.join(root,'extensions'),customDialogs(){},baseEnv:()=>({})});
  quiet.wanted=()=>false;const before=calls.length;assert.throws(()=>session.launch('/fixture/repo',{OVERSEER_UI_REQUIRE_HIDDEN:'1'}),/requires a hidden/);assert.equal(calls.length,before,'required hidden mode cannot use an unverified direct launch');quiet.wanted=()=>true;
  session.launch('/fixture/repo',{OVERSEER_UI_REQUIRE_HIDDEN:'1'});
  assert.strictEqual(calls.at(-1).args.includes('--use-inmemory-secretstorage'),isolated);
 }
 // An official private reference may opt in without changing normal Code defaults.
 const Session=load(null),session=Object.create(Session.prototype),privateHome=path.join(root,'private-home');
 fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));
 Object.assign(session,{root,home:path.join(root,'overseer-home'),profile:path.join(root,'profile'),extensions:path.join(root,'extensions'),temporarySecrets:true,customDialogs(){},baseEnv:()=>({})});
 session.launch('/fixture/repo',{HOME:privateHome,OVERSEER_UI_REQUIRE_HIDDEN:'1'});assert(calls.at(-1).args.includes('--use-inmemory-secretstorage'));
 const before=calls.length;session.home=null;assert.throws(()=>session.launch('/fixture/repo',{HOME:privateHome}),/private fixture/);assert.equal(calls.length,before,'owner mode never reaches a process launch');
 session.home=path.join(root,'overseer-home');assert.throws(()=>session.launch('/fixture/repo',{HOME:'/synthetic-owner-home'}),/private fixture/);assert.equal(calls.length,before);
 for(const build of [{connection:'shared',distribution:'development'},{connection:'isolated',distribution:'release'}]){
  assert.throws(()=>load({...build,app:path.join(root,'Fixture.app')}),/isolated development standalone build/);
 }
 assert.strictEqual(calls.length,3,'daily/shared builds are refused before any launch');
 assert.strictEqual(fs.readFileSync(protectedFixture,'utf8'),'unchanged');
 console.log('isolated native fixture uses in-memory secrets; normal Code/shared/release storage preserved: PASS');
}finally{
 shell.manifest=original.manifest;cp.spawn=original.spawn;quiet.wanted=original.wanted;quiet.launchQuiet=original.launchQuiet;
 if(priorEnv===undefined)delete process.env.OVERSEER_STANDALONE_TEST_BUILD;else process.env.OVERSEER_STANDALONE_TEST_BUILD=priorEnv;
 delete require.cache[harness];if(priorModule)require.cache[harness]=priorModule;
 fs.rmSync(root,{recursive:true,force:true});
}
