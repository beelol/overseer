// Actual host metadata and shared Agent renderer, including live account removal.
const assert=require('assert'),Module=require('module'),fs=require('fs'),vm=require('vm');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const load=Module._load;Module._load=function(name,...args){return name==='vscode'?{}:load.call(this,name,...args);};
const {Review}=require('../../extension/src/review'),{ReviewManager}=require('../../extension/branch-diff/review/panel');Module._load=load;
const profiles=new Map([['p',{id:'p',account:{label:"Claude Pro · ana…@personal.example · Personal"}}]]),runs=new Map([['a',{id:'a',profile_id:'p'}]]);
const session={overseer:{runId:'a',runTitle:'Build'},repo:{rootUri:{fsPath:'/private/fixture'}}},posted=[];
const review=Object.create(Review.prototype),manager=Object.create(ReviewManager.prototype);
Object.assign(review,{model:{run:id=>runs.get(id),profile:id=>profiles.get(id)},accountLabels:new WeakMap(),manager});
Object.assign(manager,{panels:new Map([[session,{}]]),host:{accountLabel:id=>review.accountFor(id),followState:()=> 'off',followNote:()=>undefined,reviewedKeys:()=> []},postOverseer:s=>posted.push(manager.overseerInfo(s))});
assert.equal(manager.overseerInfo(session).account,profiles.get('p').account.label,'default work view exposes canonical redacted account identity');
review.refreshAccountLabels();review.refreshAccountLabels();assert.equal(posted.length,1,'unrelated activity does not resend account metadata');
profiles.set('p',{id:'p',account:{label:"ChatGPT Plus · sam…@personal.example · Personal"}});review.refreshAccountLabels();assert.equal(posted.at(-1).account,profiles.get('p').account.label);
profiles.delete('p');review.refreshAccountLabels();assert.equal(posted.at(-1).account,'','removed account cannot remain in a mounted Agent or tile');
const source=fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'),'utf8');
const start=source.indexOf('function renderAgentAccount('),end=source.indexOf('function applyOverseer(',start);assert(start>=0&&end>start,'shared Agent identity renderer exists');
const dom=new JSDOM('<p id="agent-account" hidden></p>'),context=vm.createContext({document:dom.window.document});vm.runInContext(source.slice(start,end),context);
const render=value=>{context.label=value;vm.runInContext('renderAgentAccount(label)',context);},row=dom.window.document.querySelector('#agent-account');
try{
 render("Claude Pro · ana…@personal.example · Personal");assert.equal(row.hidden,false);assert.equal(row.textContent,"Claude Pro · ana…@personal.example · Personal");assert.equal(row.title,row.textContent);
 const observer=new dom.window.MutationObserver(()=>{});observer.observe(row,{subtree:true,childList:true,attributes:true,characterData:true});render(row.textContent);assert.equal(observer.takeRecords().length,0,'identical account updates do not reflow a grid');observer.disconnect();
 render('<img src=x onerror=alert(1)>');assert.equal(row.querySelector('img'),null,'account names remain plain text');render('');assert(row.hidden);assert.equal(row.textContent,'');assert.equal(row.title,'');
 const panel=fs.readFileSync(require.resolve('../../extension/branch-diff/review/panel'),'utf8');assert(panel.includes('id="agent-account"'),'identity belongs to the shared surface, not only Chat');
 console.log('Shared Agent account identity, changes/removal, literal text and stable rendering PASS');
}finally{dom.window.close();}
