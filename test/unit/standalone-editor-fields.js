// Actual DOM helper and captured old point closure, inert CDP over a synthetic owned JSDOM fixture.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm'),crypto=require('crypto');
const {JSDOM}=require(process.env.OVERSEER_JSDOM_PATH||'../../phone/node_modules/jsdom');
const {typeEditorField,inspectEditorField,inspectFindCounter}=require('../standalone/editor-fields'),pin=require('../standalone/pinned-find-ui.json');assert.strictEqual(crypto.createHash('sha256').update(pin.revealCallback).digest('hex'),pin.revealCallbackSha256);assert.strictEqual(crypto.createHash('sha256').update(pin.fieldGuardFunction).digest('hex'),pin.fieldGuardSha256);
function fixture(){
 const dom=new JSDOM('<div class="editor-group-container active"><textarea id="code" aria-label="Editor"></textarea><div class="find-widget" aria-hidden="true"><textarea aria-label="Find"></textarea><textarea aria-label="Replace"></textarea><div class="matchesCount">1 of 2</div></div></div>',{runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,d=w.document,widget=d.querySelector('.find-widget'),field=widget.querySelector('[aria-label="Find"]'),replace=widget.querySelector('[aria-label="Replace"]'),editor=d.querySelector('#code'),counter=widget.querySelector('.matchesCount');
 const rect={x:100,y:40,left:100,top:40,width:240,height:30,right:340,bottom:70};for(const n of [field,replace,widget,editor,counter])n.getBoundingClientRect=()=>({...rect});
 let hit=field,dropClick=false,dropAfterSelect=false,model='beta one!\nbeta two!',keys=0,typed=0,clicked=0;
 d.elementFromPoint=()=>widget.classList.contains('visible')&&widget.getAttribute('aria-hidden')==='false'?hit:editor;editor.focus();
 const cdp={async waitFor(expression){const value=w.eval(expression);if(!value)throw Error('inert readiness expired');return value;},async click(){clicked++;if(!dropClick)d.elementFromPoint().focus();},async key(key){keys++;assert.strictEqual(key,'a');if(dropAfterSelect)editor.focus();},async type(text){typed++;if(d.activeElement===editor)model=text;else d.activeElement.value=text;}};
 const show=()=>{const callback=vm.runInNewContext('(function(){return '+pin.revealCallback+';}).call(context)',{context:{_domNode:widget,_updateFindInputAriaLabel(){}}});callback();};
 const legacy=vm.runInNewContext('(()=>{'+pin.legacyPoint+';return point;})()',{cdp,JSON});
 return{dom,w,d,field,replace,editor,widget,counter,cdp,show,legacy,setHit:n=>{hit=n;},dropClick:()=>{dropClick=true;},dropAfterSelect:()=>{dropAfterSelect=true;},get state(){return{model,keys,typed,clicked};}};
}
(async()=>{
 let f=fixture();try{
  const p=await f.legacy('.editor-group-container.active .find-widget textarea[aria-label^="Find"]');assert(p,'old actual point accepts positive child geometry while parent hidden');
  if(process.env.OVERSEER_EDITOR03_OLD_FIELD_PROBE==='1'){await f.cdp.click(p.x,p.y);await f.cdp.key('a',{meta:true});await f.cdp.type('beta');assert.strictEqual(f.state.model,'beta one!\nbeta two!','old readiness must not route Find text into actual model');}
  await assert.rejects(()=>typeEditorField(f.cdp,'find','beta'),/readiness expired/);assert.deepStrictEqual(f.state,{model:'beta one!\nbeta two!',keys:0,typed:0,clicked:0});
  f.show();await typeEditorField(f.cdp,'find','beta');assert.strictEqual(f.d.activeElement,f.field);assert.strictEqual(f.field.value,'beta');assert.strictEqual(f.state.model,'beta one!\nbeta two!');const count=f.w.eval('('+inspectFindCounter.toString()+')()');assert.strictEqual(count.text,'1 of 2');
 }finally{f.dom.window.close();}
 for(const shape of ['outer-accessibility-hidden','deep-ancestors']){
  f=fixture();try{f.show();let top=f.d.querySelector('.editor-group-container');for(let i=0;i<(shape==='deep-ancestors'?40:1);i++){const wrapper=f.d.createElement('div');if(shape==='outer-accessibility-hidden')wrapper.setAttribute('aria-hidden','true');top.replaceWith(wrapper);wrapper.appendChild(top);top=wrapper;}
   const old=f.w.eval('('+pin.fieldGuardFunction+')("find")');assert.strictEqual(old,null,'old synthetic ancestor gate rejects actual clickable field');
   const expression=process.env.OVERSEER_EDITOR03_OLD_ANCESTOR_GUARD==='1'?pin.fieldGuardFunction:inspectEditorField.toString();assert(f.w.eval('('+expression+')("find")'),'real visible hit-tested field must not be rejected for semantic outer ARIA/depth');
   await typeEditorField(f.cdp,'find','beta');assert.strictEqual(f.field.value,'beta');assert.strictEqual(f.state.model,'beta one!\nbeta two!');
  }finally{f.dom.window.close();}
 }
 for(const kind of ['drop-click','clipped','disabled','duplicate','focus-lost-after-select']){
  f=fixture();try{f.show();if(kind==='drop-click')f.dropClick();if(kind==='clipped')f.setHit(f.editor);if(kind==='disabled')f.field.disabled=true;if(kind==='duplicate'){const extra=f.field.cloneNode();extra.getBoundingClientRect=f.field.getBoundingClientRect;f.widget.appendChild(extra);}if(kind==='focus-lost-after-select')f.dropAfterSelect();await assert.rejects(()=>typeEditorField(f.cdp,'find','beta'),/readiness expired/);assert.strictEqual(f.state.typed,0,kind+' cannot type into a model');assert.strictEqual(f.state.model,'beta one!\nbeta two!');}finally{f.dom.window.close();}
 }
 f=fixture();try{f.show();f.setHit(f.replace);await typeEditorField(f.cdp,'replace','gamma');assert.strictEqual(f.replace.value,'gamma');assert.strictEqual(f.state.model,'beta one!\nbeta two!');f.widget.setAttribute('aria-hidden','true');assert.strictEqual(f.w.eval('('+inspectEditorField.toString()+')("find")'),null);}finally{f.dom.window.close();}
 console.log('actual Find/Replace DOM visibility+hit+focus guards refuse model-directed typing; real keyboard-only field path: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
