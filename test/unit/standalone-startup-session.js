// Driver contract checks only: app/daemon/network/process creation is prohibited here.
const assert=require('assert'),fs=require('fs'),Module=require('module');
const {startupMode,assertHome,assertSeparateMains,nativeLists}=require('../standalone/startup-support');
assert.throws(()=>startupMode({}),/isolated standalone/);assert.throws(()=>startupMode({OVERSEER_STANDALONE_ROOT:'/a',OVERSEER_STANDALONE_TEST_BUILD:'/b'}),/disagree/);
assert.throws(()=>startupMode({OVERSEER_STANDALONE_TEST_BUILD:'/a',OVERSEER_UI_FOREGROUND:'1'}),/quiet/);assert.throws(()=>startupMode({OVERSEER_STANDALONE_TEST_BUILD:'/a',OVERSEER_TEST_NATIVE_WINDOW_FOCUS:'1'}),/quiet/);
const owner='a'.repeat(24),other='b'.repeat(24),home={homeVisible:true,sidebarVisible:true,sidebarTitle:'Overseer',ready:true,owner};assertHome(home);assertHome(home,owner);assert.throws(()=>assertHome(home,other),/observed native window owner/);
for(const value of [{...home,homeVisible:false},{...home,sidebarTitle:'Explorer'},{...home,sidebarVisible:false},{...home,ready:false},{...home,owner:''}])assert.throws(()=>assertHome(value));
const windows=[{id:1,owner,opacity:0},{id:2,owner:other,opacity:0}],lists={[owner]:[{id:1,role:'main'}],[other]:[{id:2,role:'main'}]};assertSeparateMains(windows,lists);
assert.throws(()=>assertSeparateMains(windows,{...lists,[other]:[{id:1,role:'main'}]}),/actual real main/,'foreign first main cannot satisfy new-window authority');
assert.throws(()=>assertSeparateMains(windows.map(w=>({...w,owner})),lists),/independent persistent/);
const originalRead=fs.readFileSync;let reads=0;fs.readFileSync=(...args)=>{reads++;throw Error('unexpected file read');};
const load=Module._load,stop=Error('stop before app creation'),seen=[],saved={...process.env};
(async()=>{try{
 await assert.rejects(()=>nativeLists({profile:'/private/tmp/fixture/profile',quiet:{main:async()=>'/owner/bridge.json'}},[owner]),/before reading/);assert.strictEqual(reads,0);
 fs.readFileSync=originalRead;
 Module._load=function(name,parent,...args){
  if(parent?.filename.endsWith('/standalone/scenario-startup.js')&&name==='../../standalone/shell')return{manifest:()=>({connection:'isolated',distribution:'development',profile:'/fixture/profile'})};
  if(parent?.filename.endsWith('/standalone/scenario-startup.js')&&name==='./shell-support')return{presentationDefaults:()=>({'workbench.editor.showTabs':'none'}),visiblePrimary(){throw Error('no UI expected');}};
  if(parent?.filename.endsWith('/standalone/scenario-startup.js')&&name==='../ui/harness')return{Session:class{constructor(name){seen.push(name);throw stop;}}};
  return load.call(this,name,parent,...args);
 };
 const {run}=require('../standalone/scenario-startup');
 delete process.env.OVERSEER_STANDALONE_ROOT;delete process.env.OVERSEER_STANDALONE_TEST_BUILD;delete process.env.OVERSEER_UI_FOREGROUND;delete process.env.OVERSEER_TEST_NATIVE_WINDOW_FOCUS;
 await assert.rejects(()=>run(),/isolated standalone/);assert.strictEqual(seen.length,0);
 process.env.OVERSEER_STANDALONE_TEST_BUILD='/private/tmp/standalone-fixture';await assert.rejects(()=>run(),error=>error===stop);assert.deepStrictEqual(seen,['standalone-startup02']);
 console.log('actual startup driver guards, hidden/foreign-home and two-main false positives refused: PASS');
 }finally{fs.readFileSync=originalRead;Module._load=load;for(const key of Object.keys(process.env))if(!Object.hasOwn(saved,key))delete process.env[key];Object.assign(process.env,saved);}
})().catch(error=>{console.error(error);process.exitCode=1;});
