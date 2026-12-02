// Actual coordinator ownership/lifecycle methods, native API boundaries are explicit fixtures.
const assert=require('assert'),{fixture}=require('../standalone/native-coordinator-fixture');
const geometry=require('../../standalone/native/geometry.cjs');
(async()=>{
 assert.strictEqual(geometry.workspaceMinimumWidth(1),658);assert.strictEqual(geometry.workspaceMinimumWidth(1.25),823);assert.strictEqual(geometry.workspaceMinimumWidth(.8),527);for(const value of [0,-1,NaN,Infinity])assert.throws(()=>geometry.workspaceMinimumWidth(value),/positive actual/);
 const f=fixture(),owner='a'.repeat(24),main=f.window(1,owner),foreign=f.window(2,'b'.repeat(24));let minimum=[400,270],zoom=1,calls=0;
 main.getMinimumSize=()=>minimum.slice();main.setMinimumSize=(w,h)=>{minimum=[w,h];calls++;main.emit('resize');};main.webContents.getZoomFactor=()=>zoom;
 foreign.getMinimumSize=()=>{throw Error('unowned window must not be queried');};foreign.setMinimumSize=()=>{throw Error('unowned window must not change');};foreign.webContents.getZoomFactor=()=>1;foreign.emit('resize');assert.strictEqual(calls,0);
 await f.request(owner,'register',{role:'overseer'});assert.deepStrictEqual(minimum,[658,270]);assert.strictEqual(calls,1);main.emit('resize');assert.strictEqual(calls,1,'unchanged minimum must not produce resize loops');
 zoom=1.25;main.emit('resize');assert.deepStrictEqual(minimum,[823,270]);zoom=.8;main.emit('resize');assert.deepStrictEqual(minimum,[527,270]);
 minimum=[900,350];main.emit('resize');assert.deepStrictEqual(minimum,[900,350],'newer upstream width/height constraints must survive');
 const aux=f.window(3,owner,{parent:main,role:'grid'});aux.getMinimumSize=()=>{throw Error('auxiliary minimum must not change');};aux.setMinimumSize=()=>{throw Error('auxiliary minimum must not change');};aux.webContents.getZoomFactor=()=>1;await f.request(owner,'bind',{role:'grid'});aux.emit('resize');
 main.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});assert.deepStrictEqual(minimum,[900,350],'revocation restores the current upstream baseline');
 minimum=[400,270];zoom=1;await f.request(owner,'register',{role:'overseer'});assert.deepStrictEqual(minimum,[658,270]);minimum=[800,280];main.webContents.emit('render-process-gone');assert.deepStrictEqual(minimum,[800,280],'revocation cannot overwrite a newer foreign/upstream minimum');
 assert.deepStrictEqual(main.bounds,{x:10,y:20,width:1000,height:800},'native minimum logic does not rewrite saved/current bounds, role or focus');assert(!main.isFocused());
 console.log('owned main workspace minimum respects actual zoom, upstream constraints, auxiliaries and lifecycle revocation: PASS');
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
