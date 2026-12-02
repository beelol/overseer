// Actual private bridge: preparing/creating/focusing alone cannot commit a role.
const assert=require('assert'),{fixture}=require('../standalone/native-coordinator-fixture');
(async()=>{
 const f=fixture(),owner='workspace',main=f.window(1,owner),foreign=f.window(2,'foreign');
 await f.request(owner,'register',{role:'overseer'});
 f.focus(main);assert.strictEqual(await f.request(owner,'current'),'main','existing authority identifies the registered actual main');
 f.focus(foreign);assert.strictEqual(await f.request(owner,'current'),undefined,'current never authorizes a foreign workspace');
 f.focus(undefined);assert.strictEqual(await f.request(owner,'current'),'main','with no window focused (app behind another, hidden, or a phone request), the workspace\'s one window is current');
 await f.request(owner,'prepare',{role:'grid',title:'Agent grid'});
 const pending=f.window(8,undefined,{parent:main,role:'none'});f.focus(foreign);
 assert(!f.roles.has(8));assert(!pending.overseerOwner);assert.strictEqual(f.owners.size,0);
 let result=await f.request(owner,'bind',{role:'grid'});assert.strictEqual(result.present,false);assert.strictEqual(result.detached,false);
 main.dataset.gridOnly='1';result=await f.request(owner,'bind',{role:'grid'});
 assert.strictEqual(result.present,true);assert.strictEqual(result.detached,false);assert.strictEqual(result.id,1);assert.strictEqual(f.owners.size,0);
 main.dataset.gridOnly='';const right=f.window(3,owner,{parent:main,role:'grid'});
 result=await f.request(owner,'bind',{role:'grid'});assert.strictEqual(result.detached,true);assert.strictEqual(result.id,3);assert.strictEqual(f.owners.get(owner+':grid'),3);assert.strictEqual(right.overseerOwner,owner);
 await assert.rejects(()=>f.context.dispatch({token:'wrong',owner,method:'bind',role:'grid'}),/authentication/);
 console.log('actual native binding requires document+workbench identity, never provisional/focused window: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
