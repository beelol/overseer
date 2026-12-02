// Execute the actual snapshot notice path and CSS, including sticky owner-action errors.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const {JSDOM,VirtualConsole}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const dir=process.env.OVERSEER_REVIEW_BROWSER_DIR||'extension/branch-diff/review';
const source=fs.readFileSync(dir+'/browser.js','utf8'),css=fs.readFileSync(dir+'/browser.css','utf8');
// Use every actual notice rule, excluding unrelated editor CSS newer than JSDOM's parser.
const noticeCss=[...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m=>m[1].includes('#notice')).map(m=>m[0]).join('\n');
const virtualConsole=new VirtualConsole();virtualConsole.on('jsdomError',error=>{throw error;});
const dom=new JSDOM(`<head><style>${noticeCss}</style></head><body data-view="audit"><div id="notice" hidden></div></body>`,{virtualConsole});
const notice=dom.window.document.getElementById('notice');let now=100;
const context=vm.createContext({notice,Date:{now:()=>now},next:{error:'Comparison unavailable: no snapshot was taken when the agent started'}});
vm.runInContext(source.slice(source.indexOf('function message('),source.indexOf('function anchor()')),context);
const snapshotNotice=source.match(/^\s*(?:message|comparisonMessage)\(next\.error[^\n]+/m)?.[0];assert(snapshotNotice,'actual snapshot message path');
const refresh=()=>vm.runInContext(snapshotNotice,context);
const visible=()=>!notice.hidden&&dom.window.getComputedStyle(notice).display!=='none';
try{
 refresh();assert(!visible(),'comparison failure must not cover a healthy Audit');
 for(const view of ['diffs','follow']){dom.window.document.body.dataset.view=view;assert(visible(),view+' retains comparison diagnostics');assert.match(notice.textContent,/no snapshot/);}
 dom.window.document.body.dataset.view='chat';assert(!visible(),'comparison-only warning is irrelevant in optional Chat');
 vm.runInContext("stickyMessage('Cannot merge: resolve the conflict first')",context);
 assert(visible(),'owner-action error remains visible in Chat');
 refresh();assert.match(notice.textContent,/Cannot merge/,'live comparison refresh cannot replace an active owner-action error');
 dom.window.document.body.dataset.view='audit';assert(visible(),'owner-action errors remain visible in Audit');
 now+=11000;refresh();assert(!visible(),'after action expiry Audit stays clear of comparison warnings');
 dom.window.document.body.dataset.view='diffs';assert(visible(),'the preserved comparison warning returns in its own view');
 context.next={warning:'Some files are too large'};refresh();assert.match(notice.textContent,/too large/);
 vm.runInContext("message('A requested action failed')",context);dom.window.document.body.dataset.view='audit';assert(visible(),'ordinary action diagnostics stay visible');
 console.log('Actual snapshot warnings are scoped to file views; sticky/action errors survive refresh PASS');
}finally{dom.window.close();}
