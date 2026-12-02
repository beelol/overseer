// Actual active Monaco input predicate + actual driver focus closure, inert native UI command only.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),{pathToFileURL}=require('url');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const {inspectCodeInput}=require('../standalone/editor-fields');
const source=fs.readFileSync(path.join(__dirname,'../standalone/scenario-editor.js'),'utf8'),start=source.indexOf('const focusCode=async'),end=source.indexOf('\n   const open=',start);assert(start>=0&&end>start);
(async()=>{
 const dom=new JSDOM('<div class="editor-group-container active"><div class="monaco-editor"><div class="view-lines">gamma one! gamma two!</div><div class="native-edit-context" role="textbox" tabindex="0"></div><textarea class="ime-text-area" readonly></textarea><div class="find-widget" aria-hidden="true"><textarea aria-label="Find"></textarea><textarea aria-label="Replace"></textarea></div></div></div>',{runScripts:'outside-only',pretendToBeVisual:true});
 try{const w=dom.window,d=w.document,input=d.querySelector('.native-edit-context'),editor=d.querySelector('.monaco-editor');d.querySelector('.view-lines').getBoundingClientRect=()=>({width:800,height:600});input.focus();assert.strictEqual(d.activeElement.tagName,'DIV');assert.strictEqual(w.eval('('+inspectCodeInput.toString()+')()').kind,'native-edit-context');assert.strictEqual(d.querySelectorAll('.editor-group-container.active .monaco-editor textarea').length,3,'old selector sees IME + hidden Find fields, not actual native input');
 let current={observerPid:1234,activeFile:'edit.txt',activeUri:pathToFileURL('/private/tmp/inert/repo/edit.txt').href},events=[],model='gamma one!\ngamma two!';
 const snapshot=async predicate=>{events.push('owned-uri');assert(predicate(current),'foreign active URI refused');return current;};
 const cdp={async waitFor(expression){events.push('actual-dom-focus');const v=w.eval(expression);assert(v,'actual code input is not focused');return v;},type(){throw Error('focus helper cannot type/modelwrite');}};
 const post=async command=>{events.push(command);assert.strictEqual(command,'workbench.action.focusActiveEditorGroup');input.focus();};
 const focus=vm.runInNewContext('(()=>{'+source.slice(start,end)+';return focusCode;})()',{assert,Date,require,path,repo:'/private/tmp/inert/repo',snapshot,post,cdp,inspectCodeInput,observerReady:{observerPid:1234},activeEditorName:'edit.txt'});
 d.querySelector('[aria-label="Find"]').focus();await focus();assert.deepStrictEqual(events,['owned-uri','workbench.action.focusActiveEditorGroup','actual-dom-focus','owned-uri']);assert.strictEqual(model,'gamma one!\ngamma two!');
 events=[];current={...current,activeUri:'file:///synthetic-owner/edit.txt'};await assert.rejects(()=>focus(),/foreign active URI/);assert.deepStrictEqual(events,['owned-uri']);
 for(const target of [d.querySelector('.ime-text-area'),d.querySelector('[aria-label="Find"]')]){target.focus();assert.strictEqual(w.eval('('+inspectCodeInput.toString()+')()'),null);}
 const legacy=d.createElement('textarea');legacy.className='inputarea';editor.appendChild(legacy);legacy.focus();assert.strictEqual(w.eval('('+inspectCodeInput.toString()+')()').kind,'textarea');legacy.readOnly=true;assert.strictEqual(w.eval('('+inspectCodeInput.toString()+')()'),null);
 console.log('actual native DIV/legacy Monaco focus uses normal command and exact observer URI; IME/Find/foreign refuse: PASS');
 }finally{dom.window.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
