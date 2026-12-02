// Execute the shipped Agent audit render function against a real DOM.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const Activity=require('../../extension/media/agent-activity');
const source=fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'),'utf8');
const code=source.slice(source.indexOf('function renderActivity('),source.indexOf("document.getElementById('audit-earlier').addEventListener"));
const dom=new JSDOM('<section id="audit-view"><ul id="audit-list"></ul></section><button id="audit-earlier"></button><button id="audit-later"></button><span id="audit-range"></span><p id="audit-empty"></p>');
let rows=[{seq:1,title:'Read',detail:'a.txt',actor:'claude',state:'completed',result:'first result'},{seq:2,title:'Write',detail:'b.txt',actor:'claude',state:'running'}];
const ui={statusText:s=>s==='waiting_for_user'?'Needs you':s.replace(/_/g,' ')};
const frames=[];let geometryReads=0,scrollTop=0;const host=dom.window.document.querySelector('#audit-view');
Object.defineProperties(host,{scrollHeight:{get(){geometryReads++;return 1000;}},clientHeight:{get(){geometryReads++;return 100;}},scrollTop:{get(){geometryReads++;return scrollTop;},set(value){scrollTop=value;}}});
const context=vm.createContext({requestAnimationFrame:callback=>{frames.push(callback);return frames.length;},auditScrollFrame:0,stopped:false,view:'audit',auditHistoryReady:true,document:dom.window.document,window:{OverseerUI:ui,OverseerActivity:Activity},activity:{rows:()=>rows},auditPage:0,auditRestoring:false,auditPosition:{stick:true,scrollTop:0},HARNESS_NAME:{claude:'Claude Code'}});
vm.runInContext(code,context);
vm.runInContext(source.slice(source.indexOf('function renderViewSwitch()'),source.indexOf('function setView(next)')),context);
const render=()=>vm.runInContext('renderActivity()',context),list=dom.window.document.querySelector('#audit-list');
try{
 render();const first=list.children[0],second=list.children[1],details=first.querySelector('.audit-body');first.querySelector('.audit-head').click();
 rows=[{...rows[0]},{...rows[1],state:'completed',result:'<script>plain result</script>'},{seq:3,title:'Read',detail:'c.txt',actor:'claude',state:'running'}];render();
 assert.strictEqual(list.children[0],first,'a new event must not recreate an unchanged Audit row');
 assert.strictEqual(list.children[1],second,'tool completion updates its existing row');
 assert(!details.hidden&&first.dataset.open==='1','an inspected result stays open while the agent works');
 assert.equal(second.dataset.state,'completed');assert.equal(second.querySelector('pre.audit-output').textContent,'<script>plain result</script>');assert.equal(second.querySelector('script'),null);
 const observer=new dom.window.MutationObserver(()=>{});observer.observe(list,{subtree:true,childList:true,attributes:true,characterData:true});
 rows=rows.map(row=>({...row}));render();assert.equal(observer.takeRecords().length,0,'identical activity performs no list DOM mutations');observer.disconnect();
 rows=[{seq:-1,kind:'turn',turnKey:'a:1',title:'Turn 1',detail:'parent',state:'completed'},{seq:-1,kind:'turn',turnKey:'b:1',title:'Turn 1',detail:'child',state:'waiting_for_user'},...rows];render();
 assert.equal(list.children.length,5);assert.equal(list.children[0].querySelector('.audit-summary').textContent,'Turn 1: parent');assert.equal(list.children[1].querySelector('.audit-summary').textContent,'Turn 1: child');assert(list.children[1].textContent.includes('Needs you'));
 assert.strictEqual(list.children[2],first,'inserting durable earlier turns retains action identity');
 rows=rows.slice(-2);render();assert.equal(list.children.length,2);assert(!first.isConnected,'rows outside the visible page are released');
 assert.equal(geometryReads,0,'event rendering must not synchronously read layout');assert.equal(frames.length,1,'a burst schedules one scroll reconciliation');frames.shift()();assert.equal(scrollTop,1000);
 context.auditPosition={stick:false,scrollTop:123};scrollTop=123;render();frames.shift()();assert.equal(scrollTop,123,'new events preserve manual reading');
 context.auditRestoring=true;scrollTop=0;render();frames.shift()();assert.equal(scrollTop,123,'saved reading restores after history is ready');
 context.view='chat';const before=geometryReads;render();frames.shift()();assert.equal(geometryReads,before,'hidden Audit does not measure layout');
 context.auditPosition={stick:true,scrollTop:0};scrollTop=100;context.view='audit';vm.runInContext('renderViewSwitch()',context);assert(frames.length>0,'returning to initialized Audit reconciles events received while hidden');while(frames.length)frames.shift()();assert.equal(scrollTop,1000);
 context.auditPosition={stick:false,scrollTop:123};scrollTop=123;context.view='chat';render();while(frames.length)frames.shift()();context.view='audit';vm.runInContext('renderViewSwitch()',context);while(frames.length)frames.shift()();assert.equal(scrollTop,123,'returning to Audit retains manual reading intent');
 const copied=[];const longPath='/workspace/'+('very-long-folder/'.repeat(12))+'README.md';
 Activity.renderRows(list,[{seq:501,title:'Read',detail:JSON.stringify({file_path:longPath})}],{copy:value=>copied.push(value)});
 const item=list.firstElementChild;
 assert(!item.querySelector('.audit-summary').textContent.includes('{'),'raw tool JSON is never the primary action label');
 assert(item.querySelector('pre.audit-detail').textContent.includes(longPath),'retained tool input stays available as code details');
 assert(item.querySelector('.audit-summary').textContent.length<=80,'long path is visibly shortened');
 item.querySelector('.audit-copy').click();assert.deepEqual(copied,[JSON.stringify({file_path:longPath})],'copy retains the shown input exactly');
 Activity.renderRows(list,[{seq:501,title:'Read',detail:'short.txt'}],{copy:value=>copied.push(value)});
 assert.equal(item.querySelector('pre.audit-detail')?.textContent,'short.txt','replaced input disclosures do not retain stale data');
 const rawError='stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses): client error (Connect): dns error: failed to lookup address information';
 Activity.renderRows(list,[{seq:600,title:'error',detail:rawError}],{errorText:value=>require('../../extension/media/plain-words').plain(value,300)});
 assert(!item.isConnected);const errorRow=list.firstElementChild;assert(!errorRow.querySelector('.audit-summary').textContent.includes('error sending request'),'Audit error summary uses shared plain language');assert(!errorRow.querySelector('.audit-summary').title.includes('error sending request'),'raw error does not leak through tooltip');assert.equal(errorRow.querySelector('pre').textContent,rawError,'raw evidence stays in explicit code details');
 const timeline = new Activity.Timeline();
 timeline.add({ seq: 1, ts: 1, run_id: 'overseer', kind: 'tool', payload: {
   id: 'request', name: 'mcp__overseer__propose',
   summary: '{"actions":[{"agent":"r-759344a3b2f5","text":"Please add a changelog."}]}',
 } });
 timeline.add({ seq: 2, ts: 2, run_id: 'overseer', kind: 'tool_result', payload: {
   id: 'request', output: '{"proposal":"p-123456789abc"}',
 } });
 Activity.renderRows(list, timeline.rows(), { copy: value => copied.push(value) });
 const overseerAction = list.firstElementChild;
 assert(overseerAction.querySelector('.audit-summary').textContent.startsWith('Propose (Overseer)'), overseerAction.querySelector('.audit-summary').textContent);
 assert(overseerAction.textContent.includes('Please add a changelog.'));
 assert(overseerAction.textContent.includes('proposal reference'));
 assert(!/mcp__|r-759344a3b2f5|p-123456789abc/.test(overseerAction.outerHTML));
 overseerAction.querySelector('.audit-copy').click();
 assert(JSON.parse(copied.at(-1)).actions[0].agent === 'agent reference');

 // The owner's report: a timestamp and a one-line summary; a click shows the full detail.
 const at=Date.UTC(2026,10,21,12,0,0);
 const t2=new Activity.Timeline();
 t2.add({seq:10,ts:at,run_id:'r',kind:'tool',payload:{id:'e1',name:'Edit',summary:JSON.stringify({file_path:'/w/src/app.ts',old_string:'a\nb\nc',new_string:'a\nB\nc\nd'})}});
 t2.add({seq:11,ts:at+1,run_id:'r',kind:'tool_result',payload:{id:'e1',status:'completed',output:'ok'}});
 t2.add({seq:12,ts:at+2,run_id:'r',kind:'tool',payload:{id:'b1',name:'shell',summary:'npm test [completed, exit 0]'}});
 t2.add({seq:13,ts:at+3,run_id:'r',kind:'tool_result',payload:{id:'b1',status:'completed',input:{command:'npm test'},output:'14 passing'}});
 t2.add({seq:14,ts:at+4,run_id:'r',kind:'tool',payload:{id:'r1',name:'Read',summary:JSON.stringify({file_path:'/w/README.md'})}});
 Activity.renderRows(list,t2.rows(),{copy:()=>{},now:at+5*60000});
 const sums=[...list.children].map(li=>li.querySelector('.audit-summary').textContent);
 assert.deepEqual(sums,['Edited /w/src/app.ts (+4 −3)','Ran npm test (exit 0)','Read /w/README.md'],JSON.stringify(sums));
 const edit=list.children[0];
 assert.equal(edit.querySelector('.audit-time').textContent,'5m ago');assert(/2026/.test(edit.querySelector('.audit-time').title),'the exact time is on hover');
 assert(edit.querySelector('.audit-body').hidden,'rows start collapsed');edit.querySelector('.audit-head').click();
 assert(!edit.querySelector('.audit-body').hidden&&edit.querySelector('.audit-head').getAttribute('aria-expanded')==='true','a click expands the row inline');
 assert.deepEqual([...edit.querySelectorAll('.audit-diff span')].map(s=>s.className+':'+s.textContent.trim()),['audit-del:− a','audit-del:− b','audit-del:− c','audit-add:+ a','audit-add:+ B','audit-add:+ c','audit-add:+ d']);
 const ran=list.children[1];assert.equal(ran.querySelector('pre.audit-command').textContent,'npm test');assert.equal(ran.querySelector('pre.audit-output').textContent,'14 passing');
 console.log('Audit retains row/result identity, patches completion safely, skips unchanged DOM and scopes durable turns PASS');
}finally{dom.window.close();}
