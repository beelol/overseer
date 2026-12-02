// Exercise the actual anchor functions when a folded hunk appears above the reading line.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'),'utf8');
let scrollTop=482,rowTop=482,lineTop=0,scrollMax=Infinity;
const element={dataset:{id:'b'},get offsetTop(){return rowTop;},offsetHeight:1000};
const visibleLine={closest:()=>null,getBoundingClientRect:()=>({top:rowTop-scrollTop+65+lineTop,bottom:rowTop-scrollTop+84+lineTop})};
const editor={getDomNode:()=>({querySelectorAll:()=>[visibleLine],getBoundingClientRect:()=>({top:rowTop-scrollTop+65,left:20,bottom:rowTop-scrollTop+1065})}),getLayoutInfo:()=>({contentLeft:30}),getTargetAtClientPoint:(_,y)=>y>=65?({type:6,position:{lineNumber:147}}):null,getTopForLineNumber:()=>lineTop,getScrollTop:()=>0,getModel:()=>({getLineCount:()=>300})};
// Monaco moves its lines on a later animation frame; restoration must draw them in its own task.
const drawn=[];editor.render=()=>drawn.push('modified');const original={render:()=>drawn.push('original')};
const row={header:{getBoundingClientRect:()=>({bottom:42})},entry:{id:'b'},element,diffed:true,editor:{getModifiedEditor:()=>editor,getOriginalEditor:()=>original}};
const diffs={children:[element],get scrollTop(){return scrollTop;},set scrollTop(v){scrollTop=Math.min(scrollMax,Math.max(0,v));},getBoundingClientRect:()=>({top:0,bottom:700})};
const context=vm.createContext({diffs,rows:new Map([['b',row]]),view:'diffs',monaco:{editor:{MouseTargetType:{CONTENT_VIEW_ZONE:8}}}});
vm.runInContext(source.slice(source.indexOf('function anchor()'),source.indexOf('// Overseer: rows start')),context);
vm.runInContext(source.slice(source.indexOf('function restoreAnchor(value)'),source.indexOf('// Overseer: live refreshes')),context);
const position=vm.runInContext('anchor()',context);context.position=position;
assert.equal(position.line,147,'capture the actual reading line, not only file-relative pixels');
assert.equal(position.lineOffset,65);
rowTop+=190;lineTop+=190;
vm.runInContext('restoreAnchor(position)',context);
assert.equal(scrollTop,862,'row growth and a new folded hunk above both preserve the reading line');
assert.equal(editor.getDomNode().getBoundingClientRect().top+lineTop,65);
assert.equal(vm.runInContext('anchor()',context).line,147,'a sticky header must not hide the next captured reading line');
scrollMax=900;
context.position={...position,offset:400};
vm.runInContext('restoreAnchor(position)',context);
assert.equal(scrollTop,862,'line restoration measures from the clamped scroll position after a row shrinks');
scrollMax=Infinity;
context.position=position;
const trackedModel={getLineCount:()=>301,getDecorationRange:()=>({startLineNumber:148})};
editor.getModel=()=>trackedModel;row.modified=trackedModel;row.readingDecoration='tracked';row.readingAnchor=position;
editor.getTopForLineNumber=line=>lineTop+(line-147)*19;
drawn.length=0;
vm.runInContext('restoreAnchor(position)',context);
assert.equal(scrollTop,881,'native tracked position follows a line insertion above the reader');
assert.deepEqual(drawn,['original','modified'],'the lines are drawn in the same task as the scroll, so no frame shows the reading line moved');
// Before Monaco's first diff the row is the whole file unfolded; drawing it then only delays the diff and its hunk controls.
row.diffed=false;drawn.length=0;
vm.runInContext('restoreAnchor(position)',context);
assert.deepEqual(drawn,[],'a row Monaco has not diffed yet is left to Monaco\'s own frame');
row.diffed=true;
row.readingAnchor=undefined;row.readingDecoration=undefined;
context.position={id:'b',offset:17};vm.runInContext('restoreAnchor(position)',context);
assert.equal(scrollTop,rowTop+17,'legacy pixel anchors remain supported');
console.log('Actual reading anchor preserves model line through row/fold changes and legacy offsets PASS');

// Actual document handler must use the DOM navigator, never window.navigator.
const listeners={}; const treeTarget={};
Object.assign(context,{document:{body:{dataset:{}},addEventListener:(type,fn)=>listeners[type]=fn,getElementById:id=>({contains:target=>id==='navigator'&&target===treeTarget})},navigator:{userAgent:'browser'},restoreGoal:{id:'b',offset:17}});
diffs.contains=()=>false;
vm.runInContext(source.slice(source.indexOf('function stopRestore(reason)'),source.indexOf('function restoreAnchor(value)')),context);
for(const type of ['pointerdown','wheel','keydown']) { context.restoreGoal={id:'b',offset:17}; listeners[type]({target:treeTarget}); assert.equal(context.restoreGoal,undefined,`file navigator ${type} cancels pending restoration`); }
context.restoreGoal={id:'b',line:147,lineOffset:65,offset:17}; row.readingAnchor=context.restoreGoal; row.readingDecoration='tracked'; row.modified={isDisposed:()=>false,getDecorationRange:()=>({startLineNumber:148}),deltaDecorations:()=>[]};
vm.runInContext('clearReadingAnchor(rows.get("b"))',context); assert.equal(context.restoreGoal.line,148,'restored line goal advances before removing its tracked decoration');
console.log('Real file navigator interaction cancels restoration without browser navigator errors PASS');
