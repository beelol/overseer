const assert=require('assert'),Module=require('module'),{EventEmitter}=require('events');
const load=Module._load;Module._load=function(name,...rest){return name==='vscode'?{workspace:{getConfiguration:()=>({get:(_k,d)=>d})}}:load.call(this,name,...rest)};
const {CommandCenter}=require('../../extension/src/command-center');Module._load=load;
(async()=>{
 const client=new EventEmitter(),posts=[];client.connected=false;
 const grid=new CommandCenter({subscriptions:[]},{onDidChange(){}},{client,gridOnly:true,surfaces:{hide(){}}});
 grid.panel={webview:{postMessage:m=>posts.push(m)}};grid.push=async()=>{};
 grid.voiceSource={summary:()=>({on:true}),targeted:new Set(['r1'])};
 await grid.receive({type:'ready'});
 assert.deepEqual(posts.find(m=>m.type==='voice').targets,['r1'],'fresh Grid handshake must publish current targets');
 grid.voiceSource.targeted.clear();grid.pushVoice();assert.deepEqual(posts.at(-1).targets,[],'closed request must clear Grid mark');
 grid.panel=undefined;grid.pushVoice();assert.equal(posts.length,3,'disposed Grid receives no messages');
 console.log('Independent Grid host initial targets, clear and disposal PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
