// Native presentation cache is bounded, contains no drafts, and cannot cross run/comparison identity.
const assert=require('assert');
let Cache;try{({PresentationCache:Cache}=require('../../extension/branch-diff/review/presentation'));}catch(error){if(error.code!=='MODULE_NOT_FOUND')throw error;}
assert.equal(typeof Cache,'function','native Agent presentation cache exists');
const cache=new Cache(2),id={repository:'file:///repo',mode:'workingTree',target:'base',runId:'a'};
const state={...id,selected:'b',scrollTop:482,anchor:{id:'b',offset:0,line:147,lineOffset:65},filter:'b',openDirs:['src'],navWidth:260,navCollapsed:false,hierarchy:true,drafts:{secret:'must not be cached'}};
assert(cache.put(state,id));assert.equal(cache.get(id).anchor.line,147);assert.equal(cache.get(id).drafts,undefined);
const copy=cache.get(id);copy.anchor.line=1;assert.equal(cache.get(id).anchor.line,147,'returned data cannot mutate cached state');
for(const field of ['repository','mode','target','runId']){assert.equal(cache.put({...state,[field]:'different'},id),false);assert.equal(cache.get({...id,[field]:'different'}),undefined);}
assert(cache.put({...state,scrollTop:Infinity,anchor:{id:'b',offset:NaN,line:Infinity},openDirs:Array(300).fill('x'),filter:'x'.repeat(10000)},id));
const clean=cache.get(id);assert.equal(clean.scrollTop,undefined);assert.equal(clean.anchor,undefined);assert(clean.openDirs.length<=128);assert.equal(clean.filter,undefined);
cache.put(state,id);cache.put({...state,runId:'b'},{...id,runId:'b'});cache.get(id);cache.put({...state,runId:'c'},{...id,runId:'c'});
assert.equal(cache.get({...id,runId:'b'}),undefined,'least recently used entry is evicted');assert(cache.get(id));
cache.dropRun('a');assert.equal(cache.get(id),undefined);cache.clear();assert.equal(cache.size,0);
const fs=require('fs'),vm=require('vm'),source=fs.readFileSync(require.resolve('../../extension/branch-diff/review/browser.js'),'utf8');
const messages=[];
const context=vm.createContext({clearTimeout(){},persistTimer:0,pendingState:state,editing:{state:()=>({draft:'private document'})},agentChat:null,fileKeys:new Map(),document:{body:{dataset:{nativePresentation:'1'}}},vscode:{setState(){},getState:()=>({}),postMessage:message=>messages.push(message)}});
vm.runInContext(source.slice(source.indexOf('function flushState()'),source.indexOf('function node(')),context);vm.runInContext('flushState()',context);
assert.equal(messages[0].state.drafts,undefined,'host presentation messages never include document drafts');
console.log('Native presentation identity, privacy, numeric bounds, cloning, LRU and cleanup PASS');
