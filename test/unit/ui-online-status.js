// Actual shared waitOnline method with inert rendered status/RPC boundaries only.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const source=fs.readFileSync(path.join(__dirname,'../ui/harness.js'),'utf8'),start=source.indexOf('  async waitOnline('),end=source.indexOf('\n  note(',start);
assert(start>=0&&end>start);const method=source.slice(start,end);
(async()=>{
 for(const native of [false,true]){
  const INSTANCE='dev-standalone-shell12',ctx=vm.createContext({standaloneBuild:native,path,require:()=>({INSTANCE})}),wait=vm.runInContext('({'+method+'}).waitOnline',ctx),home='/private/tmp/ovs-ui-inert/home';
  let text=native?'Overseer '+INSTANCE+' 0 active':'Overseer 0 active',hello={data_dir:home,pid:12345,instance:INSTANCE,socket:'/private/tmp/ovs-ui-inert/native.sock'};
  const s={home,...(native?{standalone:{socket:hello.socket},fixtureDaemon:{pid:hello.pid}}:{}),ctl(name){assert.equal(name,'hello');return hello;},cdp:{async waitFor(expression,timeout){assert.equal(timeout,90000);assert(vm.runInNewContext(expression,{document:{querySelectorAll:()=>[{textContent:text}]}}),'wrong or disconnected status cannot prove activation');}}};
  await wait.call(s,90000);
  text=native?'Overseer dev-other 0 active':'Overseer disconnected';await assert.rejects(()=>wait.call(s,90000));
  text=native?'Overseer '+INSTANCE+' 2 active  1':'Overseer 2 active';hello={...hello,data_dir:'/synthetic-other-home'};await assert.rejects(()=>wait.call(s,90000),/exact private daemon/);
  if(native){hello={...hello,data_dir:home,pid:333};await assert.rejects(()=>wait.call(s,90000),/different private daemon/);}
 }
 console.log('actual activation waits bind exact host label and private daemon home/process/socket: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
