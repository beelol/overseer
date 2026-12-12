// A tool's install ending while the composer's data is being read: the picker gets the newer state.
const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const load=Module._load;Module._load=function(name,...rest){return name==='vscode'?{workspace:{getConfiguration:()=>({get:(_k,d)=>d})}}:load.call(this,name,...rest)};
const {CommandCenter}=require('../../extension/src/command-center');Module._load=load;
const turn=()=>new Promise(resolve=>setImmediate(resolve));
(async()=>{
 const client=new EventEmitter();client.connected=true;
 let state='installing';const reads=[];
 const launcher={data(){const seen=state;return new Promise(resolve=>reads.push(()=>resolve({harnesses:[{harness:'opencode',pin:{state:seen}}]})))}};
 const center=new CommandCenter({subscriptions:[]},{onDidChange(){}},{client,launcher});
 center.pushOverseer=()=>{};center.pushOverseerSoon=()=>{};
 const posts=[];center.panel={webview:{postMessage:m=>posts.push(m)}};
 const first=center.receive({type:'composerData'});await turn();assert.equal(reads.length,1);
 state='failed';client.emit('event',{kind:'harness_install',payload:{tool:'opencode',failed:'checksum_mismatch'}});await turn();
 reads[0]();await first;await turn();await turn();
 assert.equal(reads.length,2,'an install that ends during a read is read again');
 reads[1]();await turn();await turn();
 const last=posts.filter(m=>m.type==='composerData').at(-1);
 assert.equal(last.data.harnesses[0].pin.state,'failed','the picker shows the failed install');
 const again=center.receive({type:'composerData'});await turn();const dup=center.receive({type:'composerData'});await turn();
 assert.equal(reads.length,3,'a repeated request without a change is still one read');reads[2]();await again;await dup;
 console.log('Composer reads again when a tool install ends during a read PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
