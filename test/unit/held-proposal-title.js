// Actual Home renderer must not call an approved-but-held message Done.
const assert=require('assert'),fs=require('fs'),path=require('path');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dom=new JSDOM('<body><main id="host"></main></body>',{runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
try{
 w.HTMLElement.prototype.scrollIntoView=function(){};
 for(const name of ['ui.js','plain-words.js','home.js'])w.eval(fs.readFileSync(path.resolve(__dirname,'../../extension/media',name),'utf8'));
 const home=w.OverseerHome.create(w.document.getElementById('host'),{post(){},getState:()=>({runs:[],attention:[]})});
 const show=(state,rows,result)=>home.session({run_id:'overseer',level:'ask_first',messages:[],proposals:[],cards:[{id:'p-1',state,ts:1,lines:['Send Phone: add tests'],rows,result}]});
 const title=()=>w.document.querySelector('.done-card .proposal-head span:not(.overseer-mark)')?.textContent;
 const held={run_id:'phone',title:'Phone',state:'held',delivery:'add'};
 show('yes',[held],'Waiting on you: Phone is blocked on your permission');assert.equal(title(),'Waiting','held delivery cannot be presented as completed');
 show('yes',[{...held,state:'answered'},held],'One message is still held');assert.equal(title(),'Waiting','partially held batch remains waiting');
 show('yes',[{...held,state:'delivered'}],'Sent');assert.equal(title(),'Done','a released message updates the same rendered card');
 show('no',[held],'Declined');assert.equal(title(),'Declined','a declined decision retains its actual outcome');
 show('done',[held],'Waiting');assert.equal(title(),'Waiting','automatic and owner-approved decisions share delivery truth');
 console.log('PASS actual Home card reports held/mixed delivery as Waiting, updates after release and preserves declined outcome');
}finally{w.close();}
