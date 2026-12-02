// Actual predicate, registration, lifecycle and dispatch: creation order is never authority.
const assert=require('assert'),{fixture}=require('../standalone/native-coordinator-fixture');
const A='a'.repeat(24),B='b'.repeat(24);
(async()=>{
 const f=fixture(),a=f.window(1,A),b=f.window(2,B);f.focus(b);
 const bound=await f.request(B,'bind',{role:'overseer'});
 assert.strictEqual(bound.detached,false,'second real workbench main was mislabeled detached');
 await f.request(B,'move',{role:'main'});assert.deepStrictEqual(f.moved,[2],'workspaceB MoveMain targeted foreign main');
 assert.deepStrictEqual(Array.from(await f.request(B,'list'),w=>w.id),[2],'workspaceB list includes foreign main');
 await f.request(A,'register',{role:'overseer'});
 const aux=f.window(3,B,{parent:b,role:'grid'}),foreign=f.window(4,A,{parent:a,role:'grid'});
 f.focus(foreign);assert.strictEqual((await f.request(B,'bind',{role:'grid'})).id,3);
 assert.deepStrictEqual(Array.from(await f.request(B,'list'),w=>w.id),[2,3]);
 await f.request(B,'cycle');assert.strictEqual(b.isFocused(),true,'B cycle never selects A');
 await f.request(B,'focus',{role:'grid'});assert(aux.isFocused());
 f.context.restorations.set(B,{owner:A,role:'main'});await f.request(B,'endRestore');assert(aux.isFocused(),'foreign saved focus cannot activate A');
 f.context.restorations.set(B,{owner:B,role:'main'});await f.request(B,'endRestore');assert(b.isFocused());
 const unknown=f.window(5,B,{parent:b,role:'agent:unbound'});
 assert.deepStrictEqual(Array.from(await f.request(B,'list'),w=>w.id),[2,3,5],'unassigned owned-part shell stays visible as a reset blocker');
 await f.request(B,'cycle');assert(aux.isFocused(),'unknown window cannot enter owned role cycle');
 const noParent=f.window(6,'c'.repeat(24),{url:'about:blank'});
 await assert.rejects(()=>f.request('c'.repeat(24),'bind',{role:'overseer'}),/Reload the window/);
 assert(!noParent.overseerOwner);assert.strictEqual(f.workspaceMains.size,2);
 const duplicate=f.window(7,B);f.focus(b);
 await assert.rejects(()=>f.request(B,'register',{role:'overseer'}),/more than one main/,'focus cannot select one of two actual mains for the same owner');
 duplicate.destroyed=true;
 const rogue=f.window(8,A,{parent:b,role:'agent:foreign'});
 await assert.rejects(()=>f.request(A,'bind',{role:'agent:foreign'}),/another Overseer window/);assert(!rogue.overseerOwner);
 rogue.destroyed=true;
 // A main window's own earlier session: a restored view still stamped with an owner that no live
 // workspace has (the window's identity was made afresh) never blocks it, and is never adopted.
 const restored=fixture(),rmain=restored.window(40,A),old='d'.repeat(24);
 rmain.webContents.mainFrame.framesInSubtree.push({url:'vscode-webview://stale-tile',executeJavaScript:async()=>old});
 assert.strictEqual((await restored.request(A,'register',{role:'overseer'})).registered,true,'a stale marker of no live workspace blocked its own main window');
 assert.strictEqual(restored.workspaceMains.get(A),40);assert(!restored.workspaceMains.has(old));
 // The same marker of a workspace that IS live here (its own main window) still refuses.
 const both=fixture(),bm=both.window(41,A),other=both.window(42,old);await both.request(old,'register',{role:'overseer'});
 bm.webContents.mainFrame.framesInSubtree.push({url:'vscode-webview://foreign-tile',executeJavaScript:async()=>old});
 await assert.rejects(()=>both.request(A,'register',{role:'overseer'}),/another Overseer window/);assert(!both.workspaceMains.has(A));void other;
 // In-page navigation retains authority; real navigation revokes it before any subsequent operation.
 b.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:true});assert.strictEqual(f.workspaceMains.get(B),2);
 const live={x:432,y:55,width:1120,height:830};b.bounds=live;
 b.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});
 await assert.rejects(()=>f.request(B,'move',{role:'main'}),/Open this workspace/);
 assert.deepStrictEqual({...f.saved[B+':main'].bounds},live,'before reload main geometry belongs only to B');
 f.saved[B+':main'].bounds={x:999,y:99,width:500,height:500};
 await f.request(B,'register',{role:'overseer'});assert.deepStrictEqual(b.bounds,live,'same live workbench reload must preserve its current geometry');
 assert(!f.saved.main,'no app-global geometry record');assert(f.saved[A+':main']);assert(f.saved[B+':main']);
 b.webContents.emit('render-process-gone');await assert.rejects(()=>f.request(B,'list'),/Open this workspace/);
 await f.request(B,'register',{role:'overseer'});b.destroyed=true;b.emit('closed');
 await assert.rejects(()=>f.request(B,'move',{role:'main'}),/Open this workspace/);
 // A newly created B main may apply only B's saved geometry, never A/global geometry.
 const next=f.window(9,B);f.saved[B+':main']={bounds:{x:71,y:72,width:900,height:700}};
 await f.request(B,'register',{role:'overseer'});assert.deepStrictEqual(next.bounds,{x:71,y:72,width:900,height:700});
 await assert.rejects(()=>f.context.dispatch({token:'wrong',owner:B,method:'move',role:'main'}),/authentication/);
 // A delayed pre-navigation probe may never reinstall revoked main authority.
 const race=fixture(),r=race.window(20,A),frame=r.webContents.mainFrame.framesInSubtree[0],original=frame.executeJavaScript;
 let release;
 frame.executeJavaScript=expression=>expression==="document.body?.dataset.standaloneOwner || null"?new Promise(resolve=>{release=resolve;}):original(expression);
 const registering=race.request(A,'register',{role:'overseer'});
 for(let i=0;i<20&&!release;i++)await Promise.resolve();assert(release,'actual registration reached awaited owner probe');
 r.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});release(A);
 await assert.rejects(()=>registering,/window changed/);assert.strictEqual(race.workspaceMains.size,0);assert.strictEqual(race.roles.size,0);assert.strictEqual(race.moved.length,0,'stale lookup cannot apply saved bounds');
 // Likewise an old role predicate cannot become current evidence after navigation.
 const stale=fixture(),w=stale.window(21,B),wf=w.webContents.mainFrame.framesInSubtree[0];let finish;
 wf.executeJavaScript=()=>new Promise(resolve=>{finish=resolve;});const probing=stale.request(B,'bind',{role:'overseer'});
 for(let i=0;i<20&&!finish;i++)await Promise.resolve();assert(finish);w.webContents.emit('render-process-gone');finish(true);
 assert.strictEqual((await probing).present,false);assert.strictEqual(stale.workspaceMains.size,0);
 // Only a previously opener-certified association survives a main renderer replacement.
 const reload=fixture(),rm=reload.window(30,A),ra=reload.window(31,A,{parent:rm,role:'grid'});
 await reload.request(A,'register',{role:'overseer'});await reload.request(A,'bind',{role:'grid'});
 Object.defineProperty(ra.webContents,'opener',{get(){throw Error('old opener frame detached');}});
 assert.deepStrictEqual(Array.from(await reload.request(A,'list'),w=>w.id),[30,31]);
 rm.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});
 await assert.rejects(()=>reload.request(A,'bind',{role:'grid'}),/Reload the window/,'certificate is unusable until current main re-registers');
 await reload.request(A,'register',{role:'overseer'});assert.deepStrictEqual(Array.from(await reload.request(A,'list'),w=>w.id),[30,31]);
 ra.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});assert(!ra.overseerOwner);assert(!reload.roles.has(31));
 await assert.rejects(()=>reload.request(A,'bind',{role:'grid'}),/Reload the window/,'auxiliary navigation revokes its certified relation');
 // A certified relation cannot follow the same main window into another workspace.
 const transition=fixture(),tm=transition.window(50,A),ta=transition.window(51,A,{parent:tm,role:'grid'});
 await transition.request(A,'register',{role:'overseer'});await transition.request(A,'bind',{role:'grid'});
 Object.defineProperty(ta.webContents,'opener',{get(){throw Error('old frame detached');}});
 tm.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});tm.dataset.standaloneOwner=B;
 await transition.request(B,'register',{role:'overseer'});
 assert.deepStrictEqual(Array.from(await transition.request(B,'list'),w=>w.id),[50],'foreign prior auxiliary is never adopted by workspace transition');
 await assert.rejects(()=>transition.request(A,'bind',{role:'grid'}),/Reload the window/);
 tm.destroyed=true;tm.emit('closed');
 const replacement=transition.window(50,A);await transition.request(A,'register',{role:'overseer'});
 assert.deepStrictEqual(Array.from(await transition.request(A,'list'),w=>w.id),[50],'reused integer main ID cannot revive an old BrowserWindow certificate');
 assert.strictEqual(replacement.overseerOwner,A);
 console.log('actual per-owner main, opener scope, lifecycle, geometry and foreign/unknown refusal: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
