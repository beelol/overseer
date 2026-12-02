// Actual quit method: window/profile cleanup must never signal its still-running daemon shim.
const assert=require('assert'),fs=require('fs'),path=require('path');
const source=fs.readFileSync(require.resolve('../ui/harness'),'utf8'),begin=source.indexOf('  async quit() {'),end=source.indexOf('\n  stopDaemon()',begin);assert(begin>=0&&end>begin);
const root=fs.mkdtempSync('/private/tmp/ovs-ui-'),app=path.join(root,'Editor.app'),profile=path.join(root,'profile');
fs.mkdirSync(app);fs.mkdirSync(profile);fs.writeFileSync(path.join(root,'.ovs-test-run'),JSON.stringify({pid:process.pid}));
let editor=false,clock=0;const signals=[],checked=require('../standalone/checked-processes'),original=checked.ownedProcesses;
const shim={pid:50101,cmd:app+'/Contents/Resources/app/extensions/overseer/bin/overseerd-darwin-arm64 shim --run-dir '+profile+'/home/runs/live'},sleep={pid:50102,cmd:'/bin/sleep 600'},main={pid:50103,cmd:app+'/Contents/MacOS/Electron --user-data-dir='+profile};
checked.ownedProcesses=()=>editor?[shim,sleep,main]:[shim,sleep];
const fakeCp={spawnSync:(name,args)=>{assert.equal(name,'pgrep');assert.deepEqual(args,['-f',profile]);return{stdout:'50101\n'+(editor?'50103\n':''),status:0}}};
const processControl={pid:process.pid,kill:(pid,signal)=>{signals.push([pid,signal]);if(pid===main.pid)editor=false}};
const req=name=>name==='./editor-processes'?require('../ui/editor-processes'):require(name);
const Subject=new Function('cp','process','delay','standaloneBuild','require','Date',`return class {${source.slice(begin,end)}}`)(fakeCp,processControl,async ms=>{clock+=ms},{app},req,{now:()=>clock});
const make=()=>Object.assign(new Subject(),{root,profile,privateRuntime:true,baseEnv:()=>({HOME:path.join(root,'empty-home')}),quiet:{activations:async()=>[],quit:async()=>{},close(){}},cdp:{close(){}},note(){}});
(async()=>{try{
 await make().quit();assert.deepEqual(signals,[],'private editor quit must preserve the active supervisor and its harness');
 const helper={pid:50104,cmd:app+'/Contents/Frameworks/Editor Helper.app/Contents/MacOS/Editor Helper --user-data-dir='+profile};
 checked.ownedProcesses=()=>[shim,sleep,main,helper,{pid:50105,cmd:'/Applications/Other.app/Contents/MacOS/Other '+profile},{pid:50106,cmd:'/bin/echo '+main.cmd}];
 assert.deepEqual(require('../ui/editor-processes').editorProcessIds({root,profile,app,env:{HOME:path.join(root,'empty-home')}}),[main.pid,helper.pid],'only actual owned editor executable branches are eligible');
 checked.ownedProcesses=()=>editor?[shim,sleep,main]:[shim,sleep];
 editor=true;await make().quit();assert.deepEqual(signals,[[main.pid,'SIGTERM']],'only the owned actual editor executable may be signaled');
 checked.ownedProcesses=()=>{throw Error('inventory unavailable')};await assert.rejects(()=>make().quit(),/inventory unavailable/);assert.equal(signals.length,1,'failed inventory grants no signal authority');
 console.log('Actual private quit preserves daemon/shims/harnesses and signals only verified owned editor processes PASS');
}finally{checked.ownedProcesses=original;fs.rmSync(root,{recursive:true,force:true})}})().catch(error=>{console.error(error);process.exitCode=1});
